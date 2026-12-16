import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { ALLOWED_DURATIONS_MIN, OVERRIDE_CATEGORIES, validateReason, type OverrideCategory } from '@locked/core';
import { Button, ChipGroup, Field, SegmentedControl, TextArea } from '../primitives/primitives.tsx';

export const CATEGORY_LABEL: Record<OverrideCategory, string> = {
  urgent_work: 'Urgent work',
  quick_lookup: 'Quick lookup',
  communication: 'Message reply',
  intentional_break: 'Intentional break',
  misclassified: 'Blocked by mistake',
  other: 'Other',
};

export interface OverrideValues {
  category: OverrideCategory;
  reason: string;
  durationMin: number;
}

export type SubmitOutcome =
  | { kind: 'granted' }
  | { kind: 'rejected'; message: string; field?: 'category' | 'reason' | 'duration' | undefined }
  | { kind: 'unreachable' };

export interface OverrideFormProps {
  domain: string;
  requireReason: boolean;
  minReasonLength: number;
  maxDurationMin: number;
  onSubmit: (v: OverrideValues) => Promise<SubmitOutcome>;
}

type Status = 'idle' | 'submitting' | 'granted' | 'unreachable';

const graphemeCount = (s: string): number => Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(s.trim())).length;

/** Field-level message, or null when valid. Friction, not security: the service worker validates again. */
export function reasonError(reason: string, min: number, required: boolean): string | null {
  if (!required) return null;
  const n = graphemeCount(reason);
  if (n < min) return `Write at least ${min} characters (${n} so far).`;
  const r = validateReason(reason, min);
  return r.ok ? null : r.error.reason;
}

export function OverrideForm({ domain, requireReason, minReasonLength, maxDurationMin, onSubmit }: OverrideFormProps) {
  const durations = ALLOWED_DURATIONS_MIN.filter((d) => d <= maxDurationMin);
  const [category, setCategory] = useState<OverrideCategory | null>(null);
  const [reason, setReason] = useState('');
  const [duration, setDuration] = useState<number>(durations.includes(15) ? 15 : (durations[durations.length - 1] ?? 5));
  const [touched, setTouched] = useState({ category: false, reason: false });
  const [attempted, setAttempted] = useState(false);
  const [status, setStatus] = useState<Status>('idle');
  const [rejected, setRejected] = useState<{ message: string; field?: 'category' | 'reason' | 'duration' | undefined } | null>(null);
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const live = useId();

  const catError = category === null ? 'Pick a reason.' : null;
  const reasonMsg = reasonError(reason, minReasonLength, requireReason);
  const valid = catError === null && reasonMsg === null;
  const showCat = (touched.category || attempted) && catError;
  const showReason = (touched.reason || attempted) && reasonMsg;
  const busy = status === 'submitting' || status === 'granted';

  useEffect(() => {
    if (rejected?.field === 'reason') reasonRef.current?.focus();
  }, [rejected]);

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    setAttempted(true);
    if (!valid || category === null || busy) return;
    setStatus('submitting');
    setRejected(null);
    const started = Date.now();
    const out = await onSubmit({ category, reason: reason.trim(), durationMin: duration });
    const wait = 150 - (Date.now() - started);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait)); // 150 ms minimum so the label never flickers
    if (out.kind === 'granted') setStatus('granted');
    else if (out.kind === 'unreachable') setStatus('unreachable');
    else {
      setStatus('idle');
      setRejected({ message: out.message, field: out.field });
    }
  };

  const message = status === 'unreachable' ? 'Locked is restarting. Try again.' : status === 'granted' ? 'Allowed. Opening the page.' : (rejected?.message ?? '');

  return (
    <form className="lk-form" onSubmit={submit} noValidate aria-label="Request a temporary override" data-testid="override-form" data-status={status}>
      <fieldset disabled={busy}>
        <legend className="lk-form__legend">Why do you need {domain}?</legend>
        <ChipGroup
          label="Reason category"
          value={category}
          options={OVERRIDE_CATEGORIES.map((c) => ({ value: c, label: CATEGORY_LABEL[c] }))}
          onChange={(c) => {
            setCategory(c);
            setTouched((t) => ({ ...t, category: true }));
          }}
          disabled={busy}
        />
        {showCat && (
          <p className="lk-field__error" data-testid="err-category">
            {catError}
          </p>
        )}
      </fieldset>
      {requireReason && (
        <Field label="In a sentence" counter={`${graphemeCount(reason)}/${minReasonLength}`} error={showReason ? reasonMsg : null}>
          {({ id, describedBy, invalid }) => (
            <TextArea
              id={id}
              describedBy={describedBy}
              invalid={invalid}
              ref={reasonRef}
              rows={3}
              value={reason}
              readOnly={busy}
              onChange={(e) => setReason(e.target.value)}
              onBlur={() => setTouched((t) => ({ ...t, reason: true }))}
              aria-required="true"
            />
          )}
        </Field>
      )}
      <SegmentedControl label="Duration" value={String(duration)} options={durations.map((d) => ({ value: String(d), label: `${d} min` }))} onChange={(v) => setDuration(Number(v))} disabled={busy} />
      <p id={live} role="status" aria-live="polite" className={status === 'idle' && !rejected ? 'lk-sr' : 'lk-field__error'} data-testid="form-message">
        {message}
      </p>
      {status === 'unreachable' && (
        <Button variant="secondary" onClick={() => void submit()} data-testid="retry">
          Try again
        </Button>
      )}
      <Button variant="primary" large type="submit" disabled={!valid || busy || status === 'unreachable'} data-testid="submit">
        {status === 'submitting' ? 'Granting…' : status === 'granted' ? 'Allowed' : `Allow ${domain} for ${duration} min`}
      </Button>
    </form>
  );
}
