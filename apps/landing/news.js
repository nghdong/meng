/* What is new in Meng, on the landing: the place chooser of "Chữ ở đâu, Meng tra ở đó", each key written the way the reader's machine writes it, and the
   language switch of the /co-gi-moi page (the home page has its own, in landing.js). Built pages set window.MENG_KEYS and window.MENG_NEWS_EN. */
(function () {
  var doc = document;
  var $$ = function (s, el) { return [].slice.call((el || doc).querySelectorAll(s)); };
  var KEYS = window.MENG_KEYS || {};
  var mac = /^Mac/.test(navigator.platform || '');

  /* A Mac writes ⌥M in a sentence and spells a big key in words (Option + M); Windows writes Alt+M. */
  function keys() {
    $$('[data-key]').forEach(function (n) {
      var key = KEYS[n.getAttribute('data-key')];
      if (!key) return;
      var big = n.hasAttribute('data-big');
      n.textContent = mac ? (big ? key.macBig : key.mac) : (big ? key.winBig : key.win);
    });
  }
  keys();
  doc.addEventListener('meng:lang', keys);

  var places = $$('.wn-place');
  function pick(button, focus) {
    places.forEach(function (b) {
      var on = b === button;
      b.setAttribute('aria-pressed', String(on));
      var show = doc.querySelector('[data-show="' + b.getAttribute('data-place') + '"]');
      if (show) show.hidden = !on;
    });
    if (focus) button.focus();
  }
  places.forEach(function (b, i) {
    b.addEventListener('click', function () { pick(b); });
    b.addEventListener('keydown', function (e) {
      var step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      if (!step) return;
      e.preventDefault();
      pick(places[(i + step + places.length) % places.length], true);
    });
  });

  var switches = $$('.wn-lang button');
  if (!switches.length) return;
  var EN = window.MENG_NEWS_EN || {};
  var VI = { title: doc.title };
  var nodes = $$('[data-i18n]');
  var attrs = $$('[data-i18n-attr]');
  nodes.forEach(function (n) { VI[n.getAttribute('data-i18n')] = n.innerHTML; });
  attrs.forEach(function (n) {
    n.getAttribute('data-i18n-attr').split(';').forEach(function (pair) { var p = pair.split(':'); VI[p[1]] = n.getAttribute(p[0]); });
  });
  function set(lang, save) {
    var dict = lang === 'en' ? EN : VI;
    doc.documentElement.lang = lang;
    if (dict.title) doc.title = dict.title;
    nodes.forEach(function (n) { var s = dict[n.getAttribute('data-i18n')]; if (s != null) n.innerHTML = s; });
    attrs.forEach(function (n) {
      n.getAttribute('data-i18n-attr').split(';').forEach(function (pair) { var p = pair.split(':'), s = dict[p[1]]; if (s != null) n.setAttribute(p[0], s); });
    });
    switches.forEach(function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-lang') === lang)); });
    if (save) { try { localStorage.setItem('meng-landing-lang', lang); } catch (e) {} }
    keys();
  }
  switches.forEach(function (b) { b.addEventListener('click', function () { set(b.getAttribute('data-lang'), true); }); });
  var saved = null;
  try { saved = localStorage.getItem('meng-landing-lang'); } catch (e) {}
  if (saved === 'en') set('en', false);
})();
