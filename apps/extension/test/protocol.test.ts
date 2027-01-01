import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ChangeNotice, MarkView, Meng, PageMarks } from '@meng/client';
import type { LemmaKey, LookupId, PageRef, SentenceDraft, WordKey } from '@meng/domain';
import { pageKeyOf } from '@meng/domain';
import type { Sender } from '../src/background/hub.ts';
import { MARKS_FRESH_MS, createHub, keptForms, senderOf, sharedMarks } from '../src/background/hub.ts';
import type { Channel, Link, View } from '../src/content/channel.ts';
import { openChannel } from '../src/content/channel.ts';
import type { BackgroundNotice, ErrorLogEntry, ExtensionPrefs, FrameStart, LookupSnapshot, PageState, PanelRequest, PayerNote, ReportOpening, Reply } from '../src/protocol.ts';
import { wordEraseKey } from '../src/protocol.ts';
import { LIMITS, REPORT_LIMITS } from '@meng/domain';
import type { NewsState } from '../src/news.ts';
import { NO_NEWS } from '../src/news.ts';
import { NO_PAYER } from '../src/background/payer.ts';
import { extensionPrefsOf } from '../src/storage.ts';

const NO_OCR = { ocr: { intend: () => {}, capture: async () => {}, read: async () => [] }, keepOcr: async () => {}, ocrLayers: async () => ({}), forgetOcr: async () => {}, pruneOcr: async () => {}, payer: { paid: async () => NO_PAYER, next: async () => NO_PAYER, forget: async () => {} }, translations: async () => ({ lines: {}, own: false }), keepTranslation: async () => {}, forgetTranslations: async () => {}, signingOut: async () => false, setSigningOut: async () => {}, news: async (change: (state: NewsState, now: number) => NewsState) => change(NO_NEWS, 0), panelOpen: async () => false, showNews: async () => {} };

type Listener = (message: unknown, sender: Sender, respond: (reply: unknown) => void) => boolean;
function world() {
  const pages: Array<{ name: string; listener: Listener }> = [];
  const frames: Array<{ tabId: number; frameId: number; listener: Listener }> = [];
  const deliver = (targets: Listener[], message: unknown, sender: Sender): Promise<unknown> => new Promise((resolve) => {
    let answered = false;
    let waiting = false;
    const respond = (reply: unknown) => {
      if (answered) return;
      answered = true;
      resolve(reply);
    };
    for (const listener of targets) if (listener(structuredClone(message), sender, respond)) waiting = true;
    if (!answered && !waiting) resolve(undefined);
  });
  return {
    pages, frames,
    runtime: (from: string, message: unknown, sender: Sender = { tabId: null, page: true }) =>
      deliver(pages.filter((page) => page.name !== from).map((page) => page.listener), message, sender),
    tab: (tabId: number, message: unknown, frameId?: number) =>
      deliver(frames.filter((frame) => frame.tabId === tabId && (frameId === undefined || frame.frameId === frameId)).map((frame) => frame.listener), message, { tabId: null, page: false }),
  };
}

const marksOf = (page: PageRef): PageMarks => ({ pageKey: pageKeyOf(page), ignoredBy: [], marks: [] });
/** A word read without its forms (`details: false`), as the hub reads every page's marks. */
const WORD = { lookupId: '01900000-0000-7000-8000-0000000000aa', mode: 'word', lemma: 'run', forms: [] } as unknown as MarkView;
function fakeMeng() {
  const listeners: Array<(notice: ChangeNotice) => void> = [];
  const meng = {
    onChange: (listener: (notice: ChangeNotice) => void) => { listeners.push(listener); },
    pageMarks: async (page: PageRef) => ({ ...marksOf(page), marks: [WORD] }),
    formsOf: async (lemmas: LemmaKey[]) => lemmas.map((lemma) => ({ lemma, forms: [`${lemma}s`, lemma] })),
    sync: async () => ({ pulled: 0, pushed: 0, reachable: true }),
  };
  return { meng: meng as unknown as Meng, fire: (notice: ChangeNotice) => { for (const listener of listeners) listener(notice); } };
}
function fakeView(page: PageRef) {
  const view = {
    draws: [] as ExtensionPrefs[], states: 0, focused: null as PageState['focused'],
    page: () => page,
    draw: (_marks: PageMarks, prefs: ExtensionPrefs, done: () => void) => {
      view.draws.push(prefs);
      done();
    },
    settled: (run: () => void) => run(),
    state: (): PageState => {
      view.states++;
      return { page, places: [{ lookupId: LOOKUP }], focused: view.focused };
    },
    unsure: () => [],
    focus: (lookupId: LookupId) => { view.focused = { lookupId }; },
    unfocus: () => { view.focused = null; },
    last: null as LookupSnapshot | null,
    lastLookup: () => view.last,
    altM: () => {},
  };
  return view satisfies View;
}
const valueOf = <T>(reply: unknown): T => {
  const typed = reply as Reply<T>;
  if (!typed.ok) throw new Error(typed.error.message);
  return typed.value;
};

const LOOKUP = '01900000-0000-7000-8000-000000000001' as LookupId;
const STORY: PageRef = { kind: 'web', url: 'https://example.com/story', title: 'Story' };
const AD: PageRef = { kind: 'web', url: 'https://ads.example.net/frame', title: 'Ad' };
const PDF: PageRef = { kind: 'pdf', fingerprint: 'f00d', url: null, title: 'paper.pdf', pageIndex: 0 };
const FIRST: ExtensionPrefs = { snapToWord: true, hoverLookup: false, dot: {}, locale: 'vi', pinned: 'explanation', mTipsLeft: 5, pdfHintsLeft: 3, ocrTipsLeft: 3, video: { meng: true, vietnamese: 'paused', view: 'sentence', size: 1, hoverPause: true, background: 'dark', replay: true } };
const CHANGED: ExtensionPrefs = { snapToWord: false, hoverLookup: false, dot: {}, locale: 'en', pinned: 'explanation', mTipsLeft: 5, pdfHintsLeft: 3, ocrTipsLeft: 3, video: { meng: true, vietnamese: 'paused', view: 'sentence', size: 1, hoverPause: true, background: 'dark', replay: true } };

