/** The side panel opens the PDF reader on the file of a tab with `viewer.html?file=<url>`; the reader reads that file from the tab that shows it, as it does for a file picked from its list of tabs. */
const PARAM = 'file';
/** Or on a file the user picked in the side panel, with `viewer.html?pick=<id>`: the handle is not text, so it crosses over a `BroadcastChannel` (`offerPicked`, `takePicked`). */
const PICK = 'pick';
const CHANNEL = 'meng-picked-pdf';
/** The panel answers for a minute; the reader waits five seconds for the answer once its page runs. */
const OFFER_MS = 60_000;
const TAKE_MS = 5_000;

export const viewerUrl = (file: string): string => `viewer.html?${new URLSearchParams({ [PARAM]: file })}`;

/** The file a reader page was opened on, or null when it was opened empty. */
export const viewerFileOf = (search: string): string | null => new URLSearchParams(search).get(PARAM);

export const pickedViewerUrl = (id: string): string => `viewer.html?${new URLSearchParams({ [PICK]: id })}`;
export const pickedOf = (search: string): string | null => new URLSearchParams(search).get(PICK);

type Ask = { ask: string };
type Give = { id: string; handle: FileSystemFileHandle };
const isAsk = (data: unknown): data is Ask => typeof data === 'object' && data !== null && typeof (data as Ask).ask === 'string';
const isGive = (data: unknown): data is Give => typeof data === 'object' && data !== null && typeof (data as Give).id === 'string' && (data as Give).handle instanceof FileSystemFileHandle;

/** Keeps the handle ready for the reader page that asks with the returned id. */
export function offerPicked(handle: FileSystemFileHandle): string {
  const id = crypto.randomUUID();
  const channel = new BroadcastChannel(CHANNEL);
  const timer = setTimeout(() => channel.close(), OFFER_MS);
  channel.onmessage = (event: MessageEvent<unknown>) => {
    if (!isAsk(event.data) || event.data.ask !== id) return;
    channel.postMessage({ id, handle } satisfies Give);
    clearTimeout(timer);
    channel.close();
  };
  return id;
}

/** The handle the side panel picked, or null when the panel is gone or never had it. */
export function takePicked(id: string): Promise<FileSystemFileHandle | null> {
  return new Promise((resolve) => {
    const channel = new BroadcastChannel(CHANNEL);
    const done = (handle: FileSystemFileHandle | null) => {
      clearTimeout(timer);
      channel.close();
      resolve(handle);
    };
    const timer = setTimeout(() => done(null), TAKE_MS);
    channel.onmessage = (event: MessageEvent<unknown>) => { if (isGive(event.data) && event.data.id === id) done(event.data.handle); };
    channel.postMessage({ ask: id } satisfies Ask);
  });
}
