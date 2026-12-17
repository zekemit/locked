import { useEffect, useMemo, useState } from 'react';
import { ExternalLink, Lock } from 'lucide-react';
import { type BlockSet } from '@locked/core';
import { Button, ChipGroup, Monogram, Pill, SegmentedControl, useNow } from '@locked/ui';
import { sendCommand } from '../../adapters/bus.ts';
import { useSnapshot, type SnapSet, type Snapshot } from '../data.ts';
import { fmtClock, fmtDuration } from '../format.ts';
import { useTheme } from '../theme.ts';
import { derivePopupState, type PopupState } from './popupState.ts';

type Mode = 'always' | 'focus' | 'limit';

const SET_DEFAULTS = { enabled: true, schedules: [] as BlockSet['schedules'], coolingOffSec: 15, requireOverrideReason: true, minReasonLength: 12, maxOverrideDurationMin: 15 } as const;
const QUICK_NAME: Record<Mode, string> = { always: 'Quick block', focus: 'Focus session', limit: 'Daily limit' };
type FocusMin = '25' | '60' | '120';

/** Test builds may force the tab from the URL hash (`#tab=none` or `#tab=<url>`); production always asks Chrome. */
function forcedTab(): { url: string | undefined } | null {
  if (!__LOCKED_TEST__) return null;
  const m = /^#tab=(.*)$/.exec(location.hash);
  if (!m) return null;
  const raw = decodeURIComponent(m[1] ?? '');
  return { url: raw === 'none' ? undefined : raw };
}

function useActiveTabUrl(): { resolved: boolean; url: string | undefined } {
  const [state, setState] = useState<{ resolved: boolean; url: string | undefined }>({ resolved: false, url: undefined });
  useEffect(() => {
    const forced = forcedTab();
    if (forced) return setState({ resolved: true, url: forced.url });
    void chrome.tabs.query({ active: true, currentWindow: true }).then((tabs) => setState({ resolved: true, url: tabs[0]?.url }));
  }, []);
  return state;
}

async function quickBlock(host: string, exactHost: boolean, mode: Mode, amountMin: number, snap: Snapshot): Promise<string | null> {
  const name = QUICK_NAME[mode];
  const want = mode === 'always' ? 'always' : mode === 'focus' ? 'focus_session' : 'daily_allowance';
  const existing = snap.sets.find((s) => s.name === name && s.mode === want);
  const base = existing
    ? { id: existing.id, name, enabled: true, schedules: existing.schedules, coolingOffSec: existing.coolingOffSec, requireOverrideReason: existing.requireOverrideReason, minReasonLength: existing.minReasonLength, maxOverrideDurationMin: existing.maxOverrideDurationMin }
    : { name, ...SET_DEFAULTS };
  // A quick block only ever adds protection: a session never shortens and a limit never rises, so no cooling-off is needed here.
  const set =
    mode === 'always'
      ? { ...base, mode: 'always' as const }
      : mode === 'focus'
        ? { ...base, mode: 'focus_session' as const, sessionEndsAt: Math.max(existing?.sessionEndsAt ?? 0, snap.now + amountMin * 60_000) }
        : { ...base, mode: 'daily_allowance' as const, dailyAllowanceSec: Math.min(existing?.dailyAllowanceSec ?? Infinity, amountMin * 60) };
  const up = await sendCommand<{ id: string }>({ t: 'set.upsert', v: 1, set });
  if (!up.ok) return up.error.message;
  const rule = await sendCommand({ t: 'rule.add', v: 1, setId: up.data.id, input: host, ...(exactHost ? { exactHost: true } : {}) });
  return rule.ok ? null : rule.error.message;
}

const openDashboard = (route: 'overview' | 'sets' = 'overview'): void => {
  void chrome.tabs.create({ url: chrome.runtime.getURL(`options.html#/${route}`) });
};