async function extension() {
  const net = world();
  const logged: ErrorLogEntry[] = [];
  const reports: Array<{ opening: ReportOpening; tabId: number | null }> = [];
  const { meng, fire } = fakeMeng();
  let prefs = FIRST;
  const hub = createHub(meng, {
    ...NO_OCR,
    tabIds: async () => [1, 2],
    toTab: (tabId, notice) => void net.tab(tabId, notice),
    toPages: (notice) => void net.runtime('background', notice),
    openPanel: () => {},
    openOptions: () => {},
    savePin: async () => {}, countMTip: async () => {}, countOcrTip: async () => {}, saveVideo: async () => {},
    update: () => {},
    logError: async (entry) => { logged.push(entry); },
    openReport: async (opening, tabId) => { reports.push({ opening, tabId }); },
    relay: (tabId, frameId, message) => net.tab(tabId, message, frameId ?? undefined),
    openQuick: () => {},
  }, async () => prefs);
  net.pages.push({ name: 'background', listener: (message, sender, respond) => hub.message(message, sender, respond) });

  const contentIn = (tabId: number, frameId: number, view: View, relayed = false): Promise<Channel> => {
    const sender = { tabId, page: false, frameId, tab: { url: STORY.kind === 'web' ? STORY.url : '', title: STORY.title } };
    const relay = async (to: number | 'top' | 'all', message: unknown) => valueOf<unknown>(await net.runtime(`tab${tabId}`, { type: 'relay', to, message }, sender));
    const link: Link = {
      marks: async (page) => valueOf<PageMarks>(await net.runtime(`tab${tabId}`, { type: 'page_marks', page }, { tabId, page: false })),
      prefs: async () => valueOf<ExtensionPrefs>(await net.runtime(`tab${tabId}`, { type: 'prefs' }, { tabId, page: false })),
      listen: (listener) => { net.frames.push({ tabId, frameId, listener: (message, _sender, respond) => listener(message, respond) }); },
      notify: (notice) => void net.runtime(`tab${tabId}`, notice, { tabId, page: false }),
    };
    return openChannel(link, view, { top: frameId === 0, tabId: null, pageKey: pageKeyOf, ...(relayed ? { relay } : {}) });
  };
  const viewerIn = (tabId: number, view: View): Promise<Channel> => {
    const link: Link = {
      marks: async (page) => valueOf<PageMarks>(await net.runtime('viewer', { type: 'call', method: 'pageMarks', args: [page] })),
      prefs: async () => prefs,
      listen: (listener) => { net.pages.push({ name: 'viewer', listener: (message, _sender, respond) => listener(message, respond) }); },
      notify: (notice) => void net.runtime('viewer', notice),
    };
    return openChannel(link, view, { top: true, tabId, pageKey: pageKeyOf });
  };
  const panelHeard: BackgroundNotice[] = [];
  net.pages.push({ name: 'panel', listener: (message) => {
    const typed = message as BackgroundNotice;
    if (typed.type === 'marks_changed' || typed.type === 'prefs_changed') panelHeard.push(typed);
    return false;
  } });
  const ask = async (request: PanelRequest): Promise<PageState | undefined> => {
    const replies = await Promise.all([net.tab(request.tabId, request, 0), net.runtime('panel', request)]);
    return replies.find((reply) => reply !== undefined) as PageState | undefined;
  };
  const story = fakeView(STORY);
  const ad = fakeView(AD);
  const pdf = fakeView(PDF);
  const top = await contentIn(1, 0, story);
  const frame = await contentIn(1, 7, ad);
  const viewer = await viewerIn(2, pdf);
  return { net, hub, fire, top, frame, viewer, story, ad, pdf, panelHeard, ask, logged, reports, contentIn, setPrefs: (next: ExtensionPrefs) => { prefs = next; } };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test('Test 31: the content script takes ExtensionPrefs through a prefs request, then follows prefs_changed', async () => {
  const x = await extension();
  assert.deepEqual(x.top.prefs(), FIRST, 'the first prefs came from the background');
  assert.deepEqual(x.story.draws.at(-1), FIRST, 'the first drawing used them');
  x.setPrefs(CHANGED);
  x.hub.prefsChanged(CHANGED);
  await settle();
  for (const [name, channel, view] of [['top frame', x.top, x.story], ['iframe', x.frame, x.ad], ['pdf viewer', x.viewer, x.pdf]] as const) {
    assert.deepEqual(channel.prefs(), CHANGED, `${name} holds the new prefs`);
    assert.deepEqual(view.draws.at(-1), CHANGED, `${name} redrew with them`);
  }
  assert.deepEqual(x.panelHeard.at(-1), { type: 'prefs_changed', prefs: CHANGED }, 'the side panel heard it too');
});

test('Test 31: a BackgroundNotice reaches the content script, the pdf viewer and the side panel', async () => {
  const x = await extension();
  const before = [x.story.draws.length, x.ad.draws.length, x.pdf.draws.length];
  x.fire({ pages: 'all' });
  await settle();
  assert.deepEqual([x.story.draws.length, x.ad.draws.length, x.pdf.draws.length], before.map((n) => n + 1), 'every surface redrew once for pages: all');
  assert.deepEqual(x.panelHeard.at(-1), { type: 'marks_changed', pages: 'all' });

  x.fire({ pages: [pageKeyOf(PDF)] });
  await settle();
  assert.deepEqual([x.story.draws.length, x.ad.draws.length, x.pdf.draws.length], [before[0]! + 1, before[1]! + 1, before[2]! + 2], 'only the surface of that page redrew');
  assert.deepEqual(x.panelHeard.at(-1), { type: 'marks_changed', pages: [pageKeyOf(PDF)] });
});

test('Test 31: a PanelRequest received twice gives the same answer as once', async () => {
  const x = await extension();
  const once = await x.ask({ type: 'page_state', tabId: 1 });
  const twice = await x.ask({ type: 'page_state', tabId: 1 });
  assert.deepEqual(twice, once);
  const focus: PanelRequest = { type: 'focus', tabId: 1, lookupId: LOOKUP };
  const focusedOnce = await x.ask(focus);
  const focusedTwice = await x.ask(focus);
  assert.deepEqual(focusedOnce?.focused, { lookupId: LOOKUP }, 'focus names an absolute place');
  assert.deepEqual(focusedTwice, focusedOnce);
  assert.deepEqual((await x.ask({ type: 'page_state', tabId: 2 }))?.page, PDF, 'the viewer answers for its own tab');
});

test('Test 31: on a page with an iframe only the top frame answers', async () => {
  const x = await extension();
  const states = x.pdf.states;
  const reply = await x.ask({ type: 'page_state', tabId: 1 });
  assert.deepEqual(reply?.page, STORY);
  const everyFrame = await x.net.tab(1, { type: 'page_state', tabId: 1 });
  assert.deepEqual((everyFrame as PageState).page, STORY, 'without frameId the iframe still stays quiet');
  assert.equal(x.ad.states, 0, 'the iframe never read its state');
  assert.equal(x.pdf.states, states, 'the viewer of tab 2 ignored requests for tab 1');
});

test('Test 31: a frame below the top starts with the page of its tab and its marks, and the panel lists its places with the top frame\'s', async () => {
  const x = await extension();
  const sender = { tabId: 3, page: false, frameId: 6, tab: { url: 'https://example.com/story', title: 'Story' } };
  const started = valueOf<FrameStart>(await x.net.runtime('tab3', { type: 'frame_start' }, sender));
  assert.equal(started.frameId, 6);
  assert.deepEqual(started.page, STORY, 'the tab\'s page, which a frame from another origin cannot read');
  assert.deepEqual(started.marks?.pageKey, pageKeyOf(STORY));
  assert.deepEqual(started.marks?.marks.map((mark) => mark.forms), [['runs', 'run']], 'a frame gets the forms with its marks');
  const asTop = valueOf<PageMarks>(await x.net.runtime('tab3', { type: 'page_marks', page: STORY }, { ...sender, frameId: 0 }));
  const asFrame = valueOf<PageMarks>(await x.net.runtime('tab3', { type: 'page_marks', page: STORY, forms: true }, sender));
  assert.deepEqual([asTop.marks[0]?.forms, asFrame.marks[0]?.forms], [[], ['runs', 'run']], 'the top frame asks for forms only for the quotes it does not find');
  assert.deepEqual(started.prefs, FIRST);
  const hidden = valueOf<FrameStart>(await x.net.runtime('tab3', { type: 'frame_start' }, { ...sender, tab: null }));
  assert.equal(hidden.page, null, 'no tab URL, no page: the frame falls back on its own');

  const story = fakeView(STORY);
  const OTHER = '01900000-0000-7000-8000-000000000002' as LookupId;
  const inner = fakeView(STORY);
  const inFrame = { ...inner, state: (): PageState => ({ page: STORY, places: [{ lookupId: OTHER }], focused: inner.focused }) };
  await x.contentIn(3, 0, story, true);
  await x.contentIn(3, 6, inFrame, true);
  await settle();
  const merged = await x.ask({ type: 'page_state', tabId: 3 });
  assert.deepEqual(merged?.places.map((place) => place.lookupId), [LOOKUP, OTHER], 'the frame told the top frame, and the top frame answers for both');
  await x.ask({ type: 'focus', tabId: 3, lookupId: OTHER });
  assert.deepEqual(inner.focused, { lookupId: OTHER }, '"go to" reached the frame that holds the place');
});

test('Test 31: a frame relays to another frame of its own tab, which hears which frame sent it', async () => {
  const x = await extension();
  const heard: unknown[] = [];
  x.net.frames.push({ tabId: 1, frameId: 0, listener: (message) => { heard.push(message); return false; } });
  await x.net.runtime('tab1', { type: 'relay', to: 'top', message: { kind: 'card_opened' } }, { tabId: 1, page: false, frameId: 7 });
  assert.deepEqual(heard.at(-1), { type: 'relay', from: 7, message: { kind: 'card_opened' } });
  const refused = await x.net.runtime('panel', { type: 'relay', to: 'top', message: {} }, { tabId: null, page: true }) as Reply<unknown>;
  assert.equal(refused.ok, false, 'only a frame of a tab relays');
});

test('Test 31: only a page of the extension may send a PageCall; a content script is refused', async () => {
  const x = await extension();
  const call = { type: 'call', method: 'pageMarks', args: [STORY] };
  const fromContent = await x.net.runtime('tab1', call, { tabId: 1, page: false }) as Reply<PageMarks>;
  assert.equal(fromContent.ok, false);
  assert.equal(!fromContent.ok && fromContent.error.code, 'forbidden');
  const fromPage = await x.net.runtime('panel', call) as Reply<PageMarks>;
  assert.deepEqual(fromPage, { ok: true, value: { ...marksOf(STORY), marks: [WORD] } });
});

test('Test 31: the background reads a content script from its sender, whatever id it carries: no PageCall, no change', async () => {
  let changed = 0;
  const meng = { ...fakeMeng().meng, change: async () => { changed++; } } as unknown as Meng;
  const hub = createHub(meng, { ...NO_OCR, tabIds: async () => [], toTab: () => {}, toPages: () => {}, openPanel: () => {}, openOptions: () => {}, savePin: async () => {}, countMTip: async () => {}, countOcrTip: async () => {}, saveVideo: async () => {}, update: () => {}, logError: async () => {}, openReport: async () => {}, openQuick: () => {}, relay: async () => undefined },
    async () => ({ snapToWord: true, hoverLookup: false, dot: {}, locale: 'vi', pinned: 'explanation', mTipsLeft: 5, pdfHintsLeft: 3, ocrTipsLeft: 3, video: { meng: true, vietnamese: 'paused', view: 'sentence', size: 1, hoverPause: true, background: 'dark', replay: true } }));
  const ours = { id: 'meng', root: 'chrome-extension://meng/' };
  const content = senderOf({ id: 'meng', tab: { id: 3 }, url: 'https://story.example/a.html' }, ours);
  const send = (message: unknown, sender: Sender) => new Promise<Reply<unknown> | undefined>((resolve) => {
    if (!hub.message(message, sender, resolve)) setTimeout(() => resolve(undefined), 0);
  });
  const call = { type: 'call', method: 'pageMarks', args: [STORY] };
  const fromContent = await send(call, content);
  assert.equal(fromContent?.ok === false && fromContent.error.code, 'forbidden', 'a content script in a tab of a web page is refused');
  const fromViewer = await send(call, senderOf({ id: 'meng', tab: { id: 4 }, url: 'chrome-extension://meng/viewer.html' }, ours));
  assert.deepEqual(fromViewer, { ok: true, value: { ...marksOf(STORY), marks: [WORD] } }, 'the PDF viewer, an extension page in a tab, may call');
  assert.equal(await send({ type: 'change', bodies: [] }, content), undefined, 'a change from a content script gets no answer');
  assert.equal(changed, 0, 'and never reaches Meng');
});

test('Test 31: open_options passes its section to the background, so the popup\'s "Dùng key riêng" and "Sửa key" open the keys of Options', async () => {
  const opened: Array<string | null> = [];
  const hub = createHub(fakeMeng().meng, {
    ...NO_OCR, tabIds: async () => [], toTab: () => {}, toPages: () => {}, openPanel: () => {}, openOptions: (section) => { opened.push(section); }, savePin: async () => {}, countMTip: async () => {}, countOcrTip: async () => {}, saveVideo: async () => {}, update: () => {},
    logError: async () => {}, openReport: async () => {}, openQuick: () => { opened.push('quick'); }, relay: async () => undefined,
  }, async () => ({ snapToWord: true, hoverLookup: false, dot: {}, locale: 'vi', pinned: 'explanation', mTipsLeft: 5, pdfHintsLeft: 3, ocrTipsLeft: 3, video: { meng: true, vietnamese: 'paused', view: 'sentence', size: 1, hoverPause: true, background: 'dark', replay: true } }));
  const content = senderOf({ id: 'meng', tab: { id: 3 }, url: 'https://story.example/a.html' }, { id: 'meng', root: 'chrome-extension://meng/' });
  const replies: Array<Reply<unknown>> = [];
  hub.message({ type: 'open_options', section: 'keys' }, content, (reply) => replies.push(reply));
  hub.message({ type: 'open_options', section: null }, content, (reply) => replies.push(reply));
  hub.message({ type: 'open_quick' }, content, (reply) => replies.push(reply));
  assert.deepEqual(opened, ['keys', null, 'quick'], 'the side panel and Options open the quick lookup window through the background, which keeps it to one');
  assert.deepEqual(replies, [{ ok: true, value: null }, { ok: true, value: null }, { ok: true, value: null }]);
});

test('the subtitle script saves the reader\'s choice for videos through the background, which a content script cannot do by itself', async () => {
  const saved: unknown[] = [];
  const hub = createHub(fakeMeng().meng, {
    ...NO_OCR, tabIds: async () => [], toTab: () => {}, toPages: () => {}, openPanel: () => {}, openOptions: () => {}, savePin: async () => {}, countMTip: async () => {}, countOcrTip: async () => {}, saveVideo: async (patch) => { saved.push(patch); }, update: () => {},
    logError: async () => {}, openReport: async () => {}, openQuick: () => {}, relay: async () => undefined,
  }, async () => ({ snapToWord: true, hoverLookup: false, dot: {}, locale: 'vi', pinned: 'explanation', mTipsLeft: 5, pdfHintsLeft: 3, ocrTipsLeft: 3, video: { meng: true, vietnamese: 'paused', view: 'sentence', size: 1, hoverPause: true, background: 'dark', replay: true } }));
  const content = senderOf({ id: 'meng', tab: { id: 3 }, url: 'https://www.youtube.com/watch?v=abc' }, { id: 'meng', root: 'chrome-extension://meng/' });
  const answered = (message: unknown) => new Promise<Reply<unknown>>((resolve) => { hub.message(message, content, resolve); });
  assert.deepEqual(await answered({ type: 'video_prefs', patch: { meng: true } }), { ok: true, value: null });
  assert.deepEqual(await answered({ type: 'video_prefs', patch: 'everything' }), { ok: true, value: null });
  assert.deepEqual(saved, [{ meng: true }, {}], 'a patch that is no object saves nothing');
});

test('a subtitle report reaches the report flow as a bug, capped, and only from a YouTube tab', async () => {
  const sent: unknown[] = [];
  const withdrawn: unknown[] = [];
  const meng = { ...fakeMeng().meng, report: async (draft: unknown) => { sent.push(draft); return { id: 'r1', code: 'M-ABCDEF' }; }, withdrawReport: async (id: unknown) => { withdrawn.push(id); } } as unknown as Meng;
  const hub = createHub(meng, {
    ...NO_OCR, tabIds: async () => [], toTab: () => {}, toPages: () => {}, openPanel: () => {}, openOptions: () => {}, savePin: async () => {}, countMTip: async () => {}, countOcrTip: async () => {}, saveVideo: async () => {}, update: () => {},
    logError: async () => {}, openReport: async () => {}, openQuick: () => {}, relay: async () => undefined,
  }, async () => FIRST);
  const answered = (message: unknown, url: string) => new Promise<Reply<unknown>>((resolve) => {
    hub.message(message, senderOf({ id: 'meng', tab: { id: 3, url }, url }, { id: 'meng', root: 'chrome-extension://meng/' }), resolve);
  });
  const details = [{ key: 'surface', value: 'youtube_subtitles' }, { key: 'english', value: 'x'.repeat(5000) }, ...Array.from({ length: 40 }, (_, index) => ({ key: `k${index}`, value: 'v' }))];
  const reply = await answered({ type: 'video_report', message: 'Câu bị cắt sai', details }, 'https://www.youtube.com/watch?v=abc');
  assert.deepEqual(reply, { ok: true, value: { id: 'r1', code: 'M-ABCDEF' } });
  const [draft] = sent as Array<{ kind: string; replyTo: unknown; images: unknown[]; details: Array<{ key: string; value: string }> }>;
  assert.equal(draft?.kind, 'bug');
  assert.equal(draft?.replyTo, null);
  assert.deepEqual(draft?.images, []);
  assert.equal(draft?.details.length, REPORT_LIMITS.details, 'no more rows than a report holds');
  assert.equal(draft?.details[1]?.value.length, REPORT_LIMITS.detailValue, 'a long value is cut to the limit');
  const elsewhere = await answered({ type: 'video_report', message: 'x', details: [] }, 'https://example.com/story');
  assert.equal(elsewhere.ok, false, 'a page that is not YouTube cannot file a subtitle report');
  assert.equal(sent.length, 1);
  assert.deepEqual(await answered({ type: 'video_report_withdraw', id: 'r1' }, 'https://www.youtube.com/watch?v=abc'), { ok: true, value: null });
  assert.deepEqual(withdrawn, ['r1']);
});

test('the AI button\'s sentence goes out cut to the limits and is kept on the device, and only from a YouTube tab', async () => {
  const sent: SentenceDraft[] = [];
  const kept: unknown[] = [];
  let fails = false;
  let held: Promise<void> | undefined;
  const meng = { ...fakeMeng().meng, account: { signOut: async () => ({ status: 'signed_out' }) }, translate: async (draft: SentenceDraft) => {
    sent.push(draft);
    await held;
    if (fails) throw { code: 'quota_exhausted', message: 'none left' };
    return { translation: 'Chó chạy về nhà.', payer: 'personal_quota' };
  } } as unknown as Meng;
  const hub = createHub(meng, {
    ...NO_OCR, tabIds: async () => [], toTab: () => {}, toPages: () => {}, openPanel: () => {}, openOptions: () => {}, savePin: async () => {}, countMTip: async () => {}, countOcrTip: async () => {}, saveVideo: async () => {}, update: () => {},
    logError: async () => {}, openReport: async () => {}, openQuick: () => {}, relay: async () => undefined,
    translations: async (video) => ({ lines: { [video]: 'x' }, own: true }), keepTranslation: async (...line) => { kept.push(line); },
  }, async () => FIRST);
  const answered = (message: unknown, url = 'https://www.youtube.com/watch?v=abc') => new Promise<Reply<unknown>>((resolve) => {
    hub.message(message, senderOf({ id: 'meng', tab: { id: 3, url }, url }, { id: 'meng', root: 'chrome-extension://meng/' }), resolve);
  });
  const ask = { type: 'video_translate', video: 'abc', text: 'The dog ran home.', before: `${'x'.repeat(900)}end`, after: `start${'y'.repeat(900)}`, title: 't'.repeat(400) };
  assert.deepEqual(await answered(ask), { ok: true, value: { translation: 'Chó chạy về nhà.', payer: 'personal_quota' } });
  const [draft] = sent;
  assert.deepEqual([draft?.before.length, draft?.before.endsWith('end'), draft?.after.length, draft?.after.startsWith('start'), draft?.title.length], [LIMITS.neighbor, true, LIMITS.neighbor, true, LIMITS.title], 'what lies next to the sentence stays');
  assert.deepEqual(Object.keys(draft!).sort(), ['after', 'before', 'id', 'text', 'title'], 'no address of the video');
  assert.deepEqual(kept, [['abc', 'The dog ran home.', 'Chó chạy về nhà.']]);
  assert.equal((await answered(ask, 'https://example.com/story')).ok, false);
  assert.equal(sent.length, 1);
  let release = () => {};
  held = new Promise((resolve) => { release = resolve; });
  const late = answered(ask);
  await new Promise<void>((resolve) => { hub.message({ type: 'call', method: 'account.signOut', args: [] }, senderOf({ id: 'meng', url: 'chrome-extension://meng/options.html' }, { id: 'meng', root: 'chrome-extension://meng/' }), () => resolve()); });
  release();
  assert.equal((await late).ok, true);
  assert.equal(kept.length, 1, 'an answer that comes after a sign-out is not kept for whoever comes next');
  held = undefined;
  fails = true;
  assert.deepEqual(await answered(ask), { ok: false, error: { code: 'quota_exhausted', message: 'none left' } });
  assert.equal(kept.length, 1, 'nothing is kept of a call that failed');
  assert.deepEqual(await answered({ type: 'video_translations', video: 'abc' }), { ok: true, value: { lines: { abc: 'x' }, own: true } });
});

test('a sentence kept or being translated is not paid again, and a sign-out cut short is finished by the next worker', async () => {
  let session = 'active';
  let marked = false;
  let asked = 0;
  let forgot = 0;
  let fails = false;
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  const lines: Record<string, string> = {};
  let signOut = async (): Promise<unknown> => { session = 'none'; return new Promise(() => {}); };
  const meng = { ...fakeMeng().meng, pending: async () => ({ session }), account: { signOut: () => signOut() }, translate: async () => {
    asked++;
    await held;
    return { translation: 'Chó chạy về nhà.', payer: 'held_key' };
  } } as unknown as Meng;
  const worker = () => createHub(meng, {
    ...NO_OCR, tabIds: async () => [], toTab: () => {}, toPages: () => {}, openPanel: () => {}, openOptions: () => {}, savePin: async () => {}, countMTip: async () => {}, countOcrTip: async () => {}, saveVideo: async () => {}, update: () => {},
    logError: async () => {}, openReport: async () => {}, openQuick: () => {}, relay: async () => undefined,
    translations: async () => ({ lines: { ...lines }, own: false }), keepTranslation: async (_video, text, translation) => { lines[text] = translation; },
    forgetTranslations: async () => {
      if (fails) throw new Error('the storage is busy');
      forgot++;
      for (const text of Object.keys(lines)) delete lines[text];
    },
    signingOut: async () => marked, setSigningOut: async (on) => { marked = on; },
  }, async () => FIRST);
  const url = 'https://www.youtube.com/watch?v=abc';
  const ours = { id: 'meng', root: 'chrome-extension://meng/' };
  const answered = (hub: ReturnType<typeof worker>, message: unknown, from = url) => new Promise<Reply<unknown>>((resolve) => {
    hub.message(message, senderOf({ id: 'meng', ...(from === url ? { tab: { id: 3, url } } : {}), url: from }, ours), resolve);
  });
  const leave = { type: 'call', method: 'account.signOut', args: [] };
  const options = 'chrome-extension://meng/options.html';
  const ask = { type: 'video_translate', video: 'abc', text: 'constructor', before: '', after: '', title: '' };
  const first = worker();
  const both = [answered(first, ask), answered(first, ask)];
  release();
  assert.deepEqual(await Promise.all(both), Array.from({ length: 2 }, () => ({ ok: true, value: { translation: 'Chó chạy về nhà.', payer: 'held_key' } })));
  assert.deepEqual(await answered(first, ask), { ok: true, value: { translation: 'Chó chạy về nhà.', payer: null } });
  assert.equal(asked, 1, 'two presses at once and a third later are one call');

  void answered(first, leave, options);
  await settle();
  assert.deepEqual([session, marked, Object.keys(lines)], ['none', true, ['constructor']], 'the worker stops here, the session gone and the sentence still kept');
  fails = true;
  const second = worker();
  await settle();
  assert.equal(marked, true, 'what could not be erased is still marked');
  fails = false;
  assert.deepEqual(await answered(second, { type: 'video_translations', video: 'abc' }), { ok: true, value: { lines: {}, own: false } }, 'nobody reads what the last reader left');
  assert.deepEqual([marked, forgot], [false, 1]);

  session = 'active';
  lines.a = 'b';
  marked = true;
  const third = worker();
  assert.deepEqual(await answered(third, { type: 'video_translations', video: 'abc' }), { ok: true, value: { lines: { a: 'b' }, own: false } }, 'a sign-out that did not end the session erases nothing');
  signOut = async () => ({ status: 'leftovers', drafts: 1, changes: 0 });
  await answered(third, leave, options);
  assert.deepEqual([marked, forgot], [false, 1]);
  signOut = async () => { session = 'none'; throw new Error('cut'); };
  assert.equal((await answered(third, leave, options)).ok, false);
  assert.deepEqual([marked, forgot, lines], [false, 2, {}], 'a sign-out that fails after the session ended erases too');
});

test('Test 31: a surface logs its errors through the background, and opens the report page next to its own tab', async () => {
  const x = await extension();
  const fromTab = { tabId: 1, page: false };
  const answered = (message: unknown, sender: Sender) => new Promise<Reply<unknown>>((resolve) => { x.hub.message(message, sender, resolve); });
  assert.deepEqual(await answered({ type: 'log_error', code: 'provider_unavailable', surface: 'popup' }, fromTab), { ok: true, value: null });
  await answered({ type: 'log_error', code: 'x'.repeat(200), surface: 'somewhere' }, fromTab);
  await settle();
  assert.deepEqual(x.logged.map(({ code, surface }) => [code.length, surface]), [[20, 'popup'], [64, 'popup']], 'codes are capped and an unknown surface reads as the popup');
  const opening: ReportOpening = { from: 'popup', kind: 'bug', error: null, spot: null, url: 'https://example.com/story', lookup: null };
  assert.deepEqual(await answered({ type: 'open_report', opening }, fromTab), { ok: true, value: null });
  assert.deepEqual(x.reports, [{ opening, tabId: 1 }]);
});

test('Test 31: the panel gets the last lookup of its tab from whichever frame made it, and the viewer answers only for its own tab', async () => {
  const x = await extension();
  const ask = async (request: PanelRequest): Promise<unknown> =>
    (await Promise.all([x.net.tab(request.tabId, request), x.net.runtime('panel', request)])).find((reply) => reply !== undefined);
  assert.equal(await ask({ type: 'last_lookup', tabId: 1 }), undefined, 'no frame has looked anything up yet');
  const snapshot: LookupSnapshot = { at: 1, selected: 'length', snapped: 'lengthFile', sentence: 'Message lengthFile size', anchor: null, html: '<li><p>⟦length⟧</p></li>', url: AD.url };
  x.ad.last = snapshot;
  assert.deepEqual(await ask({ type: 'last_lookup', tabId: 1 }) , snapshot, 'an iframe answers too: the lookup may have been made there');
  x.pdf.last = { ...snapshot, url: 'pdf:f00d' };
  assert.equal(await ask({ type: 'last_lookup', tabId: 3 }), undefined, 'the viewer of tab 2 does not answer for tab 3');
  assert.equal((await ask({ type: 'last_lookup', tabId: 2 }) as LookupSnapshot).url, 'pdf:f00d');
});

test('the popup\'s sign-in goes to Options when the account would erase some of the guest\'s lookups, and signs in at once otherwise', async () => {
  const run = async (session: 'none' | 'active', drafts: number, kept: number | undefined) => {
    const opened: Array<string | null> = [];
    let signIns = 0;
    const meng = {
      ...fakeMeng().meng,
      pending: async () => ({ session, drafts: { open: 0, ready: drafts, rejected: 0 } }),
      config: async () => (kept === undefined ? {} : { lookupsKept: kept }),
      account: { signIn: async () => { signIns++; return { status: 'signed_in' }; } },
    } as unknown as Meng;
    const hub = createHub(meng, {
      ...NO_OCR, tabIds: async () => [], toTab: () => {}, toPages: () => {}, openPanel: () => {}, openOptions: (section) => { opened.push(section); }, savePin: async () => {}, countMTip: async () => {}, countOcrTip: async () => {}, saveVideo: async () => {},
      update: () => {}, logError: async () => {}, openReport: async () => {}, relay: async () => undefined, openQuick: () => {},
    }, async () => FIRST);
    const content = senderOf({ id: 'meng', tab: { id: 3 }, url: 'https://story.example/a.html' }, { id: 'meng', root: 'chrome-extension://meng/' });
    const reply = await new Promise<Reply<unknown>>((resolve) => { hub.message({ type: 'sign_in' }, content, resolve); });
    return { value: valueOf<{ status: string }>(reply).status, opened, signIns };
  };
  assert.deepEqual(await run('none', 201, 200), { value: 'in_options', opened: ['account'], signIns: 0 });
  assert.deepEqual(await run('none', 200, 200), { value: 'signed_in', opened: [], signIns: 1 });
  assert.deepEqual(await run('none', 500, 0), { value: 'signed_in', opened: [], signIns: 1 }, '0 keeps every lookup');
  assert.deepEqual(await run('none', 500, undefined), { value: 'signed_in', opened: [], signIns: 1 }, 'a server older than the cap');
  assert.deepEqual(await run('active', 500, 200), { value: 'signed_in', opened: [], signIns: 1 }, 'drafts of a signed-in account are not a guest\'s');
});

test('the frames of a tab share one read of its page marks, until the data changes or the read is old', async () => {
  let reads = 0;
  let fail = false;
  let clock = 1_000;
  const page: PageRef = { kind: 'web', url: 'https://example.test/a', title: 'A' };
  const shared = sharedMarks(async (asked) => {
    reads++;
    await new Promise((resolve) => setTimeout(resolve, 5));
    if (fail) throw new Error('store closed');
    return { pageKey: pageKeyOf(asked), marks: [], ignoredBy: [] } satisfies PageMarks;
  }, () => clock);
  const first = await Promise.all(Array.from({ length: 24 }, () => shared.read(page)));
  assert.equal(reads, 1);
  assert.ok(first.every((marks) => marks === first[0]));
  clock += MARKS_FRESH_MS - 1;
  await shared.read({ ...page, title: 'A, renamed' });
  assert.equal(reads, 1);
  await shared.read({ ...page, url: 'https://example.test/b' });
  assert.equal(reads, 2);
  shared.changed();
  await shared.read(page);
  assert.equal(reads, 3);
  clock += MARKS_FRESH_MS;
  await shared.read(page);
  assert.equal(reads, 4);
  shared.changed();
  fail = true;
  await assert.rejects(shared.read(page));
  fail = false;
  await shared.read(page);
  assert.equal(reads, 6);
  await assert.rejects(shared.read({ kind: 'nope' } as unknown as PageRef));
});

test('the forms of a lemma are read once for every frame that asks, until the data changes; a failed read is tried again', async () => {
  const reads: LemmaKey[][] = [];
  let fail = false;
  const forms = keptForms(async (lemmas) => {
    reads.push([...lemmas]);
    await new Promise((resolve) => setTimeout(resolve, 5));
    if (fail) throw new Error('store closed');
    return lemmas.map((lemma) => ({ lemma, forms: [lemma as string as WordKey] }));
  });
  const run = 'run' as LemmaKey;
  const walk = 'walk' as LemmaKey;
  const first = await Promise.all(Array.from({ length: 24 }, () => forms.read([run, run])));
  assert.deepEqual([reads, first[0]], [[[run]], [{ lemma: run, forms: ['run'] }]]);
  assert.deepEqual(await forms.read([walk, run]), [{ lemma: walk, forms: ['walk'] }, { lemma: run, forms: ['run'] }]);
  assert.deepEqual(reads, [[run], [walk]], 'only the lemma not read yet');
  forms.changed();
  fail = true;
  await assert.rejects(forms.read([run]));
  fail = false;
  await forms.read([run]);
  assert.deepEqual(reads, [[run], [walk], [run], [run]]);
});

test('a "Bỏ" on a word counts its lookups on the page, then erases them all in the background, and a second press joins the first', async () => {
  const LOOKUPS = 23;
  const ids = Array.from({ length: LOOKUPS }, (_, i) => `01900000-0000-7000-8000-${String(i).padStart(12, '0')}`);
  const others = ['01900000-0000-7000-8000-a00000000001'];
  const discarded: string[] = [];
  let syncs = 0;
  const meng = {
    ...fakeMeng().meng,
    history: async ({ cursor, limit, search }: { cursor: string | null; limit: number; search: string }) => {
      assert.equal(search, 'Timeout');
      const all = [...ids.map((id) => ({ id, text: 'timeout' })), ...others.map((id) => ({ id, text: 'timeouts' }))];
      const from = cursor === null ? 0 : Number(cursor);
      return { items: all.slice(from, from + Math.min(limit, 10)), next: from + 10 < all.length ? String(from + 10) : null };
    },
    discard: async (id: string) => { await new Promise((resolve) => setTimeout(resolve, 1)); discarded.push(id); },
    sync: async () => { syncs++; return { pulled: 0, pushed: 0, reachable: true }; },
  } as unknown as Meng;
  const progress: unknown[] = [];
  const hub = createHub(meng, { ...NO_OCR, tabIds: async () => [], toTab: () => {}, toPages: (notice) => { progress.push(notice); }, openPanel: () => {}, openOptions: () => {}, savePin: async () => {}, countMTip: async () => {}, countOcrTip: async () => {}, saveVideo: async () => {}, update: () => {}, logError: async () => {}, openReport: async () => {}, openQuick: () => {}, relay: async () => undefined },
    async () => ({ snapToWord: true, hoverLookup: false, dot: {}, locale: 'vi', pinned: 'explanation', mTipsLeft: 5, pdfHintsLeft: 3, ocrTipsLeft: 3, video: { meng: true, vietnamese: 'paused', view: 'sentence', size: 1, hoverPause: true, background: 'dark', replay: true } }));
  const send = (message: unknown, sender: Sender) => new Promise<Reply<unknown> | undefined>((resolve) => {
    if (!hub.message(message, sender, resolve)) setTimeout(() => resolve(undefined), 0);
  });
  const panel: Sender = { tabId: null, page: true };
  const request = { type: 'word_lookups', page: STORY, mode: 'word', text: 'Timeout', erase: false };
  assert.deepEqual(await send(request, panel), { ok: true, value: { count: LOOKUPS } }, 'only the same word, case aside');
  assert.equal(discarded.length, 0, 'counting erases nothing');
  assert.equal((await send(request, { tabId: 3, page: false }))?.ok, false, 'a content script cannot erase a word');

  const [first, second] = await Promise.all([send({ ...request, erase: true }, panel), send({ ...request, erase: true }, panel)]);
  assert.deepEqual([first, second], [{ ok: true, value: { count: LOOKUPS } }, { ok: true, value: { count: LOOKUPS } }]);
  assert.deepEqual(discarded, ids, 'each lookup once, the other word untouched');
  assert.equal(syncs, 1);
  const key = wordEraseKey(pageKeyOf(STORY), 'word', 'timeout');
  assert.deepEqual(progress.map((one) => (one as { done: number }).done), [0, 10, 20, 23]);
  assert.ok(progress.every((one) => (one as { key: string; total: number }).key === key && (one as { total: number }).total === LOOKUPS));
});

test('the card\'s "Bỏ" erases every lookup of its word on the page through the side panel\'s erase, then syncs; a lookup no mark holds goes alone', async () => {
  const ids = ['01900000-0000-7000-8000-000000000001', '01900000-0000-7000-8000-000000000002', '01900000-0000-7000-8000-000000000003'];
  const other = '01900000-0000-7000-8000-a00000000001';
  const lone = '01900000-0000-7000-8000-b00000000001';
  const mark = (lookupId: string, text: string) => ({ lookupId, mode: 'word', text });
  const discarded: string[] = [];
  const searched: string[] = [];
  let syncs = 0;
  const meng = {
    ...fakeMeng().meng,
    // The newest lookup is still a draft the search has not indexed yet: the card names it, so it goes too.
    pageMarks: async (page: PageRef) => ({ pageKey: pageKeyOf(page), ignoredBy: [], marks: [mark(ids[0]!, 'Timeout'), mark(ids[1]!, 'timeout'), mark(ids[2]!, 'timeout '), mark(other, 'timeouts')] }),
    history: async ({ search, page }: { search: string; page: string }) => {
      searched.push(`${page} ${search}`);
      return { items: [{ id: ids[0], text: 'Timeout' }, { id: ids[1], text: 'timeout' }, { id: other, text: 'timeouts' }], next: null };
    },
    discard: async (id: string) => { discarded.push(id); },
    sync: async () => { syncs++; return { pulled: 0, pushed: 0, reachable: true }; },
  } as unknown as Meng;
  const progress: unknown[] = [];
  const hub = createHub(meng, { ...NO_OCR, tabIds: async () => [], toTab: () => {}, toPages: (notice) => { progress.push(notice); }, openPanel: () => {}, openOptions: () => {}, savePin: async () => {}, countMTip: async () => {}, countOcrTip: async () => {}, saveVideo: async () => {}, update: () => {}, logError: async () => {}, openReport: async () => {}, openQuick: () => {}, relay: async () => undefined },
    async () => FIRST);
  const send = (message: unknown) => new Promise<Reply<unknown> | undefined>((resolve) => {
    if (!hub.message(message, { tabId: 3, page: false }, resolve)) setTimeout(() => resolve(undefined), 0);
  });

  assert.deepEqual(await send({ type: 'erase_word', id: ids[2], page: STORY }), { ok: true, value: { count: 3 } });
  assert.deepEqual(searched, [`${pageKeyOf(STORY)} timeout `], 'the word as the lookup holds it, on the card\'s page');
  assert.deepEqual(discarded, [ids[0], ids[1], ids[2]], 'each lookup of the word once, the other word untouched');
  assert.equal(syncs, 1, 'the erase leaves the device at once');
  assert.ok(progress.some((one) => (one as { key: string }).key === wordEraseKey(pageKeyOf(STORY), 'word', 'timeout')), 'an open side panel follows the same erase');

  discarded.length = 0;
  assert.deepEqual(await send({ type: 'erase_word', id: lone, page: STORY }), { ok: true, value: { count: 1 } });
  assert.deepEqual(discarded, [lone]);
  assert.equal(syncs, 2);
  assert.equal((await send({ type: 'discard', id: lone }))?.ok, undefined, 'a content script has no single discard any more');
});

test('a key refused during a lookup is noted by its id, so Options marks that row, and a key that answers is cleared; the events still reach the card', async () => {
  const events = [
    { type: 'fallback', from: 'google', to: 'google', code: 'key_rejected', key: 'google' },
    { type: 'fallback', from: 'google', to: 'anthropic', code: 'provider_unavailable', key: 'google-2' },
    { type: 'settled', item: {}, recalled: null, error: null, key: 'anthropic' },
  ];
  const asked: unknown[] = [];
  const meng = { ...fakeMeng().meng, lookup: async function* (_capture: unknown, options: unknown) { asked.push(options); yield* events; } } as unknown as Meng;
  const refused: string[] = [];
  const answered: string[] = [];
  const hub = createHub(meng, { ...NO_OCR, tabIds: async () => [], toTab: () => {}, toPages: () => {}, openPanel: () => {}, openOptions: () => {}, savePin: async () => {}, countMTip: async () => {}, countOcrTip: async () => {}, keyRefused: async (id) => { refused.push(id); }, keyAnswered: async (id) => { answered.push(id); }, saveVideo: async () => {}, update: () => {}, logError: async () => {}, openReport: async () => {}, openQuick: () => {}, relay: async () => undefined },
    async () => ({ snapToWord: true, hoverLookup: false, dot: {}, locale: 'vi', pinned: 'explanation', mTipsLeft: 5, pdfHintsLeft: 3, ocrTipsLeft: 3, video: { meng: true, vietnamese: 'paused', view: 'sentence', size: 1, hoverPause: true, background: 'dark', replay: true } }));
  const posted: unknown[] = [];
  let send: (message: unknown) => void = () => {};
  hub.connect({ onMessage: (listener) => { send = listener; }, onDisconnect: () => {}, post: (event) => { posted.push(event); }, close: () => {} });
  send({ capture: {}, force: false });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(refused, ['google'], 'only the refused key, not the busy one');
  assert.deepEqual(answered, ['anthropic']);
  assert.deepEqual(posted, [...events, NO_PAYER], 'then who paid, which here is nothing to say');
  hub.connect({ onMessage: (listener) => { send = listener; }, onDisconnect: () => {}, post: () => {}, close: () => {} });
  send({ capture: {}, force: false, save: false });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(asked, [{ force: false }, { force: false, save: false }], 'a lookup that is only shown stays one on its way to the device client');
});

test('the last word on a lookup\'s port is who paid: after an answer that cost something, or after every device key failed and a better AI than Meng\'s lookups waits; then the port closes', async () => {
  const PAID = { ...NO_PAYER, who: 'Tra bằng AI của nhóm Lớp 11A2' };
  const NEXT: PayerNote = { ...NO_PAYER, next: 'Tra bằng AI của nhóm' };
  const receipt = { payer: 'group_key' };
  const talk = async (events: unknown[], next = NEXT) => {
    const asked: string[] = [];
    const posted: unknown[] = [];
    const meng = { ...fakeMeng().meng, lookup: async function* () { yield* events; } } as unknown as Meng;
    const payer = { paid: async (source: string) => { asked.push(source); return PAID; }, next: async () => { asked.push('next'); return next; }, forget: async () => {} };
    const hub = createHub(meng, { ...NO_OCR, payer, tabIds: async () => [], toTab: () => {}, toPages: () => {}, openPanel: () => {}, openOptions: () => {}, savePin: async () => {}, countMTip: async () => {}, countOcrTip: async () => {}, saveVideo: async () => {}, update: () => {}, logError: async () => {}, openReport: async () => {}, openQuick: () => {}, relay: async () => undefined },
      async () => extensionPrefsOf(undefined));
    let send: (message: unknown) => void = () => {};
    await new Promise<void>((resolve) => {
      hub.connect({ onMessage: (listener) => { send = listener; }, onDisconnect: () => {}, post: (event) => { posted.push(event); }, close: resolve });
      send({ capture: {}, force: false });
    });
    return { asked, said: posted.slice(events.length) };
  };
  const settled = (more: object) => ({ type: 'settled', item: { receipt }, recalled: null, error: null, ...more });
  const failed = { type: 'fallback', from: 'google', to: null, code: 'key_rejected', key: 'google' };
  const error = { code: 'key_rejected', message: '' };
  assert.deepEqual(await talk([settled({})]), { asked: ['group_key'], said: [PAID] });
  assert.deepEqual(await talk([settled({ recalled: 'reuse' })]), { asked: [], said: [NO_PAYER] }, 'an answer from the vault cost nobody anything');
  assert.deepEqual(await talk([settled({ item: { receipt: null } })]), { asked: [], said: [NO_PAYER] }, 'nor did the dictionary alone');
  assert.deepEqual(await talk([failed, settled({ item: {}, error })]), { asked: ['next'], said: [NEXT] });
  assert.deepEqual(await talk([failed, settled({ item: {}, error })], NO_PAYER), { asked: ['next'], said: [] });
  assert.deepEqual(await talk([settled({ item: {}, error: { code: 'offline', message: '' } })]), { asked: [], said: [] });
});
