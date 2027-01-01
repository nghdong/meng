import type { ClientLookupEvent, LemmaForms, Meng, PageMarks } from '@meng/client';
import type { LemmaKey, LookupId, MengError, PageKey, PageRef, ReportId, Timestamp, WordKey } from '@meng/domain';
import { LIMITS, REPORT_LIMITS, newLookupId, pageKeyOf } from '@meng/domain';
import { lostAtSignIn } from '../pages/sign-in-state.ts';
import type { BackgroundNotice, ContentRequest, ErrorLogEntry, ExtensionPrefs, FrameStart, LookupPortRequest, OcrLayers, OcrRead, OptionsSection, PageCall, PayerNote, PopupTab, Relayed, ReportOpening, ReportSurface, Reply, VideoPrefs, VideoTranslation, VideoTranslations, WordLookups, WordLookupsRequest } from '../protocol.ts';
import { OCR_TARGETS, wordEraseKey } from '../protocol.ts';
import { pageAddress } from '../content/address.ts';
import type { OcrPort } from './ocr.ts';
import type { PayerPort } from './payer.ts';
import { NO_PAYER } from './payer.ts';
import type { NewsState } from '../news.ts';
import { lineFor, panelOpened, quiet, seen, used } from '../news.ts';
import type { FeatureId } from '@meng/ui/whats-new';
import { FEATURES } from '@meng/ui/whats-new';

export interface HubChrome {
  /** `chrome.tabs.query({})` returns ids without the `tabs` permission. */
  tabIds(): Promise<number[]>;
  toTab(tabId: number, notice: BackgroundNotice): void;
  toPages(notice: BackgroundNotice): void;
  /** Call it synchronously, before any `await`, because it needs a live user gesture. */
  openPanel(tabId: number): void;
  /** `section`: open that part of the page, in a new tab. */
  openOptions(section: OptionsSection | null): void;
  savePin(tab: PopupTab | null): Promise<void>;
  /** The tooltip beside the bloomed M has shown once more. */
  countMTip(): Promise<void>;
  countOcrTip(): Promise<void>;
  /** A provider refused a saved key during a lookup (its id): the options page marks that row, even when the key passed the check on saving. */
  keyRefused?(id: string): Promise<void>;
  /** A saved key answered a lookup: whatever a provider said about it before no longer holds. */
  keyAnswered?(id: string): Promise<void>;
  /** The reader turned Meng's subtitles on or off, or chose when their Vietnamese shows. The store checks the values, since a page's content script sent them. */
  saveVideo(patch: Partial<VideoPrefs>): Promise<void>;
  /** Installs a newer version of Meng if Chrome has one, else opens its store page. */
  update(): void;
  logError(entry: ErrorLogEntry): Promise<void>;
  /** Opens the report page in a new tab, next to `tabId` when there is one, with what the entry point knows. */
  openReport(opening: ReportOpening, tabId: number | null): Promise<void>;
  /** Hands `message` to one frame of the tab, or to every frame when `frameId` is null, and gives back the first answer. */
  relay(tabId: number, frameId: number | null, message: Relayed): Promise<unknown>;
  /** Opens the quick lookup window, or brings the open one to the front, as its shortcut does. */
  openQuick(): void;
  /** Alt+M on images, and the text read in them (`ocr.ts`). */
  ocr: OcrPort;
  keepOcr(page: PageKey, layer: string, lookupId: LookupId, read: OcrRead): Promise<void>;
  ocrLayers(page: PageKey): Promise<OcrLayers>;
  /** Drops the kept text of images whose lookups are gone, on the pages given or on all (`pruneOcrPages`). */
  pruneOcr(pages: PageKey[] | 'all', alive: (page: PageKey) => Promise<LookupId[]>): Promise<void>;
  /** After sign-out: the text read in images of the pages of that account goes too. */
  forgetOcr(): Promise<void>;
  /** The sentences of videos the AI translated, kept on this device until sign-out. */
  translations(video: string): Promise<VideoTranslations>;
  keepTranslation(video: string, text: string, translation: string): Promise<void>;
  forgetTranslations(): Promise<void>;
  /** Whether a sign-out began and its texts are not erased yet. It is kept on the device, since the worker can stop in between. */
  signingOut(): Promise<boolean>;
  setSigningOut(on: boolean): Promise<void>;
  /** One change to what Meng told the reader is new (`changeNews`). */
  news(change: (state: NewsState, now: number) => NewsState): Promise<NewsState>;
  /** Whether the side panel is open in the window. */
  panelOpen(windowId: number | null): Promise<boolean>;
  /** Asks the side panel to show "Có gì mới", open now or about to open. */
  showNews(): Promise<void>;
  /** What a card says about who pays (`payer.ts`). */
  payer: PayerPort;
}
/** `frameId`, `windowId` and `tab` come from a content script. `tab` is the tab's URL and title, which Chrome shows Meng on the pages its content script matches. */
export interface Sender { tabId: number | null; page: boolean; frameId?: number | null; windowId?: number | null; tab?: { url: string; title: string } | null }
/** Content scripts carry the extension's id, so only a URL under the extension's root marks an extension page. */
export const senderOf = (sender: { id?: string; url?: string; frameId?: number; tab?: { id?: number; windowId?: number; url?: string; title?: string } }, extension: { id: string; root: string }): Sender => ({
  tabId: sender.tab?.id ?? null, page: sender.id === extension.id && sender.url?.startsWith(extension.root) === true, frameId: sender.frameId ?? null, windowId: sender.tab?.windowId ?? null,
  tab: sender.tab?.url === undefined ? null : { url: sender.tab.url, title: sender.tab.title ?? '' },
});
export interface LookupPort {
  onMessage(listener: (message: unknown) => void): void;
  onDisconnect(listener: () => void): void;
  post(event: ClientLookupEvent | PayerNote): void;
  /** Ends the lookup's port, once nothing more is to come. */
  close(): void;
}
export interface Hub {
  /** Returns true when `respond` will be called later. */
  message(message: unknown, sender: Sender, respond: (reply: Reply<unknown>) => void): boolean;
  connect(port: LookupPort): void;
  prefsChanged(prefs: ExtensionPrefs): void;
  /** A thing used outside a message, such as the quick lookup shortcut. */
  used(feature: FeatureId): void;
}

