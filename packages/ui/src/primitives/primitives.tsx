import { useId, useRef, type ButtonHTMLAttributes, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import { cx } from '../cx.ts';

type ButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'className'> & {
  ref?: Ref<HTMLButtonElement> | undefined;
  variant?: 'primary' | 'secondary' | 'ghost' | 'text' | undefined;
  large?: boolean | undefined;
  icon?: boolean | undefined;
};

export function Button({ variant = 'secondary', large, icon, type = 'button', children, ...rest }: ButtonProps) {
  return (
    <button type={type} className={cx('lk-btn', `lk-btn--${variant}`, large && 'lk-btn--lg', icon && 'lk-btn--icon')} {...rest}>
      {children}
    </button>
  );
}

export function Pill({ tone = 'neutral', dot = true, mono, children }: { tone?: 'neutral' | 'locked' | 'ok'; dot?: boolean; mono?: boolean; children: ReactNode }) {
  return (
    <span className={cx('lk-pill', tone !== 'neutral' && `lk-pill--${tone}`, mono && 'lk-mono')}>
      {dot && <span className="lk-pill__dot" aria-hidden="true" />}
      {children}
    </span>
  );
}

export interface Option<T extends string> {
  readonly value: T;
  readonly label: string;
  readonly disabled?: boolean | undefined;
}

interface GroupProps<T extends string> {
  label: string;
  value: T | null;
  options: ReadonlyArray<Option<T>>;
  onChange: (v: T) => void;
  disabled?: boolean | undefined;
  describedBy?: string | undefined;
  wrap?: boolean | undefined;
}

/** A radiogroup with roving tabindex and arrow-key movement. Shared by SegmentedControl and ChipGroup. */
function RadioGroup<T extends string>({ label, value, options, onChange, disabled, describedBy, wrap, itemClass, groupClass }: GroupProps<T> & { itemClass: string; groupClass: string }) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const enabled = options.map((o, i) => (o.disabled || disabled ? -1 : i)).filter((i) => i >= 0);
  const active = options.findIndex((o) => o.value === value);
  const tabStop = active >= 0 && enabled.includes(active) ? active : (enabled[0] ?? -1);
  const move = (from: number, dir: 1 | -1) => {
    if (enabled.length === 0) return;
    const pos = enabled.indexOf(from);
    const next = enabled[(pos + dir + enabled.length) % enabled.length] as number;
    refs.current[next]?.focus();
    onChange((options[next] as Option<T>).value);
  };
  const onKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (step !== 0) {
      e.preventDefault();
      move(i, step);
    } else if (e.key === 'Home') {
      e.preventDefault();
      move(enabled[enabled.length - 1] as number, 1);
    } else if (e.key === 'End') {
      e.preventDefault();
      move(enabled[0] as number, -1);
    }
  };
  return (
    <div role="radiogroup" aria-label={label} aria-describedby={describedBy} className={cx(groupClass, wrap && 'lk-seg--wrap')}>
      {options.map((o, i) => (
        <button
          key={o.value}
          ref={(el) => {
            refs.current[i] = el;
          }}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          tabIndex={i === tabStop ? 0 : -1}
          disabled={o.disabled || disabled}
          className={itemClass}
          onClick={() => onChange(o.value)}
          onKeyDown={(e) => onKey(e, i)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function SegmentedControl<T extends string>(props: GroupProps<T>) {
  return <RadioGroup {...props} itemClass="lk-seg__item" groupClass="lk-seg" />;
}

export function ChipGroup<T extends string>(props: GroupProps<T>) {
  return <RadioGroup {...props} itemClass="lk-chip" groupClass="lk-chips" />;
}

export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean | undefined }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} className="lk-switch" onClick={() => onChange(!checked)}>
      <span className="lk-switch__knob" />
    </button>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="lk-kbd">{children}</kbd>;
}

/** Monogram tile: the first letter of the host. No favicon, because fetching one would need a permission. */
export function Monogram({ host }: { host: string }) {
  const letter = host.replace(/^www\./, '').charAt(0) || '?';
  return (
    <span className="lk-mono-tile" aria-hidden="true">
      {letter}
    </span>
  );
}

interface FieldProps {
  label: string;
  error?: string | null | undefined;
  hint?: ReactNode;
  counter?: string | undefined;
  children: (a: { id: string; describedBy: string | undefined; invalid: boolean }) => ReactNode;
}

/** A labelled control. The error is linked with aria-describedby; announcements come from the one live region the page owns. */
export function Field({ label, error, hint, counter, children }: FieldProps) {
  const id = useId();
  const errId = `${id}-err`;
  const hintId = `${id}-hint`;
  const describedBy = [error ? errId : null, hint ? hintId : null].filter(Boolean).join(' ') || undefined;
  return (
    <div className="lk-field">
      <div className="lk-field__row">
        <label className="lk-label" htmlFor={id}>
          {label}
        </label>
        {counter && <span className="lk-label lk-mono lk-secondary">{counter}</span>}
      </div>
      {children({ id, describedBy, invalid: Boolean(error) })}
      {hint && (
        <p id={hintId} className="lk-field__hint">
          {hint}
        </p>
      )}
      {error && (
        <p id={errId} className="lk-field__error">
          {error}
        </p>
      )}
    </div>
  );
}

export function TextArea({ id, describedBy, invalid, ...rest }: { id: string; describedBy: string | undefined; invalid: boolean; ref?: Ref<HTMLTextAreaElement> | undefined } & Omit<React.TextareaHTMLAttributes<HTMLTextAreaElement>, 'className' | 'id'>) {
  return <textarea id={id} aria-describedby={describedBy} aria-invalid={invalid} className="lk-input" {...rest} />;
}

export function TextInput({ id, describedBy, invalid, ...rest }: { id: string; describedBy: string | undefined; invalid: boolean } & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'className' | 'id'>) {
  return <input id={id} aria-describedby={describedBy} aria-invalid={invalid} className="lk-input" {...rest} />;
}

export function Banner({ tone = 'info', title, children, actions }: { tone?: 'info' | 'warn'; title: string; children?: ReactNode; actions?: ReactNode }) {
  return (
    <section className={cx('lk-banner', tone === 'warn' && 'lk-banner--warn')} aria-label={title}>
      <div className="lk-banner__body">
        <p className="lk-banner__title">{title}</p>
        {children && <div className="lk-secondary">{children}</div>}
        {actions && <div className="lk-banner__actions">{actions}</div>}
      </div>
    </section>
  );
}
