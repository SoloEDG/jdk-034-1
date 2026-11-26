import { distance } from '../../../shared/geometry';
import type {
  Attempt, Contacts, Hold, Limb, Move, MoveRecord, Preview, Route,
} from '../../../shared/types';
import { evaluate, failures } from '../../actions/lib/evaluate';
import { limbNames, limbs } from '../../limbs/lib/support';
import {
  angleDelta, createMirrorRoute, holdBlockedByZones, mirrorAngle, mirrorContacts, mirrorLimb,
  mirrorPoint, type RectZone,
} from './mirrorWall';

export interface MirrorLock {
  sourceId: string;
  targetId: string;
}

export interface MirrorSolveOptions {
  /** 已含人工挪点坐标的镜像墙；不传时由原墙生成标准镜像。 */
  mirrorRoute?: Route;
  forbiddenIds?: readonly string[];
  zones?: readonly RectZone[];
  locks?: readonly MirrorLock[] | Record<string, string>;
  /** 左右镜像宽度，默认与 SVG viewBox 一致为 720。 */
  mirrorWidth?: number;
  /** 握持方向允许角度误差，默认 45°。 */
  angleTolerance?: number;
}

export interface MirrorConflict {
  code:
    | 'not-success'
    | 'empty-record'
    | 'route-finish'
    | 'duplicate-lock'
    | 'unknown-source'
    | 'unknown-target'
    | 'forbidden-target'
    | 'material-mismatch'
    | 'orientation-mismatch'
    | 'infeasible'
    | 'lock-conflict';
  message: string;
  sourceIds?: string[];
  targetIds?: string[];
  /** 从 1 开始的原记录/预览动作序号。 */
  stepIndexes?: number[];
  locks?: MirrorLock[];
  deadEndStep?: number;
}

export interface MirrorBacktrack {
  /** 0 表示起攀触点；否则为从 1 开始的动作步。 */
  stepIndex: number;
  sourceId: string;
  limb: Limb;
  nearestTargetId: string;
  rejectedTargetIds: string[];
  futureStepIndexes: number[];
  footDeadEnd: boolean;
  message: string;
}

export interface MirrorPlanStep {
  index: number;
  sourceIndex: number;
  sourceMove: Move;
  move: Move;
  before: Contacts;
  next: Contacts;
  preview: Preview;
  deviation: number;
  cumulativeDeviation: number;
  energyAfter: number;
  nearestTargetId: string | null;
  rejectedTargetIds: string[];
  backtracked: boolean;
  footDeadEnd: boolean;
  movedContact: boolean;
  physicallyMoved: boolean;
}

export interface MirrorPlan {
  sourceAttemptId: string;
  sourceRouteId: string;
  route: Route;
  start: Contacts;
  map: Record<string, string>;
  steps: MirrorPlanStep[];
  startDeviation: number;
  actionDeviation: number;
  totalDeviation: number;
  energyStart: number;
  energyAfter: number;
  /** 相对标准镜像位置有偏移或人工挪动的接触点，去重后的镜像岩点 ID。 */
  movedContactIds: string[];
  physicallyMovedHoldIds: string[];
  backtracks: MirrorBacktrack[];
  locks: MirrorLock[];
}

export interface MirrorSolveResult {
  ok: boolean;
  plan: MirrorPlan | null;
  conflicts: MirrorConflict[];
}

interface DeadEnd {
  phase: 'start' | 'move';
  /** move 阶段为从 0 开始的步数。 */
  stepIndex: number;
  sourceId: string;
  limb: Limb;
  foot: boolean;
  reason: string;
}

interface SearchSuccess {
  steps: MirrorPlanStep[];
  backtracks: MirrorBacktrack[];
  mapping: Record<string, string>;
  startDeviation: number;
  totalDeviation: number;
  energyAfter: number;
}

type SearchOutcome = { ok: true; value: SearchSuccess } | { ok: false; deadEnd: DeadEnd };

const EPS = 1e-6;