/** How long one read of a page's marks serves the next requests for that page. Every frame of a tab asks for the marks of the tab's page as it starts
 *  (`frame_start`), and a news page starts two dozen frames within a second or two. */
export const MARKS_FRESH_MS = 3000;
/** One read of a page's marks for every request that comes while it runs and for `MARKS_FRESH_MS` after it started. Each read is a few IndexedDB requests per
 *  lookup, and the service worker runs them one after another: two dozen frames on a page with 500 lookups held the top frame's underlines back five seconds.
 *  `changed` drops every read kept, and the hub calls it on each change to the device's data, before it tells the tabs. */
export function sharedMarks(read: (page: PageRef) => Promise<PageMarks>, now: () => number = Date.now): { read(page: PageRef): Promise<PageMarks>; changed(): void } {
  const kept = new Map<PageKey, { at: number; marks: Promise<PageMarks> }>();
  return {
    async read(page) {
      const key = pageKeyOf(page);
      const time = now();
      const held = kept.get(key);
      if (held !== undefined && time - held.at < MARKS_FRESH_MS) return held.marks;
      for (const [other, entry] of kept) if (time - entry.at >= MARKS_FRESH_MS) kept.delete(other);
      const entry = { at: time, marks: read(page) };
      kept.set(key, entry);
      entry.marks.catch(() => { if (kept.get(key) === entry) kept.delete(key); });
      return await entry.marks;
    },
    changed: () => kept.clear(),
  };
}

/** The surface forms of lemmas, kept from one read to the next until the device's data changes: every frame of a tab asks for the forms of the quotes it did
 *  not find, and most frames of a page find none of the page's quotes. A lemma read once is not read again; one being read is waited for. */
