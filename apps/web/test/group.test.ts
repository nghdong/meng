import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { MengLibrary } from '@meng/client';
import type { GroupId, GroupInvite, GroupMember, HeldKeyView, JoinedGroup, LedGroup, MemberId, Timestamp } from '@meng/domain';
import type { Locale } from '@meng/ui/i18n';
import { MESSAGES, translator } from '@meng/ui/i18n';
import { LocaleContext } from '../src/locale.tsx';
import { hrefOf, routeOf } from '../src/route.ts';
import { CreateGroup, JoinedView, LedView, payerLine } from '../src/screens/group.tsx';
import { JoinForm, Welcome } from '../src/screens/invite.tsx';
import { WebContext } from '../src/use.ts';

const render = (locale: Locale, element: ReactElement): string => renderToStaticMarkup(createElement(LocaleContext, { value: translator(locale) },
  createElement(WebContext, { value: { meng: {} as MengLibrary, signedOut: () => {}, places: new Map() } }, element)));
const yes = async () => true;
const held: HeldKeyView = {
  provider: 'anthropic', model: 'claude-haiku-5-5', hint: 'Lm4q', createdAt: Date.UTC(2026, 11, 22) as Timestamp, state: 'ready', pausedBy: null, trouble: null,
  restUntil: null, capMicroUsd: 10_000_000, spentMicroUsd: 0, lookups: 0,
};
const member = (n: number): GroupMember => ({ id: `m${n}` as MemberId, name: `Minh Anh ${n}`, email: 'mi***@gmail.com', joinedAt: 1 as Timestamp, usedToday: n });
const led: LedGroup = {
  id: 'g1' as GroupId, name: 'Lớp 11A2', lead: 'Chị Hà', size: 30, perDay: 100, state: 'ready', pausedBy: null,
  invite: { code: '7KQ2M-9XT4B', until: Date.now() + 7 * 86_400_000 as Timestamp }, members: [member(1), member(2)], usedToday: 412, createdAt: 1 as Timestamp,
};
const joined: JoinedGroup = { id: 'g1' as GroupId, name: 'Lớp 11A2', lead: 'Chị Hà', state: 'ready', uses: true, members: 26, perDay: 100, usedToday: 37, spentToday: false, joinedAt: 1 as Timestamp };
const invite: GroupInvite = { id: 'g1' as GroupId, name: 'Lớp 11A2', lead: 'Chị Hà', size: 30, perDay: 100, full: false };
const lead = (locale: Locale, change: Partial<LedGroup> = {}, key: HeldKeyView | null = held): string =>
  render(locale, createElement(LedView, { led: { ...led, ...change }, held: key, error: null, onChange: yes, onRenew: yes, onRemove: yes, onDelete: yes }));
const inside = (locale: Locale, change: Partial<JoinedGroup> = {}, ownFirst = false): string =>
  render(locale, createElement(JoinedView, { joined: { ...joined, ...change }, ownFirst, error: null, onUse: yes, onLeave: yes }));

const scope = globalThis as { window?: unknown };
before(() => { scope.window = { location: { origin: 'https://meng.example' } }; });
after(() => { delete scope.window; });

test('the invite link opens the invite, whatever the case of its letters', () => {
  assert.deepEqual(routeOf(hrefOf({ screen: 'invite', code: '7KQ2M-9XT4B' })), { screen: 'invite', code: '7KQ2M-9XT4B' });
  assert.deepEqual(routeOf('#/vao/7kq2m-9xt4b'), { screen: 'invite', code: '7KQ2M-9XT4B' });
  assert.deepEqual(routeOf('#/vao/7KQ2M-9XT4B?utm=1'), { screen: 'invite', code: '7KQ2M-9XT4B' });
  assert.deepEqual(routeOf('#/vao/nope'), { screen: 'invite', code: '' });
  assert.deepEqual([routeOf('#/nhom'), routeOf('#/nhom/ai')], [{ screen: 'group' }, { screen: 'held' }]);
});

test('the form that starts a group says what it may cost, and who answers for it', () => {
  const vi = render('vi', createElement(CreateGroup, { held, error: null, onCreate: yes }));
  for (const text of ['Claude ····Lm4q', '3.000 lượt', 'khoảng 11 USD', MESSAGES.vi['web.group.cost.capped'], 'chạm trần 10 USD bạn đặt trước khi hết tháng', MESSAGES.vi['web.group.minors']]) assert.ok(vi.includes(text), text);
  const en = render('en', createElement(CreateGroup, { held, error: null, onCreate: yes }));
  for (const text of ['3,000 lookups', 'about 11 USD', 'reaches your 10 USD limit before the month ends']) assert.ok(en.includes(text), text);
  const most = (html: string): string | undefined => /data-meng-group-cost="worst">([^<]*)</.exec(html)?.[1];
  const capped = (capMicroUsd: number): string => render('vi', createElement(CreateGroup, { held: { ...held, capMicroUsd }, error: null, onCreate: yes }));
  assert.equal(most(vi), '10 USD', 'the limit stops a month before the members could spend more');
  assert.equal(most(capped(60_000_000)), 'khoảng 54 USD');
  const roomy = capped(60_000_000);
  assert.ok(roomy.includes('Chạm trần 60 USD') && !roomy.includes('trước khi hết tháng') && !roomy.includes(MESSAGES.vi['web.group.cost.capped']));
});

