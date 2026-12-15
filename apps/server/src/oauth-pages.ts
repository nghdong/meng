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
  },
} as const satisfies Record<PageLocale, Record<string, string>>;

/** No script runs on these pages; the meta refresh moves on, and the link is there when it does not. */
export const OAUTH_PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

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

function page(locale: PageLocale, title: string, next: string, seconds: number, ground: 'cream' | 'yellow', body: string): string {
  return `<!doctype html>
<html lang="${locale}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta http-equiv="refresh" content="${seconds};url=${escape(next)}">
<title>Meng · ${escape(title)}</title>
<style>
@font-face{font-family:Allo;src:url(/oauth/AlloVariableFriendly.woff2) format("woff2");font-weight:100 900;font-display:swap}
@font-face{font-family:Dela;src:url(/oauth/DelaGothicOne-VietLatin.woff2) format("woff2");font-display:swap}
*{box-sizing:border-box}
html,body{height:100%;margin:0}
body{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;padding:24px;text-align:center;overflow:hidden;position:relative;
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
@media (prefers-reduced-motion:reduce){.bob{animation:none}.timer{display:none}}
</style>
</head>
<body>${body}
</body>
</html>
`;
}
