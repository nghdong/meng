import type { LemmaKey } from '@meng/domain';
import { isLemmaKey } from '@meng/domain';

export type Route = { screen: 'words' } | { screen: 'word'; lemma: LemmaKey | null } | { screen: 'history' } | { screen: 'sessions' } | { screen: 'ai' } | { screen: 'data' } | { screen: 'admin' };

export function routeOf(hash: string): Route {
  const path = hash.replace(/^#/, '');
  if (path === '/history') return { screen: 'history' };
  if (path === '/sessions') return { screen: 'sessions' };
  if (path === '/ai') return { screen: 'ai' };
  if (path === '/data') return { screen: 'data' };
  if (path === '/admin') return { screen: 'admin' };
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

export function hrefOf(route: Route): string {
  switch (route.screen) {
    case 'words': return '#/words';
    case 'word': return `#/words/${encodeURIComponent(route.lemma ?? '')}`;
    case 'history': return '#/history';
    case 'sessions': return '#/sessions';
    case 'ai': return '#/ai';
    case 'data': return '#/data';
    case 'admin': return '#/admin';
  }
}
