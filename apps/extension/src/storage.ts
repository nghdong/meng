import type { ByokChoice, DevicePrefs, DeviceSecrets } from '@meng/client/extension';
import type { ProviderId, RemoteConfig } from '@meng/domain';
import { DEFAULT_LOCALE, localeOf } from '@meng/ui/i18n';
import type { PdfNote } from './pages/pdf/notes.ts';
import type { PdfFileState } from './pages/pdf/file-notes.ts';
import { fileKey, fileStateOf } from './pages/pdf/file-notes.ts';
import { inReadingOrder, notesKey, notesOf } from './pages/pdf/notes.ts';
import type { PdfView } from './pages/pdf/view.ts';
import { viewKey, viewOf } from './pages/pdf/view.ts';
import type { ErrorLogEntry, ExtensionPrefs, PopupTab, ReportOpening } from './protocol.ts';

export const KEYS = { extension: 'extensionPrefs', device: 'devicePrefs', byok: 'byokKey', byokKeys: 'byokKeys', config: 'remoteConfig', secrets: 'secrets', signInStep: 'signInStep', errorLog: 'errorLog' } as const;

/** The tooltip beside the bloomed M teaches the shortcut the first few times, then stays out of the way (Đông, 14/12/2026). */
export const M_TIPS = 5;
export const PDF_HINTS = 3;
export const DEFAULT_EXTENSION_PREFS: ExtensionPrefs = { snapToWord: true, locale: DEFAULT_LOCALE, pinned: 'explanation', mTipsLeft: M_TIPS, pdfHintsLeft: PDF_HINTS };
const POPUP_TABS: readonly unknown[] = ['explanation', 'translation', 'dictionary'] satisfies PopupTab[];
export const defaultDevicePrefs = (): DevicePrefs => ({ backendUrl: __MENG_BACKEND__, byok: [], aiForWords: true, reportUsage: true });
export const NO_SECRETS: DeviceSecrets = { origin: '', grant: null, guestToken: null };

const read = async <T>(key: string): Promise<T | undefined> => (await chrome.storage.local.get(key))[key] as T | undefined;
/** A pinned tab this version does not know falls back to the default. Keys this version does not know are dropped, such as `underlineAll` from before only the looked-up place was underlined, and the UI style from before Meng had one look. */
export const extensionPrefsOf = (stored: Partial<ExtensionPrefs> | undefined): ExtensionPrefs => {
  const merged = { ...DEFAULT_EXTENSION_PREFS, ...stored };
  const pinned = merged.pinned === null || POPUP_TABS.includes(merged.pinned) ? merged.pinned : DEFAULT_EXTENSION_PREFS.pinned;
  const countOf = (value: number, most: number): number => (Number.isInteger(value) ? Math.min(Math.max(value, 0), most) : most);
  return { snapToWord: merged.snapToWord, locale: localeOf(merged.locale), pinned, mTipsLeft: countOf(merged.mTipsLeft, M_TIPS), pdfHintsLeft: countOf(merged.pdfHintsLeft, PDF_HINTS) };
};
export const readExtensionPrefs = async (): Promise<ExtensionPrefs> => extensionPrefsOf(await read<Partial<ExtensionPrefs>>(KEYS.extension));
export const writeExtensionPrefs = async (patch: Partial<ExtensionPrefs>): Promise<void> => {
  await chrome.storage.local.set({ [KEYS.extension]: { ...(await readExtensionPrefs()), ...patch } });
};
export const countMTip = async (): Promise<void> => {
  const { mTipsLeft } = await readExtensionPrefs();
  if (mTipsLeft > 0) await writeExtensionPrefs({ mTipsLeft: mTipsLeft - 1 });
};
/** Before Gemini, `byok` held one provider or null. Read that as a list of zero or one. */
export const byokOf = (stored: unknown): ByokChoice[] => {
  if (stored === null || stored === undefined) return [];
  const list = Array.isArray(stored) ? stored as unknown[] : [stored];
  return list.flatMap((one) => (typeof one === 'object' && one !== null && typeof (one as ByokChoice).provider === 'string'
    ? [{ provider: (one as ByokChoice).provider, model: typeof (one as ByokChoice).model === 'string' ? (one as ByokChoice).model : null }] : []));
};
export const readDevicePrefs = async (): Promise<DevicePrefs> => {
  const stored = await read<Partial<DevicePrefs>>(KEYS.device);
  return { ...defaultDevicePrefs(), ...stored, byok: byokOf(stored?.byok) };
};
export const writeDevicePrefs = async (patch: Partial<DevicePrefs>): Promise<void> => {
  await chrome.storage.local.set({ [KEYS.device]: { ...(await readDevicePrefs()), ...patch } });
};
/** One key per provider. The key saved before Gemini, under `byokKey`, is the Anthropic key. */
export const readByokKeys = async (): Promise<Partial<Record<ProviderId, string>>> => {
  const legacy = await read<string>(KEYS.byok);
  return { ...(legacy === undefined ? {} : { anthropic: legacy }), ...(await read<Partial<Record<ProviderId, string>>>(KEYS.byokKeys)) };
};
export const readByokKey = async (provider: ProviderId): Promise<string | null> => (await readByokKeys())[provider] ?? null;
export const writeByokKeys = async (keys: Partial<Record<ProviderId, string>>): Promise<void> => {
  await chrome.storage.local.set({ [KEYS.byokKeys]: keys });
  await chrome.storage.local.remove(KEYS.byok);
};
export const readConfig = async (): Promise<RemoteConfig | null> => (await read<RemoteConfig>(KEYS.config)) ?? null;
export const readSecrets = async (): Promise<DeviceSecrets> => ({ ...NO_SECRETS, ...(await read<Partial<DeviceSecrets>>(KEYS.secrets)) });

