import type { LemmaKey, ReportId, WordQuery } from '@meng/domain';
import { INVITE_CODE, isLemmaKey } from '@meng/domain';

/** `report`: the report open next to the list of the admin page's reports, null for none. */
export type AdminView = { tab: 'numbers' } | { tab: 'reports'; report: ReportId | null };
/** What the word list shows. It is in the URL, so Back, a reload and a shared link open the same list. */
export interface WordsView { search: string; sort: WordQuery['sort'] }
export const ALL_WORDS: WordsView = { search: '', sort: 'recent' };
export type Route = ({ screen: 'words' } & WordsView) | { screen: 'word'; lemma: LemmaKey | null } | { screen: 'history'; hidden: boolean } | { screen: 'sessions' } | { screen: 'ai' } | { screen: 'held' } | { screen: 'group' } | { screen: 'invite'; code: string } | { screen: 'data' } | ({ screen: 'admin' } & AdminView);
const INVITE_LENGTH = 11;
const REPORT_CODE = /^M-[0-9A-Z]{6}$/;

export function routeOf(hash: string): Route {
  const [path, query] = partsOf(hash.replace(/^#/, ''));
  if (path === '/history') return { screen: 'history', hidden: query.get('hidden') === '1' };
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
  const sort = query.get('sort');
  return { screen: 'words', search: query.get('q') ?? '', sort: sort === 'most_looked' || sort === 'alpha' ? sort : 'recent' };
}

const partsOf = (path: string): [string, URLSearchParams] => {
  const at = path.indexOf('?');
  return at === -1 ? [path, new URLSearchParams()] : [path.slice(0, at), new URLSearchParams(path.slice(at))];
};

/** Shows `route` in place of the page that is open, with no new step for Back. `replaceState` tells nobody, so the app is told here. */
export function replaceRoute(route: Route): void {
  window.history.replaceState(window.history.state, '', hrefOf(route));
  window.dispatchEvent(new Event('hashchange'));
}

/** Empty for a code that cannot be one, which the screen calls a link that does not work. */
const codeOf = (text: string): string => {
  const code = text.slice(0, INVITE_LENGTH).toUpperCase();
  return INVITE_CODE.test(code) ? code : '';
};

export function hrefOf(route: Route): string {
  switch (route.screen) {
    case 'words': {
      const query = new URLSearchParams({ ...(route.search === '' ? {} : { q: route.search }), ...(route.sort === 'recent' ? {} : { sort: route.sort }) }).toString();
      return query === '' ? '#/words' : `#/words?${query}`;
    }
    case 'word': return `#/words/${encodeURIComponent(route.lemma ?? '')}`;
    case 'history': return route.hidden ? '#/history?hidden=1' : '#/history';
    case 'sessions': return '#/sessions';
    case 'ai': return '#/ai';
    case 'held': return '#/nhom/ai';
    case 'group': return '#/nhom';
    case 'invite': return `#/vao/${route.code}`;
    case 'data': return '#/data';
    case 'admin': return route.tab === 'numbers' ? '#/admin' : route.report === null ? '#/admin/reports' : `#/admin/reports/${route.report}`;
  }
}
