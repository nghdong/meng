import type { Capture, LookupId, MengError, PageKey, PageRef } from '@meng/domain';
import type { Meng } from '@meng/client';
import type { Locale } from '@meng/ui/i18n';

/** The parts of a word lookup the popup opens one at a time. */
export type PopupTab = 'explanation' | 'translation' | 'dictionary';
/** `pinned`: the tab that stands first and opens by itself on every lookup and hover card; null shows only the word and its meaning.
 *  `mTipsLeft`: how many more times the tooltip beside the bloomed M shows; at 0 the M blooms without it. */
export interface ExtensionPrefs { snapToWord: boolean; locale: Locale; pinned: PopupTab | null; mTipsLeft: number }

/** A part of the options page that opens by itself when the page's URL ends with `#` and its name. */
export type OptionsSection = 'keys' | 'account' | 'lookup' | 'advanced';

/** The code a content script gives itself once the extension has been updated or reloaded under it: Chrome cut it off, so every call fails until the page reloads.
 *  Not a code of the server (`ERRORS`). */
export const EXTENSION_RELOADED = 'extension_reloaded';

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
  | { type: 'update' };

export type BackgroundNotice =
  | { type: 'marks_changed'; pages: PageKey[] | 'all' }
  | { type: 'prefs_changed'; prefs: ExtensionPrefs };

export type PageCall = { [M in Exclude<keyof Meng, 'lookup' | 'onChange' | 'account'>]: { type: 'call'; method: M; args: Parameters<Meng[M]> } }[Exclude<keyof Meng, 'lookup' | 'onChange' | 'account'>]
  | { [M in keyof Meng['account']]: { type: 'call'; method: `account.${M}`; args: Parameters<Meng['account'][M]> } }[keyof Meng['account']];

/** Without the `tabs` permission the panel sees a tab's id but not its URL, so it cannot tell which kind of surface the tab holds.
 *  A surface may get a request twice, so every request must be idempotent. 'focus' names an absolute target, never "next".
 *  'look_up_here' looks up the other place `occurrence` of a lookup's word; the surface runs it once per `requestId`. */
export type PanelRequest =
  | { type: 'page_state'; tabId: number }
  | { type: 'focus'; tabId: number; lookupId: LookupId; occurrence: number }
  | { type: 'look_up_here'; tabId: number; lookupId: LookupId; occurrence: number; requestId: string };
export interface PdfRequest { type: 'pdf_bytes'; url: string; offset: number; length: number }
/** The viewer asks every tab which PDF file it shows, to offer the files open in other tabs. A tab that shows no PDF file does not answer. */
export interface PdfTabRequest { type: 'pdf_tab' }
export interface PdfTab { url: string; title: string }
/** The slice is base64 because `sendMessage` carries only JSON. */
export interface PdfSlice { size: number; base64: string }

/** `places` is in page order. `here` says the place that was looked up is found and underlined; `others` counts the other places of the same word, which are not underlined
 *  by this lookup. `lookedUp` lists the other places (numbered from 1, as `occurrence`) that another lookup already covers. A lookup with neither is no longer on the page
 *  and is left out. */
export interface PageState {
  page: PageRef;
  places: Array<{ lookupId: LookupId; here: boolean; others: number; lookedUp: number[] }>;
  focused: { lookupId: LookupId; occurrence: number } | null;
}
export type SurfaceNotice = { type: 'page_state_changed' };

/** An error travels as a `MengError`, because `sendMessage` cannot carry a thrown error. */
export type Reply<T> = { ok: true; value: T } | { ok: false; error: MengError };
