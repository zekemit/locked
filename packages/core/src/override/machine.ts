import { LockedError } from '../errors.ts';

/** Gate page state machine (architecture.md 5.2). Pure: the gate and the service worker both use it. */
export const GATE_STATES = ['LOADING', 'COOLING', 'READY', 'EDITING', 'SUBMITTING', 'GRANTED', 'RETURNED', 'EXPIRED'] as const;
export type GateState = (typeof GATE_STATES)[number];

export const GATE_EVENTS = ['loaded', 'loadedReady', 'cooled', 'openForm', 'submit', 'accepted', 'rejected', 'unreachable', 'returnToFocus', 'expire'] as const;
export type GateEventType = (typeof GATE_EVENTS)[number];

export const GATE_TRANSITIONS: Readonly<Record<GateState, Readonly<Partial<Record<GateEventType, GateState>>>>> = {
  LOADING: { loaded: 'COOLING', loadedReady: 'READY' },
  COOLING: { cooled: 'READY', returnToFocus: 'RETURNED' },
  READY: { openForm: 'EDITING', returnToFocus: 'RETURNED' },
  EDITING: { submit: 'SUBMITTING', returnToFocus: 'RETURNED' },
  SUBMITTING: { accepted: 'GRANTED', rejected: 'EDITING', unreachable: 'EDITING' },
  GRANTED: { expire: 'EXPIRED' },
  RETURNED: {},
  EXPIRED: {},
};

export function gateNext(state: GateState, event: GateEventType): GateState {
  const next = GATE_TRANSITIONS[state][event];
  if (next === undefined) throw new LockedError('INTERNAL', `Illegal gate transition: ${state} on ${event}`, 'ILLEGAL_TRANSITION');
  return next;
}

export function legalEvents(state: GateState): GateEventType[] {
  return GATE_EVENTS.filter((e) => GATE_TRANSITIONS[state][e] !== undefined);
}