test('the lead sees the link, the places left and the lookups of each member', () => {
  const vi = lead('vi');
  for (const text of ['Đang chạy', '412 / 3.000 lượt', 'https://meng.example/#/vao/7KQ2M-9XT4B', 'còn 28 / 30 chỗ', 'mi***@gmail.com', '2 lượt hôm nay']) assert.ok(vi.includes(text), text);
  assert.ok(lead('en').includes('1 lookup today'));
  const many = lead('vi', { size: 50, members: Array.from({ length: 50 }, (_, n) => member(n)) });
  assert.equal(many.match(/data-meng-group-member=/g)?.length, 8);
  assert.ok(many.includes('42 người nữa') && many.includes('Nhóm đã đủ 50 người'));
  const expired = lead('vi', { invite: { code: '7KQ2M-9XT4B', until: 1 as Timestamp } });
  assert.ok(expired.includes(MESSAGES.vi['web.group.link.expired']) && !expired.includes('7KQ2M-9XT4B'), 'a link that no longer works is not there to copy');
});

test('the lead sees why the group is not on their key', () => {
  assert.ok(lead('vi', { state: 'resting' }).includes(MESSAGES.vi['web.group.led.resting.body']));
  assert.ok(lead('vi', { state: 'resting' }, null).includes(MESSAGES.vi['web.group.led.noKey.body']));
  assert.ok(lead('vi', { state: 'paused', pausedBy: 'owner' }).includes('data-meng-group-turn="on"'));
  const stopped = lead('vi', { state: 'paused', pausedBy: 'operator' });
  assert.ok(stopped.includes(MESSAGES.vi['web.group.operator.title']));
  assert.ok(!stopped.includes('data-meng-group-turn') && !stopped.includes('data-meng-group-copy'), 'what the operator paused, the lead cannot start or share');
  assert.ok(lead('vi', { state: 'a_later_state' }).includes('a_later_state'));
});

test('a member sees who pays for the next lookup', () => {
  const line = (change: Partial<JoinedGroup>, ownFirst = false) => payerLine({ ...joined, ...change }, ownFirst);
  assert.deepEqual([
    line({}), line({ uses: false }), line({}, true), line({ usedToday: 100 }), line({ spentToday: true }), line({ state: 'paused' }), line({ state: 'resting' }), line({ state: 'a_later_state' }),
  ].map((key) => key.replace('web.group.line.', '')), ['on', 'off', 'own', 'spent', 'spent', 'paused', 'resting', 'resting']);
  const vi = inside('vi');
  for (const text of ['Lớp 11A2', 'Của Chị Hà · 26 người', '37 / 100 lượt hôm nay', 'Đang tra bằng AI của nhóm']) assert.ok(vi.includes(text), text);
  assert.ok(inside('en', { members: 1 }).includes('By Chị Hà · 1 person'));
});

test('before sign-in the invite shows two names, and before joining it says the four things', () => {
  const welcome = render('vi', createElement(Welcome, { invite, onSignIn: () => {}, reportHref: 'mailto:x' }));
  assert.ok(welcome.includes('Chị Hà mời bạn vào nhóm Lớp 11A2') && !welcome.includes('lượt mỗi ngày'));
  const form = (locale: Locale, old: string | null): string => render(locale, createElement(JoinForm, { invite, email: 'hoa.nguyen@gmail.com', old, error: null, onJoin: async () => {}, report: null }));
  const vi = form('vi', null);
  for (const text of ['tối đa 100 lượt mỗi ngày', 'ho***@gmail.com', 'tài khoản AI của Chị Hà ở Anthropic', 'có thể xem được nhật ký', 'Bạn luôn ra được', 'Vào nhóm']) assert.ok(vi.includes(text), text);
  assert.ok(!vi.includes('hoa.nguyen'));
  const moving = form('vi', 'Lớp 10A1');
  for (const text of ['Vào Lớp 11A2 là bạn rời nhóm Lớp 10A1', 'Rời và vào nhóm mới', 'Ở lại']) assert.ok(moving.includes(text), text);
  assert.ok(form('en', null).includes('AI account at Anthropic'));
});
