import type { Capture, LemmaKey, LookupId, MengError, Open, PageKey, PageRef, PayerSource, ReportDetail, ReportId, ReportKind, TextQuoteAnchor } from '@meng/domain';
import type { Meng, PageMarks } from '@meng/client';
import type { Locale } from '@meng/ui/i18n';
import type { FeatureId } from '@meng/ui/whats-new';

/** The parts of a word lookup the popup opens one at a time. */
export type PopupTab = 'explanation' | 'translation' | 'dictionary';
/** `pinned`: the tab that stands first and opens by itself on every lookup and hover card; null shows only the word and its meaning.
 *  `hoverLookup`: resting the pointer on the M dot looks the selection up, with no click; off until the reader turns it on.
 *  `dot`: only the values of `DotPrefs` the reader changed, so a default that a later version tunes reaches everyone who left it alone.
 *  `mTipsLeft`: how many more times the tooltip beside the bloomed M shows; at 0 the M blooms without it.
 *  `pdfHintsLeft`: how many more times the side panel opens with the hint under its "Meng PDF" button; any answer to the hint, or opening the reader from the panel, sets it to 0.
 *  `ocrTipsLeft`: how many more reads of an image the chim Lạc tells how to pick its words and that the image stays on this device; at 0 it only says how many it read. */
export interface ExtensionPrefs { snapToWord: boolean; hoverLookup: boolean; dot: Partial<DotPrefs>; locale: Locale; pinned: PopupTab | null; mTipsLeft: number; pdfHintsLeft: number; ocrTipsLeft: number; video: VideoPrefs }
/** The M dot after a selection (Đông, 29/12/2026). `aside`: how far its middle stands right of the last selected letter, in px. `rest`: with `hoverLookup` on, how
 *  long the pointer stands still on the M before it looks up, in ms. `size`: the dot's width at rest, in px. `fade`: how long it takes to appear, in ms. */
export interface DotPrefs { aside: number; rest: number; size: number; fade: number }
export const DEFAULT_DOT_PREFS: DotPrefs = { aside: 28, rest: 350, size: 8, fade: 300 };
/** What Options lets the reader set each to. */
export const DOT_RANGES: Readonly<Record<keyof DotPrefs, { min: number; max: number; step: number }>> = {
  aside: { min: 0, max: 40, step: 1 }, rest: { min: 150, max: 800, step: 50 }, size: { min: 6, max: 12, step: 1 }, fade: { min: 0, max: 600, step: 100 },
};
/** The values the reader changed, each inside its range; one that is no number, or is the default, is not a change. */
export const dotChangesOf = (stored: unknown): Partial<DotPrefs> => {
  const held = (typeof stored === 'object' && stored !== null ? stored : {}) as Partial<Record<keyof DotPrefs, unknown>>;
  const changes: Partial<DotPrefs> = {};
  for (const key of Object.keys(DOT_RANGES) as Array<keyof DotPrefs>) {
    const value = held[key];
    if (typeof value !== 'number' || !Number.isFinite(value)) continue;
    const { min, max } = DOT_RANGES[key];
    const kept = Math.min(Math.max(value, min), max);
    if (kept !== DEFAULT_DOT_PREFS[key]) changes[key] = kept;
  }
  return changes;
};
/** The dot as it is drawn. Options shows these values only with `hoverLookup` on, so with it off none of them changes the dot out of sight. */
export const dotOf = ({ hoverLookup, dot }: Pick<ExtensionPrefs, 'hoverLookup' | 'dot'>): DotPrefs => (hoverLookup ? { ...DEFAULT_DOT_PREFS, ...dot } : DEFAULT_DOT_PREFS);
/** When the Vietnamese of a sentence shows under Meng's subtitles on a video: only while the video is paused, always, or never. */
export type VietnameseMode = 'paused' | 'always' | 'off';
/** How Meng's subtitles show a sentence: whole, with the part being said bright, for a learner; or a part of at most two lines at a time, as film subtitles do. */
export type VideoView = 'sentence' | 'short';
/** What lies behind the subtitle's text: a dark box, a light one, or none, with a shadow around the letters. */
export type VideoBackground = 'dark' | 'soft' | 'none';
/** The four steps of the subtitle's size (Nhỏ, Vừa, Lớn, Rất lớn), as shares of the size YouTube itself gives captions on a player of that size. */
export const VIDEO_SIZES = [0.65, 0.78, 0.9, 1] as const;
/** Meng's subtitles on YouTube. They show when the video's own captions are on (its CC button or the C key): Meng never turns captions on or off itself
 *  (Đông, 18/12/2026). `meng`: Meng's subtitles in place of YouTube's own captions. It is not named `on`, which meant
 *  "subtitles turned on with M" before (off by default), so a stored `on: false` from then is not read as the reader choosing YouTube's captions. `size`: an index into `VIDEO_SIZES`. `hoverPause`: a pointer that rests on the
 *  subtitle pauses the video; off, the video plays on and the sentence under the pointer stays put. `replay`: closing a lookup's card plays its sentence again. */
