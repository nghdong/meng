import type { MessageKey } from './i18n.ts';

/** What Meng tells its readers is new: one list read by the extension (the hint at the foot of the lookup card, "Có gì mới" in the side panel) and by the landing
 *  (the "Chữ ở đâu, Meng tra ở đó" block and the /co-gi-moi page), so the two never say different things. Every text is a key of `MESSAGES`, in both languages.
 *  A new release adds an entry at the top of `RELEASES`; an extension that updates to a version at or above it hints its features once (`apps/extension/src/news.ts`). */

/** A place Meng looks things up, or a way to do it. `web` and `pdf` are older; the others came with 0.4.0. */
export type FeatureId = 'web' | 'image' | 'youtube' | 'quick' | 'pdf' | 'fields';
/** How a feature is started: a command of the extension's manifest, whose key the reader may have changed. */
export type FeatureKey = { command: 'look-up' | 'quick-lookup' } | null;
/** Where "Thử ngay" goes: a page (the practice image on the landing, a video with English captions), the quick lookup window, or Meng PDF. */
export type FeatureTry = { url: string } | 'quick' | 'pdf' | null;

export interface Feature {
  id: FeatureId;
  /** The short name of the place on the landing's chooser. */
  label: MessageKey;
  title: MessageKey;
  /** One sentence on how, with `{key}` where the key goes. */
  how: MessageKey;
  /** One more sentence, on the landing only. */
  note: MessageKey | null;
  /** The words after "Mới:" in the lookup card. */
  hint: MessageKey | null;
  /** The bird's line at the foot of the side panel's word list, `**bold**` marked. */
  say: MessageKey | null;
  /** "Bạn có biết?" in the lookup card, a week on, for a feature never used. `**bold**` marked. */
  tip: MessageKey | null;
  /** The title bar of the window around its picture on the landing. */
  bar: MessageKey;
  key: FeatureKey;
  /** What the big key on the landing says when the feature has no shortcut. */
  keyLabel: MessageKey | null;
  try: FeatureTry;
}

export const LANDING_URL = 'https://meng.nguyenhuydong.com';
export const NEWS_URL = `${LANDING_URL}/co-gi-moi`;
/** The anchor of the practice image on the "Có gì mới" page: a real picture with English text, so Meng reads it there for real. */
export const PRACTICE_IMAGE = 'chu-trong-anh';
/** A talk with English captions typed by people, so whole sentences show from the first second. */
export const PRACTICE_VIDEO = 'https://www.youtube.com/watch?v=arj7oStGLkU';

export const FEATURES: Record<FeatureId, Feature> = {
  web: {
    id: 'web', label: 'news.web.label', title: 'news.web.title', how: 'news.web.how', note: null, hint: null, say: null, tip: null, bar: 'news.web.bar',
    key: null, keyLabel: 'news.web.key', try: null,
  },
  image: {
    id: 'image', label: 'news.image.label', title: 'news.image.title', how: 'news.image.how', note: 'news.image.note', hint: 'news.image.hint', say: 'news.image.say',
    tip: 'news.image.tip', bar: 'news.image.bar', key: { command: 'look-up' }, keyLabel: null, try: { url: `${NEWS_URL}#${PRACTICE_IMAGE}` },
  },
  youtube: {
    id: 'youtube', label: 'news.youtube.label', title: 'news.youtube.title', how: 'news.youtube.how', note: 'news.youtube.note', hint: 'news.youtube.hint',
    say: 'news.youtube.say', tip: 'news.youtube.tip', bar: 'news.youtube.bar', key: null, keyLabel: 'news.youtube.key', try: { url: PRACTICE_VIDEO },
  },
  quick: {
    id: 'quick', label: 'news.quick.label', title: 'news.quick.title', how: 'news.quick.how', note: 'news.quick.note', hint: 'news.quick.hint', say: 'news.quick.say',
    tip: 'news.quick.tip', bar: 'news.quick.bar', key: { command: 'quick-lookup' }, keyLabel: null, try: 'quick',
  },
  pdf: {
    id: 'pdf', label: 'news.pdf.label', title: 'news.pdf.title', how: 'news.pdf.how', note: null, hint: null, say: 'news.pdf.say', tip: 'news.pdf.tip',
    bar: 'news.pdf.bar', key: null, keyLabel: 'news.pdf.key', try: 'pdf',
  },
  fields: {
    id: 'fields', label: 'news.fields.title', title: 'news.fields.title', how: 'news.fields.how', note: null, hint: null, say: null, tip: null,
    bar: 'news.fields.title', key: null, keyLabel: null, try: null,
  },
};

