import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { detect, type Detection } from './detect.ts';

interface Ctx {
  detection: Detection;
  recheck: () => void;
}

const ExtensionContext = createContext<Ctx>({ detection: { state: 'checking' }, recheck: () => undefined });

export function ExtensionProvider({ children }: { children: ReactNode }) {
  const [detection, setDetection] = useState<Detection>({ state: 'checking' });
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    let live = true;
    void detect().then((d) => live && setDetection(d));
    return () => {
      live = false;
    };
  }, [nonce]);
  const recheck = useCallback(() => setNonce((n) => n + 1), []);
  const value = useMemo(() => ({ detection, recheck }), [detection, recheck]);
  return <ExtensionContext value={value}>{children}</ExtensionContext>;
}

export const useExtension = (): Ctx => useContext(ExtensionContext);