export interface VideoPrefs { meng: boolean; vietnamese: VietnameseMode; view: VideoView; size: number; hoverPause: boolean; background: VideoBackground; replay: boolean }
/** The Vietnamese shows only while the video is paused, so the ear and the eye stay on the English. A sentence shows whole: Meng is for learners, who read the
 *  sentence to follow it (Đông, 18/12/2026). The size is "Vừa": a whole sentence at film size was too big (Đông, 18/12/2026). */
export const DEFAULT_VIDEO_PREFS: VideoPrefs = { meng: true, vietnamese: 'paused', view: 'sentence', size: 1, hoverPause: true, background: 'dark', replay: true };
const VIETNAMESE_MODES: readonly unknown[] = ['paused', 'always', 'off'] satisfies VietnameseMode[];
const VIDEO_VIEWS: readonly unknown[] = ['sentence', 'short'] satisfies VideoView[];
const VIDEO_BACKGROUNDS: readonly unknown[] = ['dark', 'soft', 'none'] satisfies VideoBackground[];
/** The one reading of `VideoPrefs`, on both sides of a message: prefs stored by an older version lack a field, and a newer one may write a value this one does not
 *  know. Each falls back to its default. */
export const videoPrefsOf = (stored: unknown): VideoPrefs => {
  const { meng, vietnamese, view, size, hoverPause, background, replay } = (typeof stored === 'object' && stored !== null ? stored : {}) as Partial<Record<keyof VideoPrefs, unknown>>;
  const flag = (value: unknown, fallback: boolean): boolean => (typeof value === 'boolean' ? value : fallback);
  return {
    meng: flag(meng, DEFAULT_VIDEO_PREFS.meng),
    vietnamese: VIETNAMESE_MODES.includes(vietnamese) ? vietnamese as VietnameseMode : DEFAULT_VIDEO_PREFS.vietnamese,
    view: VIDEO_VIEWS.includes(view) ? view as VideoView : DEFAULT_VIDEO_PREFS.view,
    size: typeof size === 'number' && Number.isInteger(size) && size >= 0 && size < VIDEO_SIZES.length ? size : DEFAULT_VIDEO_PREFS.size,
    hoverPause: flag(hoverPause, DEFAULT_VIDEO_PREFS.hoverPause),
    background: VIDEO_BACKGROUNDS.includes(background) ? background as VideoBackground : DEFAULT_VIDEO_PREFS.background,
    replay: flag(replay, DEFAULT_VIDEO_PREFS.replay),
  };
};

/** A part of the options page that opens by itself when the page's URL ends with `#` and its name. */
export type OptionsSection = 'keys' | 'account' | 'lookup' | 'advanced' | 'help' | 'video' | 'quick' | 'dot';

/** The code a content script gives itself once the extension has been updated or reloaded under it: Chrome cut it off, so every call fails until the page reloads.
 *  Not a code of the server (`ERRORS`). */
export const EXTENSION_RELOADED = 'extension_reloaded';

