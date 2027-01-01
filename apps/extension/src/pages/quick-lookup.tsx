import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { BookOpen, Check, ChevronDown, CornerDownLeft, Hourglass, KeyRound, Languages, Lightbulb, RotateCw, Search, Trash, TriangleAlert, X } from 'lucide-react';
import type { Capture, MengError } from '@meng/domain';
import { LIMITS, newLookupId } from '@meng/domain';
import { AiWait } from '@meng/ui/components/ai-wait';
import { Button } from '@meng/ui/components/button';
import { ConfirmPopover } from '@meng/ui/components/confirm-popover';
import { IconButton } from '@meng/ui/components/icon-button';
import { Emphasis } from '@meng/ui/components/emphasis';
import type { MascotPose } from '@meng/ui/components/mascot';
import { Mascot } from '@meng/ui/components/mascot';
import type { MessageKey, Translate } from '@meng/ui/i18n';
import { providerText } from '@meng/ui/i18n';
import { AI_WAIT_NODE, ICON } from '@meng/ui/icons';
import { cn } from '@meng/ui/lib/utils';
import { LONG_PASSAGE, quoteOf } from '@meng/ui/lib/quote';
import type { CardEvent, Notice, PopupAction, PopupModel, PopupSignIn } from '../content/popup.ts';
import { buttonText, dictionaryRows, signInNotice } from '../content/popup.ts';
import type { ContentRequest, ErrorLogEntry, ExtensionPrefs, LookupPortRequest, PopupTab, QuickWake, Reply } from '../protocol.ts';
import { call, codeOf, logError, openReport } from './call.ts';
import type { Token } from './quick-state.ts';
import { answers, applyEvent, askOf, clipOf, failModel, pasteShortcut, quickView, squash, startModel, tokensOf, wholeCapture, wordCapture } from './quick-state.ts';

/** One lookup on show: the whole box (`main`), or a word picked in its text (`word`). */
interface Run { capture: Capture; bare: boolean; token: Token | null; model: PopupModel; selected: PopupTab | null; signing: PopupSignIn }
type Slot = 'main' | 'word';
type Held = 'unlikely' | 'long';

const INTERRUPTED: MengError = { code: 'interrupted', message: 'the background closed the lookup' };
/** How many characters of a long passage stand over its translation until the reader asks for the rest: about four lines. */
const PASSAGE_START = 160;
const TAB_LABEL: Record<PopupTab, MessageKey> = { explanation: 'popup.ai.explanation', translation: 'popup.ai.translation', dictionary: 'popup.tab.dictionary' };
const ask = (request: ContentRequest): void => { void chrome.runtime.sendMessage(request).catch(() => {}); };
/** A lookup the person dropped leaves the server, and so every other device, at once rather than at the next sync. */
const discard = (id: Capture['id']): void => { void call('discard', id).then(() => call('sync')).catch(() => {}); };
/** The same sign-in as the popup of a page: the background sends a guest to Options first when the account would keep fewer lookups than the device holds. */
async function signIn(): Promise<string | null> {
  const reply = await chrome.runtime.sendMessage({ type: 'sign_in' } satisfies ContentRequest) as Reply<{ status?: unknown } | null> | undefined;
  if (reply === undefined) throw { code: 'offline' };
  if (!reply.ok) throw reply.error;
  return typeof reply.value?.status === 'string' ? reply.value.status : null;
}

/** What Meng reads when the shortcut is pressed: the text on the clipboard, or null when Chrome does not let Meng read it (the person has not turned auto-paste on).
 *  `execCommand('paste')` asks nothing and shows nothing: without the optional `clipboardRead` it returns false. The paste event it fires is taken here, before the box sees it. */
