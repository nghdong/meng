import type { Capture, LookupId, MengError, PageKey, PageRef, ReportKind, TextQuoteAnchor } from '@meng/domain';
import type { Meng, PageMarks } from '@meng/client';
import type { Locale } from '@meng/ui/i18n';
import type { FeatureId } from '@meng/ui/whats-new';

/** The parts of a word lookup the popup opens one at a time. */
export type PopupTab = 'explanation' | 'translation' | 'dictionary';
/** `pinned`: the tab that stands first and opens by itself on every lookup and hover card; null shows only the word and its meaning.
 *  `mTipsLeft`: how many more times the tooltip beside the bloomed M shows; at 0 the M blooms without it.
 *  `pdfHintsLeft`: how many more times the side panel opens with the hint under its "Meng PDF" button; any answer to the hint, or opening the reader from the panel, sets it to 0. */
export interface ExtensionPrefs { snapToWord: boolean; locale: Locale; pinned: PopupTab | null; mTipsLeft: number; pdfHintsLeft: number; video: VideoPrefs }
/** When the Vietnamese of a sentence shows under Meng's subtitles on a video: only while the video is paused, always, or never. */
export type VietnameseMode = 'paused' | 'always' | 'off';
/** How Meng's subtitles show a sentence: whole, with the part being said bright, for a learner; or a part of at most two lines at a time, as film subtitles do. */
export type VideoView = 'sentence' | 'short';
/** Meng's subtitles on YouTube. `on` is set by the M button of the player and kept for every later video. */
export interface VideoPrefs { on: boolean; vietnamese: VietnameseMode; view: VideoView }
/** Meng's subtitles wait for the reader to ask for them once, on the player's M button. The Vietnamese shows only while the video is paused, so the ear and the eye stay
 *  on the English. A sentence shows whole: Meng is for learners, who read the sentence to follow it (Đông, 18/12/2026). */
export const DEFAULT_VIDEO_PREFS: VideoPrefs = { on: false, vietnamese: 'paused', view: 'sentence' };
const VIETNAMESE_MODES: readonly unknown[] = ['paused', 'always', 'off'] satisfies VietnameseMode[];
const VIDEO_VIEWS: readonly unknown[] = ['sentence', 'short'] satisfies VideoView[];
/** The one reading of `VideoPrefs`, on both sides of a message: prefs stored by an older version lack a field, and a newer one may write a value this one does not
 *  know. Each falls back to its default. */
export const videoPrefsOf = (stored: unknown): VideoPrefs => {
  const { on, vietnamese, view } = (typeof stored === 'object' && stored !== null ? stored : {}) as Partial<Record<keyof VideoPrefs, unknown>>;
  return {
    on: on === true,
    vietnamese: VIETNAMESE_MODES.includes(vietnamese) ? vietnamese as VietnameseMode : DEFAULT_VIDEO_PREFS.vietnamese,
    view: VIDEO_VIEWS.includes(view) ? view as VideoView : DEFAULT_VIDEO_PREFS.view,
  };
};

/** A part of the options page that opens by itself when the page's URL ends with `#` and its name. */
export type OptionsSection = 'keys' | 'account' | 'lookup' | 'advanced' | 'help';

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

export interface LookupPortRequest { capture: Capture; force: boolean; quota?: boolean }
export type ContentRequest =
  | { type: 'page_marks'; page: PageRef }
  | { type: 'prefs' }
  | { type: 'open_panel' }
  | { type: 'sign_in' }
  | { type: 'open_options'; section: OptionsSection | null }
  | { type: 'discard'; id: LookupId }
  | { type: 'pin'; tab: PopupTab | null }
  | { type: 'm_tip_shown' }
  | { type: 'video_prefs'; patch: Partial<VideoPrefs> }
  | { type: 'update' }
  | { type: 'log_error'; code: string; surface: ReportSurface }
  | { type: 'open_report'; opening: ReportOpening }
  | { type: 'frame_start' }
  | { type: 'relay'; to: 'top' | 'all' | number; message: unknown }
  | { type: 'open_quick' }
  | { type: 'alt_intent'; panel: boolean }
  /** `click`: the user double-clicked a word of an image on the top frame, which Chrome allows to picture only once Alt+M or the image menu opened the tab. */
  | { type: 'ocr_capture'; by?: 'click' }
  | { type: 'ocr_read'; width: number; targets: OcrTarget[] }
  | { type: 'ocr_keep'; page: PageKey; layer: string; lookupId: LookupId; text: OcrText }
  | { type: 'ocr_layers'; page: PageKey }
  /** What's new (`news.ts`). `news_line`: a lookup ended well; the answer is the line its card may show, or null. `news_quiet`: × on that line. `open_news`: its
   *  "Xem", which opens the side panel on "Có gì mới" and so must come within the click. The rest come from the extension's pages. */
  | { type: 'news_line' }
  | { type: 'news_quiet' }
  | { type: 'open_news' }
  | { type: 'news_seen' }
  | { type: 'news_panel' }
  | { type: 'news_used'; feature: FeatureId };

/** The line at the foot of a lookup card: a thing new in the latest release ("Mới: …"), or a week on, one never used ("Bạn có biết?"). */
export interface NewsLine { kind: 'new' | 'tip'; feature: FeatureId }

/** A box as fractions of what holds it: left, top, width, height, each from 0 to 1. */
export type OcrBox = [number, number, number, number];
/** What Tesseract read in one image, in reading order: paragraphs of lines of words. Every box is a fraction of the image's box on the page, so the text
 *  still fits the image after the page reflows or reloads. */
export type OcrText = Array<Array<{ box: OcrBox; words: Array<{ text: string; box: OcrBox }> }>>;
/** An element to read, in CSS pixels of the viewport at the moment of the capture. */
export interface OcrTarget { x: number; y: number; width: number; height: number }
/** The text read in images of a page, by image address, and the lookups made in each, with when the last of them was made. Kept on this device only, in
 *  `chrome.storage.local`. */
export type OcrLayers = Record<string, { lookups: LookupId[]; text: OcrText; at?: number }>;
/** Sent to the frame that the user was in when Chrome's Alt+M shortcut fired. Chrome takes the key, so the page never sees it. `ocr_image` comes from the
 *  "Read the text in this image" menu, with the image's address and the frame that holds it. */
/** An Alt+M intent older than this is not the one of the shortcut that just fired. A page refreshes its intent while Alt is held. */
export const INTENT_MS = 3_000;
export type ShortcutNotice = { type: 'alt_m'; tabId?: number } | { type: 'ocr_image'; src: string; frame: number };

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

export type PageCall = { [M in Exclude<keyof Meng, 'lookup' | 'onChange' | 'account' | 'admin'>]: { type: 'call'; method: M; args: Parameters<Meng[M]> } }[Exclude<keyof Meng, 'lookup' | 'onChange' | 'account' | 'admin'>]
  | { [M in keyof Meng['account']]: { type: 'call'; method: `account.${M}`; args: Parameters<Meng['account'][M]> } }[keyof Meng['account']];

/** Without the `tabs` permission the panel sees a tab's id but not its URL, so it cannot tell which kind of surface the tab holds.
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