/** Where an error showed, and where the report page was opened from. */
export type ReportSurface = 'popup' | 'panel' | 'pdf' | 'options' | 'quick';
/** One line of the device's error log: the last `ERROR_LOG.size` errors within `ERROR_LOG.ms`, kept in `chrome.storage.local`. */
export interface ErrorLogEntry { code: string; at: number; surface: ReportSurface }
/** What a surface remembers of its last lookup, for the report's opt-in "where you just looked up": the selection, the text Meng snapped it to,
 *  the sentence sent to the AI, the anchor, and about 300 characters of the page's HTML around the selection, attributes other than `class` dropped. */
export interface LookupSnapshot { at: number; selected: string; snapped: string; sentence: string; anchor: TextQuoteAnchor | null; html: string; url: string }
/** What an entry point hands the report page. `lookup`: the word card's lookup, for "Meng giải thích chưa đúng". */
export interface ReportOpening {
  from: ReportSurface; kind: ReportKind; error: ErrorLogEntry | null; spot: LookupSnapshot | null; url: string | null;
  lookup: { text: string; sentence: string; meaning: string | null } | null;
}

/** `save: false`: the lookup is only shown (`Meng.lookup`). */
export interface LookupPortRequest { capture: Capture; force: boolean; quota?: boolean; save?: false }
export type ContentRequest =
  /** The marks of a page, read with `details: false`: what places them and what a card says, with no surface forms and no dictionary (`PageMarksOptions`).
   *  `forms`: with the surface forms filled in, for a frame below the top, which finds few of the page's quotes as they were saved. */
  | { type: 'page_marks'; page: PageRef; forms?: boolean }
  /** The surface forms of these lemmas, for the quotes of a page not found as they were saved (`Meng.formsOf`). */
  | { type: 'mark_forms'; lemmas: LemmaKey[] }
  /** The dictionary entry of a lookup's word, when its card opens (`Meng.markDictionary`). */
  | { type: 'mark_dictionary'; lookupId: LookupId }
  | { type: 'prefs' }
  | { type: 'open_panel' }
  | { type: 'sign_in' }
  | { type: 'open_options'; section: OptionsSection | null }
  /** The card's "Bỏ": every lookup on `page` of the word or passage of lookup `id`, as the side panel's "Bỏ" erases (`WordLookupsRequest`), then a sync.
   *  The background reads the word from the lookup itself, so a content script erases only words it holds a lookup of. */
  | { type: 'erase_word'; id: LookupId; page: PageRef }
  | { type: 'pin'; tab: PopupTab | null }
  | { type: 'm_tip_shown' }
  | { type: 'video_prefs'; patch: Partial<VideoPrefs> }
  /** "Báo phụ đề sai" in the settings panel on a video: the lines the panel showed before sending, sent as a report of kind `bug`. */
  | { type: 'video_report'; message: string; details: ReportDetail[] }
  | { type: 'video_report_withdraw'; id: ReportId }
  /** The AI button under Meng's subtitles: one sentence of a video, with the sentences around it and the video's title, never its address. `video`: its id, under
   *  which the answer is kept on this device. */
  | { type: 'video_translate'; video: string; text: string; before: string; after: string; title: string }
  | { type: 'video_translations'; video: string }
  | { type: 'update' }
  | { type: 'log_error'; code: string; surface: ReportSurface }
  | { type: 'open_report'; opening: ReportOpening }
  | { type: 'frame_start' }
  | { type: 'relay'; to: 'top' | 'all' | number; message: unknown }
  | { type: 'open_quick' }
  | { type: 'alt_intent'; panel: boolean }
  | { type: 'ocr_tip_shown' }
  /** `click`: the user double-clicked a word of an image on the top frame, which Chrome allows to picture only once Alt+M or the image menu opened the tab. */
  | { type: 'ocr_capture'; by?: 'click' }
  | { type: 'ocr_read'; width: number; targets: OcrTarget[] }
  | { type: 'ocr_keep'; page: PageKey; layer: string; lookupId: LookupId; read: OcrRead }
  | { type: 'ocr_layers'; page: PageKey }
  /** What's new (`news.ts`). `news_line`: a lookup ended well; the answer is the line its card may show, or null. `news_quiet`: × on that line. `open_news`: its
   *  "Xem", which opens the side panel on "Có gì mới" and so must come within the click. The rest come from the extension's pages. */
  | { type: 'news_line' }
  | { type: 'news_quiet' }
  | { type: 'open_news' }
  | { type: 'news_seen' }
  | { type: 'news_panel' }
  | { type: 'news_used'; feature: FeatureId };