function readClipboard(box: HTMLInputElement): string | null {
  let text = '';
  const take = (event: ClipboardEvent): void => {
    text = event.clipboardData?.getData('text/plain') ?? '';
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  box.focus();
  document.addEventListener('paste', take, true);
  try {
    return document.execCommand('paste') ? text : null;
  } catch {
    return null;
  } finally {
    document.removeEventListener('paste', take, true);
  }
}
/** A window that was just opened or brought to the front has the keyboard a moment later, and the clipboard is readable only then. */
function whenFocused(run: () => void): void {
  if (document.hasFocus()) return run();
  let done = false;
  const once = (): void => {
    if (done) return;
    done = true;
    window.removeEventListener('focus', once);
    run();
  };
  window.addEventListener('focus', once);
  setTimeout(once, 400);
}

/** The box that looks up what is typed or pasted into it, and the cards under it.
 *  In its own window (`window`) it fills the page, reads the clipboard when the shortcut is pressed and closes on Esc.
 *  In the side panel (`panel`) it is the first thing of the panel's body: it reads no clipboard by itself, and an empty box gives the body back to the page's list. */
/** `footer`: what the window shows at its foot, under the results. */
export function QuickLookup({ t, prefs, surface, onActive, footer }: { t: Translate; prefs: ExtensionPrefs | null; surface: 'window' | 'panel'; onActive?(active: boolean): void; footer?: ReactNode }) {
  const inWindow = surface === 'window';
  const box = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const [main, setMain] = useState<Run | null>(null);
  const [word, setWord] = useState<Run | null>(null);
  /** Whether Meng may read the clipboard by itself. Null until the first try. */
  const [auto, setAuto] = useState<boolean | null>(null);
  const [fromClipboard, setFromClipboard] = useState(false);
  const [held, setHeld] = useState<Held | null>(null);
  /** What the box says about its own text: too long to look up, or pasted by hand and not looked up because it does not read as English. */
  const [boxNote, setBoxNote] = useState<'long' | 'pasted' | null>(null);
  const [selectTick, setSelectTick] = useState(0);
  const heldText = useRef('');
  const streaming = useRef(new Set<string>());
  const discardOnSettle = useRef(new Set<string>());
  const lastError = useRef<ErrorLogEntry | null>(null);
  const live = useRef({ t, main });
  live.current = { t, main };
  const paste = useMemo(() => pasteShortcut(), []);

  useLayoutEffect(() => {
    box.current?.focus();
    box.current?.select();
  }, [selectTick]);
  const active = main !== null || held !== null || boxNote !== null;
  useEffect(() => onActive?.(active), [active, onActive]);
  const reset = useCallback((): void => {
    setText('');
    setMain(null);
    setWord(null);
    setHeld(null);
    setBoxNote(null);
    setFromClipboard(false);
  }, []);

  const look = useCallback((slot: Slot, capture: Capture, about: Pick<Run, 'bare' | 'token'>, options: { force?: boolean; quota?: boolean; signing?: PopupSignIn } = {}): void => {
    const setRun = slot === 'main' ? setMain : setWord;
    const change = (step: (model: PopupModel) => PopupModel, ended: boolean): void => setRun((run) => (run === null || run.capture.id !== capture.id ? run
      : { ...run, model: step(run.model), signing: ended && run.signing === 'done' ? null : run.signing }));
    const noteError = (code: string): void => {
      lastError.current = { code, at: Date.now(), surface: 'quick' };
      logError(code, 'quick');
    };
    const fail = (error: MengError): void => {
      noteError(String(error.code));
      change((model) => failModel(model, error), true);
    };
    setRun({ capture, bare: about.bare, token: about.token, model: startModel(capture), selected: null, signing: options.signing ?? null });
    let port: chrome.runtime.Port;
    try {
      port = chrome.runtime.connect({ name: 'lookup' });
    } catch {
      return fail(INTERRUPTED);
    }
    streaming.current.add(capture.id);
    port.onMessage.addListener((event: CardEvent) => {
      change((model) => applyEvent(model, event), event.type === 'settled');
      if (event.type !== 'settled') return;
      if (event.error !== null) noteError(String(event.error.code));
      streaming.current.delete(capture.id);
      // A discard waits for `settled`, since the lookup is saved only then.
      if (discardOnSettle.current.delete(capture.id)) discard(capture.id);
    });
    port.onDisconnect.addListener(() => {
      if (!streaming.current.delete(capture.id)) return;
      discardOnSettle.current.delete(capture.id);
      fail(INTERRUPTED);
    });
    port.postMessage({ capture, force: options.force === true, ...(options.quota === true ? { quota: true } : {}) } satisfies LookupPortRequest);
  }, []);

  /** A note says Meng did not look something up. The lookup that was on show answers another text, so it leaves with the note's arrival: a card under "not looked up" reads as the answer to what was just pasted. */
  const drop = useCallback((): void => {
    setMain(null);
    setWord(null);
    setFromClipboard(false);
  }, []);

  const submit = useCallback((raw: string, clipboard: boolean): void => {
    const asked = askOf(raw);
    setBoxNote(asked.kind === 'long' ? 'long' : null);
    if (asked.kind === 'long') drop();
    if (asked.kind !== 'ok') return;
    setText(asked.text);
    setHeld(null);
    const shown = live.current.main;
    if (shown !== null && shown.capture.text === asked.text && answers(shown.model)) return setSelectTick((tick) => tick + 1);
    setFromClipboard(clipboard);
    setWord(null);
    look('main', wholeCapture(asked.text, live.current.t('quick.page'), Date.now()), { bare: asked.bare, token: null });
    setSelectTick((tick) => tick + 1);
  }, [look, drop]);

  /** The shortcut was pressed: the window just opened, or came back to the front. */
  const arrive = useCallback((): void => {
    if (box.current === null) return;
    const raw = readClipboard(box.current);
    setAuto(raw !== null);
    const clip = clipOf(raw ?? '');
    if (clip.kind === 'held') {
      heldText.current = clip.why === 'unlikely' ? squash(raw ?? '') : '';
      setHeld(clip.why);
      setText('');
      setMain(null);
      setWord(null);
      setFromClipboard(false);
      setBoxNote(null);
    } else {
      setHeld(null);
      // The same text as the lookup on show: the person came back to read it, not to ask again.
      if (clip.kind === 'ok' && clip.text !== live.current.main?.capture.text) return submit(clip.text, true);
    }
    setSelectTick((tick) => tick + 1);
  }, [submit]);

  const ready = prefs !== null && inWindow;
  useEffect(() => {
    if (!ready) return;
    whenFocused(arrive);
    const listener = (message: unknown): undefined => {
      if ((message as Partial<QuickWake> | null)?.type === 'quick_wake') whenFocused(arrive);
    };
    chrome.runtime.onMessage.addListener(listener);
    return () => chrome.runtime.onMessage.removeListener(listener);
  }, [ready, arrive]);
  useEffect(() => {
    if (!inWindow) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !event.isComposing) return window.close();
      // The window is a box to type in: a letter or a paste lands in the box, over what it holds, wherever the last click left the focus.
      // Space and Enter stay with the button that has the focus.
      const field = box.current;
      if (field === null || document.activeElement === field || event.altKey) return;
      const command = event.ctrlKey || event.metaKey;
      if (command ? event.key.toLowerCase() !== 'v' : event.key.length !== 1 || event.key === ' ') return;
      field.focus();
      field.select();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [inWindow]);

  const act = (slot: Slot, run: Run, action: PopupAction): void => {
    const setRun = slot === 'main' ? setMain : setWord;
    const again = (quota: boolean, signing: PopupSignIn): void => {
      const at = Date.now();
      look(slot, { ...run.capture, id: newLookupId(at as never), capturedAt: at as never }, run, { force: true, quota, signing });
    };
    const setSigning = (signing: PopupSignIn): void => setRun((now) => (now === null || now.capture.id !== run.capture.id ? now : { ...now, signing }));
    switch (action) {
      case 'again':
      case 'use_quota':
        return again(action === 'use_quota', null);
      case 'discard':
        if (streaming.current.has(run.capture.id)) discardOnSettle.current.add(run.capture.id);
        else discard(run.capture.id);
        setRun(null);
        if (slot === 'main') {
          setWord(null);
          setFromClipboard(false);
          setSelectTick((tick) => tick + 1);
        }
        return;
      case 'open_keys':
        return ask({ type: 'open_options', section: 'keys' });
      case 'sign_in':
        setSigning('waiting');
        signIn().then((status) => {
          if (status === 'refused' || status === 'in_options') return setSigning({ failed: status });
          again(false, 'done');
        }, (error: unknown) => setSigning({ failed: codeOf(error) }));
        return;
      case 'update':
        return ask({ type: 'update' });
      case 'report':
        return openReport({ from: 'quick', kind: 'bug', error: lastError.current, spot: null, url: null, lookup: null });
      case 'reload':
        return location.reload();
      case 'details':
    }
  };
  const select = (slot: Slot, tab: PopupTab): void => (slot === 'main' ? setMain : setWord)((run) => (run === null ? run : { ...run, selected: tab }));
  const pick = (token: Token): void => {
    if (main === null || (word !== null && word.token?.start === token.start && answers(word.model))) return;
    look('word', wordCapture(main.capture.text, token, t('quick.page'), Date.now()), { bare: false, token });
  };
  const pasteHeld = (): void => {
    setText(heldText.current);
    setHeld(null);
    setSelectTick((tick) => tick + 1);
  };

  const pinned = prefs?.pinned ?? null;
  const passage = main === null || main.bare ? null : main.capture.text;
  const tokens = useMemo(() => (passage === null ? [] : tokensOf(passage)), [passage]);
  /** The lookup whose long passage is shown whole. Otherwise its first words stand over the translation, which is what the person came for. */
  const [wholeOf, setWholeOf] = useState<string | null>(null);
  const long = passage !== null && passage.length > LONG_PASSAGE;
  const whole = main !== null && wholeOf === main.capture.id;
  const shownTokens = long && !whole ? tokens.slice(0, tokens.findLastIndex((token) => token.word && token.end <= PASSAGE_START) + 1) : tokens;
  const enter = <Kbd>Enter</Kbd>;
  const state = held !== null ? 'held' : main === null ? 'empty' : main.model.state;
  return (
    <div className={inWindow ? 'isolate flex h-full flex-col bg-paper text-ink' : 'grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2.5'} data-meng-quick={state} data-meng-auto={auto === null ? '' : String(auto)}>
      <form className={inWindow ? 'flex-none px-3.5 pt-3.5 pb-1.5' : undefined} onSubmit={(event) => { event.preventDefault(); submit(text, false); }}>
        <div className={cn('flex h-10 items-center gap-2 rounded-lg border border-field-line bg-surface pr-1 pl-3 transition-[border-color,box-shadow] focus-within:border-ink focus-within:ring-3 focus-within:ring-halo', inWindow ? 'shadow-xs' : '')}>
          <Search className="size-[18px] flex-none text-ink-muted" aria-hidden />
          <input ref={box} value={text} autoFocus spellCheck={false} autoComplete="off" autoCapitalize="off" enterKeyHint="search"
            className={cn('h-full min-w-0 flex-1 bg-transparent font-medium outline-none placeholder:font-normal placeholder:text-ink-muted', inWindow ? 'text-[15px]' : 'text-sm')}
            placeholder={t('quick.placeholder')} aria-label={t('quick.placeholder')} data-meng-quick-box
            onChange={(event) => {
              // In the side panel an empty box is the way back to the page's list.
              if (!inWindow && event.target.value === '') return reset();
              setText(event.target.value);
              setFromClipboard(false);
              setBoxNote(null);
              setHeld(null);
            }}
            onKeyDown={(event) => {
              if (inWindow || event.key !== 'Escape' || event.nativeEvent.isComposing || (!active && text === '')) return;
              event.preventDefault();
              reset();
            }}
            onPaste={(event) => {
              // Pasting over everything in the box is the lookup itself, so it needs no Enter. Pasting into text being typed is plain editing.
              const field = event.currentTarget;
              if (field.selectionStart !== 0 || field.selectionEnd !== field.value.length) return;
              const raw = event.clipboardData.getData('text/plain');
              const clip = clipOf(raw);
              if (clip.kind === 'empty') return;
              event.preventDefault();
              if (clip.kind === 'ok') return submit(clip.text, false);
              // Pasted by habit, perhaps: what does not read as English waits in the box for Enter, and what is too long never fits a lookup.
              drop();
              setHeld(clip.why === 'long' ? 'long' : null);
              setBoxNote(clip.why === 'long' ? null : 'pasted');
              setText(clip.why === 'unlikely' ? squash(raw) : '');
            }} />
          {text !== '' && (
            <>
              <IconButton type="button" size="icon-sm" label={t('quick.clear')} data-meng-quick-clear
                onClick={() => {
                  if (inWindow) { setText(''); setFromClipboard(false); setBoxNote(null); } else reset();
                  setSelectTick((tick) => tick + 1);
                }}><X /></IconButton>
              <Button type="submit" variant="secondary" size="sm" data-meng-quick-go>{t('quick.go')}<CornerDownLeft /></Button>
            </>
          )}
        </div>
      </form>
      <div role={inWindow ? 'main' : undefined} className={inWindow ? 'min-h-0 flex-1 overflow-y-auto px-3.5 pt-1.5 pb-4' : active ? undefined : 'hidden'} data-meng-quick-results>
        {boxNote !== null && (
          <Chat hook={boxNote === 'long' ? 'too-long' : 'pasted'}>
            <Said pose="think"><Bubble>{boxNote === 'long' ? t('quick.held.long', { max: LIMITS.text }) : withParts(t('quick.pasted'), { enter })}</Bubble></Said>
          </Chat>
        )}
        {held !== null && (
          <Chat hook={`held-${held}`}>
            <Said pose="think"><Bubble>{held === 'long' ? t('quick.held.long', { max: LIMITS.text }) : t('quick.held.unlikely')}</Bubble></Said>
            {held === 'unlikely' && <Reply onClick={pasteHeld} hook="data-meng-quick-paste-held">{t('quick.held.paste')}</Reply>}
          </Chat>
        )}
        {inWindow && !active && (
          <Chat empty>
            <Said pose="normal">
              <Bubble>{auto === true ? t('quick.emptyAuto') : withParts(t('quick.empty'), { paste: <Kbd>{paste}</Kbd> })}</Bubble>
              <Bubble>{withParts(t('quick.emptyType'), { enter })}</Bubble>
            </Said>
            {auto === false && <Reply onClick={() => ask({ type: 'open_options', section: 'quick' })} hook="data-meng-quick-offer">{t('quick.offer', { paste })}</Reply>}
          </Chat>
        )}
        {main !== null && (
          <div className="rounded-xl border border-hair bg-surface px-3.5 pt-2 pb-3">
            {!main.bare && (
              <p className="border-b border-hair-soft pt-1 pb-2.5 text-base leading-[26px] [overflow-wrap:anywhere]" data-meng-quick-text>
                {shownTokens.map((token) => (!token.word ? <Fragment key={token.start}>{token.text}</Fragment> : (
                  <button key={token.start} type="button" data-meng-quick-token={token.text} aria-pressed={word?.token?.start === token.start}
                    className={cn('cursor-pointer rounded-[4px] outline-none hover:bg-cream focus-visible:bg-cream focus-visible:outline-2 focus-visible:outline-ink',
                      word?.token?.start === token.start && 'bg-pick text-on-pick hover:bg-pick')}
                    onClick={() => pick(token)}>{token.text}</button>
                )))}
                {long && !whole && '…'}
                {long && (
                  <Button type="button" variant="ghost" size="sm" aria-expanded={whole} className="-ml-2 flex w-fit text-ink-soft" data-meng-passage-whole={whole}
                    onClick={() => setWholeOf(whole ? null : main.capture.id)}>
                    <ChevronDown data-icon="inline-start" className={whole ? 'rotate-180' : ''} />{t(whole ? 'passage.less' : 'passage.whole')}
                  </Button>
                )}
              </p>
            )}
            <Card t={t} run={main} slot="main" pinned={pinned} onAct={(action) => act('main', main, action)} onSelect={(tab) => select('main', tab)} />
          </div>
        )}
        {fromClipboard && main !== null && <Caption hook="data-meng-quick-source">{t('quick.fromClipboard')}</Caption>}
        {main !== null && main.bare && main.model.state === 'settled' && <Caption hook="data-meng-quick-bare">{t('quick.bare')}</Caption>}
        {main !== null && !main.bare && word === null && main.model.state !== 'error' && tokens.some((token) => token.word) && <Caption hook="data-meng-quick-pick">{t('quick.pick')}</Caption>}
        {word !== null && (
          <div className="mt-2.5 rounded-xl border border-hair bg-surface px-3.5 pt-2 pb-3">
            <Card t={t} run={word} slot="word" pinned={pinned} onAct={(action) => act('word', word, action)} onSelect={(tab) => select('word', tab)} />
          </div>
        )}
      </div>
      {footer}
    </div>
  );
}

/** Meng speaks in the first person where it has something to say and nothing to show yet, as in the side panel: the bird, then what it says. */
function Chat({ hook, empty = false, children }: { hook?: string; empty?: boolean; children: ReactNode }) {
  return <div className="grid gap-2.5 pt-2" role="status" data-meng-quick-note={hook} data-meng-quick-empty={empty ? '' : undefined}>{children}</div>;
}

function Said({ pose, children }: { pose: MascotPose; children: ReactNode }) {
  return (
    <div className="flex items-end gap-2">
      <Mascot pose={pose} size={56} />
      <div className="grid min-w-0 justify-items-start gap-1.5">{children}</div>
    </div>
  );
}

function Bubble({ children }: { children: ReactNode }) {
  return <div className="max-w-[364px] rounded-[4px_16px_16px_16px] border border-hair bg-surface px-3.5 py-2.5 text-sm leading-[21px] text-ink">{children}</div>;
}

/** What the person may answer, on their side of the talk. */
function Reply({ hook, onClick, children }: { hook: string; onClick(): void; children: ReactNode }) {
  return (
    <div className="flex justify-end">
      <Button variant="secondary" onClick={onClick} className="px-3.5 text-[13px]" {...{ [hook]: '' }}>{children}</Button>
    </div>
  );
}

function Caption({ hook, children }: { hook: string; children: ReactNode }) {
  return <p className="px-1 pt-2 text-xs leading-[18px] text-ink-muted" {...{ [hook]: '' }}>{children}</p>;
}

/** The card of one lookup, drawn from the popup's rules (`quickView`) so both say the same thing in the same order. */
function Card({ t, run, slot, pinned, onAct, onSelect }: {
  t: Translate; run: Run; slot: Slot; pinned: PopupTab | null; onAct(action: PopupAction): void; onSelect(tab: PopupTab): void;
}) {
  /** "Bỏ" asks in place, beside the bin, until answered: no timer. */
  const { model, signing } = run;
  const view = quickView(model, { selected: run.selected, openPin: pinned, confirming: false }, run.bare, t);
  const offered = signing === null || typeof signing === 'string' || view.notice === null ? view.notice : signInNotice(signing, view.notice);
  const openText = view.open === null || view.open === 'dictionary' ? '' : model.sections.find((section) => section.key === view.open)?.text.trim() ?? '';
  const who = model.payer?.who == null ? [] : [model.payer.who];
  const openBusy = view.tabs.find((one) => one.tab === view.open)?.busy === true;
  const dictionary = (alone: boolean, below = false): ReactNode => {
    if (model.dictionary === 'loading') return <Wait dots>{t('popup.dictionary')}</Wait>;
    if (model.dictionary === null) return null;
    const { gloss, rows } = dictionaryRows(model.dictionary, alone);
    return (
      <div className="grid gap-1 pt-2" role={alone || below ? 'region' : 'tabpanel'} aria-label={below ? t('popup.tab.dictionary') : undefined} data-meng-panel="dictionary">
        {gloss !== null && <div className="font-medium [overflow-wrap:anywhere]">{gloss}</div>}
        {rows.map((row, index) => (
          <div key={index} className="grid grid-cols-[64px_minmax(0,1fr)] gap-x-2"><span className="text-xs leading-5 text-ink-muted [overflow-wrap:anywhere]">{row.pos}</span><span className="[overflow-wrap:anywhere]">{row.text}</span></div>
        ))}
      </div>
    );
  };
  return (
    <section data-meng-card={slot} data-meng-state={model.state} data-meng-tab={view.open ?? ''} data-meng-error={model.error === null ? undefined : String(model.error.code)}>
      <div className="flex min-h-8 items-center gap-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-1.5">
          {view.passage ? <span className="flex items-center gap-1.5 text-[13px] leading-[18px] font-medium text-ink-soft"><Languages className="size-3.5" aria-hidden />{t('popup.ai.passage')}</span>
            : <span className="text-[17px] leading-6 font-semibold [overflow-wrap:anywhere]" data-meng-word>{model.text}</span>}
          {view.phonetic !== null && <span className="text-[13px] text-ink-soft">{view.phonetic}</span>}
        </div>
        {view.icons && (
          <div className="-mr-1.5 flex flex-none items-center">
            <IconButton type="button" size="icon-sm" label={t('popup.again')} onClick={() => onAct('again')} data-meng-action="again"><RotateCw /></IconButton>
            <ConfirmPopover key={run.capture.id} side="bottom" align="end" confirm={t('popup.discardYes')} cancel={t('erase.cancel')}
              onConfirm={() => onAct('discard')} data-meng-confirm=""
              trigger={<IconButton type="button" size="icon-sm" variant="destructive-quiet" label={t('popup.discard')} data-meng-action="discard"><Trash /></IconButton>}>
              <p className="text-pretty text-ink-soft"><span className="font-semibold text-ink">{t('erase.title', { word: quoteOf(model.text) })}</span> {t('erase.body')}</p>
            </ConfirmPopover>
          </div>
        )}
      </div>
      {view.lemma !== null && <p className="-mt-0.5 text-[13px] leading-[18px] text-ink-muted">{withParts(t('popup.lemmaOf'), { word: <b className="font-medium text-ink">{view.lemma}</b> })}</p>}
      {view.meaning === 'waiting' && <span className="meng-skel mt-2 mb-1 block h-3 w-[58%] rounded-md bg-sunk" />}
      {view.meaning !== null && view.meaning !== 'waiting' && (
        <p className={cn('mt-0.5 text-[15px] leading-[22px] text-pretty [overflow-wrap:anywhere]', view.meaning.from === 'dictionary' && 'text-ink-soft')} data-meng-meaning={view.meaning.from}>
          <span className="mr-1.5 inline-grid align-[-2px]" title={view.meaning.from === 'ai' ? [t('popup.fromAi'), ...who].join('\n') : t('popup.fromDictionary')}>
            {view.meaning.from === 'ai' ? <Spark label={[t('popup.fromAi'), ...who].join('. ')} /> : <BookOpen className="size-3.5 text-ink-muted" role="img" aria-label={t('popup.fromDictionary')} />}
          </span>
          {view.meaning.lead === null ? view.meaning.text : <><span className="font-[650]">{view.meaning.lead}</span>{view.meaning.text.slice(view.meaning.lead.length)}</>}
        </p>
      )}
      {view.backup !== null && (
        <p className="flex flex-wrap items-center gap-x-1.5 pt-1 text-xs text-ink-muted" data-meng-backup>
          <KeyRound className="size-3.5 flex-none text-amber" aria-hidden />{t(view.backup.from === view.backup.to ? 'popup.fallbackSame' : 'popup.fallback', { from: providerText(t, view.backup.from), to: providerText(t, view.backup.to) })}
          <button type="button" className="font-medium text-red-ink underline underline-offset-2" onClick={() => onAct('open_keys')}>{t('popup.fixKey')}</button>
        </p>
      )}
      {view.wait !== null && (
        <Wait dots={view.wait === 'dictionary'} hook={view.wait}>{t(view.wait === 'dictionary' ? 'popup.dictionary' : view.wait === 'ai' ? 'popup.explaining' : 'popup.translating')}</Wait>
      )}
      {view.body !== null && (
        <p className="pt-1 text-[15px] leading-[22px] whitespace-pre-line text-pretty [overflow-wrap:anywhere]" data-meng-panel="translation"><Emphasis text={view.body ?? ''} />{model.state === 'loading' && <span className="meng-caret" />}</p>
      )}
      {view.dictionaryBelow && view.tabs.length === 1 && view.open !== null ? (
        // One part and the dictionary under it read as two labelled parts, as in the side panel's open row: a row with a single tab would be no choice.
        <div className="mt-2.5 border-t border-hair-soft pt-2.5" data-meng-part={view.open}>
          <div className="flex items-center gap-1.5 text-xs font-medium text-ink-muted">{view.tabs[0]!.busy ? <AiWait size={14} /> : <Lightbulb className="size-3.5" aria-hidden />}{t(TAB_LABEL[view.open])}</div>
          <p className="min-h-[44px] pt-1 whitespace-pre-line text-pretty [overflow-wrap:anywhere]" data-meng-panel={view.open}><Emphasis text={openText} />{openBusy && <span className="meng-caret" />}</p>
        </div>
      ) : view.tabs.length > 0 && (
        <>
          <div className="mt-2.5 flex gap-1.5 border-b border-hair-soft" role="tablist" aria-label={t('popup.tabs')}>
            {view.tabs.map(({ tab, busy }) => (
              <button key={tab} type="button" role="tab" aria-selected={view.open === tab} data-meng-tab-button={tab} onClick={() => onSelect(tab)}
                className={cn('flex h-8 flex-1 cursor-pointer items-center justify-center gap-1.5 text-xs font-medium whitespace-nowrap text-ink-soft outline-none hover:text-ink focus-visible:outline-2 focus-visible:outline-ink',
                  view.open === tab && 'text-ink shadow-[inset_0_-2px_0_var(--red-deep)]')}>
                {busy && <AiWait size={14} />}{t(TAB_LABEL[tab])}
              </button>
            ))}
          </div>
          {view.open === 'dictionary' ? dictionary(false) : view.open !== null && (
            <p className="min-h-[60px] pt-2.5 whitespace-pre-line text-pretty [overflow-wrap:anywhere]" role="tabpanel" data-meng-panel={view.open}><Emphasis text={openText} />{openBusy && <span className="meng-caret" />}</p>
          )}
        </>
      )}
      {view.dictionaryBelow && (
        <div className="mt-2.5 border-t border-hair-soft pt-2.5" data-meng-dictionary-below>
          <div className="flex items-center gap-1.5 text-xs font-medium text-ink-muted"><BookOpen className="size-3.5" aria-hidden />{t('popup.tab.dictionary')}</div>
          {dictionary(false, true)}
        </div>
      )}
      {view.dictionaryOnly && dictionary(true)}
      {view.footer === 'reused' && <p className="pt-2 text-xs leading-4 text-ink-muted" data-meng-reused>{t('popup.reused')}</p>}
      {view.footer === 'nothing' && <p className="pt-2 text-[13px] text-ink-soft">{t('popup.nothing')}</p>}
      {view.footer === 'noAnswer' && (
        <p className="pt-2 text-[13px] text-ink-soft">{t('popup.noAnswer')}{' '}
          <button type="button" className="font-medium text-red-ink underline underline-offset-2" onClick={() => onAct('again')}>{t('popup.again')}</button></p>
      )}
      {signing === 'done' && model.state === 'loading' ? (
        <div className="mt-2.5 flex items-start gap-2 rounded-lg border border-jade/30 bg-jade-soft px-2.5 py-2 text-[13px] leading-[18px] font-medium text-jade" role="status" data-meng-sign-in="done"><Check className="mt-px flex-none" aria-hidden />{t('popup.signedIn')}</div>
      ) : signing === 'waiting' && offered !== null ? (
        <div className="mt-2.5 flex items-center gap-2 rounded-lg bg-sunk px-2.5 py-2 text-[13px] leading-[18px]" role="status" data-meng-sign-in="waiting"><span className="meng-dots" aria-hidden><i /><i /><i /></span>{t('popup.signingIn')}</div>
      ) : offered !== null && <NoticeBox t={t} notice={offered} model={model} onAct={onAct} />}
      {view.payer !== null && <p className="pt-2 text-xs leading-4 [overflow-wrap:anywhere] text-ink-muted" role="status" data-meng-payer>{view.payer}</p>}
    </section>
  );
}

function NoticeBox({ t, notice, model, onAct }: { t: Translate; notice: Notice; model: PopupModel; onAct(action: PopupAction): void }) {
  const reportable = notice.buttons.some(([action]) => action === 'report');
  return (
    <div className={cn('mt-2.5 grid gap-2 rounded-lg px-2.5 pt-2 pb-2.5 text-[13px] leading-[18px]', notice.kind === 'limit' ? 'border border-note-line bg-note' : 'border border-red-line bg-red-soft')} role="status" data-meng-notice={notice.kind}>
      <div className="flex items-start gap-2">
        {notice.kind === 'limit' ? <Hourglass className="mt-px flex-none" aria-hidden /> : <TriangleAlert className="mt-px flex-none text-red-press" aria-hidden />}
        <span>{t(notice.text, notice.vars)}</span>
      </div>
      {notice.buttons.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {notice.buttons.map(([action, label], index) => (
            <Button key={action} type="button" size="sm" variant={action === 'report' ? 'ghost' : index === 0 && !reportable ? 'default' : 'secondary'}
              className={cn(action !== 'report' && (index > 0 || reportable) && 'bg-surface hover:bg-sunk-hover')} onClick={() => onAct(action)} data-meng-action={action}>{buttonText(action, label, model, t)}</Button>
          ))}
        </div>
      )}
    </div>
  );
}