/** One version told to readers. The newest is first. `features` are its big new things, in the order the card hints them; `also` the smaller ones;
 *  `cards` what a version shows on the landing in place of features: an older one, or one that makes better what Meng already did. The extension hints
 *  nothing about a version with no `features`. */
export interface Release {
  version: string;
  date: MessageKey;
  features: FeatureId[];
  also: MessageKey[];
  cards: Array<{ icon: 'bulb' | 'pointer' | 'mail' | 'image' | 'file' | 'panel' | 'pencil' | 'undo' | 'captions' | 'window' | 'trash' | 'again'; title: MessageKey; text: MessageKey }>;
}

export const RELEASES: readonly Release[] = [
  {
    version: '0.6.1', date: 'news.r061.date', features: [], also: ['news.r061.also.group', 'news.r061.also.esc'],
    cards: [
      { icon: 'pointer', title: 'news.r061.triple', text: 'news.r061.tripleText' },
      { icon: 'again', title: 'news.r061.list', text: 'news.r061.listText' },
      { icon: 'bulb', title: 'news.r061.lone', text: 'news.r061.loneText' },
    ],
  },
  {
    version: '0.6.0', date: 'news.r060.date', features: [], also: ['news.r060.also.fullscreen', 'news.r060.also.reset', 'news.r060.also.tidy'],
    cards: [
      { icon: 'captions', title: 'news.r060.video', text: 'news.r060.videoText' },
      { icon: 'pencil', title: 'news.r060.say', text: 'news.r060.sayText' },
      { icon: 'bulb', title: 'news.r060.payer', text: 'news.r060.payerText' },
    ],
  },
  {
    version: '0.5.4', date: 'news.r054.date', features: [], also: ['news.r054.also.dot', 'news.r054.also.hyphen'],
    cards: [
      { icon: 'captions', title: 'news.r054.whole', text: 'news.r054.wholeText' },
      { icon: 'again', title: 'news.r054.update', text: 'news.r054.updateText' },
      { icon: 'bulb', title: 'news.r054.light', text: 'news.r054.lightText' },
    ],
  },
  {
    version: '0.5.3', date: 'news.r053.date', features: [], also: ['news.r053.also.float', 'news.r053.also.tune'],
    cards: [
      { icon: 'pointer', title: 'news.r053.dot', text: 'news.r053.dotText' },
      { icon: 'file', title: 'news.r053.pdf', text: 'news.r053.pdfText' },
      { icon: 'bulb', title: 'news.r053.seen', text: 'news.r053.seenText' },
    ],
  },
  {
    version: '0.5.2', date: 'news.r052.date', features: [], also: [],
    cards: [
      { icon: 'pointer', title: 'news.r052.passage', text: 'news.r052.passageText' },
      { icon: 'window', title: 'news.r052.card', text: 'news.r052.cardText' },
      { icon: 'panel', title: 'news.r052.fold', text: 'news.r052.foldText' },
    ],
  },
  {
    version: '0.5.1', date: 'news.r051.date', features: [], also: [],
    cards: [
      { icon: 'pointer', title: 'news.r051.hover', text: 'news.r051.hoverText' },
      { icon: 'image', title: 'news.r051.image', text: 'news.r051.imageText' },
      { icon: 'trash', title: 'news.r051.ask', text: 'news.r051.askText' },
    ],
  },
  {
    version: '0.5.0', date: 'news.r050.date', features: [], also: ['news.r050.also.mail', 'news.r050.also.image', 'news.r050.also.marks'],
    cards: [
      { icon: 'file', title: 'news.r050.scan', text: 'news.r050.scanText' },
      { icon: 'pencil', title: 'news.r050.notes', text: 'news.r050.notesText' },
      { icon: 'undo', title: 'news.r050.undo', text: 'news.r050.undoText' },
      { icon: 'captions', title: 'news.r050.youtube', text: 'news.r050.youtubeText' },
      { icon: 'window', title: 'news.r050.quick', text: 'news.r050.quickText' },
      { icon: 'trash', title: 'news.r050.erase', text: 'news.r050.eraseText' },
    ],
  },
  {
    version: '0.4.0', date: 'news.r040.date', features: ['image', 'youtube', 'quick'],
    also: ['news.fields.title', 'news.r040.also.pdf', 'news.r040.also.panel', 'news.r040.also.dot', 'news.r040.also.light'], cards: [],
  },
  {
    version: '0.3.0', date: 'news.r030.date', features: [], also: [],
    cards: [
      { icon: 'bulb', title: 'news.r030.source', text: 'news.r030.sourceText' },
      { icon: 'pointer', title: 'news.r030.dot', text: 'news.r030.dotText' },
      { icon: 'mail', title: 'news.r030.report', text: 'news.r030.reportText' },
    ],
  },
  {
    version: '0.2.0', date: 'news.r020.date', features: [], also: [],
    cards: [
      { icon: 'image', title: 'news.r020.look', text: 'news.r020.lookText' },
      { icon: 'file', title: 'news.r020.pdf', text: 'news.r020.pdfText' },
      { icon: 'panel', title: 'news.r020.recall', text: 'news.r020.recallText' },
    ],
  },
];

