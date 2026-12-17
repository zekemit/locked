import { useEffect, useState, type AnchorHTMLAttributes, type MouseEvent } from 'react';

/** A router small enough to read in one go: four known paths, everything else is the client 404. */
export const ROUTES = ['/', '/presets', '/insights', '/privacy'] as const;
export type Path = (typeof ROUTES)[number];

export function resolve(pathname: string): Path | null {
  const clean = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  return (ROUTES as readonly string[]).includes(clean) ? (clean as Path) : null;
}

export function usePath(): string {
  const [p, setP] = useState(location.pathname);
  useEffect(() => {
    const on = (): void => setP(location.pathname);
    window.addEventListener('popstate', on);
    return () => window.removeEventListener('popstate', on);
  }, []);
  return p;
}

export function navigate(to: string): void {
  if (to === location.pathname) return;
  history.pushState(null, '', to);
  window.dispatchEvent(new PopStateEvent('popstate'));
  window.scrollTo(0, 0);
}

export function Link({ to, onClick, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { to: Path }) {
  const click = (e: MouseEvent<HTMLAnchorElement>): void => {
    onClick?.(e);
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    navigate(to);
  };
  return <a href={to} onClick={click} {...rest} />;
}
