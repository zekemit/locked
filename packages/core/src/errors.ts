/** Enumerated error codes shared by the internal command bus and every pure validator (architecture.md section 8). */
export const ERROR_CODES = [
  'INVALID_INPUT',
  'PROTECTED_HOST',
  'UNSUPPORTED_PATTERN',
  'COOLING_OFF_ACTIVE',
  'REASON_TOO_SHORT',
  'DURATION_NOT_ALLOWED',
  'FRICTION_REQUIRED',
  'QUOTA_EXCEEDED',
  'ENGINE_DEGRADED',
  'RATE_LIMITED',
  'FORBIDDEN',
  'INTERNAL',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

/** A rule the person can add instead of one that was refused (D20): UI slices render it as an action. */
export interface PatternSuggestion {
  /** Canonical pattern to feed back into `parsePattern`. */
  readonly pattern: string;
  /** Pass `exactHost: true` when parsing it. */
  readonly exactHost: boolean;
}

export interface LockedFailure {
  readonly code: ErrorCode;
  /** Human-readable, user-facing reason. Never contains secrets. */
  readonly reason: string;
  /** `PROTECTED_HOST` only: the host (and path) that can never be blocked, e.g. `chrome.google.com/webstore`. */
  readonly protectedTarget?: string;
  /** `PROTECTED_HOST` only: narrower patterns that do not touch a protected target. Empty when the pattern is the protected host itself. */
  readonly suggestions?: readonly PatternSuggestion[];
}

export type Result<T, E = LockedFailure> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: E };

export const ok = <T>(value: T): Result<T, never> => ({ ok: true, value });
export const fail = (code: ErrorCode, reason: string, extra: Partial<Pick<LockedFailure, 'protectedTarget' | 'suggestions'>> = {}): Result<never> => ({ ok: false, error: { code, reason, ...extra } });

/** Thrown only for programmer errors and impossible transitions; user-input problems return `Result`. */
export class LockedError extends Error {
  readonly code: ErrorCode;
  readonly detail: string | undefined;
  constructor(code: ErrorCode, message: string, detail?: string) {
    super(message);
    this.name = 'LockedError';
    this.code = code;
    this.detail = detail;
  }
}
