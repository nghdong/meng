import { TRACKS_ANSWER, TRACKS_LEAVE, TRACKS_WANTED } from './tracks.ts';

/** Runs in the page's own world on YouTube, where the player's methods live. It does one thing: when Meng's subtitles ask, it says which caption tracks the player
 *  has for the video on screen. It reads nothing else, changes nothing, and stays idle until asked. Its answer is a string, the one thing that crosses to the
 *  extension's world unchanged, and the asker checks every field of it (`trackListOf`). */
interface PlayerResponse {
  videoDetails?: { videoId?: unknown; isLive?: unknown };
  captions?: { playerCaptionsTracklistRenderer?: { captionTracks?: Array<{ baseUrl?: unknown; languageCode?: unknown; kind?: unknown; isTranslatable?: unknown }> } };
}
const over = new AbortController();
document.dispatchEvent(new Event(TRACKS_LEAVE));
document.addEventListener(TRACKS_LEAVE, () => over.abort(), { once: true });
document.addEventListener(TRACKS_WANTED, () => {
  let answer = 'null';
  try {
    const player = document.getElementById('movie_player') as (HTMLElement & { getPlayerResponse?: () => PlayerResponse | undefined }) | null;
    const response = player?.getPlayerResponse?.();
    if (response?.videoDetails !== undefined) {
      answer = JSON.stringify({
        videoId: response.videoDetails.videoId, live: response.videoDetails.isLive === true,
        tracks: (response.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? [])
          .map((track) => ({ baseUrl: track.baseUrl, languageCode: track.languageCode, kind: track.kind ?? null, translatable: track.isTranslatable === true })),
      });
    }
  } catch {}
  document.dispatchEvent(new CustomEvent(TRACKS_ANSWER, { detail: answer }));
}, { signal: over.signal });
