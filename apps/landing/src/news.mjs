// What is new in Meng, on the landing: the "Chữ ở đâu, Meng tra ở đó" block of the home page and the /co-gi-moi page.
// Both are built from the list the extension reads (`@meng/ui/whats-new`) and its texts in `MESSAGES`, so the landing and the side panel's "Có gì mới" say the
// same thing. The shortcuts come from the extension's manifest. Texts only the landing shows are in `LANDING` below, in both languages.
import { readFileSync } from 'node:fs';
import { MESSAGES } from '@meng/ui/i18n';
import { DEMO_CSS, DEMO_HTML, FEATURES, PLACES, PRACTICE_IMAGE, RELEASES, latestRelease } from '@meng/ui/whats-new';

const STORE = 'https://chromewebstore.google.com/detail/akgeekfdaeghhjnjcdbfoggoomdbhnkh';

export const LANDING = {
  vi: {
    'wn.nav': 'Có gì mới',
    'wn.marquee': 'Mới: tra chữ trong ảnh, phụ đề YouTube trọn câu, tra nhanh ở bất cứ đâu',
    'wn.placesLabel': 'Chọn nơi có chữ tiếng Anh',
    'wn.allNews': 'Xem mọi thứ mới qua từng bản',
    'wn.pageTitle': 'Có gì mới · Meng',
    'wn.pageOver': 'Có gì mới',
    'wn.pageLead': 'Mỗi bản một khối, mới nhất ở trên. Khỏi đọc gì cả: nhìn hình là biết làm gì.',
    'wn.practiceTitle': 'Thử ngay trên ảnh này',
    'wn.practiceSay': 'Trỏ chuột vào ảnh, bấm {key}, rồi nhấp đúp vào chữ <b>unshakable</b>.',
    'wn.practiceAlt': 'Ảnh có dòng chữ tiếng Anh: Small steps, taken every day, build unshakable confidence.',
    'wn.practiceNoExt': 'Chưa có Meng? Thêm vào Chrome rồi quay lại đây.',
    'wn.watch': 'Mở một video có phụ đề',
    'wn.quickNote': 'Trong Chrome có Meng, bấm phím này ở đâu cũng được.',
    'wn.end': 'Chưa có Meng?',
    'wn.endText': 'Miễn phí, không quảng cáo, không cần đăng ký.',
    'wn.add': 'Thêm vào Chrome',
    'wn.home': 'Trang chủ',
    'wn.privacy': 'Quyền riêng tư',
    'wn.foot': 'Tra từ tiếng Anh, giải thích bằng tiếng Việt. Miễn phí.',
    'wn.langLabel': 'Ngôn ngữ',
    'wn.navLabel': 'Chính',
  },
  en: {
    'wn.nav': 'What\'s new',
    'wn.marquee': 'New: words in images, whole-sentence YouTube subtitles, quick lookup anywhere',
    'wn.placesLabel': 'Choose where the English is',
    'wn.allNews': 'See everything new, version by version',
    'wn.pageTitle': 'What\'s new · Meng',
    'wn.pageOver': 'What\'s new',
    'wn.pageLead': 'One block per version, newest on top. Nothing to read: the pictures show what to do.',
    'wn.practiceTitle': 'Try it on this image',
    'wn.practiceSay': 'Point at the image, press {key}, then double-click the word <b>unshakable</b>.',
    'wn.practiceAlt': 'An image with English text: Small steps, taken every day, build unshakable confidence.',
    'wn.practiceNoExt': 'No Meng yet? Add it to Chrome, then come back here.',
    'wn.watch': 'Open a video with subtitles',
    'wn.quickNote': 'With Meng in Chrome, this key works anywhere.',
    'wn.end': 'No Meng yet?',
    'wn.endText': 'Free, no ads, no sign-up.',
    'wn.add': 'Add to Chrome',
    'wn.home': 'Home',
    'wn.privacy': 'Privacy',
    'wn.foot': 'Look up English, explained in Vietnamese. Free.',
    'wn.langLabel': 'Language',
    'wn.navLabel': 'Main',
  },
};

const esc = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const bold = (text) => esc(text).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
const ic = (name, size = '') => `<svg class="i${size ? ` i--${size}` : ''}" aria-hidden="true"><use href="#i-${name}"/></svg>`;