function normalizeLocks(input: MirrorSolveOptions['locks']): {
  locks: MirrorLock[];
  conflicts: MirrorConflict[];
} {
  const entries: MirrorLock[] = [];
  if (!input) return { locks: entries, conflicts: [] };
  if (Array.isArray(input)) {
    for (const lock of input) {
      if (lock && typeof lock.sourceId === 'string' && typeof lock.targetId === 'string') {
        entries.push({ sourceId: lock.sourceId, targetId: lock.targetId });
      }
    }
  } else {
    for (const [sourceId, targetId] of Object.entries(input)) {
      if (typeof targetId === 'string') entries.push({ sourceId, targetId });
    }
  }

  const conflicts: MirrorConflict[] = [];
  const bySource = new Map<string, string>();
  const deduped: MirrorLock[] = [];
  for (const lock of entries) {
    const previous = bySource.get(lock.sourceId);
    if (previous !== undefined && previous !== lock.targetId) {
      conflicts.push({
        code: 'duplicate-lock',
        message: `原点 ${lock.sourceId} 被同时锁定到 ${previous} 和 ${lock.targetId}，对应关系冲突。`,
        sourceIds: [lock.sourceId],
        targetIds: [previous, lock.targetId],
        locks: [
          { sourceId: lock.sourceId, targetId: previous },
          { sourceId: lock.sourceId, targetId: lock.targetId },
        ],
      });
    } else if (previous === undefined) {
      bySource.set(lock.sourceId, lock.targetId);
      deduped.push(lock);
    }
  }
  return { locks: deduped, conflicts };
}

function rounded1(value: number) {
  return Math.round(value * 10) / 10;
}

function formatStepList(indexes: number[]) {
  const unique = [...new Set(indexes)].sort((a, b) => a - b);
  if (!unique.length) return '相关';
  return unique.map(index => `第 ${index} 步`).join('、');
}

/**
 * 在镜像墙上求解与完攀记录逐动作对应的最优方案。
 * 目标依次为：总位置偏差最小；偏差相同时剩余体力最多。
 */