/** The places of the landing's "Chữ ở đâu, Meng tra ở đó", in order. */
export const PLACES: readonly FeatureId[] = ['web', 'image', 'youtube', 'pdf', 'quick'];
/** The older features the side panel offers under "Có thể bạn chưa thử", and the card may tip a week on. */
export const OLDER: readonly FeatureId[] = ['pdf', 'fields'];

/** The newest release that has features to tell. */
export const latestRelease = (): Release => RELEASES.find((release) => release.features.length > 0)!;
/** Whether one dotted version is above another: `0.10.0` is above `0.9.1`. */
export const versionAbove = (a: string, b: string): boolean => {
  const parts = (text: string): number[] => text.split('.').map((part) => Number.parseInt(part, 10) || 0);
  const [x, y] = [parts(a), parts(b)];
  for (let at = 0; at < Math.max(x.length, y.length); at++) if ((x[at] ?? 0) !== (y[at] ?? 0)) return (x[at] ?? 0) > (y[at] ?? 0);
  return false;
};

/** The little looping pictures of each feature, the same on the side panel and the landing. They are plain HTML with English sample text, an illustration of a page,
 *  not interface text. `DEMO_CSS` styles them under `.wn-d`; with reduced motion they hold their finished frame. */
export const DEMO_HTML: Record<Exclude<FeatureId, 'fields'>, string> = {
  web: '<div class="wn-d wn-d-web" aria-hidden="true">“We showed how <span class="sel">resilient</span><i class="mdot"></i> this team is,” the captain said after the final whistle.</div>',
  image: '<div class="wn-d wn-d-img" aria-hidden="true"><span class="bx">Small</span> <span class="bx">steps</span> <span class="bx">build</span><br><span class="bx pk">unshakable</span> <span class="bx">confidence.</span></div>',
  youtube: '<div class="wn-d wn-d-yt" aria-hidden="true"><div class="cap"><span class="s1">Few fans had anticipated</span> <span class="s2">what came next:</span> <span class="s3">a relentless press.</span></div><div class="bar"><i></i></div><div class="ctl"><b class="pl"></b><span>1:12</span><b class="mb">M</b><b class="cc"></b></div></div>',
  quick: '<div class="wn-d wn-d-q" aria-hidden="true"><div class="win"><div class="in"><i class="lens"></i><span class="ty"><mark>serendipity</mark></span><i class="cr"></i></div><div class="rs"><b>serendipity</b><span>sự tình cờ may mắn</span></div></div></div>',
  pdf: '<div class="wn-d wn-d-pdf" aria-hidden="true"><div class="pg"><i></i><i></i><i class="hl"></i><i></i><i class="sh"></i></div><div class="pg"><i></i><i class="sh"></i><i></i><i></i></div></div>',
};

