/** The address a web page's lookups are kept under. A YouTube video is one page whatever else its address carries (the time it starts at, the playlist it is played
 *  from), so a word looked up in its subtitles is found again however the video is opened. */
export function pageAddress(href: string): string {
  if (!href.startsWith('https://www.youtube.com/watch?')) return href;
  const id = new URL(href).searchParams.get('v');
  return id === null ? href : `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`;
}
