/** The two pages the extension's sign-in window shows around Google's own page, in the Landing look of Meng 2.
 *  The extension asks for them with `ui=<locale>` on `GET /oauth/authorize`; without it the window only redirects, as before. */
export type PageLocale = 'vi' | 'en';
export const pageLocaleOf = (value: string | null): PageLocale | null => (value === 'vi' || value === 'en' ? value : null);

/** The bridge stays long enough to read its one line about what Meng asks Google for; the farewell long enough to read its title.
 *  A bar along the bottom fills over that time, so the move to the next page reads as planned, not as a jump.
 *  Whole seconds only: browsers drop the fraction of a meta refresh time, so 0.8 refreshes at once. */
export const BRIDGE_SECONDS = 2;
export const FAREWELL_SECONDS = 1;

const TEXT = {
  vi: {
    bridgeTitle: 'Bay sang Google.',
    bridgeBody: 'Meng chỉ xin email của bạn để giữ từ đã lưu. Không đọc thư, không đụng Drive.',
    bridgeTape: 'Miễn phí · Không quảng cáo · Từ là của bạn',
    bridgeMoving: 'Đang chuyển…',
    bridgeLink: 'Chưa chuyển? Bấm vào đây.',
    farewellTitle: 'Xong rồi.',
    farewellBody: 'Cửa sổ này tự đóng. Quay lại trang bạn đang đọc nhé.',
    farewellLink: 'Cửa sổ chưa đóng? Bấm vào đây.',
    consentTitle: '{host} muốn dùng sổ từ Meng của bạn',
    consentLocal: 'Một ứng dụng trên máy này',
    consentNamed: 'Ứng dụng tự giới thiệu là "{name}". Meng không kiểm chứng được tên này, nên hãy xem địa chỉ ở trên.',
    consentTrust: 'Chỉ cho phép nếu bạn vừa tự thêm Meng vào AI của mình ở đó.',
    consentRead: 'Đọc từ và các lần tra',
    consentReadNote: 'Từ và đoạn văn đã tra, câu chứa nó, nghĩa và giải thích của Meng, tiêu đề trang và tên miền. Không có địa chỉ đầy đủ của trang.',
    consentStatus: 'Đổi trạng thái từ',
    consentStatusNote: 'Đang học, Đã thuộc, Bỏ qua. Bạn đổi lại được bất cứ lúc nào.',
    consentAccount: 'Sổ từ của {email}. Thu hồi bất cứ lúc nào ở mục Phiên đăng nhập của webapp.',
    consentDeny: 'Từ chối',
    consentAllow: 'Cho phép',
    connectedTitle: 'Đã kết nối.',
    connectedBody: 'Đang quay lại {name}. Hỏi nó về các từ bạn đã tra nhé.',
    refusedTitle: 'Đã từ chối.',
    refusedBody: 'Đang quay lại {name}. Nó không đọc được gì trong sổ từ của bạn.',
    backLink: 'Chưa chuyển? Bấm vào đây.',
  },
  en: {
    bridgeTitle: 'Off to Google.',
    bridgeBody: 'Meng only asks Google for your email, to keep the words you save. It never reads your mail or touches your Drive.',
    bridgeTape: 'Free · No ads · Your words stay yours',
    bridgeMoving: 'Moving on…',
    bridgeLink: 'Still here? Click here.',
    farewellTitle: 'All done.',
    farewellBody: 'This window closes by itself. Head back to what you were reading.',
    farewellLink: 'Window still open? Click here.',
    consentTitle: '{host} wants to use your Meng notebook',
    consentLocal: 'An app on this computer',
    consentNamed: 'It calls itself "{name}". Meng cannot check that name, so go by the address above.',
    consentTrust: 'Allow only if you just added Meng to your AI there yourself.',
    consentRead: 'Read your words and lookups',
    consentReadNote: 'The words and passages you looked up, their sentences, Meng\'s meanings and explanations, page titles and site names. Not the full address of a page.',
    consentStatus: 'Change the status of a word',
    consentStatusNote: 'Learning, Known, Skipped. You can change it back at any time.',
    consentAccount: 'The notebook of {email}. Revoke it at any time under Sessions in the webapp.',
    consentDeny: 'Deny',
    consentAllow: 'Allow',
    connectedTitle: 'Connected.',
    connectedBody: 'Going back to {name}. Ask it about the words you looked up.',
    refusedTitle: 'Denied.',
    refusedBody: 'Going back to {name}. It cannot read anything in your notebook.',
    backLink: 'Still here? Click here.',
  },
} as const satisfies Record<PageLocale, Record<string, string>>;