/** The shortcuts of the manifest, as each system writes them: Mac glues its symbols (⌥M) and spells big keys in words (Option + M), Windows joins with +. */
export function shortcuts(manifest) {
  const mac = { Alt: '⌥', Command: '⌘', Ctrl: '⌃', MacCtrl: '⌃', Shift: '⇧' };
  const macWord = { Alt: 'Option', Command: 'Cmd', Ctrl: 'Ctrl', MacCtrl: 'Control', Shift: 'Shift' };
  const out = {};
  for (const [name, command] of Object.entries(manifest.commands ?? {})) {
    const win = command.suggested_key?.default;
    if (!win) continue;
    const onMac = (command.suggested_key.mac ?? win).split('+');
    out[name] = {
      win: win, winBig: win.split('+').join(' + '),
      mac: onMac.map((part) => mac[part] ?? part).join(''), macBig: onMac.map((part) => macWord[part] ?? part).join(' + '),
    };
  }
  return out;
}

/** Texts in one language: the landing's own and the catalog's, by key. */
function texts(lang) {
  const all = { ...MESSAGES[lang], ...LANDING[lang] };
  return (key, params = {}) => {
    const text = all[key];
    if (text === undefined) throw new Error(`no text ${key} in ${lang}`);
    return text.replace(/\{(\w+)\}/g, (whole, name) => (name in params ? params[name] : whole));
  };
}

