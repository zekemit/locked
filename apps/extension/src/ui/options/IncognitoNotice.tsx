import { useEffect, useState } from 'react';
import { Banner, Button, Pill } from '@locked/ui';

const DISMISS_KEY = 'incognitoNoticeDismissed';

export function useIncognitoAllowed(): boolean | null {
  const [allowed, setAllowed] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    const read = (): void => void chrome.extension.isAllowedIncognitoAccess().then((v) => live && setAllowed(v));
    read();
    // The person flips the switch on chrome://extensions in another tab; re-check when they come back.
    window.addEventListener('focus', read);
    return () => {
      live = false;
      window.removeEventListener('focus', read);
    };
  }, []);
  return allowed;
}

export const openExtensionSettings = (): void => {
  void chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` });
};

/**
 * D28, stated plainly. Informational and dismissible, never a gate: Locked works without incognito access,
 * and an organisation may have switched that access off for the profile.
 */
export function IncognitoNotice({ where }: { where: 'settings' | 'onboarding' }) {
  const allowed = useIncognitoAllowed();
  const [dismissed, setDismissed] = useState(() => localStorage.getItem(DISMISS_KEY) === '1');
  if (allowed === null) return null;

  const explain = (
    <>
      Chrome only runs a blocker in incognito windows once you allow it. When you do, Locked blocks there too, but the block page cannot open in an incognito window, so Chrome shows its own “blocked” error. That means no countdown, no override and no statistics in incognito. It fails closed on purpose: a blocked site stays blocked.
    </>
  );

  if (allowed) {
    return (
      <p className="opt-row" data-testid="incognito-status" data-allowed="true">
        <Pill tone="ok">Allowed in incognito</Pill>
        <span className="lk-secondary">Sites stay blocked in incognito windows. {where === 'settings' ? 'There is no override there (fails closed).' : ''}</span>
      </p>
    );
  }
  if (dismissed) {
    return (
      <p className="opt-row" data-testid="incognito-status" data-allowed="false">
        <Pill dot={false}>Not allowed in incognito</Pill>
        <Button variant="text" onClick={openExtensionSettings}>Open extension settings</Button>
      </p>
    );
  }
  return (
    <div data-testid="incognito-banner" data-allowed="false">
      <Banner
        title="Incognito windows are not covered yet"
        actions={
          <>
            <Button variant="secondary" onClick={openExtensionSettings} data-testid="incognito-open">Open extension settings</Button>
            <Button
              variant="text"
              onClick={() => {
                localStorage.setItem(DISMISS_KEY, '1');
                setDismissed(true);
              }}
              data-testid="incognito-dismiss"
            >
              Dismiss
            </Button>
          </>
        }
      >
        <p>Turn on “Allow in Incognito” for Locked if you want it there. It is optional.</p>
        <p data-testid="incognito-d28">{explain}</p>
      </Banner>
    </div>
  );
}
