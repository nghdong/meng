/* Meng landing page: language switch, header states, the lookup simulation, the "who pays" tabs.
   Vietnamese is the text in the HTML. English lives in EN below, under the same keys. */
(function () {
  'use strict';

  var STORE_URL = 'https://chromewebstore.google.com/detail/akgeekfdaeghhjnjcdbfoggoomdbhnkh';

  var EN = {
    'skip': 'Skip to content',
    'mq1': 'Now on the Chrome Web Store', 'mq2': 'Free', 'mq3': 'Bring your own AI key if you like', 'mq4': 'Explained in Vietnamese', 'mq5': 'Works in PDFs too', 'mq6': 'No ads',
    'nav.label': 'Main', 'nav.how': 'How it works', 'nav.feat': 'Features', 'nav.key': 'Your own key', 'nav.faq': 'FAQ',
    'lang.label': 'Language', 'menu.open': 'Open menu',
    'btn.app': 'Open my words', 'btn.add': 'Add to Chrome',
    'hero.s1': 'Free', 'hero.s2': 'Bring your own AI key if you like',
    'hero.pre': 'Read English,',
    'hero.big': 'Stop <span class="m-red l-nb">guessing.</span>',
    'hero.lead': 'Select a word on a web page or in a PDF. Meng explains it in Vietnamese for <span class="m-mark">the exact sentence</span> you are reading, then saves it for you. No ads, no card needed.',
    'hero.see': 'Watch it work',
    'hero.micro': 'Your first 30 lookups need no sign-up. Sign in with Google for 1,000 a day, still at no cost.',
    'hero.phone': 'Meng runs in Chrome on a computer. Copy the link to open it there.',
    'hero.copy': 'Copy link',
    'demo.bird': 'Chim Lạc, the Meng mascot, perched on a browser window',
    'demo.saved': 'Saved',
    'demo.hint': 'This is a simulation. Click an underlined word in the article.',
    'free.tag': '$0',
    'free.h': '<span class="l-nb">Free.</span> <span class="l-nb">Your key,</span> <span class="l-nb">your call.</span>',
    'free.sub': 'Meng sells no plans and locks no feature behind a paywall. You only choose who pays for the AI: Meng, or your own key.',
    'free.c1.h': 'Try it now, no sign-up', 'free.c1.p': 'Your first 30 lookups need no account. Install it and go.',
    'free.c2.h': 'Sign in: 1,000 lookups a day', 'free.c2.p': 'Sign in with Google and your words follow you to your other computers. Still free.',
    'free.c3.h': 'Your own key, no counting', 'free.c3.p': 'Paste an Anthropic or Google Gemini key. Meng calls the provider directly and counts none of your lookups.',
    'free.foot': 'A Pro plan? There isn\'t one. Meng has a single plan, and it is free.',
    'free.why': 'How can it be free?',
    'steps.h': '<span class="l-nb">Three steps.</span> <span class="l-nb">There is no step four.</span>',
    's1.h': 'Select', 's1.p': 'Drag across a word, a sentence or a whole passage. Double-clicking a word works too.',
    's2.or': 'or', 's2.h': 'Press the M button', 's2.p': 'A small red dot appears at the end of your selection. Point at it and it opens into the M button. Not in a mouse mood? Press <span data-alt-m>Alt+M</span>.',
    's3.h': 'Read it, keep reading', 's3.p': 'The meaning shows up right there, in Vietnamese. The word saves itself, so you copy nothing.',
    'feat.h': '<span class="l-nb">Look it up</span> <span class="l-nb">while you read.</span>',
    'feat.sub': 'No new tab, no pasting into a translator, no copying words into a notebook. Answers always come in Vietnamese.',
    'fa.h': 'The meaning in this sentence, not a whole dictionary page',
    'fa.p': 'One word, half a dozen meanings. Meng reads the whole sentence and tells you the one in use here, with a short explanation and a translation of the sentence.',
    'fa.cap': 'One word, two sentences, two meanings',
    'ui.meaning': 'Nghĩa', 'ui.explain': 'Giải thích', 'ui.sentence': 'Dịch câu', 'ui.translation': 'Bản dịch',
    'ui.details': 'Details', 'ui.again': 'Look up again', 'ui.discard': 'Discard',
    'fb.h': 'Stuck on a whole passage? Translate all of it',
    'fb.p': 'Select a long sentence or a full paragraph. The Vietnamese translation streams in as the AI writes it.',
    'fc.h': 'Look it up once, meet it again',
    'fc.p': 'Come back to a page and the places you looked up are already underlined. Hover to see the meaning, even when you are offline.',
    'fc.offline': 'Offline',
    'fd.h': 'PDFs too',
    'fd.p': 'Textbooks, papers, IELTS tests: open them in Meng PDF and look things up just like on the web. Highlight, add notes, and split the screen to read and compare.',
    'fd.pg4': 'Page 4', 'fd.pg9': 'Page 9',
    'fd.note': 'Main idea of passage 2. A likely True/False question.',
    'fd.local': 'Highlights and notes stay on your computer.',
    'fe.h': 'The whole page in one column',
    'fe.p': 'The side panel lists every word you looked up on the open page. Click one to open its explanation and jump to its place. If a page gets noisy, turn underlines off for that page alone from the ⋯ button.',
    'fe.onpage': 'Words on this page', 'fe.others': '4 more places on this page',
    'fe.off': 'Turn off underlines:', 'fe.offPage': 'Only this page', 'fe.offHost': 'Every page on this website',
    'ff.h': 'Your words, on the web',
    'ff.p': 'Sign in and every word you looked up lands in one place, grouped by dictionary form, each with the sentences you met it in. Search, sort and discard as you like.',
    'ff.search': 'A word or the text you looked up', 'ff.sort': 'Most recent',
    'ff.n1': 'Words', 'ff.n2': 'History', 'ff.n3': 'Sessions', 'ff.n4': 'Data',
    'ff.r1': '2 places · 3 lookups · 12 Dec', 'ff.r2': '2 places · 2 lookups · 11 Dec', 'ff.r3': '1 place · 1 lookup · 9 Dec', 'ff.r4': '1 place · 1 lookup · 8 Dec',
    'kq1': 'Anthropic key', 'kq2': 'Google Gemini key', 'kq3': 'The key stays on your computer', 'kq4': 'Straight to the provider, not through Meng', 'kq5': 'Nothing counted',
    'key.h': '<span class="l-nb">Your own AI key.</span> <span class="l-nb">Your rules.</span>',
    'key.sub': 'Rather not depend on anyone\'s free quota? Bring your own key. Meng does the rest, and still charges nothing.',
    'key.q': 'Who pays for the AI?', 'key.o1': 'Meng', 'key.o2': 'Anthropic key', 'key.o3': 'Gemini key',
    'node.you': 'Your browser', 'node.meng': 'Meng server', 'node.skip': 'not on the route',
    'pay.meng': 'Paid by: Meng', 'pay.you': 'Paid by: you, for what you use', 'pay.google': 'Paid by: Google\'s free tier, or you',
    'cost.meng': 'Meng counts: 1 per word, 3 per passage', 'cost.zero': 'Meng counts: 0 lookups',
    'key.n1': 'Meng pays for the AI. You get 30 trial lookups, or 1,000 a day once you sign in.',
    'key.n2': 'You pay Anthropic for what you use. Lookups go straight from your browser to Anthropic, not through Meng\'s server.',
    'key.n3': 'Google has a free tier for Gemini keys, with usage limits. Lookups go straight to Google. With a free key, Google may use what you look up to improve its products.',
    'opts.alt': 'Meng\'s Options page while using your own keys: free lookups in reserve, two keys (Google Gemini and Anthropic), key 1 tried first, key 2 as backup',
    'opts.title': 'Meng options', 'opts.h': 'Looking up with your own key.', 'opts.p': 'No daily limit, and Meng adds no charge. The free lookups stay in reserve for when a key fails.',
    'opts.tA': 'Free lookups from Meng', 'opts.tB': 'Your own AI key', 'opts.or': 'or', 'opts.standby': 'In reserve', 'opts.inUse': 'In use', 'opts.of': '/ 1,000 lookups today',
    'opts.first': 'Tried first', 'opts.up': 'Move first', 'opts.note': 'When key 1 fails, Meng tries key 2 in the same lookup.',
    'pt.expl': 'Explain', 'pt.sent': 'Sentence', 'pt.dict': 'Dictionary', 'pt.lemma': 'base form', 'sp.title': 'This page', 'sp.more': '4 more places', 'opts.k1': 'Your Anthropic key', 'opts.k2': 'Your Google Gemini key',
    'opts.order': 'Which key to try first', 'opts.orderV': 'Gemini first, then Anthropic',
    'opts.orderH': 'When the first key does not work, Meng tries the next one in the same lookup.',
    'opts.ai': 'Explain words with AI',
    'k1.h': 'The key stays on your computer', 'k1.p': 'Meng keeps the key in your browser and never sends it to Meng\'s server.',
    'k2.h': 'Two keys, automatic fallback', 'k2.p': 'Enter both and pick which to try first. If the first one fails, Meng tries the other within the same lookup.',
    'k3.h': 'Out of free lookups? Keep going', 'k3.p': 'Meng\'s quota and your key are two separate roads. When one is blocked, take the other.',
    'k4.h': 'Don\'t want AI? Switch it off', 'k4.p': 'Turn off AI for single words and Meng still checks the dictionary: pronunciation and a Vietnamese meaning, with nothing counted.',
    'data.h': '<span class="l-nb">Your words,</span> <span class="l-nb">wherever you choose.</span>',
    'data.sub': 'Meng won\'t keep you by holding your data hostage. Leave any time, and your words go with you.',
    'd1.b': 'Always there', 'd1.h': 'This computer', 'd1.p': 'While signed out, every lookup is saved on your computer. On the free quota, Meng\'s server only passes your text to the AI and keeps none of it.',
    'd2.b': 'Works offline', 'd2.h': 'One file', 'd2.p': 'Export everything on this computer to one file. Import it into Meng on any server.',
    'd3.b': 'Optional', 'd3.h': 'Google account', 'd3.p': 'Sign in to sync between computers and open your words on the web. Deleting the account deletes your words on the server.',
    'd4.b': 'For the technical', 'd4.h': 'Your own server', 'd4.p': 'Run Meng as one Docker container, then point the extension at its address.',
    'data.privacy': 'Read the privacy policy',
    'brag.h': '<span class="l-nb">This is where</span> <span class="l-nb">the customer logos go.</span>',
    'brag.p': 'But Meng has only just launched and has no company logos to paste here. So for now, Meng brags about what it doesn\'t have:',
    'z1.h': 'ads', 'z1.p': 'No banners, no pop-ups asking you to buy.',
    'z2.h': 'paid plans', 'z2.p': 'No Pro, no Premium, no “7-day trial”.',
    'z3.h': 'trackers', 'z3.p': 'If you look nothing up, the page content goes nowhere.',
    'z4.h': 'forced sign-ups', 'z4.p': 'Install it and look things up. Your first 30 lookups need no account.',
    'faq.h': '<span class="l-nb">Straight questions,</span> <span class="l-nb">honest answers.</span>',
    'faq.bird': 'Chim Lạc, thinking', 'faq.say': 'If a question is too hard… Meng will look it up.',
    'q1.q': 'Is Meng really free? What is the catch?',
    'q1.a1': 'Yes, really. Meng has no paid plan. The AI cost of the free lookups is paid by the person who makes Meng, which is why there are limits: 30 trial lookups while signed out, 1,000 a day once you sign in.',
    'q1.a2': 'Meng also has one shared cap for each month. If everyone together reaches it, free lookups pause until the next month, while your own key keeps working as usual.',
    'q2.q': 'What counts as a “lookup”?',
    'q2.a': 'One word counts as 1 lookup. Translating a long sentence or a whole passage counts as 3. A lookup on your own key, or a dictionary lookup with AI switched off, counts as none.',
    'q3.q': 'What is an AI key of my own, and where do I get one?',
    'q3.a1': 'It is a code that calls the AI on your own account. Get an Anthropic key from the Anthropic Console and pay for what you use. Get a Gemini key from Google AI Studio, which has a free tier with limits. Paste the key into Meng\'s Options page and you are done.',
    'q3.a2': 'Note: with a free Gemini key, Google may use what you look up to improve its products.',
    'q4.q': 'Do I need an account to use Meng?',
    'q4.a': 'No. Signed out, you can still look up, save, see underlines and export a file. Sign in with Google when you want more lookups, sync between computers and your words on the web. The words you looked up before come with you into the account.',
    'q5.q': 'Does Meng read the pages I open?',
    'q5.a1': 'Meng runs on every page to catch your selection and to underline the places you looked up before. That matching happens on your computer.',
    'q5.a2': 'Only when you look something up does Meng send the text you selected, the sentence and paragraph around it, and the page title and address: through Meng\'s server to Anthropic on the free quota, or straight to the provider with your own key. No ads, no trackers. The details are in the <a href="https://meng-app.nguyenhuydong.com/privacy.html" rel="noopener">privacy policy</a>.',
    'q6.q': 'What does Meng\'s server store?',
    'q6.a1': 'Signed out: none of the text you look up (the server only passes it to the AI), just a random guest id and a usage counter.',
    'q6.a2': 'Signed in: your lookups, so they can sync. You can export a file or delete the whole account at any time from the Data page of the web app. After deletion the server keeps only a hash of the Google identity and a count of deletions, so the free quota cannot be reset.',
    'q6.a3': 'If you choose to keep a Claude key at Meng, the server stores it encrypted. A key pasted in Options never leaves your computer.',
    'q7.q': 'Which browsers and devices does it work on?',
    'q7.a': 'Chrome 120 or newer, on a computer. There is no version for phones, Firefox or Safari yet.',
    'q8.q': 'Can the AI get it wrong?',
    'q8.a': 'It can. AI sometimes slips, mostly when a sentence has little context. That is why, for single words, Meng shows the dictionary meaning first and the AI explanation after it, and every lookup has a Look up again button. Free lookups run on Claude by Anthropic. With your own key you choose Claude or Gemini.',
    'end.h': '<span class="l-nb">Your first lookup,</span> <span class="l-nb">one minute from now.</span>',
    'end.p': 'Free, no account needed. Chrome 120 or newer, on a computer.',
    'end.bird': 'Chim Lạc cheering',
    'foot.tag': 'Meng is short for My English. A free Chrome extension for Vietnamese readers of English.',
    'foot.c1': 'This page', 'foot.app': 'Your words on the web', 'foot.privacy': 'Privacy', 'foot.support': 'Help and reporting problems',
    'foot.legal': 'Fonts: Dela Gothic One and Allo, SIL Open Font License. Bronze drum pattern: Tom Mai, Wikimedia Commons (public domain).'
  };

  var UI = {
    vi: { dict: 'Đang tra từ điển…', explaining: 'Đang giải thích…', t_expl: 'Giải thích', t_sent: 'Dịch câu', t_dict: 'Từ điển', lemma: 'từ gốc', details: 'Chi tiết', again: 'Tra lại', discard: 'Bỏ', confirm: 'Bỏ?', copied: 'Đã chép', copyFail: 'Không chép được', mtip: 'Tra với Meng' },
    en: { dict: 'Checking the dictionary…', explaining: 'Explaining…', t_expl: 'Explain', t_sent: 'Sentence', t_dict: 'Dictionary', lemma: 'base form', details: 'Details', again: 'Look up again', discard: 'Discard', confirm: 'Discard?', copied: 'Copied', copyFail: 'Could not copy', mtip: 'Look up with Meng' }
  };

  var doc = document, root = doc.documentElement, body = doc.body;
  var $ = function (s, el) { return (el || doc).querySelector(s); };
  var $$ = function (s, el) { return [].slice.call((el || doc).querySelectorAll(s)); };
  var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var lang = 'vi';

  /* ---------- language ---------- */
  var textNodes = $$('[data-i18n]');
  var attrNodes = $$('[data-i18n-attr]');
  var VI = {};
  textNodes.forEach(function (n) { var k = n.getAttribute('data-i18n'); if (!(k in VI)) VI[k] = n.innerHTML; });
  attrNodes.forEach(function (n) {
    n.getAttribute('data-i18n-attr').split(';').forEach(function (pair) {
      var p = pair.split(':'); if (!(p[1] in VI)) VI[p[1]] = n.getAttribute(p[0]);
    });
  });
  /* remix.js sets MENG_EN; news.js's page data sets MENG_NEWS_EN. */
  [window.MENG_EN, window.MENG_NEWS_EN].forEach(function (more) { if (more) Object.keys(more).forEach(function (k) { EN[k] = more[k]; }); });
  window.__missingEN = Object.keys(VI).filter(function (k) { return !(k in EN); });

  /* A Mac calls Alt Option and writes ⌥M, as Chrome's shortcut page does; the page is written with Windows' Alt+M. */
  var mac = /^Mac/.test(navigator.platform || '');
  function macKeys() {
    if (!mac) return;
    $$('[data-alt-m]').forEach(function (n) { n.textContent = '\u2325M'; });
    $$('[data-alt-key]').forEach(function (n) { n.textContent = '\u2325'; });
  }
  macKeys();

  function setLang(next, save) {
    lang = next === 'en' ? 'en' : 'vi';
    root.lang = lang;
    var dict = lang === 'en' ? EN : VI;
    textNodes.forEach(function (n) { var s = dict[n.getAttribute('data-i18n')]; if (s != null) n.innerHTML = s; });
    attrNodes.forEach(function (n) {
      n.getAttribute('data-i18n-attr').split(';').forEach(function (pair) {
        var p = pair.split(':'), s = dict[p[1]]; if (s != null) n.setAttribute(p[0], s);
      });
    });
    macKeys();
    $$('.l-lang button').forEach(function (b) { b.setAttribute('aria-checked', String(b.getAttribute('data-lang') === lang)); });
    if (save) { try { localStorage.setItem('meng-landing-lang', lang); } catch (e) {} }
    demo.relabel();
    doc.dispatchEvent(new CustomEvent('meng:lang', { detail: lang }));
  }
  $$('.l-lang button').forEach(function (b) { b.addEventListener('click', function () { setLang(b.getAttribute('data-lang'), true); }); });

  /* ---------- header ---------- */
  var onScroll = function () { body.classList.toggle('is-scrolled', window.scrollY > 8); };
  window.addEventListener('scroll', onScroll, { passive: true }); onScroll();
  var heroCta = $('#hero-cta');
  if (heroCta && 'IntersectionObserver' in window) {
    new IntersectionObserver(function (entries) {
      var e = entries[0];
      body.classList.toggle('past-hero', e.intersectionRatio < 1);
    }, { rootMargin: '-72px 0px 0px 0px', threshold: 1 }).observe(heroCta);
  }
  var toggle = $('.l-menu-toggle'), menu = $('#l-menu');
  function setMenu(open) {
    menu.hidden = !open; toggle.setAttribute('aria-expanded', String(open));
    $('use', toggle).setAttribute('href', open ? '#i-x' : '#i-menu');
  }
  toggle.addEventListener('click', function () { setMenu(menu.hidden); });
  menu.addEventListener('click', function (e) { if (e.target.closest('a')) setMenu(false); });
  doc.addEventListener('click', function (e) { if (!menu.hidden && !e.target.closest('.l-menu, .l-menu-toggle')) setMenu(false); });
  window.addEventListener('resize', function () { if (window.innerWidth > 960 && !menu.hidden) setMenu(false); });

  /* ---------- copy the link, for visitors on a phone ---------- */
  var copyBtn = $('#copy-link');
  if (copyBtn) copyBtn.addEventListener('click', function () {
    var label = $('span', copyBtn), done = function (ok) {
      label.textContent = ok ? UI[lang].copied : UI[lang].copyFail;
      setTimeout(function () { label.innerHTML = (lang === 'en' ? EN : VI)['hero.copy']; }, 1800);
    };
    try { navigator.clipboard.writeText(STORE_URL).then(function () { done(true); }, function () { done(false); }); } catch (e) { done(false); }
  });

  /* ---------- who pays: tabs ---------- */
  var tabs = $$('[role="tab"][data-route]');
  function pickRoute(tab, focus) {
    tabs.forEach(function (t) {
      var on = t === tab;
      t.setAttribute('aria-selected', String(on)); t.tabIndex = on ? 0 : -1;
      $('#' + t.getAttribute('aria-controls')).hidden = !on;
    });
    if (focus) tab.focus();
  }
  tabs.forEach(function (t, i) {
    t.addEventListener('click', function () { pickRoute(t); });
    t.addEventListener('keydown', function (e) {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      e.preventDefault();
      pickRoute(tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length], true);
    });
  });

  /* ---------- the lookup simulation in the hero (the approved popup, 2026-12-13) ---------- */
  var SENT_1 = 'Ít cổ động viên lường trước được chuyện xảy ra sau đó: một lối pressing dồn dập và bàn gỡ hoà ở phút 89.';
  var WORDS = {
    relentless: { ipa: '/rɪˈlent.ləs/', gloss: 'không ngừng', mean: 'dồn dập, không ngừng nghỉ', sent: SENT_1,
      expl: 'Từ này tả lối pressing của đội trẻ: ép liên tục, không cho đối thủ kịp thở. Ở đây là lời khen, không mang nghĩa “tàn nhẫn”.',
      dict: [['tính từ', 'tàn nhẫn, không ngừng, không thương xót']] },
    anticipated: { ipa: '/ænˈtɪs.ɪ.peɪ.tɪd/', lemma: 'anticipate', gloss: 'đoán trước', mean: 'lường trước', sent: SENT_1,
      expl: 'Ở đây là “đoán trước được”: gần như không ai nghĩ đội trẻ sẽ lội ngược dòng.',
      dict: [['động từ', 'đoán trước, lường trước, mong đợi']] },
    resilient: { ipa: '/rɪˈzɪl.i.ənt/', gloss: 'kiên cường', mean: 'kiên cường, không gục ngã', sent: '“Chúng tôi đã cho thấy đội này kiên cường thế nào,” đội trưởng nói.',
      expl: 'Đội bị dẫn hai bàn mà không buông, vẫn đá tiếp và gỡ lại. Ở đây không phải nghĩa “đàn hồi” của vật liệu.',
      dict: [['tính từ', 'kiên cường, mau phục hồi, đàn hồi']] }
  };
  var TABS = [['expl', 'bulb'], ['sent', 'lang'], ['dict', 'book']];
  var ic = function (name) { return '<svg class="i" aria-hidden="true"><use href="#i-' + name + '"/></svg>'; };
  var SPARK = '<span class="ai" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path class="big" d="M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594z"/><g class="tw1"><path d="M20 2v4"/><path d="M22 4h-4"/></g><circle class="tw2" cx="4" cy="20" r="2"/></svg></span>';
  var DOTS = '<span class="m-dots" aria-hidden="true"><i></i><i></i><i></i></span>';

  var demo = (function () {
    var stage = $('#demo-stage'), pop = $('#demo-pop'), bubble = $('#demo-bubble'), saved = $('#demo-saved'), bird = $('.l-demo__bird');
    var words = $$('.l-w', stage), run = 0, current = null, busy = false, touched = false, birdTimer = 0, tabTimer = 0, boTimer = 0;
    var wordEl = function (w) { return $('.l-w[data-w="' + w + '"]', stage); };
    var part = function (name) { return $('[data-p="' + name + '"]', pop); };
    var pose = function (p) { bird.setAttribute('data-pose', p); };

    function iconBtn(act, name) {
      var t = UI[lang][act];
      return '<button type="button" class="ib" data-act="' + act + '" data-lt="' + act + '" aria-label="' + t + '" title="' + t + '">' + ic(name) + '</button>';
    }
    function build(w) {
      var d = WORDS[w], t = UI[lang];
      pop.innerHTML =
        '<div class="hd"><span class="hd-txt"><span class="m-pop__word">' + w + '</span><span class="m-pop__ipa">' + d.ipa + '</span>' +
        (d.lemma ? '<span class="m-pop__lemma"><span data-l="lemma">' + t.lemma + '</span> <b>' + d.lemma + '</b></span>' : '') + '</span>' +
        '<span class="hd-acts" data-p="acts" hidden>' + iconBtn('details', 'panel') + iconBtn('again', 'again') + iconBtn('discard', 'trash') + '</span></div>' +
        '<div class="m-pop__mean" data-p="mean" hidden></div>' +
        '<div class="m-pop__wait" data-p="wait" hidden></div>' +
        '<div class="sg" role="tablist" data-p="tabs" hidden>' + TABS.map(function (tb) {
          return '<button type="button" role="tab" data-tab="' + tb[0] + '" aria-selected="' + (tb[0] === 'expl') + '">' + ic(tb[1]) + '<span data-l="t_' + tb[0] + '">' + t['t_' + tb[0]] + '</span></button>';
        }).join('') + '</div>' +
        '<div class="m-pop__panel" data-p="panel" hidden></div>';
    }
    function panelHTML(w, tab) {
      var d = WORDS[w];
      if (tab === 'dict') return '<div class="m-pop__dict"><b>' + d.gloss + '</b>' + d.dict.map(function (s) { return '<div class="m-pop__sense"><span class="m-pop__pos">' + s[0] + '</span><span>' + s[1] + '</span></div>'; }).join('') + '</div>';
      return tab === 'sent' ? d.sent : d.expl;
    }
    function showTab(w, tab) {
      $$('[data-tab]', pop).forEach(function (b) { b.setAttribute('aria-selected', String(b.getAttribute('data-tab') === tab)); });
      part('panel').innerHTML = panelHTML(w, tab);
    }
    function fill(w, tab) {
      var mean = part('mean');
      mean.hidden = false; mean.className = 'm-pop__mean'; mean.textContent = WORDS[w].mean;
      part('wait').hidden = true; part('tabs').hidden = false; part('panel').hidden = false; part('acts').hidden = false;
      showTab(w, tab || 'expl');
    }
    function place(el) {
      var s = stage.getBoundingClientRect(), r = el.getBoundingClientRect();
      var width = Math.min(320, s.width - 24);
      pop.style.width = width + 'px';
      pop.style.left = Math.round(Math.max(12, Math.min(r.left - s.left - 12, s.width - width - 12))) + 'px';
      pop.style.top = Math.round(r.bottom - s.top + 8) + 'px';
      /* As in the extension: the M's box starts 3px after the end of the selection's last line, the dot 3px above that line's bottom, and the M blooms rightwards. */
      var end = el.getClientRects(), last = end[end.length - 1] || r, x = Math.min(last.right - s.left + 3, s.width - 32);
      bubble.style.left = Math.round(x) + 'px';
      bubble.style.top = Math.round(last.bottom - s.top - 3 - 14) + 'px';
      bubble.classList.toggle('is-flip', x + 150 > s.width);
      $('.l-mdot__label', bubble).textContent = UI[lang].mtip;
    }
    /* The article is as tall as the tallest card needs, on any tab, so the page never jumps while an answer types. */
    function fit() {
      var keep = current, wasHidden = pop.hidden, need = 0;
      pop.style.visibility = 'hidden'; pop.hidden = false; stage.style.minHeight = '';
      words.forEach(function (el) {
        var w = el.getAttribute('data-w');
        build(w); place(el);
        TABS.forEach(function (tb) { fill(w, tb[0]); need = Math.max(need, pop.offsetTop + pop.offsetHeight + 20); });
      });
      stage.style.minHeight = Math.ceil(need) + 'px';
      pop.style.visibility = ''; pop.hidden = wasHidden;
      if (keep) { build(keep); fill(keep); place(wordEl(keep)); } else pop.innerHTML = '';
    }
    function clear() {
      run++; busy = false; current = null; clearTimeout(boTimer);
      pop.hidden = true; bubble.hidden = true; bubble.classList.remove('is-hover', 'is-bloom', 'is-tip', 'is-press');
      words.forEach(function (el) { el.classList.remove('is-sel'); });
    }
    function openCard() { pop.hidden = false; pop.classList.remove('m-pop--in'); void pop.offsetWidth; pop.classList.add('m-pop--in'); }
    function showInstant(w) {
      clear(); current = w;
      var el = wordEl(w); el.classList.add('is-sel');
      build(w); fill(w); place(el); openCard();
    }
    function finish(w, stamp) {
      var el = wordEl(w);
      if (part('panel').hidden) fill(w); else { part('acts').hidden = false; var c = $('.m-pop__caret', pop); if (c) c.remove(); }
      el.classList.add('is-marked'); busy = false;
      saved.style.visibility = '';
      if (stamp) { saved.classList.remove('m-stamp'); void saved.offsetWidth; saved.classList.add('m-stamp'); }
      pose('happy'); clearTimeout(birdTimer); birdTimer = setTimeout(function () { pose('normal'); }, 2600);
    }
    function lookUp(w) {
      clear(); current = w; busy = true;
      var id = run, el = wordEl(w), d = WORDS[w], t = UI[lang];
      var step = function (fn, ms) { setTimeout(function () { if (id === run) fn(); }, ms); };
      el.classList.add('is-sel'); el.classList.remove('is-marked');
      build(w); place(el);
      if (reduced) { openCard(); finish(w, false); return; }
      /* The dot shows, the pointer reaches it and it blooms to M, the tooltip follows 300ms later, then the press. */
      pose('normal'); bubble.hidden = false;
      step(function () { bubble.classList.add('is-hover'); }, 120);
      step(function () { bubble.classList.add('is-bloom'); }, 450);
      step(function () { bubble.classList.add('is-tip'); }, 750);
      step(function () { bubble.classList.add('is-press'); }, 1150);
      step(function () {
        bubble.hidden = true; bubble.classList.remove('is-hover', 'is-bloom', 'is-tip', 'is-press'); openCard();
        part('wait').hidden = false; part('wait').innerHTML = DOTS + '<span data-l="dict">' + t.dict + '</span>'; pose('think');
      }, 1330);
      step(function () {
        var mean = part('mean'); mean.hidden = false; mean.className = 'm-pop__mean m-pop__mean--dict'; mean.textContent = d.gloss;
        part('wait').innerHTML = SPARK + '<span data-l="explaining">' + UI[lang].explaining + '</span>';
      }, 1830);
      step(function () {
        var mean = part('mean'); mean.className = 'm-pop__mean'; mean.textContent = d.mean;
        part('wait').hidden = true; part('tabs').hidden = false;
        var panel = part('panel'); panel.hidden = false;
        var text = d.expl, i = 0, tick = function () {
          if (id !== run) return;
          i = Math.min(text.length, i + 2);
          panel.innerHTML = '';
          panel.appendChild(doc.createTextNode(text.slice(0, i)));
          if (i < text.length) { var c = doc.createElement('span'); c.className = 'm-pop__caret'; panel.appendChild(c); setTimeout(tick, 22); } else finish(w, true);
        };
        tick();
      }, 3030);
    }
    function discard(btn) {
      if (!btn.classList.contains('bo')) {
        btn.className = 'bo'; btn.innerHTML = ic('trash') + '<span data-l="confirm">' + UI[lang].confirm + '</span>';
        clearTimeout(boTimer);
        boTimer = setTimeout(function () { if (btn.isConnected) { btn.className = 'ib'; btn.innerHTML = ic('trash'); } }, 3000);
        return;
      }
      wordEl(current).classList.remove('is-marked'); clear();
    }

    stage.addEventListener('click', function (e) {
      var el = e.target.closest('.l-w'), act = e.target.closest('[data-act]'), tab = e.target.closest('[data-tab]');
      if (el) {
        touched = true;
        var w = el.getAttribute('data-w');
        if (el.classList.contains('is-marked')) showInstant(w); else lookUp(w);
      } else if (act && current) {
        var name = act.getAttribute('data-act');
        if (name === 'again') lookUp(current);
        else if (name === 'discard') discard(act);
        else { var card = $('[data-card="panel"]'); if (card) card.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'center' }); }
      } else if (tab && current && !busy) showTab(current, tab.getAttribute('data-tab'));
      else if (current && !busy && !e.target.closest('#demo-pop')) clear();
    });
    pop.addEventListener('mouseover', function (e) {
      var tab = e.target.closest('[data-tab]');
      clearTimeout(tabTimer);
      if (!tab || busy || !current || tab.getAttribute('aria-selected') === 'true') return;
      tabTimer = setTimeout(function () { if (current && !busy) showTab(current, tab.getAttribute('data-tab')); }, 100);
    });
    pop.addEventListener('keydown', function (e) {
      var tab = e.target.closest('[data-tab]');
      if (!tab || (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') || busy) return;
      var all = $$('[data-tab]', pop), k = all.indexOf(tab), next = all[(k + (e.key === 'ArrowRight' ? 1 : all.length - 1)) % all.length];
      e.preventDefault(); next.focus(); showTab(current, next.getAttribute('data-tab'));
    });
    words.forEach(function (el) {
      el.addEventListener('mouseenter', function () {
        if (!busy && el.classList.contains('is-marked') && current !== el.getAttribute('data-w')) showInstant(el.getAttribute('data-w'));
      });
    });
    doc.addEventListener('click', function (e) { if (!busy && current && e.target.isConnected && !e.target.closest('#demo-stage, #demo-replay')) clear(); });
    doc.addEventListener('keydown', function (e) { if (e.key === 'Escape') { if (current) clear(); if (!menu.hidden) setMenu(false); if (!rvPanel.hidden) setNotes(false); } });

    var replay = $('#demo-replay'), turn = 0;
    replay.addEventListener('click', function () {
      touched = true;
      var w = turn++ % 2 === 0 ? 'relentless' : 'resilient';
      var box = $('#demo').getBoundingClientRect();
      if (box.top < 80 || box.bottom > window.innerHeight) $('#demo').scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'center' });
      wordEl(w).classList.remove('is-marked');
      setTimeout(function () { lookUp(w); }, reduced ? 0 : 350);
    });

    var timer = 0;
    window.addEventListener('resize', function () { clearTimeout(timer); timer = setTimeout(fit, 150); });
    if (doc.fonts && doc.fonts.ready) doc.fonts.ready.then(fit);

    function start() {
      fit();
      if (reduced) { lookUp('relentless'); return; }
      saved.style.visibility = 'hidden';
      if (!('IntersectionObserver' in window)) { lookUp('relentless'); return; }
      var io = new IntersectionObserver(function (entries) {
        if (!entries[0].isIntersecting) return;
        io.disconnect();
        setTimeout(function () { if (!touched) lookUp('relentless'); }, 700);
      }, { threshold: 0.5 });
      io.observe(stage);
    }
    function relabel() {
      $$('[data-l]', pop).forEach(function (n) { n.textContent = UI[lang][n.getAttribute('data-l')]; });
      $$('[data-lt]', pop).forEach(function (n) { var s = UI[lang][n.getAttribute('data-lt')]; n.setAttribute('aria-label', s); n.setAttribute('title', s); });
      if (!busy) fit();
    }
    return { start: start, relabel: relabel };
  })();

  /* ---------- the "why free" link opens its answer ---------- */
  $$('a[href="#faq-free"]').forEach(function (a) { a.addEventListener('click', function () { var d = $('#faq-free'); if (d) d.open = true; }); });

  /* ---------- go ---------- */
  var stored = null;
  try { stored = localStorage.getItem('meng-landing-lang'); } catch (e) {}
  demo.start();
  if (stored === 'en') setLang('en', false);
})();