/** The most lemmas one `mark_forms` reads: a page holds at most that many marks (`BATCH.page`). */
const FORMS_ASKED = 500;
export function keptForms(read: (lemmas: LemmaKey[]) => Promise<LemmaForms[]>): { read(lemmas: readonly LemmaKey[]): Promise<LemmaForms[]>; changed(): void } {
  let kept = new Map<LemmaKey, Promise<WordKey[]>>();
  return {
    async read(lemmas) {
      const asked = [...new Set(lemmas)].slice(0, FORMS_ASKED);
      const missing = asked.filter((lemma) => !kept.has(lemma));
      if (missing.length > 0) {
        const held = kept;
        const reading = read(missing);
        reading.catch(() => { for (const lemma of missing) held.delete(lemma); });
        for (const lemma of missing) held.set(lemma, reading.then((found) => found.find((one) => one.lemma === lemma)?.forms ?? []));
      }
      return Promise.all(asked.map(async (lemma) => ({ lemma, forms: await kept.get(lemma)! })));
    },
    changed: () => { kept = new Map(); },
  };
}

export function createHub(meng: Meng, chrome: HubChrome, prefs: () => Promise<ExtensionPrefs>): Hub {
  const marks = sharedMarks((page) => meng.pageMarks(page, { details: false }));
  const forms = keptForms((lemmas) => meng.formsOf(lemmas));
  let signOuts = 0;
  const signedOut = async (): Promise<void> => {
    signOuts++;
    translating.clear();
    await Promise.all([chrome.forgetOcr(), chrome.forgetTranslations(), chrome.payer.forget()]);
    await chrome.setSigningOut(false);
  };
  /** Finishes a sign-out that the last worker was stopped in: the session had ended, and what `signedOut` erases was still there. */
  let finishing: Promise<void> | null = null;
  const finished = (): Promise<void> => (finishing ??= (async () => {
    if (!await chrome.signingOut()) return;
    if ((await meng.pending()).session === 'none') await signedOut();
    else await chrome.setSigningOut(false);
  })().catch((error: unknown) => {
    finishing = null;
    throw error;
  }));
  void finished().catch(() => {});
  /** The sentences the AI is translating: a second press, in another tab or after a reload, waits for the same answer. */
  const translating = new Map<string, Promise<VideoTranslation>>();
  const translated = async ({ video, text, before, after, title }: Extract<ContentRequest, { type: 'video_translate' }>): Promise<VideoTranslation> => {
    await finished();
    const since = signOuts;
    const { lines } = await chrome.translations(video);
    if (Object.hasOwn(lines, text)) return { translation: lines[text]!, payer: null };
    const given = await meng.translate({
      id: newLookupId(Date.now() as Timestamp), text, title: [...title].slice(0, LIMITS.title).join(''),
      before: [...before].slice(-LIMITS.neighbor).join(''), after: [...after].slice(0, LIMITS.neighbor).join(''),
    });
    // One asked for before a sign-out would stay on the device for whoever comes next.
    if (since === signOuts) await chrome.keepTranslation(video, text, given.translation).catch(() => {});
    return given;
  };
  const broadcast = (notice: BackgroundNotice): void => {
    chrome.toPages(notice);
    void chrome.tabIds().then((ids) => { for (const id of ids) chrome.toTab(id, notice); }, () => {});
  };
  /** Text in images is kept for web pages only, whose key is their address. */
  const alive = async (page: PageKey): Promise<LookupId[]> => (await meng.pageMarks({ kind: 'web', url: page, title: '' }, { details: false })).marks.map((mark) => mark.lookupId);
  // A lookup that goes, here or on another device, takes the text of its image with it; so does a sign-out cut short and finished at the next start.
  meng.onChange(({ pages }) => {
    marks.changed();
    forms.changed();
    broadcast({ type: 'marks_changed', pages });
    void chrome.pruneOcr(pages, alive);
  });
  void chrome.pruneOcr('all', alive);

  /** One sign-in window at a time: a second click, from any surface, waits for the sign-in already open. */
  let signing: ReturnType<Meng['account']['signIn']> | null = null;
  const signIn = (): ReturnType<Meng['account']['signIn']> => (signing ??= meng.account.signIn().finally(() => { signing = null; }));
  /** The popup has no room to ask, so a guest whose account would erase some of the device's lookups is sent to Options, which asks. */
  const signInFromPage = async (): Promise<Awaited<ReturnType<Meng['account']['signIn']>> | { status: 'in_options' }> => {
    const [pending, config] = await Promise.all([meng.pending(), meng.config().catch(() => null)]);
    if (lostAtSignIn(pending.session, pending.drafts.open + pending.drafts.ready, config?.lookupsKept) > 0) {
      chrome.openOptions('account');
      return { status: 'in_options' };
    }
    return signIn();
  };
  const answer = (run: () => Promise<unknown>, respond: (reply: Reply<unknown>) => void): true => {
    run().then((value) => respond({ ok: true, value: value ?? null }), (error: unknown) => respond({ ok: false, error: mengErrorOf(error) }));
    return true;
  };
  /** A frame below the top shows the page of its tab, so its lookups join the page the side panel lists. It reads no marks when its tab's page has none,
   *  and starts no sync: the top frame does. */
  /** A frame below the top gets its marks with their forms: it holds few of the page's quotes as they were saved, if any, so it would ask for the forms of
   *  nearly every lemma, and twice the work of placing them. The forms are read once for all the frames of the page (`keptForms`). */
  const withForms = async (read: PageMarks): Promise<PageMarks> => {
    if (read.ignoredBy.length > 0) return read;
    const lemmas = read.marks.flatMap((mark) => (mark.mode === 'word' && mark.lemma !== null && mark.forms.length === 0 ? [mark.lemma] : []));
    if (lemmas.length === 0) return read;
    const found = new Map((await forms.read(lemmas)).map((one) => [one.lemma, one.forms]));
    return { ...read, marks: read.marks.map((mark) => {
      const known = mark.lemma === null || mark.forms.length > 0 ? undefined : found.get(mark.lemma);
      return known === undefined ? mark : { ...mark, forms: known };
    }) };
  };
  const frameStart = async (sender: Sender): Promise<FrameStart> => {
    const page = sender.tab === null || sender.tab === undefined || !/^(https?|file):/.test(sender.tab.url) ? null : { kind: 'web' as const, url: pageAddress(sender.tab.url), title: sender.tab.title };
    const [held, loaded] = await Promise.all([page === null ? null : marks.read(page).then(withForms).catch(() => null), prefs()]);
    return { frameId: sender.frameId ?? 0, page, marks: held, prefs: loaded };
  };
  /** The lookups of a word on a page, hidden ones too, found through `history` (the search narrows, the fold decides). */
  const lookupsOfWord = async ({ page, mode, text }: Pick<WordLookupsRequest, 'page' | 'mode' | 'text'>): Promise<LookupId[]> => {
    const ids: LookupId[] = [];
    let cursor: string | null = null;
    do {
      const found: Awaited<ReturnType<Meng['history']>> = await meng.history({ cursor, limit: HISTORY_PAGE, mode, hidden: 'include', search: text, page: pageKeyOf(page) });
      for (const item of found.items) if (foldWord(item.text) === foldWord(text)) ids.push(item.id);
      cursor = found.next;
    } while (cursor !== null);
    return ids;
  };
  const erasing = new Map<string, Promise<WordLookups>>();
  /** The one erase of a word on a page, for the side panel's "Bỏ" and the card's. `also`: the lookup the card showed, erased even if the search misses it. */
  const eraseWord = (request: Omit<WordLookupsRequest, 'type' | 'erase'>, also: LookupId | null = null): Promise<WordLookups> => {
    const key = wordEraseKey(pageKeyOf(request.page), request.mode, request.text);
    const running = erasing.get(key);
    if (running !== undefined) return running;
    const run = (async () => {
      const ids = await lookupsOfWord(request);
      if (also !== null && !ids.includes(also)) ids.push(also);
      chrome.toPages({ type: 'erase_progress', key, done: 0, total: ids.length });
      for (const [at, id] of ids.entries()) {
        await meng.discard(id);
        if ((at + 1) % ERASE_PROGRESS_EVERY === 0 || at + 1 === ids.length) chrome.toPages({ type: 'erase_progress', key, done: at + 1, total: ids.length });
      }
      // A saved lookup leaves the page once the server has the erase and the replica the tombstone: send it now rather than at the next sync.
      await meng.sync().catch(() => {});
      return { count: ids.length };
    })().finally(() => erasing.delete(key));
    erasing.set(key, run);
    return run;
  };
  const wordLookups = (request: WordLookupsRequest): Promise<WordLookups> =>
    request.erase ? eraseWord(request) : lookupsOfWord(request).then((ids) => ({ count: ids.length }));
  /** The card's "Bỏ" names its lookup: the word comes from the page's marks, which hold drafts too. A lookup no mark holds (its page changed meanwhile) goes alone. */
  const eraseWordOf = async ({ id, page }: { id: LookupId; page: PageRef }): Promise<WordLookups> => {
    const mark = (await meng.pageMarks(page)).marks.find((one) => one.lookupId === id);
    if (mark !== undefined) return eraseWord({ page, mode: mark.mode, text: mark.text }, id);
    await meng.discard(id);
    await meng.sync().catch(() => {});
    return { count: 1 };
  };
  let logging: Promise<void> = Promise.resolve();
  /** The first use of a thing on this device: its "Đã thử", and no more hints or tips about it. */
  const markUsed = (feature: FeatureId): void => { void chrome.news((state, now) => used(state, feature, now)).catch(() => {}); };
  const content = (request: ContentRequest, sender: Sender, respond: (reply: Reply<unknown>) => void): boolean => {
    switch (request.type) {
      case 'page_marks':
        void meng.sync({ maxAge: 30_000 }).catch(() => {});
        return answer(() => (request.forms === true ? marks.read(request.page).then(withForms) : marks.read(request.page)), respond);
      case 'mark_forms': return answer(() => forms.read(Array.isArray(request.lemmas) ? request.lemmas.filter((one) => typeof one === 'string') : []), respond);
      case 'mark_dictionary': return answer(() => meng.markDictionary(request.lookupId), respond);
      case 'prefs': return answer(prefs, respond);
      case 'open_panel':
        if (sender.tabId !== null) chrome.openPanel(sender.tabId);
        respond({ ok: true, value: null });
        return false;
      case 'sign_in': return answer(signInFromPage, respond);
      case 'open_options':
        chrome.openOptions(request.section);
        respond({ ok: true, value: null });
        return false;
      case 'erase_word': return answer(() => eraseWordOf(request), respond);
      case 'pin': return answer(() => chrome.savePin(request.tab), respond);
      case 'm_tip_shown': return answer(() => chrome.countMTip(), respond);
      case 'ocr_tip_shown': return answer(() => chrome.countOcrTip(), respond);
      case 'video_prefs': return answer(() => chrome.saveVideo(typeof request.patch === 'object' && request.patch !== null ? request.patch : {}), respond);
      case 'update':
        chrome.update();
        respond({ ok: true, value: null });
        return false;
      case 'log_error':
        logging = logging.then(() => chrome.logError({ code: String(request.code).slice(0, 64), at: Date.now(), surface: SURFACES.has(request.surface) ? request.surface : 'popup' })).catch(() => {});
        respond({ ok: true, value: null });
        return false;
      case 'open_report': return answer(() => chrome.openReport(request.opening, sender.tabId), respond);
      case 'video_report': {
        if (!fromYoutube(sender)) return refused(respond, 'only Meng\'s subtitles on YouTube send this report');
        const details = (Array.isArray(request.details) ? request.details : []).slice(0, REPORT_LIMITS.details)
          .map((one: { key?: unknown; value?: unknown }) => ({ key: String(one.key).slice(0, REPORT_LIMITS.detailKey), value: String(one.value).slice(0, REPORT_LIMITS.detailValue) }));
        return answer(() => meng.report({ kind: 'bug', message: String(request.message).slice(0, REPORT_LIMITS.message), replyTo: null, details, images: [] }), respond);
      }
      case 'video_report_withdraw': return answer(() => meng.withdrawReport(String(request.id) as ReportId), respond);
      case 'video_translate': {
        if (!fromYoutube(sender)) return refused(respond, 'only Meng\'s subtitles on YouTube ask for this');
        const key = JSON.stringify([request.video, request.text]);
        const running = translating.get(key) ?? translated(request).finally(() => { if (translating.get(key) === running) translating.delete(key); });
        translating.set(key, running);
        return answer(() => running, respond);
      }
      case 'video_translations': return answer(async () => {
        await finished();
        return chrome.translations(request.video);
      }, respond);
      case 'frame_start': return answer(() => frameStart(sender), respond);
      case 'relay': {
        const { tabId, frameId } = sender;
        if (tabId === null || frameId === null || frameId === undefined) {
          respond({ ok: false, error: { code: 'invalid_request', message: 'only a frame of a tab relays' } });
          return false;
        }
        const to = request.to === 'top' ? 0 : request.to === 'all' ? null : request.to;
        return answer(() => chrome.relay(tabId, to, { type: 'relay', from: frameId, message: request.message }), respond);
      }
      case 'open_quick':
        chrome.openQuick();
        markUsed('quick');
        respond({ ok: true, value: null });
        return false;
      case 'alt_intent':
        chrome.ocr.intend(sender, request.panel === true);
        respond({ ok: true, value: null });
        return false;
      case 'ocr_capture': return answer(() => chrome.ocr.capture(sender, request.by === 'click'), respond);
      case 'ocr_read':
        markUsed('image');
        return answer(() => chrome.ocr.read(sender, Number(request.width), Array.isArray(request.targets) ? request.targets.slice(0, OCR_TARGETS) : []), respond);
      case 'news_line':
        return answer(async () => {
          const open = await chrome.panelOpen(sender.windowId ?? null);
          let line: ReturnType<typeof lineFor>['line'] = null;
          await chrome.news((state, now) => {
            const next = lineFor(state, now, open);
            line = next.line;
            return next.state;
          });
          return line;
        }, respond);
      case 'news_quiet': return answer(() => chrome.news(quiet).then(() => null), respond);
      case 'open_news':
        if (sender.tabId !== null) chrome.openPanel(sender.tabId);
        return answer(async () => {
          await chrome.showNews();
          await chrome.news(seen);
          return null;
        }, respond);
      case 'news_seen': return answer(() => chrome.news(seen).then(() => null), respond);
      case 'news_panel': return answer(() => chrome.news(panelOpened).then(() => null), respond);
      case 'news_used':
        if (Object.hasOwn(FEATURES, request.feature)) markUsed(request.feature);
        respond({ ok: true, value: null });
        return false;
      case 'ocr_keep': return answer(() => chrome.keepOcr(request.page, String(request.layer), request.lookupId, request.read), respond);
      case 'ocr_layers':
        return answer(async () => {
          await chrome.pruneOcr([request.page], alive);
          return chrome.ocrLayers(request.page);
        }, respond);
    }
  };
  /** Who paid for a lookup that ended well, or who would go on with one whose keys on this device all failed. Nobody pays for an answer from the vault or from
   *  the dictionary alone. */
  const payerNote = async ({ error, recalled, item }: Extract<ClientLookupEvent, { type: 'settled' }>, keysFailed: boolean): Promise<PayerNote> => {
    if (error !== null) return keysFailed ? chrome.payer.next() : NO_PAYER;
    return recalled !== null || item.receipt === null ? NO_PAYER : chrome.payer.paid(item.receipt.payer);
  };
  const call = ({ method, args }: PageCall, respond: (reply: Reply<unknown>) => void): boolean => {
    if (method === 'account.signIn') return answer(signIn, respond);
    if (method === 'account.signOut') {
      return answer(async () => {
        await finished();
        await chrome.setSigningOut(true);
        const result = await meng.account.signOut(...(args as Parameters<Meng['account']['signOut']>)).catch(async (error: unknown) => {
          finishing = null;
          await finished();
          throw error;
        });
        if (result.status === 'signed_out') await signedOut();
        else await chrome.setSigningOut(false);
        return result;
      }, respond);
    }
    const [group, inner] = method.split('.');
    const [owner, name] = inner === undefined ? [meng, method] : [meng[group as 'account' | 'heldKey' | 'group'], inner];
    const target = (owner as unknown as Record<string, (...given: unknown[]) => Promise<unknown>>)[name];
    if (typeof target !== 'function') {
      respond({ ok: false, error: { code: 'invalid_request', message: `no method ${method}` } });
      return false;
    }
    return answer(() => target.apply(owner, args as unknown[]), respond);
  };

  return {
    message(message, sender, respond) {
      const typed = message as { type?: unknown };
      if (typed.type === 'call') {
        if (sender.page) return call(message as PageCall, respond);
        respond({ ok: false, error: { code: 'forbidden', message: 'a content script cannot call Meng' } });
        return false;
      }
      if (typed.type === 'word_lookups') {
        if (sender.page) return answer(() => wordLookups(message as WordLookupsRequest), respond);
        respond({ ok: false, error: { code: 'forbidden', message: 'only a page of the extension erases a word' } });
        return false;
      }
      if (CONTENT_REQUESTS.has(typed.type)) return content(message as ContentRequest, sender, respond);
      return false;
    },
    connect(port) {
      let open = true;
      port.onDisconnect(() => {
        open = false;
      });
      let started = false;
      port.onMessage((message) => {
        if (started) return;
        started = true;
        const { capture, force, quota, save } = message as LookupPortRequest;
        void (async () => {
          let keysFailed = false;
          let ended: Extract<ClientLookupEvent, { type: 'settled' }> | null = null;
          for await (const event of meng.lookup(capture, { force, ...(quota === true ? { payer: 'quota' as const } : {}), ...(save === false ? { save } : {}) })) {
            if (event.type === 'fallback' && event.code === 'key_rejected') void chrome.keyRefused?.(event.key).catch(() => {});
            if (event.type === 'fallback') keysFailed = event.to === null;
            if (event.type === 'settled') ended = event;
            if (event.type === 'settled' && event.key !== undefined) void chrome.keyAnswered?.(event.key).catch(() => {});
            if (open) port.post(event);
          }
          // A lookup whose tab is gone tells nobody that the payer changed, so the next one still can.
          if (!open || ended === null) return;
          const note = await payerNote(ended, keysFailed).catch(() => NO_PAYER);
          if (open && (ended.error === null || note.next !== null)) port.post(note);
          if (open) port.close();
        })().catch(() => {});
      });
    },
    prefsChanged: (next) => broadcast({ type: 'prefs_changed', prefs: next }),
    used: markUsed,
  };
}

