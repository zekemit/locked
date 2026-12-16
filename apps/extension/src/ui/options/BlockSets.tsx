import { useCallback, useEffect, useState } from 'react';
import type { BlockRule, BlockSet } from '@locked/core';
import { Banner, Button, Field, Pill, SegmentedControl, Switch, TextInput } from '@locked/ui';
import type { PageData, Snapshot } from '../data.ts';
import { fmtDuration } from '../format.ts';
import { FrictionBanner, useFriction } from './friction.tsx';
import { PatternEditor } from './PatternEditor.tsx';
import { DEFAULT_WINDOW, ScheduleBuilder } from './ScheduleBuilder.tsx';

const MODE_LABEL: Record<BlockSet['mode'], string> = { always: 'Always', schedule: 'Scheduled', daily_allowance: 'Daily limit', focus_session: 'Focus session' };

type Draft = Omit<BlockSet, 'id' | 'createdAt' | 'updatedAt'> & { id?: string };

const NEW_DRAFT: Draft = { name: '', mode: 'always', enabled: true, schedules: [], coolingOffSec: 15, requireOverrideReason: true, minReasonLength: 12, maxOverrideDurationMin: 15 };

const draftOf = (s: BlockSet): Draft => ({
  id: s.id,
  name: s.name,
  mode: s.mode,
  enabled: s.enabled,
  schedules: s.schedules,
  ...(s.dailyAllowanceSec === undefined ? {} : { dailyAllowanceSec: s.dailyAllowanceSec }),
  ...(s.sessionEndsAt === undefined ? {} : { sessionEndsAt: s.sessionEndsAt }),
  coolingOffSec: s.coolingOffSec,
  requireOverrideReason: s.requireOverrideReason,
  minReasonLength: s.minReasonLength,
  maxOverrideDurationMin: s.maxOverrideDurationMin,
});

export function BlockSets({ data, snap, route }: { data: PageData; snap: Snapshot | null; route: string | null }) {
  const [refresh, setRefresh] = useState(0);
  const bump = useCallback(() => setRefresh((n) => n + 1), []);
  const friction = useFriction(bump);
  const selected = route === 'new' ? null : (data.sets.find((s) => s.id === route) ?? null);

  return (
    <div className="opt-page opt-master" data-testid="block-sets" data-refresh={refresh}>
      <aside className="opt-master__list" aria-label="Block sets">
        <div className="opt-card__head">
          <h1 className="lk-h1">Block sets</h1>
          <a className="lk-btn lk-btn--secondary" href="#/sets/new" data-testid="new-set">New set</a>
        </div>
        {data.sets.length === 0 ? (
          <p className="lk-secondary" data-testid="no-sets">No block sets yet. Create one, or pick a starter on the welcome page.</p>
        ) : (
          <ul className="opt-sets">
            {data.sets.map((s) => (
              <li key={s.id} className="opt-set" data-testid="set-row" data-set={s.id}>
                <a className="opt-set__link" href={`#/sets/${s.id}`} aria-current={s.id === route ? 'page' : undefined}>
                  <span className="opt-set__name">{s.name}</span>
                  <span className="lk-secondary lk-mono opt-set__meta">{MODE_LABEL[s.mode]} · {(data.rules[s.id] ?? []).length} sites</span>
                </a>
                <Switch
                  label={`${s.name} is ${s.enabled ? 'on' : 'off'}`}
                  checked={s.enabled}
                  disabled={friction.busy}
                  onChange={(on) => void friction.run({ t: 'set.setEnabled', v: 1, setId: s.id, enabled: on })}
                />
              </li>
            ))}
          </ul>
        )}
      </aside>

      <section className="opt-master__detail" aria-label="Block set details">
        {friction.pending && <FrictionBanner pending={friction.pending} busy={friction.busy} onConfirm={() => void friction.run(friction.pending!.cmd)} onCancel={friction.cancel} />}
        {friction.error && <p className="lk-field__error" role="alert" data-testid="set-error">{friction.error}</p>}
        {route === null ? (
          <p className="lk-secondary opt-detail-empty">Select a set to edit its sites, schedule and friction.</p>
        ) : route === 'new' ? (
          <SetEditor key="new" initial={NEW_DRAFT} rules={[]} snap={snap} friction={friction} isNew />
        ) : selected ? (
          <SetEditor key={selected.id} initial={draftOf(selected)} rules={data.rules[selected.id] ?? []} snap={snap} friction={friction} />
        ) : (
          <p className="lk-secondary opt-detail-empty">That set no longer exists.</p>
        )}
      </section>
    </div>
  );
}

type Friction = ReturnType<typeof useFriction>;

