/**
 * WHATWG URL accessed through globalThis so core needs neither DOM typings nor @types/node.
 * URL exists in every runtime Locked targets (Node 22, Chrome service worker, extension pages).
 */
export interface UrlLike {
  readonly href: string;
  readonly protocol: string;
  readonly username: string;
  readonly password: string;
  readonly host: string;
  readonly hostname: string;
  readonly port: string;
  readonly pathname: string;
  readonly search: string;
  readonly hash: string;
}

type UrlCtor = new (input: string, base?: string) => UrlLike;

const Ctor = (globalThis as unknown as { URL: UrlCtor }).URL;

/** Throws a TypeError for invalid input, exactly like `new URL(input)`. */
export function newUrl(input: string): UrlLike {
  return new Ctor(input);
}

export function tryUrl(input: string): UrlLike | null {
  try {
    return new Ctor(input);
  } catch {
    return null;
  }
}