/** The side panel hears how an erase goes after this many lookups, and at the end. */
const ERASE_PROGRESS_EVERY = 10;
const HISTORY_PAGE = 100;
const foldWord = (text: string): string => text.trim().toLowerCase();
/** The pages where Meng's subtitles run, the only senders of `video_report` and `video_translate`. */
const fromYoutube = (sender: Sender): boolean => (sender.tab?.url ?? '').startsWith('https://www.youtube.com/');
const refused = (respond: (reply: Reply<unknown>) => void, message: string): false => {
  respond({ ok: false, error: { code: 'forbidden', message } });
  return false;
};
const SURFACES = new Set<unknown>(['popup', 'panel', 'pdf', 'options', 'quick'] satisfies ReportSurface[]);
const CONTENT_REQUESTS = new Set<unknown>(['page_marks', 'mark_forms', 'mark_dictionary', 'prefs', 'open_panel', 'sign_in', 'open_options', 'erase_word', 'pin', 'm_tip_shown', 'video_prefs', 'video_report', 'video_report_withdraw', 'video_translate', 'video_translations', 'update', 'log_error', 'open_report', 'open_quick', 'alt_intent', 'ocr_tip_shown', 'ocr_capture', 'ocr_read', 'ocr_keep', 'ocr_layers', 'frame_start', 'relay', 'news_line', 'news_quiet', 'open_news', 'news_seen', 'news_panel', 'news_used'] satisfies Array<ContentRequest['type']>);
export function mengErrorOf(error: unknown): MengError {
  if (typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string') {
    const message = 'message' in error && typeof error.message === 'string' ? error.message : error.code;
    return 'detail' in error && error.detail !== undefined ? { code: error.code, message, detail: error.detail as MengError['detail'] & {} } : { code: error.code, message };
  }
  return { code: 'internal', message: error instanceof Error ? error.message : String(error) };
}
