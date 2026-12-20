/** A URL typed or pasted in the viewer, as the addresses to try in turn. One that names its scheme is tried as it is. One without
 *  (`example.com/file.pdf`) is tried with `https://` first, as Chrome's address bar does, then with `http://`; for this computer or an address on
 *  the local network, `http://` comes first. Empty text gives none. */
export function urlsOf(typed: string): string[] {
  const text = typed.trim();
  if (text === '') return [];
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(text) || /^(?:file|javascript|data|blob|about|chrome|mailto):/i.test(text)) return [text];
  const host = text.replace(/^\/\//, '').split(/[/?#]/)[0]!.replace(/:\d+$/, '').toLowerCase();
  const local = host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || /^(?:127|10|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.[\d.]+$/.test(host) || host.startsWith('[');
  const rest = text.replace(/^\/\//, '');
  return local ? [`http://${rest}`, `https://${rest}`] : [`https://${rest}`, `http://${rest}`];
}
