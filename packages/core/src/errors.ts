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
  'INTERNAL',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export interface LockedFailure {
  readonly code: ErrorCode;
  /** Human-readable, user-facing reason. Never contains secrets. */
  readonly reason: string;
}

export type Result<T, E = LockedFailure> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: E };

export const ok = <T>(value: T): Result<T, never> => ({ ok: true, value });
export const fail = (code: ErrorCode, reason: string): Result<never> => ({ ok: false, error: { code, reason } });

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