/** `payer` is null when the device already kept the sentence, translated from another tab: nobody paid again. */
export interface VideoTranslation { translation: string; payer: Open<PayerSource> | null }
/** The AI's translations this device keeps of a video, by English sentence. `own`: the reader looks up with keys saved on this device, so a press takes none of
 *  Meng's lookups. */
export interface VideoTranslations { lines: Record<string, string>; own: boolean }

/** The last event on a lookup's port: what its card says about who pays, already in the interface language (`background/payer.ts`). It follows every lookup that
 *  ended well, and one that failed with every key on this device when something better than Meng's lookups would pay next. Then the port closes.
 *  `who`: the second line of the tooltip on the AI sign. `notice`: one line on the card, only after Meng changed the payer by itself. `next`: the button that goes
 *  on without the device's keys, when it is not Meng's lookups that would pay. Each is null when there is nothing to say. */
export interface PayerNote { type: 'payer'; who: string | null; notice: string | null; next: string | null }

/** The line at the foot of a lookup card: a thing new in the latest release ("Mới: …"), or a week on, one never used ("Bạn có biết?"). */
export interface NewsLine { kind: 'new' | 'tip'; feature: FeatureId }

/** A box as fractions of what holds it: left, top, width, height, each from 0 to 1. */
export type OcrBox = [number, number, number, number];
/** What Tesseract read in one image, in reading order: paragraphs of lines of words. Every box is a fraction of the image's box on the page, so the text
 *  still fits the image after the page reflows or reloads. */
export type OcrText = Array<Array<{ box: OcrBox; words: Array<{ text: string; box: OcrBox }> }>>;
/** Where an image is light and where it is dark, so that what Meng draws on it dresses for it: one string for each row of a coarse grid over the image's box, one
 *  character for each cell, `l` for light, `d` for dark, a space where the image was off screen. */
export type OcrTones = string[];
/** What Meng read in one image. */
export interface OcrRead { text: OcrText; tones: OcrTones }
/** An element to read, in CSS pixels of the viewport at the moment of the capture. */
export interface OcrTarget { x: number; y: number; width: number; height: number }
/** The most images read from one picture of the tab: the one under the pointer, or the ones "read all" names, which shows at most this many red dots. */
export const OCR_TARGETS = 12;
/** The text read in images of a page, by image address, where each image is light or dark (left out by 0.5.0 and before), and the lookups made in each, with
 *  when the last of them was made. Kept on this device only, in
 *  `chrome.storage.local`. */
export type OcrLayers = Record<string, { lookups: LookupId[]; text: OcrText; tones?: OcrTones; at?: number }>;
/** Sent to the frame that the user was in when Chrome's Alt+M shortcut fired. Chrome takes the key, so the page never sees it. `ocr_image` comes from the
 *  "Read the text in this image" menu, with the image's address and the frame that holds it. */
/** An Alt+M intent older than this is not the one of the shortcut that just fired. A page refreshes its intent while Alt is held. */
export const INTENT_MS = 3_000;
/** `blind`: no frame said what Alt+M would do, as when the keyboard is in the side panel: the background opened the side panel and asks the top frame to
 *  answer from where the pointer rests on the page. */
export type ShortcutNotice = { type: 'alt_m'; tabId?: number; blind?: boolean } | { type: 'ocr_image'; src: string; frame: number };

/** What a frame below the top learns from the background when it loads: its own frame id, the page of its tab (the top frame's URL and title, which a frame
 *  from another origin cannot read), that page's marks, and the prefs. `page` and `marks` are null when Chrome does not show Meng the tab's URL. */