export const DEMO_CSS = `
.wn-d { position: relative; display: block; height: 118px; overflow: hidden; }
.wn-d-web { padding: 22px 20px; background: #fff; font: 17px/1.7 Georgia, 'Times New Roman', serif; color: #1b1b1b; }
.wn-d-web .sel { background: #2f5fd0; color: #fff; border-radius: 2px; padding: 0 2px; }
.wn-d-web .mdot { display: inline-block; width: 10px; height: 10px; margin-left: 3px; border-radius: 50%; background: #c62a1a; box-shadow: 0 0 0 1.5px #fff, 0 1px 3px rgba(31,11,5,.4); vertical-align: -1px; }
.wn-d-img { padding: 20px 18px; background: linear-gradient(135deg, #1f3f5c, #2c6a70); color: #f6efe2; font: 700 17px/1.6 Georgia, 'Times New Roman', serif; }
.wn-d-img .bx { border-radius: 3px; outline: 1.5px dashed rgba(255,255,255,.72); outline-offset: 1px; }
.wn-d-img .pk { background: rgba(255,255,255,.16); text-decoration: underline wavy #ff8a7a; text-decoration-thickness: 1.5px; text-underline-offset: 4px; }
.wn-d-yt { background: radial-gradient(circle at 28% 30%, #5b4133, #1b1411 72%); }
.wn-d-yt .cap { position: absolute; left: 50%; translate: -50% 0; bottom: 34px; width: max-content; max-width: 92%; padding: 4px 9px; border-radius: 6px; background: rgba(8,8,8,.78);
  font: 600 12.5px/17px system-ui, sans-serif; text-align: center; color: #fff; }
.wn-d-yt .cap span { color: rgba(255,255,255,.5); }
.wn-d-yt .cap .s2 { color: #fff; }
.wn-d-yt .bar { position: absolute; left: 8px; right: 8px; bottom: 24px; height: 2px; background: rgba(255,255,255,.28); }
.wn-d-yt .bar i { display: block; width: 38%; height: 100%; background: #e53935; }
.wn-d-yt .ctl { position: absolute; left: 10px; right: 10px; bottom: 4px; height: 18px; display: flex; align-items: center; gap: 8px; color: #fff; font: 600 10px/1 system-ui, sans-serif; }
.wn-d-yt .pl { width: 0; height: 0; border-left: 8px solid #fff; border-top: 5px solid transparent; border-bottom: 5px solid transparent; }
.wn-d-yt .cc { width: 13px; height: 10px; border: 1.5px solid #fff; border-radius: 2px; }
.wn-d-yt .mb { display: grid; place-items: center; width: 16px; height: 16px; margin-left: auto; border-radius: 50%; background: #c62a1a; box-shadow: 0 0 0 1.5px #fff; font: 800 9px/1 system-ui, sans-serif; }
.wn-d-q { background: #d8cfbf; }
.wn-d-q .win { position: absolute; left: 18px; right: 74px; top: 16px; padding: 8px; border-radius: 10px; background: #f3eee6; border: 1px solid #cfc2ae; box-shadow: 0 8px 20px rgba(31,11,5,.2); }
.wn-d-q .in { display: flex; align-items: center; gap: 6px; height: 28px; padding: 0 8px; border-radius: 7px; background: #fff; border: 1px solid #958470; font: 600 13px/1 system-ui, sans-serif; color: #1f0b05; }
.wn-d-q .lens { flex: none; width: 9px; height: 9px; border: 2px solid #5c3a2a; border-radius: 50%; }
.wn-d-q .ty { display: inline-block; overflow: hidden; white-space: nowrap; max-width: 84px; }
.wn-d-q mark { background: #ffe27a; color: #1f0b05; border-radius: 2px; padding: 1px; }
.wn-d-q .cr { width: 1.5px; height: 14px; background: #1f0b05; margin-left: -4px; }
.wn-d-q .rs { display: flex; flex-direction: column; margin-top: 7px; padding: 6px 9px; border-radius: 7px; background: #fff; border: 1px solid #e4dacb; font: 500 12px/16px system-ui, sans-serif; color: #5c3a2a; }
.wn-d-q .rs b { font: 800 13px/17px system-ui, sans-serif; color: #1f0b05; }
.wn-d-pdf { display: flex; justify-content: center; gap: 10px; padding: 14px 0 0; background: #8b8177; }
.wn-d-pdf .pg { width: 38%; height: 130px; padding: 12px 10px; background: #fff; border-radius: 2px; display: flex; flex-direction: column; gap: 8px; }
.wn-d-pdf .pg i { height: 5px; border-radius: 2px; background: #d9d2c5; }
.wn-d-pdf .pg .sh { width: 60%; }
.wn-d-pdf .pg .hl { background: #ffd23f; }
@media (prefers-reduced-motion: no-preference) {
  @keyframes wn-box { 0%, 20% { outline-color: transparent; } 28%, 92% { outline-color: rgba(255,255,255,.72); } 100% { outline-color: transparent; } }
  @keyframes wn-pick { 0%, 52% { background: transparent; text-decoration-color: transparent; } 60%, 92% { background: rgba(255,255,255,.16); text-decoration-color: #ff8a7a; } 100% { background: transparent; text-decoration-color: transparent; } }
  @keyframes wn-s1 { 0%, 30% { color: #fff; } 36%, 100% { color: rgba(255,255,255,.5); } }
  @keyframes wn-s2 { 0%, 30% { color: rgba(255,255,255,.5); } 36%, 64% { color: #fff; } 70%, 100% { color: rgba(255,255,255,.5); } }
  @keyframes wn-s3 { 0%, 64% { color: rgba(255,255,255,.5); } 70%, 100% { color: #fff; } }
  @keyframes wn-bar { from { width: 30%; } to { width: 46%; } }
  @keyframes wn-type { 0%, 22% { max-width: 0; } 48%, 100% { max-width: 84px; } }
  @keyframes wn-rs { 0%, 54% { opacity: 0; translate: 0 4px; } 62%, 100% { opacity: 1; translate: 0 0; } }
  @keyframes wn-blink { 50% { opacity: 0; } }
  @keyframes wn-sel { 0%, 18% { background: transparent; color: inherit; } 26%, 100% { background: #2f5fd0; color: #fff; } }
  @keyframes wn-dot { 0%, 30% { opacity: 0; scale: .4; } 38%, 100% { opacity: 1; scale: 1; } }
  .wn-d-img .bx { animation: wn-box 6s ease-in-out infinite; }
  .wn-d-img .pk { animation: wn-box 6s ease-in-out infinite, wn-pick 6s ease-in-out infinite; }
  .wn-d-yt .cap .s1 { animation: wn-s1 6s linear infinite; }
  .wn-d-yt .cap .s2 { animation: wn-s2 6s linear infinite; }
  .wn-d-yt .cap .s3 { animation: wn-s3 6s linear infinite; }
  .wn-d-yt .bar i { animation: wn-bar 6s linear infinite; }
  .wn-d-q .ty { animation: wn-type 6s steps(11) infinite; }
  .wn-d-q .cr { animation: wn-blink 1s steps(1) infinite; }
  .wn-d-q .rs { animation: wn-rs 6s ease-out infinite; }
  .wn-d-web .sel { animation: wn-sel 6s ease-out infinite; }
  .wn-d-web .mdot { animation: wn-dot 6s ease-out infinite; }
}`;
