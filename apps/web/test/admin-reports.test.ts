import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { MengLibrary } from '@meng/client';
import type { AdminReport, AdminReportDetail, ReportId, Timestamp } from '@meng/domain';
import { translator } from '@meng/ui/i18n';
import { LocaleContext } from '../src/locale.tsx';
import { ReportBody, ReportRow } from '../src/screens/admin-reports.tsx';
import { EmailsShown, maskEmail } from '../src/screens/admin-emails.tsx';
import { WebContext } from '../src/use.ts';

const ATTACK = '<script>alert(1)</script><img src=x onerror=alert(2)>"\'><svg onload=alert(3)>';
const id = 'M-7K2Q9X' as ReportId;
const at = Date.UTC(2026, 11, 18, 9) as Timestamp;
const idle = (): Promise<never> => new Promise(() => {});
const meng = { admin: { reportImage: idle } } as unknown as MengLibrary;

function render(element: ReactElement): string {
  return renderToStaticMarkup(createElement(LocaleContext, { value: translator('vi') }, createElement(WebContext, { value: { meng, signedOut: () => {}, places: new Map() } }, element)));
}
/** The tags React drew, without their quoted values: escaped text holds no `<` and an escaped value no `"`, so every tag and attribute name here is one the page meant. */
function inert(html: string): void {
  const tags = (html.match(/<(?:[^>"]|"[^"]*")+>/g) ?? []).map((tag) => tag.replace(/="[^"]*"/g, '=""'));
  assert.ok(!tags.some((tag) => /^<(script|img|iframe|object|embed)\b/i.test(tag)), 'no element comes from what the sender wrote');
  assert.ok(!tags.some((tag) => /\son[a-z]+=/i.test(tag)), 'no tag carries an event handler');
}

test('a report row shows markup as text', () => {
  const row: AdminReport = { id, at, kind: ATTACK, from: ATTACK, excerpt: ATTACK, replyTo: ATTACK, images: 1 };
  const html = render(createElement(ReportRow, { report: row, open: false }));
  inert(html);
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), 'the message reads as the characters the sender typed');
});

test('an open report shows markup as text in its message, details, image names and reply address, and its mail link stays a mailto link', () => {
  const report: AdminReportDetail = {
    id, at, keptUntil: at, kind: 'bug', from: 'guest', message: ATTACK, replyTo: `${ATTACK}@x.y`,
    details: [{ key: ATTACK, value: ATTACK }, { key: 'html', value: ATTACK }], images: [{ type: 'image/gif', name: ATTACK, bytes: 30 }],
  };
  const html = render(createElement(ReportBody, { report }));
  inert(html);
  const mailto = /href="(mailto:[^"]*)"/.exec(html)?.[1] ?? '';
  assert.ok(mailto.startsWith('mailto:%3Cscript%3E'), 'the address is encoded into the link');
  assert.ok(!/[<>"' ]/.test(mailto.replace(/&amp;/g, '&')), 'nothing in the link closes the attribute or the URL');
  assert.ok(!/href="(?!mailto:)/.test(html), 'the only link is the mailto link');
});

test('an email shows hidden until the owner asks to see it', () => {
  assert.equal(maskEmail('nguyen.van@gmail.com'), 'n***@g***.com');
  assert.equal(maskEmail('tester@example.test'), 't***@e***.test');
  assert.equal(maskEmail('đông@công-ty.com.vn'), 'đ***@c***.vn');
  assert.equal(maskEmail('a@localhost'), 'a***@***');
  assert.equal(maskEmail('no-at-sign'), 'n***');
  const report: AdminReportDetail = { id, at, keptUntil: at, kind: 'bug', from: null, message: '', replyTo: 'nguyen.van@gmail.com', details: [], images: [] };
  const hidden = render(createElement(ReportBody, { report }));
  assert.ok(hidden.includes('n***@g***.com'), 'the address shows hidden by default');
  assert.ok(!hidden.replace(/href="[^"]*"/g, '').includes('nguyen.van'), 'nothing on the page shows the address except the mail link');
  const shown = render(createElement(EmailsShown, { value: true }, createElement(ReportBody, { report })));
  assert.ok(shown.includes('Trả lời qua nguyen.van@gmail.com'), 'the owner sees the address once they asked');
});
