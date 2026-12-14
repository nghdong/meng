/** The side panel opens the PDF reader on the file of a tab with `viewer.html?file=<url>`; the reader reads that file from the tab that shows it, as it does for a file picked from its list of tabs. */
const PARAM = 'file';

export const viewerUrl = (file: string): string => `viewer.html?${new URLSearchParams({ [PARAM]: file })}`;

/** The file a reader page was opened on, or null when it was opened empty. */
export const viewerFileOf = (search: string): string | null => new URLSearchParams(search).get(PARAM);
