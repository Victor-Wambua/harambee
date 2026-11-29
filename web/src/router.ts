import { useEffect, useState } from 'preact/hooks';

/** Path routes (/d/<id>, /desk, ...). The Worker serves the app shell for every path that is not an API route. */
export interface Route {
  path: string;
  query: URLSearchParams;
}

const read = (): Route => ({ path: location.pathname || '/', query: new URLSearchParams(location.search) });

export function go(path: string, replace = false): void {
  if (replace) history.replaceState(null, '', path);
  else history.pushState(null, '', path);
  dispatchEvent(new PopStateEvent('popstate'));
}

export function useRoute(): Route {
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const on = () => setRoute(read());
    addEventListener('popstate', on);
    return () => removeEventListener('popstate', on);
  }, []);
  return route;
}

export type Match =
  | { name: 'home' }
  | {
      name:
        | 'drive'
        | 'pledge'
        | 'pay'
        | 'ledger'
        | 'report'
        | 'pledgePage'
        | 'payment'
        | 'receipt'
        | 'driveDesk'
        | 'cash'
        | 'spend'
        | 'close';
      id: string;
    }
  | { name: 'verify'; code: string | null }
  | { name: 'signIn' | 'desk' | 'newDrive' | 'operator' | 'notFound' };

const ID = '([0-9a-z]{1,40})';

export function match(path: string): Match {
  const p = path.replace(/\/+$/, '') || '/';
  if (p === '/') return { name: 'home' };
  const fixed: Record<string, Match> = {
    '/sign-in': { name: 'signIn' },
    '/desk': { name: 'desk' },
    '/desk/new': { name: 'newDrive' },
    '/operator': { name: 'operator' },
    '/verify': { name: 'verify', code: null },
  };
  if (fixed[p]) return fixed[p]!;
  let m = /^\/verify\/([^/]{1,40})$/.exec(p);
  if (m) return { name: 'verify', code: decodeURIComponent(m[1]!) };
  m = new RegExp(`^/d/${ID}$`).exec(p);
  if (m) return { name: 'drive', id: m[1]! };
  m = new RegExp(`^/d/${ID}/(pledge|pay|ledger|report)$`).exec(p);
  if (m) return { name: m[2] as 'pledge' | 'pay' | 'ledger' | 'report', id: m[1]! };
  m = new RegExp(`^/p/${ID}$`).exec(p);
  if (m) return { name: 'pledgePage', id: m[1]! };
  m = /^\/c\/(con_[0-9a-f]{24})$/.exec(p);
  if (m) return { name: 'payment', id: m[1]! };
  m = new RegExp(`^/r/${ID}$`).exec(p);
  if (m) return { name: 'receipt', id: m[1]! };
  m = new RegExp(`^/desk/${ID}$`).exec(p);
  if (m) return { name: 'driveDesk', id: m[1]! };
  m = new RegExp(`^/desk/${ID}/(cash|spend|close)$`).exec(p);
  if (m) return { name: m[2] as 'cash' | 'spend' | 'close', id: m[1]! };
  return { name: 'notFound' };
}

/** Routes anyone can open with a link: no sign-in. */
export const isPublic = (m: Match): boolean =>
  [
    'home',
    'drive',
    'pledge',
    'pay',
    'ledger',
    'report',
    'pledgePage',
    'payment',
    'receipt',
    'verify',
    'notFound',
  ].includes(m.name);
