import type { MirrorPlan } from '../lib/planner';

export interface MirrorSessionState {
  planId: string;
  plan: MirrorPlan;
  stepIndex: number;
  error: string | null;
}