/** No script runs on these pages; the meta refresh moves on, and the link is there when it does not. */
export const OAUTH_PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
/** The consent page posts its one form to this server. The page that answers the post moves on to the AI by a meta refresh, which `form-action` does not govern. */
export const CONSENT_PAGE_CSP = OAUTH_PAGE_CSP.replace("form-action 'none'", "form-action 'self'");
const fill = (text: string, values: Record<string, string>): string => text.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? '');

const escape = (text: string): string => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

export function bridgePage(locale: PageLocale, next: string): string {
  const t = TEXT[locale];
  return page(locale, t.bridgeTitle, next, BRIDGE_SECONDS, 'cream', `
    <div class="tape" aria-hidden="true">${escape(t.bridgeTape)}</div>
    <img class="bird bob" src="/oauth/chim-lac-cheer.svg" alt="" width="150" height="150">
    <h1>${escape(t.bridgeTitle)}</h1>
    <p>${escape(t.bridgeBody)}</p>
    <span class="pill" role="status">${escape(t.bridgeMoving)}</span>
    <a class="more" href="${escape(next)}">${escape(t.bridgeLink)}</a>
    <div class="timer" aria-hidden="true"><i></i></div>`);
}

export function farewellPage(locale: PageLocale, next: string): string {
  const t = TEXT[locale];
  return page(locale, t.farewellTitle, next, FAREWELL_SECONDS, 'yellow', `
    <img class="bird" src="/oauth/chim-lac-cheer.svg" alt="" width="150" height="150">
    <h1>${escape(t.farewellTitle)}</h1>
    <p role="status">${escape(t.farewellBody)}</p>
    <a class="more" href="${escape(next)}">${escape(t.farewellLink)}</a>
    <div class="timer" aria-hidden="true"><i></i></div>`);
}

/** What an AI client asks for on `GET /oauth/agent/authorize`, shown after Google so the user sees which account and which AI.
 *  The heading names the host the answer goes to, which the client cannot fake; the name it registered with is anyone's pick, so it comes second.
 *  `host` is null for a loopback redirect, which any program on the computer can open. */
export interface ConsentAsk { name: string; host: string | null; email: string; consent: string; status: boolean }
export function consentPage(locale: PageLocale, ask: ConsentAsk): string {
  const t = TEXT[locale];
  const values = { name: ask.name, host: ask.host ?? t.consentLocal, email: ask.email };
  const title = fill(t.consentTitle, values);
  return page(locale, title, null, 0, 'cream', `
    <img class="bird" src="/oauth/chim-lac-cheer.svg" alt="" width="110" height="110">
    <h1 class="ask">${escape(title)}</h1>
    <p>${escape(fill(t.consentNamed, values))} ${escape(t.consentTrust)}</p>
    <form method="post" action="/oauth/agent/consent" class="card">
      <input type="hidden" name="consent" value="${escape(ask.consent)}">
      <label class="perm"><input type="checkbox" checked disabled><span><b>${escape(t.consentRead)}</b><small>${escape(t.consentReadNote)}</small></span></label>
      ${ask.status ? `<label class="perm"><input type="checkbox" name="status" value="on" checked><span><b>${escape(t.consentStatus)}</b><small>${escape(t.consentStatusNote)}</small></span></label>` : ''}
      <small class="who">${escape(fill(t.consentAccount, values))}</small>
      <div class="row"><button name="decision" value="deny">${escape(t.consentDeny)}</button><button name="decision" value="allow" class="go">${escape(t.consentAllow)}</button></div>
    </form>`);
}
/** After the consent form: back to the AI, with the code or with `error=access_denied`. */
export function agentDonePage(locale: PageLocale, name: string, allowed: boolean, next: string): string {
  const t = TEXT[locale];
  const title = allowed ? t.connectedTitle : t.refusedTitle;
  return page(locale, title, next, FAREWELL_SECONDS, allowed ? 'yellow' : 'cream', `
    <img class="bird" src="/oauth/chim-lac-cheer.svg" alt="" width="150" height="150">
    <h1>${escape(title)}</h1>
    <p role="status">${escape(fill(allowed ? t.connectedBody : t.refusedBody, { name }))}</p>
    <a class="more" href="${escape(next)}">${escape(t.backLink)}</a>
    <div class="timer" aria-hidden="true"><i></i></div>`);
}

