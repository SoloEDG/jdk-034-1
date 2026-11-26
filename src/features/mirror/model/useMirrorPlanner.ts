import { reactive } from 'vue';
import type { Attempt, Hold, Point, Route } from '../../../shared/types';
import {
  solveMirrorPlan,
  type MirrorPlan,
  type MirrorSolveResult,
} from '../lib/planner';
import {
  createMirrorRoute, MAX_MOVED_HOLDS, mirrorPoint, pointInZone, type RectZone,
} from '../lib/mirrorWall';

export type MirrorEditMode = 'inspect' | 'forbid' | 'move' | 'zone';
export type NamedZone = RectZone & { id: string };

interface PlannerState {
  isOpen: boolean;
  sourceAttempt: Attempt | null;
  sourceRoute: Route | null;
  mirrorRoute: Route | null;
  forbiddenIds: string[];
  zones: NamedZone[];
  locks: Record<string, string>;
  mode: MirrorEditMode;
  selectedStep: number;
  selectedHoldId: string | null;
  result: MirrorSolveResult | null;
  notice: string;
}

export function useMirrorPlanner(onAccepted: (plan: MirrorPlan) => void) {
  const state = reactive<PlannerState>({
    isOpen: false,
    sourceAttempt: null,
    sourceRoute: null,
    mirrorRoute: null,
    forbiddenIds: [],
    zones: [],
    locks: {},
    mode: 'inspect',
    selectedStep: 0,
    selectedHoldId: null,
    result: null,
    notice: '',
  });

  function openFor(attempt: Attempt, route: Route) {
    state.sourceAttempt = attempt;
    state.sourceRoute = route;
    state.mirrorRoute = createMirrorRoute(route);
    state.forbiddenIds = [];
    state.zones = [];
    state.locks = {};
    state.mode = 'inspect';
    state.selectedStep = 0;
    state.selectedHoldId = null;
    state.result = null;
    state.notice = '';
    state.isOpen = true;
    solve();
  }

  function close() {
    state.isOpen = false;
  }

  function solve() {
    if (!state.sourceRoute || !state.sourceAttempt || !state.mirrorRoute) return;
    state.notice = '';
    state.result = solveMirrorPlan(state.sourceRoute, state.sourceAttempt, {
      mirrorRoute: state.mirrorRoute,
      forbiddenIds: state.forbiddenIds,
      zones: state.zones,
      locks: state.locks,
    });
    if (state.result.plan) {
      state.selectedStep = 0;
      state.mirrorRoute = state.result.plan.route;
    }
  }

  function setMode(mode: MirrorEditMode) {
    state.mode = mode;
    state.notice = mode === 'move' ? `最多可挪动 ${MAX_MOVED_HOLDS} 个岩点；方向键每次移动 4px。` : '';
  }

  function toggleForbidden(holdId: string) {
    const next = new Set(state.forbiddenIds);
    if (next.has(holdId)) next.delete(holdId);
    else next.add(holdId);
    state.forbiddenIds = [...next];
  }

  function isHoldForbidden(hold: Hold) {
    return state.forbiddenIds.includes(hold.id)
      || state.zones.some(zone => pointInZone(hold, zone));
  }

  function chooseHold(holdId: string) {
    if (state.mode === 'forbid') {
      toggleForbidden(holdId);
      return;
    }
    if (state.mode === 'move') {
      state.selectedHoldId = holdId;
      return;
    }
    state.selectedHoldId = state.selectedHoldId === holdId ? null : holdId;
  }

  function updateHoldPosition(holdId: string, point: Point) {
    if (!state.mirrorRoute) return false;
    const current = state.mirrorRoute.holds.find(hold => hold.id === holdId);
    if (!current) return false;
    const alreadyMoved = current.moved === true;
    const otherMovedCount = state.mirrorRoute.holds
      .filter(hold => hold.moved && hold.id !== holdId).length;
    if (!alreadyMoved && otherMovedCount >= MAX_MOVED_HOLDS) {
      state.notice = `只能挪动少量岩点：最多 ${MAX_MOVED_HOLDS} 个；请先归位一个已挪动岩点。`;
      return false;
    }

    const x = Math.round(Math.max(28, Math.min(692, point.x)));
    const y = Math.round(Math.max(24, Math.min(531, point.y)));
    const sourceHold = state.sourceRoute?.holds.find(hold => hold.id === holdId);
    const canonical = sourceHold ? mirrorPoint(sourceHold) : { x: current.x, y: current.y };
    const moved = Math.hypot(x - canonical.x, y - canonical.y) > 0.5;
    state.mirrorRoute = {
      ...state.mirrorRoute,
      holds: state.mirrorRoute.holds.map(hold => (hold.id === holdId
        ? { ...hold, x, y, moved }
        : hold)),
    };
    state.notice = '';
    return true;
  }

  function nudgeSelected(dx: number, dy: number) {
    const hold = state.mirrorRoute?.holds.find(item => item.id === state.selectedHoldId);
    if (!hold) return;
    updateHoldPosition(hold.id, { x: hold.x + dx * 4, y: hold.y + dy * 4 });
  }

  function resetSelectedPosition() {
    if (!state.sourceRoute || !state.selectedHoldId || !state.mirrorRoute) return;
    const sourceHold = state.sourceRoute.holds.find(hold => hold.id === state.selectedHoldId);
    if (!sourceHold) return;
    const canonical = mirrorPoint(sourceHold);
    updateHoldPosition(sourceHold.id, canonical);
  }

  function addZone(zone: RectZone) {
    if (zone.width < 12 || zone.height < 12) return;
    const normalized: RectZone = {
      ...zone,
      x: Math.round(zone.x),
      y: Math.round(zone.y),
      width: Math.round(zone.width),
      height: Math.round(zone.height),
    };
    state.zones = [...state.zones, { ...normalized, id: `zone-${state.zones.length + 1}-${Date.now()}` }];
  }

  function removeZone(index: number) {
    state.zones = state.zones.filter((_, i) => i !== index);
  }

  function setLock(sourceId: string, targetId: string, locked: boolean) {
    const next = { ...state.locks };
    if (locked) next[sourceId] = targetId;
    else delete next[sourceId];
    state.locks = next;
  }

  function lockTarget(sourceId: string, targetId: string) {
    setLock(sourceId, targetId, true);
  }

  function selectStep(index: number) {
    if (!state.result?.plan) return;
    const max = state.result.plan.steps.length - 1;
    state.selectedStep = Math.max(0, Math.min(max, index));
  }

  function accept() {
    const plan = state.result?.plan;
    if (!plan) return;
    state.isOpen = false;
    onAccepted(plan);
  }

  return {
    state,
    openFor,
    close,
    solve,
    setMode,
    chooseHold,
    isHoldForbidden,
    updateHoldPosition,
    nudgeSelected,
    resetSelectedPosition,
    addZone,
    removeZone,
    setLock,
    lockTarget,
    selectStep,
    accept,
  };
}

export type MirrorPlannerController = ReturnType<typeof useMirrorPlanner>;
