/* Meng landing, bold remix: the bird narrates, the hidden tricks, and the English text for every key added in this version.
   Loaded before landing.js, which merges window.MENG_EN into its dictionary and fires "meng:lang" when the language changes. */
(function () {
  'use strict';

  window.MENG_EN = {
    /* Naming rule (design system README, "Gọi tên AI"): the AI name leads (Claude, Gemini) with a small "by Anthropic" / "by Google";
       a company name stands alone only where the sentence is about the company: where to get a key, its data policy, signing in with Google. */
    'by.google': 'by Google', 'by.anthropic': 'by Anthropic',
    'bar.hero': 'reading, 3 strange words so far', 'bar.ctx': 'the dictionary offers a dozen', 'bar.pass': 'long paragraph, no fear',
    'bar.rev': 'looked up yesterday, offline today', 'bar.pdf': '40 minutes left, stay calm', 'bar.panel': 'the whole page in one column',
    'bar.vault': 'your word library', 'bar.opts': 'your own AI at work',
    'x.explaining': 'Explaining…',
    'kq1': 'No key needed to start', 'kq2': 'A key is like a Wi-Fi password', 'key.o2': 'Your Claude', 'key.o3': 'Your Gemini',
    'key.n2': 'You pay for Claude by what you use. Lookups go straight from your browser to Claude, not through Meng\'s server.',
    'key.n3': 'Gemini keys have a free tier, with usage limits. Lookups go straight to Gemini. With a free key, Google may use what you look up to improve its products.',
    'pay.google': 'Paid by: Gemini\'s free tier, or you',
    'opts.alt': 'Meng\'s Options page while using your own keys: free lookups in reserve, two keys (Gemini and Claude), key 1 tried first, key 2 as backup',
    'q3.q': 'What is an AI key? Do I need one?',
    'q3.a0': 'No. Meng\'s free lookups are enough for most people. A key is only for those who want unlimited lookups.',
    'q3.a1': 'A key is a long string, like AIzaSy…, that Google or Anthropic gives you when you open an AI account with them. Think of it as a Wi-Fi password: give it to Meng and Meng looks up with your account. Get a Gemini key at Google AI Studio, which has a free tier with limits. Get a Claude key at Anthropic Console and pay for what you use. Paste the key into Meng\'s Options page and you are done.',
    'q2.a': 'One word counts as 1 lookup. Translating a long sentence or a whole passage counts as 3. A lookup with your own AI, or a dictionary lookup with AI switched off, counts as none.',
    'q3.a2': 'Note: with a free Gemini key, Google may use what you look up to improve its products.',
    'q5.a2': 'Only when you look something up does Meng send the text you selected, the sentence and paragraph around it, and the page title and address: through Meng\'s server to Claude on the free quota, or straight to Claude or Gemini with your own AI. No ads, no trackers. The details are in the <a href="https://meng-app.nguyenhuydong.com/privacy.html" rel="noopener">privacy policy</a>.',
    'q8.a': 'It can. AI sometimes slips, mostly when a sentence has little context. That is why, for single words, Meng shows the dictionary meaning first and the AI explanation after it, and every lookup has a Look up again button. Free lookups run on Claude. With your own AI you choose Claude or Gemini.',
    'q1.a2': 'Meng also has one shared cap for each month. If everyone together reaches it, free lookups pause until the next month, while your own AI keeps working as usual.',
    'mq1': 'Now on the Chrome Web Store', 'mq2': 'Costs nothing', 'mq3': 'No ads', 'mq4': 'No sign-up needed', 'mq5': 'Explained in Vietnamese', 'mq6': 'PDFs too', 'mq7': 'Not a chick',
    'bq1': 'Costs nothing', 'bq2': 'No Pro plan', 'bq3': 'No “7-day trial”', 'bq4': 'No ads', 'bq5': 'No forced sign-up',
    'hero.s1': 'Free. Really.', 'hero.s2': 'No sign-up needed.',
    'hero.big': 'Guess <span class="m-red">less.</span>',
    'hero.lead': 'Select a word on a web page or in a PDF. Meng explains it in Vietnamese for <span class="m-mark">the exact sentence</span> you are reading, then saves it for you. No ads. No card. No forced sign-up.',
    'demo.bird': 'Chim Lạc, the Meng mascot, perched on a browser window. Click to poke it.',
    'say.hero': 'Click a word with a dotted underline. I\'ll explain it. No guessing.',
    'hand.hero1': 'the meaning in this sentence', 'hand.hero2': 'saved, nothing to copy',
    'cameo.poke': 'Poke Chim Lạc',
    'say.brag': 'Customer logos? I\'m standing right here. That\'s a logo.',
    'ctx.h': '<span class="l-nb">Word-by-word</span> <span class="l-nb">is guessing.</span> <span class="l-nb x-ctx__h2">Meng reads the sentence.</span>',
    'ctx.p': 'One word, half a dozen meanings. Meng reads the whole sentence and tells you the one in use here, with a short explanation and a translation of the sentence. The answer always comes in Vietnamese.',
    'ctx.tab': 'One word, two sentences, two meanings',
    'hand.ctx1': 'here: a battery charge', 'hand.ctx2': 'there: to charge a fee',
    'say.ctx': 'Half a dozen meanings, I pick the right one. No need to thank me. You can, though.',
    's3.p': 'The meaning shows up right there, in Vietnamese. The word saves itself, so you copy nothing.',
    'say.steps': 'There is a step four, actually: show Meng to your friends. Optional. But I\'ll remember who didn\'t.',
    'feat.h': '<span class="l-nb">Read along,</span> <span class="l-nb">look it up as you go.</span>',
    'feat.sub': 'No new tab, no pasting into a translator, no copying words into a notebook.',
    'fb.tag': 'Whole passages', 'fb.h': 'Stuck on a paragraph? Select it all.',
    'fb.p': 'Meng doesn\'t mind length: a long sentence or a full paragraph, up to 3,000 characters. The Vietnamese translation streams in as the AI writes it.',
    'hand.pass': 'streams in, readable before it ends',
    'fc.tag': 'Works offline', 'fc.h': 'Look it up once. Meet it again.',
    'hand.rev': 'hover to remember',
    'fd.tag': 'PDF', 'fd.h': 'PDFs too. No copying into a translator.', 'fd.win': 'Meng PDF reader · ielts-reading.pdf',
    'hand.pdf': 'passage on the left, questions on the right',
    'fe.tag': 'Side panel', 'fe.h': 'The whole page in one column.',
    'hand.panel1': 'click to jump to the spot', 'hand.panel2': 'underlines off, right here',
    'ff.tag': 'Once signed in', 'ff.h': 'Your words, on the web.',
    'say.feat': 'Five features, and none of them asks for money. I checked. Carefully.',
    'free.big': '<span class="x-digit">$0</span>.',
    'free.h': '<span class="l-nb">Not a trial.</span> <span class="l-nb">No Pro plan.</span> <span class="l-nb">Really.</span>',
    'free.c1.u': 'trial lookups', 'free.c1.h': 'No sign-up', 'free.c1.p': 'Install it and look things up. Your first 30 lookups need no account.',
    'free.c2.n': '1,000', 'free.c2.u': 'lookups a day', 'free.c2.h': 'Sign in with Google', 'free.c2.p': 'Your words follow you to your other computers. Still free.',
    'free.c3.n': 'Not counted', 'free.c3.u': 'with your own AI', 'free.c3.h': 'Your Gemini or Claude account', 'free.c3.p': 'Gemini has a free tier. Meng counts none of your lookups.',
    'free.sub': 'Meng sells no plans and locks no feature behind a paywall. Meng pays the AI for the free lookups. Need more? Use your own AI.',
    'nav.key': 'Your own AI',
    'free.foot': 'The person who makes Meng pays for the AI behind the free lookups, out of pocket. That is why there are limits, and why there is no catch.',
    'say.free': 'I searched everywhere for the Pro plan. It really doesn\'t exist. I\'m shocked too.',
    'key.h': '<span class="l-nb">Your AI.</span> <span class="l-nb">Your money.</span> <span class="l-nb">Your rules.</span>',
    'key.sub': 'You can skip this part: the free lookups are enough for most people. But for unlimited lookups, you can give Meng the key of your Gemini or Claude account. Meng calls the AI directly, skips Meng\'s server, and still charges nothing.',
    'what.h': 'What is a key?',
    'what.p': 'Think of a Wi-Fi password. Google or Anthropic gives you a long string, like <code>AIzaSy…</code>. Paste it into Meng and Meng looks up with your AI account instead of Meng\'s free lookups. A Gemini key is free at Google AI Studio and takes about a minute.',
    'opts.h': 'Looking up with your own AI.', 'opts.tB': 'Your own AI',
    'say.key': 'You can skip this and Meng still works. Scroll past too fast and I\'ll sulk, though.',
    'hand.key': 'key 1 fails? key 2 steps in',
    'data.sub': 'Meng won\'t keep you by holding your data hostage. Leave whenever you like, and your words go with you.',
    'faq.h': '<span class="l-nb">Straight questions.</span> <span class="l-nb">Honest answers.</span>',
    'faq.say': 'If a question is too hard… I look it up.',
    'q9.q': 'Is that bird a chick?',
    'q9.a': 'No. It is a Chim Lạc, the bird that flies across the face of the Đông Sơn bronze drums, redrawn round and soft. It has heard this question a lot, and it sulks every time.',
    'z3.p': 'Look nothing up and nothing leaves the page.',
    'end.p': 'Free, no account needed. Chrome 120 or newer, on a computer.',
    'end.bird': 'Chim Lạc cheering. Click to poke it.',
    'say.end': 'Install it. I\'ll be waiting in the next English article you read.',
    'foot.tip': 'Tip: type any English word on this page.',
    'foot.legal': 'Fonts: Dela Gothic One, Allo, Sriracha (SIL OFL). Bronze drum: pattern by Tom Mai, photo by Bình Giang, Wikimedia Commons, public domain.',
    'foot.lac': 'The Chim Lạc story',
    'lac.tag': 'Meng\'s mascot',
    'lac.h': '<span class="l-nb">I am not</span> <span class="l-nb x-lac__red">a chick.</span>',
    'lac.p': 'The round bird you keep meeting on this page is a Chim Lạc. Its ancestors have been flying across the face of the Đông Sơn bronze drums for more than 2,000 years. It has a whole story, and it is dying to tell it.',
    'lac.b1': 'A bronze drum', 'lac.b2': 'Zoom in on the ancestor', 'lac.b3': 'Hear it talk back',
    'lac.cta': 'Hear the whole story',
    'lac.note': 'About two minutes of scrolling, told in Vietnamese. Bronze drum, family register, a quiz.',
    'lac.alt': 'A real photo of a Đông Sơn bronze drum, slowly zooming in on one Chim Lạc flying on the outer band: long neck, comb-like wings, fanned tail',
    'lac.cuto': 'My ancestor',
    'lac.credit': 'Real photo: a Đông Sơn bronze drum at the National Museum of Vietnamese History. Bình Giang (2009), Wikimedia Commons, public domain.',
    'say.lac': 'A chick? Take a good look at this drum.',
    'q9.link': 'Hear it tell the whole story',
    'toast.go': 'Hear the Chim Lạc story'
  };

  var LINES = {
    vi: {
      hero: ['Bấm vào chữ có gạch chấm. Tôi giải thích cho, khỏi đoán.', 'Ơ, chọc tôi làm gì. Chọc chữ trong bài ấy.', 'Tôi là chim Lạc. Không phải gà con. Ghi nhớ giùm.', 'Chọc nữa là tôi tra luôn cả bạn đấy.'],
      brag: ['Logo khách hàng á? Có tôi đứng đây rồi còn gì.', 'Bốn số 0 này đẹp hơn bốn cái logo. Tôi nói thật.', 'Muốn làm cái tên đầu tiên khoe ở đây? Cài Meng, rồi rủ bạn bè.'],
      ctx: ['Năm bảy nghĩa, tôi chọn đúng một. Không cần cảm ơn đâu. Cảm ơn cũng được.', 'Dịch từng chữ là đoán. Tôi không đoán. Tôi đọc.', 'Một từ, hai câu, hai nghĩa. Tôi làm cái này cả ngày không chán.'],
      steps: ['Thật ra có bước bốn: khoe Meng với bạn bè. Không bắt buộc. Nhưng tôi sẽ nhớ ai không khoe.', 'Ba bước. Tôi đếm bằng cánh vẫn còn dư.', 'Bấm nút M là xong. Tôi lo phần khó.'],
      feat: ['Năm tính năng, không cái nào bắt trả tiền. Tôi kiểm tra kỹ rồi.', 'Tôi thích nhất cái PDF. Đừng nói với mấy cái kia.', 'Mất mạng vẫn rê chuột xem nghĩa được. Tôi cũng không hiểu sao tôi giỏi thế.'],
      free: ['Tôi đi tìm gói Pro khắp nơi rồi. Không có thật. Tôi cũng sốc.', 'Ai trả tiền AI? Người làm Meng. Còn tôi trả bằng sự dễ thương.', 'Hết 1.000 lượt một ngày? Bạn học chăm thật. Dùng AI riêng là tra tiếp.'],
      key: ['Phần này hơi kỹ thuật. Đừng cuộn qua. Tôi dỗi đấy.', 'Key nằm trên máy bạn. Đến tôi còn không được nhìn.', 'Key 1 lỗi thì key 2 vào thay. Còn tôi thì không ai thay được.'],
      lac: ['Gà con á? Nhìn kỹ cái trống này đi.', 'Cụ tổ tôi đấy. Cổ dài, cánh như răng lược, đuôi xoè. Giống gà chỗ nào?', 'Hơn 2.000 năm bay trên trống đồng. Rồi tôi ngồi xuống, tròn ra. Chuyện dài lắm.', 'Bấm nút vàng đi. Tôi kể từ đầu, có cả sổ hộ khẩu.'],
      faq: ['Câu nào khó quá thì… tôi tra.', 'Hỏi gì cũng được. Trừ “có phải gà con không”.', 'Câu cuối cùng là về tôi. Đọc đi.'],
      end: ['Cài đi. Tôi chờ ở bài báo tiếng Anh tiếp theo của bạn.', 'Bấm nút vàng đi. Tôi vẫy nãy giờ mỏi cánh rồi.', 'Không cài cũng được. Tôi chỉ buồn một chút. Một chút thôi.'],
      sleep: 'Hết trang rồi. Tôi ngủ đây. Zzz…',
      sulk: 'Ê, cuộn nhanh thế! Phần key là phần hay nhất đấy. Thôi được, tôi không dỗi. Hơi hơi thôi.',
      squawk: 'MENG! Tôi đây. Gọi gì?',
      invite: ['Muốn nghe đời tôi không? Có trống đồng, có drama.', 'Nãy giờ bạn đọc về Meng. Còn đời tôi thì sao? Muốn nghe không?'],
      found: 'Bạn gõ “{w}”. Tôi gạch chân trên trang rồi đấy. Meng thật còn giải thích nữa.',
      missing: 'Trang này không có “{w}”. Bôi đen nó trên một trang thật, Meng giải thích cho.'
    },
    en: {
      hero: ['Click a word with a dotted underline. I\'ll explain it. No guessing.', 'Hey, why poke me? Poke the words in the article.', 'I am a Chim Lạc. Not a chick. Please make a note.', 'Poke me again and I\'ll look you up too.'],
      brag: ['Customer logos? I\'m standing right here. That\'s a logo.', 'These four zeros look better than four logos. Honestly.', 'Want to be the first name we brag about here? Install Meng, then tell your friends.'],
      ctx: ['Half a dozen meanings, I pick the right one. No need to thank me. You can, though.', 'Word-by-word is guessing. I don\'t guess. I read.', 'One word, two sentences, two meanings. I could do this all day.'],
      steps: ['There is a step four, actually: show Meng to your friends. Optional. But I\'ll remember who didn\'t.', 'Three steps. I can count them on one wing.', 'Press M and you\'re done. I do the hard part.'],
      feat: ['Five features, and none of them asks for money. I checked. Carefully.', 'My favourite is the PDF one. Don\'t tell the others.', 'Hover for the meaning even offline. I don\'t know how I\'m this good either.'],
      free: ['I searched everywhere for the Pro plan. It really doesn\'t exist. I\'m shocked too.', 'Who pays for the AI? The person who makes Meng. I pay in cuteness.', 'Used up 1,000 lookups in a day? You study hard. Use your own AI and keep going.'],
      key: ['This part is a bit technical. Don\'t scroll past it. I will sulk.', 'Your key stays on your computer. Even I don\'t get to see it.', 'If key 1 fails, key 2 steps in. Nobody can step in for me, though.'],
      lac: ['A chick? Take a good look at this drum.', 'That is my ancestor. Long neck, comb-like wings, fanned tail. Which part looks like a chick?', 'Over 2,000 years flying on bronze drums. Then I sat down and got round. Long story.', 'Press the yellow button. I tell it from the start, family register included.'],
      faq: ['If a question is too hard… I look it up.', 'Ask anything. Except “is that a chick?”.', 'The last question is about me. Read it.'],
      end: ['Install it. I\'ll be waiting in the next English article you read.', 'Press the yellow button. My wing hurts from all this waving.', 'You don\'t have to install it. I\'ll just be a little sad. A little.'],
      sleep: 'End of the page. I\'m going to sleep. Zzz…',
      sulk: 'Hey, that was fast! The key part is the best part. Fine, I\'m not sulking. Only a little.',
      squawk: 'MENG! I\'m here. What\'s up?',
      invite: ['Want to hear my life story? Bronze drums, drama, the works.', 'You have read all about Meng. What about me? Want to hear it?'],
      found: 'You typed “{w}”. I underlined it on the page. The real Meng explains it too.',
      missing: 'There is no “{w}” on this page. Select it on a real page and Meng will explain it.'
    }
  };

  var doc = document;
  var $$ = function (s, el) { return [].slice.call((el || doc).querySelectorAll(s)); };
  var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var lang = 'vi';
  var turn = {};
  var L = function () { return LINES[lang]; };
  doc.addEventListener('meng:lang', function (e) { lang = e.detail; turn = {}; sleepy(isAsleep, true); });

  /* ---------- toast ---------- */
  var toast = doc.getElementById('x-toast'), toastTimer;
  var toastGo = toast && toast.querySelector('.x-toast__go');
  function say(text, pose, withLink) {
    if (!toast) return;
    toast.querySelector('p').textContent = text;
    if (toastGo) toastGo.hidden = !withLink;
    toast.querySelector('img').src = 'img/chim-lac-' + (pose || 'normal') + '-m.svg';
    toast.hidden = false;
    toast.classList.remove('is-in'); void toast.offsetWidth; toast.classList.add('is-in');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toast.hidden = true; }, withLink ? 9000 : 4800);
  }
  if (toast) toast.addEventListener('click', function () { toast.hidden = true; });

  /* ---------- poke a bird: it squashes and says its next line ---------- */
  function bounce(el) { el.classList.remove('is-poked'); void el.offsetWidth; el.classList.add('is-poked'); }
  $$('.x-poke').forEach(function (b) {
    b.addEventListener('animationend', function () { b.classList.remove('is-poked'); });
    b.addEventListener('click', function () {
      var name = b.getAttribute('data-cameo'), bubble = doc.querySelector('[data-say="' + name + '"]');
      bounce(b);
      if (name === 'end' && isAsleep) return;
      var lines = L()[name]; if (!lines || !bubble) return;
      turn[name] = ((turn[name] || 0) + 1) % lines.length;
      bubble.textContent = lines[turn[name]];
      bounce(bubble);
    });
  });

  /* ---------- the logo squawks ---------- */
  function chirp() {
    try {
      var Ctx = window.AudioContext || window.webkitAudioContext; if (!Ctx) return;
      var ac = chirp.ac || (chirp.ac = new Ctx()), t = ac.currentTime;
      [0, 0.16].forEach(function (d, i) {
        var o = ac.createOscillator(), g = ac.createGain();
        o.type = 'triangle';
        o.frequency.setValueAtTime(i ? 1500 : 1100, t + d);
        o.frequency.exponentialRampToValueAtTime(i ? 2300 : 1900, t + d + 0.09);
        g.gain.setValueAtTime(0.0001, t + d);
        g.gain.exponentialRampToValueAtTime(0.18, t + d + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t + d + 0.13);
        o.connect(g); g.connect(ac.destination); o.start(t + d); o.stop(t + d + 0.15);
      });
    } catch (e) {}
  }
  var logo = doc.getElementById('logo');
  if (logo) logo.addEventListener('click', function () {
    chirp();
    $$('.x-poke').forEach(bounce);
    say(L().squawk, 'cheer');
  });

  /* ---------- type any English word: the page underlines it ---------- */
  var buf = '', bufTimer, main = doc.getElementById('noi-dung');
  function unmark() {
    $$('mark.x-found').forEach(function (m) { var p = m.parentNode; p.replaceChild(doc.createTextNode(m.textContent), m); p.normalize(); });
  }
  function find(word) {
    unmark();
    var re = new RegExp('\\b' + word + '\\b', 'i');
    var walker = doc.createTreeWalker(main, NodeFilter.SHOW_TEXT, {
      acceptNode: function (n) {
        var el = n.parentElement;
        if (!el || el.closest('script, style, svg, .x-ghost, [hidden], .m-marquee')) return NodeFilter.FILTER_REJECT;
        return re.test(n.nodeValue) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
      }
    });
    var node, best = null, vh = window.innerHeight;
    while ((node = walker.nextNode())) {
      var r = node.parentElement.getBoundingClientRect();
      if (!r.width && !r.height) continue;
      if (!best) best = node;
      if (r.top >= 0 && r.bottom <= vh) { best = node; break; }
    }
    if (!best) { say(L().missing.replace('{w}', word), 'think'); return; }
    var m = best.nodeValue.match(re), start = best.nodeValue.search(re);
    var hit = best.splitText(start); hit.splitText(m[0].length);
    var mark = doc.createElement('mark'); mark.className = 'x-found';
    hit.parentNode.replaceChild(mark, hit); mark.appendChild(hit);
    mark.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'center' });
    say(L().found.replace('{w}', m[0]), 'happy');
  }
  doc.addEventListener('keydown', function (e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    var t = e.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    if (e.key && e.key.length === 1 && /[a-z]/i.test(e.key)) {
      buf += e.key.toLowerCase();
      clearTimeout(bufTimer);
      bufTimer = setTimeout(function () { var w = buf; buf = ''; if (w.length >= 3) find(w); }, 800);
    } else if (e.key !== 'Shift') { buf = ''; }
  });

  /* ---------- scrolling past the key section too fast makes the bird sulk ---------- */
  var keySec = doc.getElementById('key-rieng'), keyIn = 0, sulked = false;
  if (keySec && 'IntersectionObserver' in window) {
    new IntersectionObserver(function (entries) {
      var e = entries[0];
      if (e.isIntersecting) { keyIn = Date.now(); return; }
      if (!sulked && keyIn && e.boundingClientRect.bottom < 0 && Date.now() - keyIn < 2600) { sulked = true; say(L().sulk, 'think'); }
    }, { threshold: 0 }).observe(keySec);
  }

  /* ---------- at the very bottom the bird goes to sleep ---------- */
  var endBird = doc.querySelector('.x-end__bird'), endSay = doc.querySelector('[data-say="end"]'), isAsleep = false;
  function sleepy(on, force) {
    if (!endBird || (on === isAsleep && !force)) return;
    isAsleep = on;
    endBird.setAttribute('data-pose', on ? 'sleep' : 'cheer');
    doc.body.classList.toggle('is-asleep', on);
    if (endSay) endSay.textContent = on ? L().sleep : L().end[turn.end || 0];
  }
  var legal = doc.querySelector('.l-foot__legal');
  if (legal && 'IntersectionObserver' in window) {
    new IntersectionObserver(function (entries) { sleepy(entries[0].isIntersecting); }, { threshold: 0.6 }).observe(legal);
  }

  /* ---------- now and then the bird asks if you want its story (once a visit, and never after the story section) ---------- */
  var lacSec = doc.getElementById('chim-lac'), lacSeen = false, invited = false, startedAt = Date.now();
  var feat = doc.getElementById('tinh-nang'), keyEnd = doc.getElementById('key-rieng');
  function invite() {
    if (invited || lacSeen || isAsleep) return;
    invited = true;
    var lines = L().invite;
    say(lines[Math.floor(Math.random() * lines.length)], 'happy', true);
  }
  if ('IntersectionObserver' in window) {
    if (lacSec) new IntersectionObserver(function (entries) { if (entries[0].isIntersecting) lacSeen = true; }, { threshold: 0.2 }).observe(lacSec);
    [feat, keyEnd].forEach(function (sec) {
      if (!sec) return;
      var io = new IntersectionObserver(function (entries) {
        var e = entries[0];
        if (e.isIntersecting || e.boundingClientRect.top > 0) return;
        io.disconnect();
        setTimeout(function () { if (Date.now() - startedAt > 20000) invite(); }, 1200);
      }, { threshold: 0 });
      io.observe(sec);
    });
  }

  /* ---------- the story opening: the drum photo zooms in on the ancestor ---------- */
  var lacFrame = doc.querySelector('.x-lac__frame'), lacZoom = doc.querySelector('.x-lac__zoom');
  if (lacFrame) {
    var lacPlay = function () {
      lacFrame.classList.add('is-on');
      var bubble = doc.querySelector('[data-say="lac"]');
      if (reduced) { if (lacZoom) lacZoom.textContent = '× 6'; return; }
      var t0 = performance.now();
      (function tick(now) {
        var k = Math.min(1, (now - t0) / 2600);
        var e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
        if (lacZoom) lacZoom.textContent = '× ' + Math.max(1, Math.round(Math.pow(6, e)));
        if (k < 1) requestAnimationFrame(tick);
      })(t0);
      setTimeout(function () {
        if (!bubble || turn.lac) return;
        turn.lac = 1;
        bubble.textContent = L().lac[1];
        bounce(bubble);
      }, 3000);
    };
    if ('IntersectionObserver' in window && !reduced) {
      var lacIO = new IntersectionObserver(function (entries) {
        if (!entries[0].isIntersecting) return;
        lacIO.disconnect();
        setTimeout(lacPlay, 300);
      }, { threshold: 0.55 });
      lacIO.observe(lacFrame);
    } else lacPlay();
  }

  /* ---------- the birds can be poked, not dragged ---------- */
  var BIRD_IMG = 'img[src*="chim-lac"]';
  Array.prototype.forEach.call(doc.querySelectorAll(BIRD_IMG), function (img) { img.setAttribute('draggable', 'false'); });
  doc.addEventListener('dragstart', function (e) {
    if (e.target && e.target.closest && (e.target.closest('.x-poke') || e.target.closest(BIRD_IMG))) e.preventDefault();
  });

  /* ---------- livelier windows: popups land, the translation streams, the steps play, magnifiers ---------- */
  var reduce = !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
  var hasIO = 'IntersectionObserver' in window;
  var SPARK = '<span class="ai" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path class="big" d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/><g class="tw1"><path d="M20 3v4"/><path d="M22 5h-4"/></g><g class="tw2"><path d="M4 17v2"/><path d="M5 18H3"/></g></svg></span>';
  var each = function (sel, fn, root) { Array.prototype.forEach.call((root || doc).querySelectorAll(sel), fn); };

  var stream = doc.querySelector('.l-passage .m-pop__text');
  var streamText = stream && stream.firstChild && stream.firstChild.nodeType === 3 ? stream.firstChild : null;
  function playStream() {
    if (!streamText) return;
    var full = streamText.nodeValue, i = 0;
    streamText.nodeValue = '';
    (function tick() { i = Math.min(full.length, i + 2); streamText.nodeValue = full.slice(0, i); if (i < full.length) setTimeout(tick, 30); })();
  }
  if (hasIO && !reduce) {
    doc.documentElement.classList.add('x-anim');
    var winIO = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (!e.isIntersecting) return;
        e.target.classList.add('is-seen'); winIO.unobserve(e.target);
        if (streamText && e.target.contains(stream)) setTimeout(playStream, 350);
      });
    }, { threshold: 0.35 });
    each('.x-win', function (w) { if (!w.closest('.x-loupe')) winIO.observe(w); });
  }

  var grid = doc.querySelector('.x-steps__grid');
  if (grid && !reduce) {
    var cards = Array.prototype.slice.call(grid.children);
    var pop3 = grid.querySelector('.l-step__pop');
    if (pop3) {
      var wait = doc.createElement('div');
      wait.className = 'm-pop__wait x-s3wait'; wait.setAttribute('aria-hidden', 'true');
      wait.innerHTML = SPARK + '<span data-i18n="x.explaining">Đang giải thích…</span>';
      pop3.appendChild(wait);
    }
    grid.classList.add('x-anim');
    var stepTick = function () {
      var vh = window.innerHeight, tops = cards.map(function (c) { return c.getBoundingClientRect().top; });
      var row = Math.abs(tops[0] - tops[tops.length - 1]) < 24;
      cards.forEach(function (c, i) {
        var limit = row ? vh * (0.8 - 0.15 * i) : vh * 0.72;
        if (tops[i] < limit) c.classList.add('is-on'); else if (tops[i] > vh) c.classList.remove('is-on');
      });
    };
    var stepQueued = false;
    window.addEventListener('scroll', function () {
      if (stepQueued) return; stepQueued = true;
      requestAnimationFrame(function () { stepQueued = false; stepTick(); });
    }, { passive: true });
    window.addEventListener('resize', stepTick);
    stepTick();
  }

  var loupes = doc.querySelectorAll('.x-loupe');
  var narrow = window.matchMedia ? matchMedia('(max-width: 960px)') : { matches: false };
  function offsetIn(el, win) {
    var x = 0, y = 0;
    while (el && el !== win) {
      x += el.offsetLeft; y += el.offsetTop;
      var next = el.offsetParent;
      if (!next || (next !== win && !win.contains(next))) return null;
      el = next;
    }
    return [x + win.clientLeft, y + win.clientTop];
  }
  function buildLoupe(lp) {
    if (narrow.matches) { lp.classList.remove('is-ready'); return; }
    var art = lp.parentElement, win = art.querySelector('.m-window');
    var targets = win ? win.querySelectorAll(lp.getAttribute('data-loupe-for')) : [];
    var box = null;
    Array.prototype.forEach.call(targets, function (t) {
      var o = offsetIn(t, win); if (!o) return;
      var b = [o[0], o[1], o[0] + t.offsetWidth, o[1] + t.offsetHeight];
      box = box ? [Math.min(box[0], b[0]), Math.min(box[1], b[1]), Math.max(box[2], b[2]), Math.max(box[3], b[3])] : b;
    });
    if (!box) return;
    var fx = (box[0] + box[2]) / 2, fy = (box[1] + box[3]) / 2;
    var s = parseFloat(lp.getAttribute('data-loupe-scale')) || 2;
    var dx = parseFloat(lp.getAttribute('data-loupe-dx')) || 0, dy = parseFloat(lp.getAttribute('data-loupe-dy')) || 0;
    lp.classList.add('is-ready');
    var d = lp.offsetWidth, r = (d - 8) / 2;
    var view = lp.querySelector('.x-loupe__view');
    var copy = win.cloneNode(true);
    ['role', 'aria-label', 'data-i18n-attr', 'id'].forEach(function (a) { copy.removeAttribute(a); });
    each('[id]', function (n) { n.removeAttribute('id'); }, copy);
    copy.classList.add('is-seen');
    copy.style.width = win.offsetWidth + 'px';
    view.innerHTML = ''; view.appendChild(copy);
    view.style.transform = 'translate(' + (r - fx * s) + 'px, ' + (r - fy * s) + 'px) scale(' + s + ')';
    var atLeft = lp.getAttribute('data-loupe-at') === 'left';
    var cx = atLeft ? win.offsetLeft - d * 0.25 + dx : win.offsetLeft + win.offsetWidth - d * 0.3 + dx;
    var cy = atLeft ? win.offsetTop + fy + dy : win.offsetTop + win.offsetHeight - d * 0.25 + dy;
    var left = cx - d / 2, top = cy - d / 2;
    var ring = lp.ring || (lp.ring = art.appendChild(Object.assign(doc.createElement('span'), { className: 'x-loupe-ring' })));
    ring.setAttribute('aria-hidden', 'true'); ring.classList.add('is-ready'); if (lp.on || lp.classList.contains('is-on')) ring.classList.add('is-on');
    var pill = lp.getAttribute('data-loupe-ring') === 'pill';
    var rw = box[2] - box[0] + (pill ? 14 : 22), rh = box[3] - box[1] + (pill ? 12 : 18);
    ring.classList.toggle('x-loupe-ring--pill', pill);
    ring.style.width = Math.round(rw) + 'px'; ring.style.height = Math.round(rh) + 'px';
    ring.style.left = Math.round(win.offsetLeft + fx - rw / 2) + 'px'; ring.style.top = Math.round(win.offsetTop + fy - rh / 2) + 'px';
    var room = window.innerWidth - 10 - (art.getBoundingClientRect().left + left + d + 60);
    if (room < 0) left += room;
    lp.style.left = Math.round(left) + 'px'; lp.style.top = Math.round(top) + 'px';
  }
  function buildLoupes() { Array.prototype.forEach.call(loupes, buildLoupe); }
  if (loupes.length) {
    if (hasIO && !reduce) {
      var lpIO = new IntersectionObserver(function (entries) {
        entries.forEach(function (e) {
        if (!e.isIntersecting) return;
        var lp = e.target; lpIO.unobserve(lp);
        setTimeout(function () { if (lp.ring) lp.ring.classList.add('is-on'); }, 300);
        setTimeout(function () { lp.classList.add('is-on'); }, 650);
      });
      }, { threshold: 0.6 });
      Array.prototype.forEach.call(loupes, function (lp) { lpIO.observe(lp); });
    } else {
      Array.prototype.forEach.call(loupes, function (lp) { lp.classList.add('is-on'); lp.on = true; });
    }
    var lpTimer = 0, later = function () { clearTimeout(lpTimer); lpTimer = setTimeout(buildLoupes, 180); };
    window.addEventListener('resize', later);
    doc.addEventListener('meng:lang', later);
    window.addEventListener('load', buildLoupes);
    if (doc.fonts && doc.fonts.ready) doc.fonts.ready.then(buildLoupes);
    buildLoupes();
  }
})();