export function Popup() {
  const tab = useActiveTabUrl();
  const { snap, error, reload } = useSnapshot(tab.resolved ? (tab.url ?? undefined) : null);
  useTheme(snap?.prefs.theme);
  const own = chrome.runtime.getURL('');
  const state = useMemo(() => derivePopupState(tab.resolved ? tab.url : undefined, own, tab.resolved ? snap : null), [tab, own, snap]);
  const host = 'host' in state ? state.host : '';
  const firstRun = snap !== null && snap.sets.length === 0 && !snap.prefs.onboardingDone;
  const allowance = snap?.tab && !snap.tab.blocked ? snap.tab.allowance : undefined;
  const pill = state.kind === 'blocked' ? <Pill tone="locked">Locked</Pill> : state.kind === 'override' ? <Pill tone="ok">Override active</Pill> : allowance && snap ? <AllowancePill remainingSec={allowance.remainingSec} startedAt={snap.now} /> : null;

  return (
    <div className="pop" data-testid="popup" data-state={state.kind}>
      <header className="pop__head">
        {host ? <Monogram host={host} /> : <span className="lk-mono-tile" aria-hidden="true"><Lock size={14} /></span>}
        <span className="pop__host lk-mono" title={host}>{host || 'Locked'}</span>
        {pill}
      </header>
      <div className="pop__body">
        {snap?.degraded && (
          <p className="pop__caption" data-testid="degraded-banner" role="status">
            Locked is running in a reduced mode ({snap.degraded.reason}). Blocking still works.
          </p>
        )}
        {error && <p className="lk-field__error" role="alert">{error}</p>}
        <Body state={state} snap={snap} reload={reload} />
      </div>
      <footer className="pop__foot">
        {firstRun ? (
          <Button variant="text" onClick={() => openDashboard('overview')} data-testid="first-run">Set up Locked</Button>
        ) : (
          <span className="lk-mono lk-secondary pop__saved" data-testid="saved-today">
            {snap && snap.today.estimatedSecondsSaved > 0 ? `Saved today ${fmtDuration(snap.today.estimatedSecondsSaved)}` : 'Nothing blocked today'}
          </span>
        )}
        <Button variant="ghost" onClick={() => openDashboard('overview')} data-testid="open-dashboard">
          Dashboard <ExternalLink size={14} aria-hidden="true" />
        </Button>
      </footer>
    </div>
  );
}

/** `● 12m left`: counts down live while the popup is open, because an open popup means this tab is the one being metered. */
function AllowancePill({ remainingSec, startedAt }: { remainingSec: number; startedAt: number }) {
  const skew = useMemo(() => startedAt - Date.now(), [startedAt]);
  const now = useNow(skew, 1000);
  const left = Math.max(0, remainingSec - Math.floor((now - startedAt) / 1000));
  const label = left >= 60 ? `${Math.ceil(left / 60)}m left` : `${left}s left`;
  return <span data-testid="allowance-pill"><Pill tone="ok" mono>{label}</Pill></span>;
}

function Body({ state, snap, reload }: { state: PopupState; snap: Snapshot | null; reload: () => void }) {
  switch (state.kind) {
    case 'loading':
      return <p className="lk-secondary" aria-busy="true">Loading…</p>;
    case 'restricted':
      return <Quiet title="Locked can't block this page." detail={state.why === 'own_page' ? 'This is a Locked page. Open a website to block it.' : 'Chrome keeps this kind of page off limits for every extension.'} />;
    case 'protected':
      return <Quiet title="Locked can't block itself." detail={`${state.host} is on the safe list, so you can always reach the tools that unblock you.`} />;
    case 'unblockable':
      return <Quiet title="This address can't be blocked." detail={state.reason} />;
    case 'blocked':
      return (
        <div className="pop__stack">
          <p className="pop__title">This site is blocked.</p>
          <p className="lk-secondary">Changes to a block live in the dashboard, where they can be reviewed first.</p>
          <Button variant="secondary" onClick={() => openDashboard('sets')} data-testid="manage">Manage in dashboard</Button>
        </div>
      );
    case 'override':
      return <OverrideActive state={state} snap={snap} reload={reload} />;
    case 'ready':
      return snap ? <QuickBlock state={state} snap={snap} reload={reload} /> : null;
  }
}