function page(locale: PageLocale, title: string, next: string | null, seconds: number, ground: 'cream' | 'yellow', body: string): string {
  return `<!doctype html>
<html lang="${locale}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer">
${next === null ? '' : `<meta http-equiv="refresh" content="${seconds};url=${escape(next)}">`}
<title>Meng · ${escape(title)}</title>
<style>
@font-face{font-family:Allo;src:url(/oauth/AlloVariableFriendly.woff2) format("woff2");font-weight:100 900;font-display:swap}
@font-face{font-family:Dela;src:url(/oauth/DelaGothicOne-VietLatin.woff2) format("woff2");font-display:swap}
*{box-sizing:border-box}
html{height:100%}
body{min-height:100%;margin:0}
body{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;padding:24px;text-align:center;overflow-x:hidden;position:relative;
  background:${ground === 'cream' ? '#fdf4db' : '#ffd23f'};color:#1f0b05;font-family:Allo,system-ui,sans-serif}
h1{margin:0;font:400 clamp(30px,6vw,44px)/1.12 Dela,Allo,system-ui,sans-serif;text-transform:uppercase;word-spacing:.18em}
p{margin:0;max-width:440px;font-size:16px;line-height:1.5;font-weight:${ground === 'cream' ? 500 : 600};color:${ground === 'cream' ? '#5c3a2a' : '#1f0b05'}}
.bird{width:150px;height:150px}
.tape{position:absolute;top:22px;left:-40px;rotate:-6deg;background:#1f0b05;color:#ffd23f;font:800 12px/1 Allo,system-ui,sans-serif;letter-spacing:.08em;text-transform:uppercase;padding:9px 48px;white-space:nowrap}
.pill{display:inline-flex;align-items:center;border:2.5px solid #1f0b05;border-radius:999px;background:#fff;padding:7px 16px;font:800 12px/1 Allo,system-ui,sans-serif;text-transform:uppercase;letter-spacing:.03em;box-shadow:2px 2px 0 #1f0b05}
.more{position:absolute;bottom:22px;font-size:13px;color:#5c3a2a}
.timer{position:absolute;left:0;right:0;bottom:0;height:6px;background:rgba(31,11,5,.14)}
.timer i{display:block;height:100%;width:100%;background:#1f0b05;transform-origin:left;animation:fill ${seconds}s linear both}
@keyframes fill{from{transform:scaleX(0)}to{transform:scaleX(1)}}
.more:focus-visible{outline:3px solid #1f0b05;outline-offset:3px}
@keyframes bob{0%,100%{translate:0 0}50%{translate:0 -6px}}
.bob{animation:bob 1.6s ease-in-out infinite}
h1.ask{font-size:clamp(22px,4.4vw,30px);max-width:560px}
.card{display:flex;flex-direction:column;gap:12px;width:min(100%,460px);text-align:left;background:#fff;border:2.5px solid #1f0b05;border-radius:14px;padding:16px 18px;box-shadow:4px 4px 0 #1f0b05}
.perm{display:flex;gap:12px;align-items:flex-start;cursor:pointer}
.perm input{width:22px;height:22px;margin:1px 0 0;accent-color:#c62a1a;flex:none}
.perm b{display:block;font-size:16px}
.perm small,.who{display:block;font-size:13px;line-height:1.45;color:#5c3a2a}
.row{display:flex;gap:10px;justify-content:flex-end;flex-wrap:wrap}
button{font:800 15px/1 Allo,system-ui,sans-serif;min-height:44px;padding:0 18px;border-radius:10px;border:2.5px solid #1f0b05;background:#fff;color:#1f0b05;cursor:pointer}
button.go{background:#c62a1a;color:#fff}
button:focus-visible,.perm input:focus-visible{outline:3px solid #1f0b05;outline-offset:3px}
@media (prefers-reduced-motion:reduce){.bob{animation:none}.timer{display:none}}
</style>
</head>
<body>${body}
</body>
</html>
`;
}