export interface FrameStart { frameId: number; page: PageRef | null; marks: PageMarks | null; prefs: ExtensionPrefs }
/** A message from one frame of a tab to another, which the background carries without reading it (`relay`): to the top frame, to one frame, or to every frame.
 *  `from` is the frame that sent it. */
export interface Relayed { type: 'relay'; from: number; message: unknown }

export type BackgroundNotice =
  | { type: 'marks_changed'; pages: PageKey[] | 'all' }
  | { type: 'prefs_changed'; prefs: ExtensionPrefs }
  /** To the side panel: show "Có gì mới". */
  | { type: 'show_news' }
  | WordEraseProgress;
/** The side panel's "Bỏ" on a word: every lookup of the word on the page. With `erase` false it only counts them, for the confirmation. The erase runs in the
 *  background, so it finishes when the panel closes halfway; a second request for the same word joins the one running. Pages only. */
export interface WordLookupsRequest { type: 'word_lookups'; page: PageRef; mode: 'word' | 'passage'; text: string; erase: boolean }
export interface WordLookups { count: number }
/** How far an erase of `WordLookupsRequest` has gone, sent to the extension's pages. `key` names the word: `wordEraseKey`. */
export interface WordEraseProgress { type: 'erase_progress'; key: string; done: number; total: number }
export const wordEraseKey = (pageKey: PageKey, mode: 'word' | 'passage', text: string): string => `${pageKey}\n${mode}\n${text.trim().toLowerCase()}`;

/** The global command of the manifest that opens the quick lookup window, from any app while Chrome runs. */
export const QUICK_COMMAND = 'quick-lookup';
/** The command was given again while the quick lookup window is open: the window comes to the front and starts over, as if it had just opened. */
export interface QuickWake { type: 'quick_wake' }

export type PageCall = { [M in Exclude<keyof Meng, 'lookup' | 'onChange' | 'account' | 'heldKey' | 'group' | 'admin'>]: { type: 'call'; method: M; args: Parameters<Meng[M]> } }[Exclude<keyof Meng, 'lookup' | 'onChange' | 'account' | 'heldKey' | 'group' | 'admin'>]
  | { [M in keyof Meng['account']]: { type: 'call'; method: `account.${M}`; args: Parameters<Meng['account'][M]> } }[keyof Meng['account']]
  | { [M in 'heldKey.status' | 'group.status' | 'group.leave']: { type: 'call'; method: M; args: [] } }['heldKey.status' | 'group.status' | 'group.leave'];

/** The panel sees a tab's id, and its URL only on the pages Meng runs on, so it cannot tell which kind of surface the tab holds.
 *  A surface may get a request twice, so every request must be idempotent. 'focus' names an absolute target, never "next". */
export type PanelRequest =
  | { type: 'page_state'; tabId: number }
  | { type: 'focus'; tabId: number; lookupId: LookupId }
  | { type: 'last_lookup'; tabId: number };
export interface PdfRequest { type: 'pdf_bytes'; url: string; offset: number; length: number }
/** The viewer asks every tab which PDF file it shows, to offer the files open in other tabs. A tab that shows no PDF file does not answer. */
export interface PdfTabRequest { type: 'pdf_tab' }
export interface PdfTab { url: string; title: string }
/** The slice is base64 because `sendMessage` carries only JSON. */
export interface PdfSlice { size: number; base64: string }

/** `places` are the lookups whose place is found and underlined, in page order. A lookup that is no longer on the page is left out. */
export interface PageState {
  page: PageRef;
  places: Array<{ lookupId: LookupId }>;
  focused: { lookupId: LookupId } | null;
  /** Lookups made in the text Meng read in an image of this page, whether or not that text is on the page now. */
  images?: LookupId[];
}
export type SurfaceNotice = { type: 'page_state_changed' };

/** An error travels as a `MengError`, because `sendMessage` cannot carry a thrown error. */
export type Reply<T> = { ok: true; value: T } | { ok: false; error: MengError };
