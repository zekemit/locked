import { Button, Pill } from '@locked/ui';
import { EXTENSION_ID } from '../bridge/client.ts';
import { useExtension } from '../bridge/useExtension.tsx';

export const STORE_URL = `https://chromewebstore.google.com/detail/${EXTENSION_ID}`;

/** The proof above the promises: what this browser actually has installed. Every state is designed, none is a spinner that never ends. */
export function DetectionPanel() {
  const { detection: d, recheck } = useExtension();
  return (
    <section className="hub-panel" aria-labelledby="ext-title" data-testid="detection" data-state={d.state}>
      <h2 className="lk-label" id="ext-title">Extension</h2>
      {d.state === 'checking' && (
        <div className="hub-skeleton" role="status" aria-label="Checking for the extension">
          <span className="lk-sr">Checking for the extension…</span>
        </div>
      )}
      {d.state === 'installed' && (
        <>
          <Pill tone="ok" mono>Installed v{d.version}</Pill>
          <p className="lk-secondary" data-testid="incognito-line">{d.incognitoAllowed ? 'Incognito: allowed' : 'Incognito: not allowed'}</p>
          {!d.incognitoAllowed && (
            <div className="hub-note" data-testid="incognito-help">
              <p><strong>Private windows are not covered yet.</strong> Blocked sites stay blocked there, but Chrome shows its own error page instead of the gate.</p>
              <ol>
                <li>Open <span className="lk-mono">chrome://extensions</span> and choose Details on Locked.</li>
                <li>Turn on Allow in Incognito.</li>
              </ol>
              <Button variant="secondary" onClick={recheck}>Check again</Button>
            </div>
          )}
        </>
      )}
      {d.state === 'not_installed' && (
        <>
          <p className="hub-state-title">Locked isn’t installed in this browser.</p>
          <p className="lk-secondary">Install it to block sites and see your insights here.</p>
          <a className="lk-btn lk-btn--primary" href={STORE_URL} rel="noopener">Add to Chrome</a>
          <Button variant="text" onClick={recheck}>I’ve installed it</Button>
        </>
      )}
      {d.state === 'outdated' && (
        <>
          <p className="hub-state-title">Your Locked is out of date.</p>
          <p className="lk-secondary">This page speaks a newer version of the extension protocol. Update Locked in chrome://extensions, then check again.</p>
          <Button variant="secondary" onClick={recheck}>Check again</Button>
        </>
      )}
      {d.state === 'unsupported' && (
        <>
          <p className="hub-state-title">Locked works in Chrome and other Chromium browsers.</p>
          <p className="lk-secondary">This browser can’t run Chrome extensions. You can still read how Locked works and what it stores.</p>
        </>
      )}
    </section>
  );
}