function SetEditor({ initial, rules, snap, friction, isNew }: { initial: Draft; rules: BlockRule[]; snap: Snapshot | null; friction: Friction; isNew?: boolean }) {
  const [draft, setDraft] = useState<Draft>(initial);
  const [saved, setSaved] = useState(false);
  const live = !isNew && snap?.sets.find((s) => s.id === initial.id);
  useEffect(() => setSaved(false), [draft]);
  const nameError = draft.name.trim() === '' ? 'Give the set a name.' : null;
  const patch = (p: Partial<Draft>): void => setDraft((d) => ({ ...d, ...p }));

  const save = async (): Promise<void> => {
    const { id, ...rest } = draft;
    const set = { ...rest, name: draft.name.trim(), ...(id ? { id } : {}) };
    const r = await friction.run<{ id: string }>({ t: 'set.upsert', v: 1, set });
    if (r.ok) {
      setSaved(true);
      if (isNew) location.hash = `#/sets/${r.data.id}`;
    }
  };

  return (
    <div className="opt-stack" data-testid="set-editor">
      <header className="opt-card__head">
        <h2 className="lk-h1">{isNew ? 'New block set' : draft.name || 'Block set'}</h2>
        {live && live.active && <Pill tone="locked">Locked now</Pill>}
      </header>

      <Field label="Name" error={nameError && saved === false && draft.name !== '' ? nameError : null}>
        {({ id, describedBy, invalid }) => <TextInput id={id} describedBy={describedBy} invalid={invalid} value={draft.name} maxLength={64} onChange={(e) => patch({ name: e.target.value })} />}
      </Field>

      <div className="lk-field">
        <span className="lk-label">When it blocks</span>
        <SegmentedControl
          label="Mode"
          value={draft.mode}
          options={(Object.keys(MODE_LABEL) as BlockSet['mode'][]).map((m) => ({ value: m, label: MODE_LABEL[m] }))}
          onChange={(mode) =>
            patch({
              mode,
              schedules: mode === 'schedule' && draft.schedules.length === 0 ? [DEFAULT_WINDOW] : draft.schedules,
              ...(mode === 'daily_allowance' && draft.dailyAllowanceSec === undefined ? { dailyAllowanceSec: 1800 } : {}),
              ...(mode === 'focus_session' && (draft.sessionEndsAt === undefined || draft.sessionEndsAt <= (snap?.now ?? Date.now())) ? { sessionEndsAt: (snap?.now ?? Date.now()) + 25 * 60_000 } : {}),
            })
          }
          wrap
        />
      </div>

      {draft.mode === 'schedule' && <ScheduleBuilder value={draft.schedules} onChange={(schedules) => patch({ schedules })} />}
      {draft.mode === 'daily_allowance' && (
        <Field label="Minutes allowed per day" hint={live ? `Used today: ${fmtDuration(live.usedTodaySec)}` : undefined}>
          {({ id, describedBy, invalid }) => (
            <TextInput id={id} describedBy={describedBy} invalid={invalid} type="number" min={1} max={1440} value={String(Math.round((draft.dailyAllowanceSec ?? 1800) / 60))} onChange={(e) => patch({ dailyAllowanceSec: Math.max(1, Math.min(1440, Number(e.target.value) || 1)) * 60 })} />
          )}
        </Field>
      )}
      {draft.mode === 'focus_session' && (
        <Field label="Focus session ends in (minutes)" hint={draft.sessionEndsAt && snap && draft.sessionEndsAt > snap.now ? `Currently ends in ${fmtDuration((draft.sessionEndsAt - snap.now) / 1000)}` : 'Starts counting when you save.'}>
          {({ id, describedBy, invalid }) => (
            <TextInput id={id} describedBy={describedBy} invalid={invalid} type="number" min={5} max={720} defaultValue={25} onChange={(e) => patch({ sessionEndsAt: (snap?.now ?? Date.now()) + Math.max(5, Math.min(720, Number(e.target.value) || 25)) * 60_000 })} />
          )}
        </Field>
      )}

      <fieldset className="opt-stack opt-fieldset">
        <legend className="lk-label">Friction</legend>
        <Field label="Cooling-off before an override (seconds)">
          {({ id, describedBy, invalid }) => <TextInput id={id} describedBy={describedBy} invalid={invalid} type="number" min={0} max={600} value={String(draft.coolingOffSec)} onChange={(e) => patch({ coolingOffSec: Math.max(0, Math.min(600, Math.round(Number(e.target.value) || 0))) })} />}
        </Field>
        <div className="opt-row">
          <span className="lk-label">Ask for a written reason</span>
          <Switch label="Ask for a written reason" checked={draft.requireOverrideReason} onChange={(v) => patch({ requireOverrideReason: v })} />
        </div>
        <Field label="Longest override (minutes)">
          {({ id, describedBy, invalid }) => (
            <TextInput id={id} describedBy={describedBy} invalid={invalid} type="number" min={5} max={30} step={5} value={String(draft.maxOverrideDurationMin)} onChange={(e) => patch({ maxOverrideDurationMin: Math.max(5, Math.min(30, Math.round(Number(e.target.value) || 5))) })} />
          )}
        </Field>
        <p className="lk-field__hint">Lowering the wait, dropping the reason or allowing longer overrides weakens the block, so saving it asks you to wait first.</p>
      </fieldset>

      <div className="opt-row">
        <Button variant="primary" onClick={() => void save()} disabled={friction.busy || nameError !== null} data-testid="save-set">
          {isNew ? 'Create set' : 'Save changes'}
        </Button>
        {saved && <span role="status" className="lk-secondary" data-testid="saved">Saved.</span>}
      </div>

      {!isNew && initial.id && (
        <>
          <hr className="opt-rule" />
          <h3 className="lk-label">Sites ({rules.length})</h3>
          {rules.length === 0 ? (
            <p className="lk-secondary" data-testid="no-rules">No sites in this set yet.</p>
          ) : (
            <ul className="opt-rules" data-testid="rules">
              {rules.map((r) => (
                <li key={r.id} className="opt-rule-row" data-testid="rule-row">
                  <span className="lk-mono">{r.pattern}{r.includeSubdomains && r.matchType === 'domain' ? ' + subdomains' : ''}</span>
                  <Button variant="text" onClick={() => void friction.run({ t: 'rule.remove', v: 1, ruleId: r.id })} disabled={friction.busy} aria-label={`Remove ${r.pattern}`}>Remove</Button>
                </li>
              ))}
            </ul>
          )}
          <PatternEditor setId={initial.id} onAdded={() => undefined} />
        </>
      )}
      {isNew && <Banner title="Add sites after you create the set." />}
    </div>
  );
}