function Quiet({ title, detail }: { title: string; detail: string }) {
  return (
    <div className="pop__stack" data-testid="quiet">
      <p className="pop__title">{title}</p>
      <p className="lk-secondary">{detail}</p>
    </div>
  );
}

function OverrideActive({ state, snap, reload }: { state: Extract<PopupState, { kind: 'override' }>; snap: Snapshot | null; reload: () => void }) {
  const skew = useMemo(() => (snap ? snap.now - Date.now() : 0), [snap]);
  const now = useNow(skew, 1000);
  const left = Math.max(0, Math.ceil((state.override.expiresAt - now) / 1000));
  const [busy, setBusy] = useState(false);
  return (
    <div className="pop__stack">
      <p className="pop__title">Allowed for a little while.</p>
      <p className="lk-mono lk-secondary" data-testid="override-left">{fmtClock(left)} left</p>
      <Button
        variant="secondary"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          void sendCommand({ t: 'override.revoke', v: 1, id: state.override.id }).then(() => {
            setBusy(false);
            reload();
          });
        }}
        data-testid="end-override"
      >
        End override now
      </Button>
    </div>
  );
}

function QuickBlock({ state, snap, reload }: { state: Extract<PopupState, { kind: 'ready' }>; snap: Snapshot; reload: () => void }) {
  const [mode, setMode] = useState<Mode>('always');
  const [focus, setFocus] = useState<FocusMin>('25');
  const [limit, setLimit] = useState(30);
  const [busy, setBusy] = useState(false);
  const [fail, setFail] = useState<string | null>(null);
  const amount = mode === 'focus' ? Number(focus) : limit;
  const commit = async (): Promise<void> => {
    setBusy(true);
    setFail(null);
    const started = Date.now();
    const err = await quickBlock(state.target, state.exactHost, mode, amount, snap);
    const wait = 150 - (Date.now() - started);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    setBusy(false);
    if (err) setFail(err);
    else reload();
  };
  const existing: SnapSet | undefined = snap.sets.find((s) => s.name === QUICK_NAME[mode]);
  return (
    <div className="pop__stack">
      <Button variant="primary" large onClick={() => void commit()} disabled={busy} data-testid="block">
        {busy ? 'Blocking…' : `Block ${state.target}`}
      </Button>
      <SegmentedControl
        label="How to block"
        value={mode}
        options={[
          { value: 'always', label: 'Always' },
          { value: 'focus', label: 'Focus' },
          { value: 'limit', label: 'Daily limit' },
        ]}
        onChange={setMode}
        disabled={busy}
      />
      <div className="pop__strip" data-testid="strip">
        {mode === 'always' && <p className="lk-secondary">{state.caption === 'exact' ? 'Blocks this exact address, every day.' : `Blocks ${state.target} and its subdomains, every day.`}</p>}
        {mode === 'focus' && <ChipGroup label="Focus length" value={focus} options={[{ value: '25', label: '25 min' }, { value: '60', label: '60 min' }, { value: '120', label: '2 hours' }]} onChange={setFocus} disabled={busy} />}
        {mode === 'limit' && (
          <div className="pop__stepper">
            <Button variant="secondary" icon aria-label="Less time" onClick={() => setLimit((l) => Math.max(5, l - 5))} disabled={busy || limit <= 5}>−</Button>
            <span className="lk-mono" data-testid="limit">{limit} min a day{existing?.dailyAllowanceSec !== undefined && existing.dailyAllowanceSec / 60 < limit ? ` (shared limit ${existing.dailyAllowanceSec / 60})` : ''}</span>
            <Button variant="secondary" icon aria-label="More time" onClick={() => setLimit((l) => Math.min(240, l + 5))} disabled={busy || limit >= 240}>+</Button>
          </div>
        )}
      </div>
      {fail && <p className="lk-field__error" role="alert" data-testid="block-error">{fail}</p>}
    </div>
  );
}