/** PDF highlights and notes stay on this device, keyed by the file's fingerprint, until the reader saves them into the file itself (`pdf/save.ts`).
 *  They are not vault data: no sync, no export, and sign-out keeps them. */
export const readPdfNotes = async (fingerprint: string): Promise<PdfNote[]> => notesOf(await read<unknown>(notesKey(fingerprint)));
export const writePdfNotes = async (fingerprint: string, notes: readonly PdfNote[]): Promise<void> => {
  await chrome.storage.local.set({ [notesKey(fingerprint)]: [...notes].sort(inReadingOrder) });
};
/** Whether this device has saved notes into the file, so the next open reads them from the file before showing it. */
export const readPdfFile = async (fingerprint: string): Promise<PdfFileState | null> => fileStateOf(await read<unknown>(fileKey(fingerprint)));
export const writePdfFile = async (fingerprint: string, state: PdfFileState): Promise<void> => {
  await chrome.storage.local.set({ [fileKey(fingerprint)]: state });
};
export const readPdfView = async (fingerprint: string): Promise<PdfView> => viewOf(await read<unknown>(viewKey(fingerprint)));
export const writePdfView = async (fingerprint: string, view: PdfView): Promise<void> => {
  await chrome.storage.local.set({ [viewKey(fingerprint)]: view });
};
/** The views of several files in one read, for the pages shown in "Gần đây". */
export const readPdfViews = async (fingerprints: readonly string[]): Promise<Map<string, PdfView>> => {
  if (fingerprints.length === 0) return new Map();
  const stored = await chrome.storage.local.get(fingerprints.map(viewKey));
  return new Map(fingerprints.map((fingerprint) => [fingerprint, viewOf(stored[viewKey(fingerprint)])]));
};

/** The device's error log feeds the report page's "recent errors". Only the background writes it (`log_error`), one entry at a time, so no write is lost. */
export const ERROR_LOG = { size: 20, ms: 24 * 3_600_000 } as const;
export const errorLogOf = (stored: unknown, now: number): ErrorLogEntry[] => (Array.isArray(stored) ? stored as unknown[] : [])
  .filter((one): one is ErrorLogEntry => typeof one === 'object' && one !== null && typeof (one as ErrorLogEntry).code === 'string'
    && typeof (one as ErrorLogEntry).at === 'number' && typeof (one as ErrorLogEntry).surface === 'string')
  .filter((one) => one.at <= now && now - one.at < ERROR_LOG.ms)
  .slice(-ERROR_LOG.size);
export const readErrorLog = async (now = Date.now()): Promise<ErrorLogEntry[]> => errorLogOf(await read<unknown>(KEYS.errorLog), now);
export const appendErrorLog = async (entry: ErrorLogEntry): Promise<void> => {
  await chrome.storage.local.set({ [KEYS.errorLog]: errorLogOf([...await readErrorLog(entry.at), entry], entry.at) });
};
/** An opening waits in `chrome.storage.session`, which content scripts cannot read, until the report page it names takes it.
 *  Taking removes it there, so openings do not pile up in the session quota. The page keeps its copy in its own `sessionStorage`, so a reload still finds it. */
export const openingKey = (id: string): string => `reportOpening:${id}`;
export const takeReportOpening = async (id: string): Promise<ReportOpening | null> => {
  const key = openingKey(id);
  const kept = sessionStorage.getItem(key);
  if (kept !== null) return JSON.parse(kept) as ReportOpening;
  const found = (await chrome.storage.session.get(key))[key] as ReportOpening | undefined;
  if (found === undefined) return null;
  sessionStorage.setItem(key, JSON.stringify(found));
  await chrome.storage.session.remove(key);
  return found;
};
export const putReportOpening = async (id: string, opening: ReportOpening): Promise<void> => {
  await chrome.storage.session.set({ [openingKey(id)]: opening });
};