export function solveMirrorPlan(
  sourceRoute: Route,
  attempt: Attempt,
  options: MirrorSolveOptions = {},
): MirrorSolveResult {
  const records = attempt.moves;
  const mirrorRoute = options.mirrorRoute ?? createMirrorRoute(sourceRoute);
  const angleTolerance = options.angleTolerance ?? 45;
  const forbidden = new Set(options.forbiddenIds ?? []);
  const zones = options.zones ?? [];
  const { locks: normalizedLocks, conflicts: lockConflicts } = normalizeLocks(options.locks);
  const conflicts: MirrorConflict[] = [...lockConflicts];

  if (attempt.result !== 'success') {
    conflicts.push({
      code: 'not-success',
      message: '只有完攀成功的记录才能拿到镜像墙训练；坠落记录不能作为完整动作蓝本。',
    });
  }
  if (!records.length) {
    conflicts.push({ code: 'empty-record', message: '这条记录没有可复现的动作。' });
  }
  if (records.length && records[records.length - 1].move.target !== sourceRoute.finish) {
    conflicts.push({
      code: 'route-finish',
      message: `记录最后一个动作没有落在原墙终点 ${sourceRoute.finish}，不能视为完攀动作。`,
    });
  }
  if (conflicts.length) return { ok: false, plan: null, conflicts };

  const sourceHolds = new Map(sourceRoute.holds.map(hold => [hold.id, hold]));
  const mirrorHolds = new Map(mirrorRoute.holds.map(hold => [hold.id, hold]));
  const isBlocked = (hold: Hold) => forbidden.has(hold.id)
    || hold.forbidden === true
    || holdBlockedByZones(hold, zones);

  // 记录中出现的所有原点都必须存在。
  const usedSourceIds = new Set<string>();
  for (const record of records) {
    usedSourceIds.add(record.move.target);
    for (const id of Object.values(record.before)) usedSourceIds.add(id);
    for (const id of Object.values(record.next)) usedSourceIds.add(id);
  }
  for (const lock of normalizedLocks) usedSourceIds.add(lock.sourceId);

  for (const sourceId of usedSourceIds) {
    if (!sourceHolds.has(sourceId)) {
      conflicts.push({
        code: 'unknown-source',
        message: `原墙记录引用了未知岩点 ${sourceId}，无法建立镜像对应。`,
        sourceIds: [sourceId],
      });
    }
  }

  // 硬约束：锁定关系必须满足禁区、材质和握持方向。
  const validLocks: MirrorLock[] = [];
  for (const lock of normalizedLocks) {
    const sourceHold = sourceHolds.get(lock.sourceId);
    const targetHold = mirrorHolds.get(lock.targetId);
    if (!sourceHold) continue; // 已在上面报告
    if (!targetHold) {
      conflicts.push({
        code: 'unknown-target',
        message: `锁定的镜像岩点 ${lock.targetId} 不存在，无法对应原点 ${lock.sourceId}。`,
        sourceIds: [lock.sourceId],
        targetIds: [lock.targetId],
        locks: [lock],
      });
      continue;
    }
    if (isBlocked(targetHold)) {
      conflicts.push({
        code: 'forbidden-target',
        message: `锁定对应 ${lock.sourceId}→${lock.targetId} 落在禁区或被禁用，无法同时满足。`,
        sourceIds: [lock.sourceId],
        targetIds: [lock.targetId],
        locks: [lock],
      });
      continue;
    }
    if (targetHold.kind !== sourceHold.kind) {
      conflicts.push({
        code: 'material-mismatch',
        message: `原点 ${lock.sourceId} 是 ${sourceHold.kind}，锁定点 ${lock.targetId} 是 ${targetHold.kind}，材质/点型不对应。`,
        sourceIds: [lock.sourceId],
        targetIds: [lock.targetId],
        locks: [lock],
      });
      continue;
    }
    const expectedAngle = -sourceHold.angle;
    const orientation = angleDelta(targetHold.angle, expectedAngle);
    if (orientation > angleTolerance) {
      conflicts.push({
        code: 'orientation-mismatch',
        message: `锁定点 ${lock.targetId} 的握持方向与 ${lock.sourceId} 的左右镜像方向相差 ${Math.round(orientation)}°，不能对应。`,
        sourceIds: [lock.sourceId],
        targetIds: [lock.targetId],
        locks: [lock],
      });
      continue;
    }
    validLocks.push(lock);
  }
  if (conflicts.length) return { ok: false, plan: null, conflicts };

  function deviationBetween(sourceId: string, targetId: string) {
    const source = sourceHolds.get(sourceId);
    const target = mirrorHolds.get(targetId);
    if (!source || !target) return Number.POSITIVE_INFINITY;
    return distance(mirrorPoint(source, options.mirrorWidth), target);
  }

  function listCandidates(sourceId: string, fixed?: Map<string, string>) {
    const source = sourceHolds.get(sourceId);
    if (!source) return [];
    const lockedTarget = fixed?.get(sourceId);
    return mirrorRoute.holds
      .filter(hold => !lockedTarget || hold.id === lockedTarget)
      .filter(hold => hold.kind === source.kind)
      .filter(hold => angleDelta(hold.angle, mirrorAngle(source.angle)) <= angleTolerance)
      .filter(hold => !isBlocked(hold))
      .map(hold => ({
        target: hold,
        deviation: deviationBetween(sourceId, hold.id),
        orientationDelta: angleDelta(hold.angle, mirrorAngle(source.angle)),
      }))
      .sort((a, b) => a.deviation - b.deviation
        || a.orientationDelta - b.orientationDelta
        || a.target.id.localeCompare(b.target.id));
  }

  const firstBefore: Contacts = { ...records[0].before };
  const initialEntries = limbs.map(limb => ({ limb, sourceId: firstBefore[limb] }));
  const uniqueInitial: Array<{ limb: Limb; sourceId: string }> = [];
  const initialSeen = new Set<string>();
  for (const entry of initialEntries) {
    if (!initialSeen.has(entry.sourceId)) {
      initialSeen.add(entry.sourceId);
      uniqueInitial.push(entry);
    }
  }
  const energyStart = Number.isFinite(records[0].energyBefore)
    ? records[0].energyBefore
    : sourceRoute.energy;

  function runSearch(locksToUse: MirrorLock[]): SearchOutcome {
    const fixed = new Map(locksToUse.map(lock => [lock.sourceId, lock.targetId]));
    const mapping = new Map(fixed);

    function better(candidate: SearchSuccess, current: SearchSuccess | null) {
      if (!current) return true;
      if (Math.abs(candidate.totalDeviation - current.totalDeviation) > EPS) {
        return candidate.totalDeviation < current.totalDeviation;
      }
      return candidate.energyAfter > current.energyAfter + EPS;
    }

    function makeDeadEnd(
      phase: DeadEnd['phase'],
      stepIndex: number,
      sourceId: string,
      limb: Limb,
      reason: string,
    ): DeadEnd {
      return {
        phase, stepIndex, sourceId, limb,
        foot: limb === 'lf' || limb === 'rf',
        reason,
      };
    }

    function searchStep(
      index: number,
      contacts: Contacts,
      energy: number,
      totalDeviation: number,
      startDeviation: number,
    ): SearchOutcome {
      if (index === records.length) {
        return {
          ok: true,
          value: {
            steps: [],
            backtracks: [],
            mapping: Object.fromEntries(mapping),
            startDeviation,
            totalDeviation,
            energyAfter: energy,
          },
        };
      }

      const record: MoveRecord = records[index];
      const sourceId = record.move.target;
      const mirrorMoveLimb = mirrorLimb(record.move.limb);
      const assignedTarget = mapping.get(sourceId);

      function stepFromSuccess(
        child: Extract<SearchOutcome, { ok: true }>,
        targetId: string,
        candidateDeviation: number,
        preview: Preview,
        energyAfterStep: number,
        extras: {
          nearestTargetId: string | null;
          rejectedTargetIds: string[];
          backtracked: boolean;
          footDeadEnd: boolean;
        },
      ): SearchSuccess {
        const targetHold = mirrorHolds.get(targetId);
        const step: MirrorPlanStep = {
          index: index + 1,
          sourceIndex: index,
          sourceMove: { ...record.move },
          move: { limb: mirrorMoveLimb, target: targetId },
          before: { ...contacts },
          next: { ...preview.next },
          preview,
          deviation: candidateDeviation,
          cumulativeDeviation: totalDeviation + candidateDeviation,
          energyAfter: energyAfterStep,
          nearestTargetId: extras.nearestTargetId,
          rejectedTargetIds: extras.rejectedTargetIds,
          backtracked: extras.backtracked,
          footDeadEnd: extras.footDeadEnd,
          movedContact: candidateDeviation > 0.5 || targetHold?.moved === true,
          physicallyMoved: targetHold?.moved === true,
        };
        return { ...child.value, steps: [step, ...child.value.steps] };
      }

      if (assignedTarget) {
        const targetHold = mirrorHolds.get(assignedTarget);
        if (!targetHold) {
          return { ok: false, deadEnd: makeDeadEnd('move', index, sourceId, mirrorMoveLimb, 'unknown-target') };
        }
        const preview = evaluate(
          mirrorRoute, contacts, { limb: mirrorMoveLimb, target: assignedTarget }, energy,
        );
        if (!preview || preview.failure) {
          const reason = preview?.failure ?? 'invalid-contact';
          return { ok: false, deadEnd: makeDeadEnd('move', index, sourceId, mirrorMoveLimb, reason) };
        }
        const candidateDeviation = deviationBetween(sourceId, assignedTarget);
        const child = searchStep(
          index + 1,
          preview.next,
          energy - preview.cost,
          totalDeviation + candidateDeviation,
          startDeviation,
        );
        if (!child.ok) return child;
        const nearest = listCandidates(sourceId, fixed)[0]?.target.id ?? assignedTarget;
        return {
          ok: true,
          value: stepFromSuccess(child, assignedTarget, candidateDeviation, preview, energy - preview.cost, {
            nearestTargetId: nearest,
            rejectedTargetIds: [],
            backtracked: false,
            footDeadEnd: false,
          }),
        };
      }

      const candidates = listCandidates(sourceId, fixed);
      if (!candidates.length) {
        return {
          ok: false,
          deadEnd: makeDeadEnd('move', index, sourceId, mirrorMoveLimb, 'no-candidate'),
        };
      }

      let best: SearchSuccess | null = null;
      const rejected: Array<{ targetId: string; reason: string; deadEnd?: DeadEnd }> = [];

      for (const candidate of candidates) {
        const targetId = candidate.target.id;
        mapping.set(sourceId, targetId);
        const preview = evaluate(
          mirrorRoute, contacts, { limb: mirrorMoveLimb, target: targetId }, energy,
        );

        if (!preview || preview.failure) {
          rejected.push({ targetId, reason: preview?.failure ?? 'invalid-contact' });
          mapping.delete(sourceId);
          continue;
        }

        const child = searchStep(
          index + 1,
          preview.next,
          energy - preview.cost,
          totalDeviation + candidate.deviation,
          startDeviation,
        );
        mapping.delete(sourceId);

        if (!child.ok) {
          rejected.push({ targetId, reason: 'downstream', deadEnd: child.deadEnd });
          continue;
        }

        const downstreamRejections = rejected.filter(item => item.deadEnd);
        const hasBacktrack = downstreamRejections.length > 0;
        const footDeadEnd = downstreamRejections.some(item => item.deadEnd?.foot === true);
        const nearestTargetId = candidates[0].target.id;
        let value = stepFromSuccess(child, targetId, candidate.deviation, preview, energy - preview.cost, {
          nearestTargetId,
          rejectedTargetIds: rejected.map(item => item.targetId),
          backtracked: hasBacktrack,
          footDeadEnd,
        });

        if (hasBacktrack) {
          const futureSteps = [...new Set(
            downstreamRejections.flatMap(item => item.deadEnd && item.deadEnd.phase === 'move'
              ? [item.deadEnd.stepIndex + 1]
              : []),
          )].sort((a, b) => a - b);
          const futureText = futureSteps.length ? `第 ${futureSteps.join('、')} 步` : '后续动作';
          const footText = footDeadEnd ? '脚位' : '落点';
          const trace: MirrorBacktrack = {
            stepIndex: index + 1,
            sourceId,
            limb: mirrorMoveLimb,
            nearestTargetId,
            rejectedTargetIds: rejected.map(item => item.targetId),
            futureStepIndexes: futureSteps,
            footDeadEnd,
            message: `第 ${index + 1} 步最近岩点 ${nearestTargetId} 会让${futureText}的${footText}无解，预览已退回并选择 ${targetId}。`,
          };
          value = { ...value, backtracks: [trace, ...value.backtracks] };
        }

        if (better(value, best)) best = value;
        if (best && Math.abs(best.totalDeviation) < EPS) break;
      }

      if (best) return { ok: true, value: best };
      const last = rejected[rejected.length - 1];
      const propagatedDeadEnd = [...rejected].reverse().find(item => item.deadEnd)?.deadEnd;
      return {
        ok: false,
        deadEnd: propagatedDeadEnd ?? makeDeadEnd(
          'move', index, sourceId, mirrorMoveLimb, last?.reason ?? 'all-candidates-failed',
        ),
      };
    }

    function assignInitial(
      entryIndex: number,
      startDeviationSoFar: number,
    ): SearchOutcome {
      if (entryIndex === uniqueInitial.length) {
        const start = mirrorContacts(firstBefore, id => mapping.get(id) ?? id);
        return searchStep(0, start, energyStart, startDeviationSoFar, startDeviationSoFar);
      }

      const entry = uniqueInitial[entryIndex];
      const sourceId = entry.sourceId;
      const assignedTarget = mapping.get(sourceId);

      if (assignedTarget) {
        return assignInitial(
          entryIndex + 1,
          startDeviationSoFar + deviationBetween(sourceId, assignedTarget),
        );
      }

      const sourceHold = sourceHolds.get(sourceId);
      if (!sourceHold) {
        return {
          ok: false,
          deadEnd: makeDeadEnd('start', -1, sourceId, mirrorLimb(entry.limb), 'unknown-source'),
        };
      }
      const candidates = listCandidates(sourceId, fixed);
      if (!candidates.length) {
        return {
          ok: false,
          deadEnd: makeDeadEnd('start', -1, sourceId, mirrorLimb(entry.limb), 'no-candidate'),
        };
      }

      let best: SearchSuccess | null = null;
      const rejected: Array<{ targetId: string; deadEnd?: DeadEnd }> = [];

      for (const candidate of candidates) {
        const targetId = candidate.target.id;
        mapping.set(sourceId, targetId);
        const outcome = assignInitial(entryIndex + 1, startDeviationSoFar + candidate.deviation);
        mapping.delete(sourceId);

        if (!outcome.ok) {
          rejected.push({ targetId, deadEnd: outcome.deadEnd });
          continue;
        }

        const downstream = rejected.filter(item => item.deadEnd);
        let value = outcome.value;
        if (downstream.length) {
          const footDeadEnd = downstream.some(item => item.deadEnd?.foot);
          const futureSteps = [...new Set(
            downstream.flatMap(item => item.deadEnd && item.deadEnd.phase === 'move'
              ? [item.deadEnd.stepIndex + 1]
              : []),
          )].sort((a, b) => a - b);
          const trace: MirrorBacktrack = {
            stepIndex: 0,
            sourceId,
            limb: mirrorLimb(entry.limb),
            nearestTargetId: candidates[0].target.id,
            rejectedTargetIds: rejected.map(item => item.targetId),
            futureStepIndexes: futureSteps,
            footDeadEnd,
            message: `起攀原点 ${sourceId} 的最近镜像点 ${candidates[0].target.id} 会让后续${footDeadEnd ? '脚位' : '落点'}无解，预览已退回并选择 ${targetId}。`,
          };
          value = { ...value, backtracks: [trace, ...value.backtracks] };
        }

        if (better(value, best)) best = value;
        if (best && Math.abs(best.totalDeviation) < EPS) break;
      }

      if (best) return { ok: true, value: best };
      const last = rejected[rejected.length - 1];
      const propagatedDeadEnd = [...rejected].reverse().find(item => item.deadEnd)?.deadEnd;
      return {
        ok: false,
        deadEnd: propagatedDeadEnd ?? makeDeadEnd('start', -1, sourceId, mirrorLimb(entry.limb), last?.deadEnd?.reason ?? 'all-candidates-failed'),
      };
    }

    return assignInitial(0, 0);
  }

  let outcome = runSearch(validLocks);

  if (!outcome.ok) {
    // 删除式最小不可满足锁定核：找出哪些锁定放在一起时无法同时成立。
    let core = [...validLocks];
    for (const candidateLock of validLocks) {
      const trial = core.filter(lock => lock !== candidateLock);
      const trialOutcome = runSearch(trial);
      if (!trialOutcome.ok) core = trial;
    }

    const deadEnd = outcome.deadEnd;
    if (core.length) {
      const stepIndexes = [...new Set(core.flatMap(lock => records
        .map((record, index) => (record.move.target === lock.sourceId ? index + 1 : -1))
        .filter(index => index > 0)))].sort((a, b) => a - b);
      const sourceIds = core.map(lock => lock.sourceId);
      conflicts.push({
        code: 'lock-conflict',
        message: core.length === 1
          ? `锁定对应 ${core[0].sourceId}→${core[0].targetId} 无法形成可完成动作；请调整该锁定或相关禁区。`
          : `${formatStepList(stepIndexes)}涉及的锁定对应（${sourceIds.join('、')}）无法同时满足，请放开其中至少一个锁定。`,
        sourceIds,
        targetIds: core.map(lock => lock.targetId),
        stepIndexes,
        locks: core,
        deadEndStep: deadEnd.phase === 'move' ? deadEnd.stepIndex + 1 : undefined,
      });
    } else {
      const where = deadEnd.phase === 'start'
        ? '起攀镜像触点'
        : `第 ${deadEnd.stepIndex + 1} 步（${limbNames[deadEnd.limb]} → ${deadEnd.sourceId}）`;
      const reasonText = deadEnd.reason in failures
        ? failures[deadEnd.reason as keyof typeof failures]
        : deadEnd.reason === 'no-candidate'
          ? '没有材质和握持方向对应的可用岩点'
          : deadEnd.reason === 'invalid-contact'
            ? '岩点已被占用或与手脚类型不匹配'
            : '所有其他落点也无法完成后续动作';
      conflicts.push({
        code: 'infeasible',
        message: `${where}最近的候选会使后续脚位/落点无解，退回所有其他落点后仍不能完攀：${reasonText}。可减少禁区、挪动少量岩点或解除锁定。`,
        sourceIds: [deadEnd.sourceId],
        stepIndexes: deadEnd.phase === 'move' ? [deadEnd.stepIndex + 1] : undefined,
        deadEndStep: deadEnd.phase === 'move' ? deadEnd.stepIndex + 1 : undefined,
      });
    }
    return { ok: false, plan: null, conflicts };
  }

  const value = outcome.value;
  const map = value.mapping;
  const start = mirrorContacts(firstBefore, id => map[id] ?? id);
  const actionDeviation = value.steps.reduce((sum, step) => sum + step.deviation, 0);
  const movedContactIds = [...new Set(Object.entries(map)
    .filter(([sourceId, targetId]) => deviationBetween(sourceId, targetId) > 0.5
      || mirrorHolds.get(targetId)?.moved === true)
    .map(([, targetId]) => targetId))];
  const physicallyMovedHoldIds = mirrorRoute.holds.filter(hold => hold.moved).map(hold => hold.id);
  const finishTarget = map[sourceRoute.finish] ?? mirrorRoute.finish;
  const planRoute: Route = { ...mirrorRoute, finish: finishTarget };

  const plan: MirrorPlan = {
    sourceAttemptId: attempt.id,
    sourceRouteId: sourceRoute.id,
    route: planRoute,
    start,
    map,
    steps: value.steps,
    startDeviation: value.startDeviation,
    actionDeviation,
    totalDeviation: value.totalDeviation,
    energyStart,
    energyAfter: value.energyAfter,
    movedContactIds,
    physicallyMovedHoldIds,
    backtracks: value.backtracks,
    locks: validLocks,
  };
  return { ok: true, plan, conflicts: [] };
}

export { rounded1 as formatDeviation };
