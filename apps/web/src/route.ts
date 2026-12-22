import type { LemmaKey, ReportId } from '@meng/domain';
import { INVITE_CODE, isLemmaKey } from '@meng/domain';

/** `report`: the report open next to the list of the admin page's reports, null for none. */
export type AdminView = { tab: 'numbers' } | { tab: 'reports'; report: ReportId | null };
export type Route = { screen: 'words' } | { screen: 'word'; lemma: LemmaKey | null } | { screen: 'history' } | { screen: 'sessions' } | { screen: 'ai' } | { screen: 'held' } | { screen: 'group' } | { screen: 'invite'; code: string } | { screen: 'data' } | ({ screen: 'admin' } & AdminView);
const INVITE_LENGTH = 11;
const REPORT_CODE = /^M-[0-9A-Z]{6}$/;

export function routeOf(hash: string): Route {
  const path = hash.replace(/^#/, '');
  if (path === '/history') return { screen: 'history' };
  if (path === '/sessions') return { screen: 'sessions' };
  if (path === '/ai') return { screen: 'ai' };
  if (path === '/nhom/ai') return { screen: 'held' };
  if (path === '/nhom') return { screen: 'group' };
  if (path.startsWith('/vao/')) return { screen: 'invite', code: codeOf(path.slice('/vao/'.length)) };
  if (path === '/data') return { screen: 'data' };
  if (path === '/admin') return { screen: 'admin', tab: 'numbers' };
  if (path === '/admin/reports') return { screen: 'admin', tab: 'reports', report: null };
  if (path.startsWith('/admin/reports/')) {
    const code = path.slice('/admin/reports/'.length);
    return { screen: 'admin', tab: 'reports', report: REPORT_CODE.test(code) ? code as ReportId : null };
  }
  if (path.startsWith('/words/')) {
    let lemma: string;
    try {
      lemma = decodeURIComponent(path.slice('/words/'.length));
    } catch {
      return { screen: 'word', lemma: null };
    }
    return { screen: 'word', lemma: isLemmaKey(lemma) ? lemma : null };
  }
  return { screen: 'words' };
}

/** Empty for a code that cannot be one, which the screen calls a link that does not work. */
const codeOf = (text: string): string => {
  const code = text.slice(0, INVITE_LENGTH).toUpperCase();
  return INVITE_CODE.test(code) ? code : '';
};

export function hrefOf(route: Route): string {
  switch (route.screen) {
    case 'words': return '#/words';
    case 'word': return `#/words/${encodeURIComponent(route.lemma ?? '')}`;
    case 'history': return '#/history';
    case 'sessions': return '#/sessions';
    case 'ai': return '#/ai';
    case 'held': return '#/nhom/ai';
    case 'group': return '#/nhom';
    case 'invite': return `#/vao/${route.code}`;
    case 'data': return '#/data';
    case 'admin': return route.tab === 'numbers' ? '#/admin' : route.report === null ? '#/admin/reports' : `#/admin/reports/${route.report}`;
  }
}
