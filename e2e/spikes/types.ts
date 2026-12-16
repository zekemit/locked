export type SpikeStatus = 'PASS' | 'FAIL' | 'INFO' | 'PENDING_LIVE_DEPLOY';
export interface SpikeResult {
  id: string;
  question: string;
  status: SpikeStatus;
  observed: Record<string, unknown>;
  decision: string;
}