/** The sparkle while the AI answers; three dots for the dictionary, which is not the AI. */
function Wait({ dots = false, hook, children }: { dots?: boolean; hook?: string; children: ReactNode }) {
  return (
    <div className="flex min-h-[26px] items-center gap-2 pt-2.5 text-[13px] text-ink-soft" data-meng-wait={hook}>
      {dots ? <span className="meng-dots" aria-hidden><i /><i /><i /></span> : <AiWait />}{children}
    </div>
  );
}

/** The mark of a meaning written by the AI: the sparkle of `AiWait`, standing still. */
function Spark({ label }: { label: string }) {
  return (
    <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={ICON.stroke} strokeLinecap="round" strokeLinejoin="round" role="img" aria-label={label}>
      {AI_WAIT_NODE.map(({ className, d }) => <path key={className} d={d} fill={className === 'big' ? '#ffd23f' : undefined} />)}
    </svg>
  );
}

function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="inline-block rounded-[5px] border border-line bg-well px-1.5 font-sans text-xs leading-4 font-medium whitespace-nowrap text-ink-soft">{children}</kbd>;
}

function withParts(text: string, parts: Record<string, ReactNode>): ReactNode {
  return text.split(/(\{\w+\})/).map((piece, index) => {
    const name = /^\{(\w+)\}$/.exec(piece)?.[1];
    return <Fragment key={index}>{name !== undefined && Object.hasOwn(parts, name) ? parts[name] : piece}</Fragment>;
  });
}
