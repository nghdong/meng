/**
 * Whether the side panel adds the note about files on this computer when the active tab gave no answer.
 * Chrome runs no extension on `file://` pages until "Allow access to file URLs" is on, and without the `tabs` permission
 * it hides the URL of a file tab, as of a `chrome://` page. So with the switch off, a silent tab with no URL may be a file.
 * With it on, a file page has the content script and answers, so the note would only show on `chrome://` pages: it stays hidden.
 */
export function fileHint(url: string | undefined, fileAccess: boolean): boolean {
  return !fileAccess && (url === undefined || url.startsWith('file:'));
}

/** Meng's own row on chrome://extensions, where the switch is. */
export const extensionSettingsUrl = (id: string): string => `chrome://extensions/?id=${id}`;

/** The switch as Chrome labels it, in the language of Chrome rather than of Meng. Chrome has no Vietnamese label other than this one. */
export const fileSwitchLabel = (chromeLanguage: string): 'panel.fileSwitchVi' | 'panel.fileSwitchEn' =>
  (chromeLanguage.toLowerCase().startsWith('vi') ? 'panel.fileSwitchVi' : 'panel.fileSwitchEn');