export function newsParts(manifest) {
  const keys = shortcuts(manifest);
  const en = {};
  /** A text in Vietnamese on the page, its English in `en`. `html` makes the text from a translator, so both languages are built the same way. */
  const say = (key, html = (t) => esc(t(key))) => {
    en[key] = html(texts('en'));
    return `<span data-i18n="${key}">${html(texts('vi'))}</span>`;
  };
  const keyCap = (feature, big = false) => {
    if (feature.key === 'm') return '<b class="wn-m" aria-label="M">M</b>';
    if (feature.key === null) return null;
    const key = keys[feature.key.command];
    if (!key) throw new Error(`the manifest has no key for ${feature.key.command}`);
    return big ? `<span class="wn-bigkey" data-key="${feature.key.command}" data-big>${esc(key.winBig)}</span>` : `<kbd class="wn-k" data-key="${feature.key.command}">${esc(key.win)}</kbd>`;
  };
  const how = (feature) => say(feature.how, (t) => esc(t(feature.how, { key: '\u0000' })).replace('\u0000', keyCap(feature) ?? ''));
  const bigKey = (feature) => {
    if (feature.key !== null && feature.key !== 'm') return keyCap(feature, true);
    return `<span class="wn-bigkey">${feature.key === 'm' ? '<b class="wn-m">M</b>' : ''}${say(feature.keyLabel)}</span>`;
  };
  const isNew = new Set(latestRelease().features);
  const sticker = (cls = '') => `<span class="m-badge wn-new ${cls}">${say('news.newBadge')}</span>`;
  const win = (feature, cls = '') => `<div class="m-window wn-win ${cls}" aria-hidden="true"><div class="m-window__bar"><i></i><i></i><i></i><span class="l-demo__tab"><b>${say(feature.bar)}</b></span></div><div class="wn-stage">${DEMO_HTML[feature.id]}</div></div>`;

  const places = `<section class="wn-places" id="o-dau" data-section="places" aria-labelledby="places-h">
  <div class="l-wrap">
    <h2 class="m-display" id="places-h">${say('news.places')}</h2>
    <div class="wn-choose" role="group" data-i18n-attr="aria-label:wn.placesLabel" aria-label="${esc(LANDING.vi['wn.placesLabel'])}">
      ${PLACES.map((id, at) => `<button type="button" class="wn-place" aria-pressed="${at === 1}" data-place="${id}">${say(FEATURES[id].label)}${isNew.has(id) ? sticker() : ''}</button>`).join('\n      ')}
    </div>
    ${PLACES.map((id, at) => {
      const feature = FEATURES[id];
      return `<div class="wn-show" data-show="${id}"${at === 1 ? '' : ' hidden'}>
      ${win(feature)}
      <div class="wn-show__side">
        <div class="wn-show__key">${bigKey(feature)}</div>
        <div class="wn-bird"><img src="img/chim-lac-normal-m.svg" width="84" height="84" alt=""><p class="wn-bubble">${how(feature)}</p></div>
      </div>
    </div>`;
    }).join('\n    ')}
    <a class="m-btn wn-all" href="/co-gi-moi">${say('wn.allNews')}${ic('arrow')}</a>
  </div>
</section>`;

  const nav = `<a class="m-btn m-btn--ghost wn-navnew" href="/co-gi-moi">${say('wn.nav')}${sticker()}</a>`;
  const menu = `<a class="l-menu__link" href="/co-gi-moi">${say('wn.nav')}${sticker()}</a>`;
  en['wn.marquee'] = LANDING.en['wn.marquee'];
  en['wn.placesLabel'] = LANDING.en['wn.placesLabel'];
  const homeEn = { ...en };
  for (const key of Object.keys(en)) delete en[key];
  const release = latestRelease();
  const tryLink = (feature) => {
    if (feature.id === 'image') return `<a class="m-btn m-btn--primary" href="#${PRACTICE_IMAGE}">${say('news.try')}${ic('arrow')}</a>`;
    if (feature.try !== null && typeof feature.try === 'object') return `<a class="m-btn m-btn--primary" href="${esc(feature.try.url)}" target="_blank" rel="noopener">${say('wn.watch')}${ic('ext')}</a>`;
    return `<p class="wn-row__note">${say('wn.quickNote')}</p>`;
  };
  const rows = release.features.map((id, at) => {
    const feature = FEATURES[id];
    return `<article class="x-row${at % 2 ? ' x-row--flip' : ''} wn-row" id="tinh-nang-${id}">
      <div class="x-row__text">
        <span class="m-badge m-sticker m-badge--yellow ${at % 2 ? 'x-tilt-r' : 'x-tilt-l'}">${say(feature.label)}</span>
        <h3>${say(feature.title)}</h3>
        <p>${how(feature)}</p>
        ${feature.note === null ? '' : `<p class="wn-row__soft">${say(feature.note)}</p>`}
        <div class="wn-row__do">${bigKey(feature)}${tryLink(feature)}</div>
      </div>
      <div class="x-row__art">${win(feature, 'x-win')}</div>
    </article>`;
  }).join('\n    ');
  const practice = `<div class="wn-practice" id="${PRACTICE_IMAGE}">
      <h3 class="wn-practice__h">${say('wn.practiceTitle')}</h3>
      <figure class="wn-practice__img"><img src="img/${PRACTICE_IMAGE}.png" width="880" height="440" data-i18n-attr="alt:wn.practiceAlt" alt="${esc(LANDING.vi['wn.practiceAlt'])}"></figure>
      <div class="wn-bird"><img src="img/chim-lac-happy-m.svg" width="84" height="84" alt=""><p class="wn-bubble">${say('wn.practiceSay', (tr) => tr('wn.practiceSay', { key: keyCap(FEATURES.image) }))}<br><small>${say('wn.practiceNoExt')}</small></p></div>
    </div>`;
  en['wn.practiceAlt'] = LANDING.en['wn.practiceAlt'];
  const also = (one) => (one.also.length === 0 ? '' : `<div class="wn-also"><h3>${say('news.alsoNew')}</h3><ul>${one.also.map((key) => `<li class="wn-chip">${ic('check')}${say(key)}</li>`).join('')}</ul></div>`);
  const CARD_ICONS = { bulb: 'bulb', pointer: 'pointer', mail: 'note', image: 'sparkles', file: 'file-text', panel: 'panel', pencil: 'pencil', undo: 'undo', captions: 'captions', window: 'search', trash: 'trash' };
  const idOf = (one) => `ban-${one.version.replace(/\./g, '-')}`;
  const heading = (one) => {
    const newest = one === RELEASES[0];
    return `<h2 class="wn-ver${newest ? '' : ' wn-ver--old'}" id="${idOf(one)}-h">${say(`news.releaseLabel:${one.version}`, (tr) => esc(tr('news.releaseLabel', { version: one.version, date: tr(one.date) })))}${newest ? `<span class="m-badge wn-new">${say('news.latest')}</span>` : ''}</h2>`;
  };
  /** The newest release with features shows them large, with the practice image; every other one shows its cards. */
  const block = (one) => (one === release
    ? `<section class="wn-rel x-feat" id="${idOf(one)}" aria-labelledby="${idOf(one)}-h">
  <div class="l-wrap">
    ${heading(one)}
    ${rows}
    ${practice}
    ${also(one)}
  </div>
</section>`
    : `<section class="wn-rel wn-rel--old" id="${idOf(one)}" aria-labelledby="${idOf(one)}-h">
  <div class="l-wrap">
    ${heading(one)}
    <ul class="wn-cards">${one.cards.map((card) => `<li class="m-card wn-card"><span class="wn-card__ic">${ic(CARD_ICONS[card.icon])}</span><h3>${say(card.title)}</h3><p>${say(card.text)}</p></li>`).join('')}</ul>
    ${also(one)}
  </div>
</section>`);
  const hero = say('news.hero', (tr) => esc(tr('news.hero', { count: release.features.length })));
  const page = RELEASES.map(block).join('\n');
  en['wn.pageTitle'] = LANDING.en['wn.pageTitle'];
  en.title = LANDING.en['wn.pageTitle'];
  return { places, nav, menu, homeEn, page, hero, pageEn: { ...LANDING.en, ...en }, keys, css: DEMO_CSS };
}

export function readManifest(root) {
  return JSON.parse(readFileSync(`${root}../extension/manifest.json`, 'utf8'));
}

export { STORE };
