import { computed, ref } from 'vue';
import type { Attempt, Contacts, Limb, MoveRecord } from '../shared/types';
import { routes, useWall } from '../features/wall';
import { balance, useLimbs } from '../features/limbs';
import { useStamina } from '../features/stamina';
import { useActions } from '../features/actions';
import { buildSampleSuccess, useRecords } from '../features/records';
import { useMirrorPlanner, type MirrorPlan, type MirrorSessionState } from '../features/mirror';

const contactLimbs: Array<keyof Contacts> = ['lh', 'rh', 'lf', 'rf'];

function sameContacts(a: Contacts, b: Contacts) {
  return contactLimbs.every(limb => a[limb] === b[limb]);
}

export function useChallenge() {
  const wall = useWall();
  const limbs = useLimbs(wall.route.value.start);
  const stamina = useStamina(wall.route.value.energy);
  const actions = useActions(wall.route, limbs.contacts, limbs.selected, stamina.remaining);
  const records = useRecords();
  const mirrorSession = ref<MirrorSessionState | null>(null);
  const mirrorPlanner = useMirrorPlanner((plan) => beginMirror(plan));

  const shownRoute = computed(() => records.active.value?.route
    ?? routes.find(item => item.id === records.active.value?.routeId)
    ?? wall.route.value);
  const shownContacts = computed(() => {
    const frame = records.frame.value;
    return frame ? (frame.failure ? frame.before : frame.next) : limbs.contacts.value;
  });
  const shownBalance = computed(() => balance(shownRoute.value, shownContacts.value));
  const targetMark = computed(() => {
    const target = records.frame.value?.move.target ?? actions.target.value;
    return target ? shownRoute.value.holds.find(hold => hold.id === target) ?? null : null;
  });
  const shownStates = computed(() => {
    if (records.active.value) {
      return {
        ...Object.fromEntries(Object.values(shownContacts.value).map(id => [id, 'occupied'])),
        ...(targetMark.value ? { [targetMark.value.id]: 'target' } : {}),
      };
    }
    const states = { ...actions.states.value };
    const session = mirrorSession.value;
    if (session) {
      for (const id of session.plan.movedContactIds) {
        states[id] = [states[id], 'moved-contact'].filter(Boolean).join(' ');
      }
    }
    return states;
  });
  const locked = computed(() => Boolean(records.active.value || actions.result.value));

  function start(id: string) {
    records.close();
    mirrorSession.value = null;
    wall.choose(id);
    limbs.reset(wall.route.value.start);
    stamina.reset(wall.route.value.energy);
    actions.reset();
  }

  function beginMirror(plan: MirrorPlan) {
    records.close();
    wall.chooseCustom(plan.route);
    limbs.reset(plan.start);
    stamina.reset(plan.energyStart);
    actions.reset();
    limbs.selected.value = plan.steps[0]?.move.limb ?? 'lh';
    actions.target.value = plan.steps[0]?.move.target ?? null;
    mirrorSession.value = {
      planId: `mirror-${plan.sourceAttemptId}-${Date.now()}`,
      plan,
      stepIndex: 0,
      error: null,
    };
  }

  function resetMirrorRun() {
    const session = mirrorSession.value;
    if (!session) return;
    records.close();
    wall.chooseCustom(session.plan.route);
    limbs.reset(session.plan.start);
    stamina.reset(session.plan.energyStart);
    actions.reset();
    session.stepIndex = 0;
    session.error = null;
    limbs.selected.value = session.plan.steps[0]?.move.limb ?? 'lh';
    actions.target.value = session.plan.steps[0]?.move.target ?? null;
  }

  function resetChallenge() {
    if (mirrorSession.value) resetMirrorRun();
    else start(wall.routeId.value);
  }

  function chooseLimb(limb: Limb) {
    if (locked.value) return;
    limbs.selected.value = limb;
    actions.target.value = null;
  }

  function commitAction() {
    const move = actions.execute();
    if (!move) return null;
    stamina.spend(move.cost);
    if (!move.failure) limbs.land(move.next);
    if (actions.result.value) {
      const session = mirrorSession.value;
      records.add(wall.route.value.id, actions.result.value, actions.moves.value, session ? {
        route: wall.route.value,
        mirror: {
          planId: session.planId,
          sourceAttemptId: session.plan.sourceAttemptId,
        },
      } : {});
    }
    return move;
  }

  function advanceMirrorFromRecord(record: MoveRecord) {
    const session = mirrorSession.value;
    if (!session) return;
    const expected = session.plan.steps[session.stepIndex];
    const matches = expected
      && !record.failure
      && record.move.limb === expected.move.limb
      && record.move.target === expected.move.target
      && sameContacts(record.next, expected.next);

    if (!matches) {
      session.error = '实际动作已偏离预览；可点击“重新复现”恢复到方案触点。';
      return;
    }

    session.error = null;
    session.stepIndex += 1;
    const nextExpected = session.plan.steps[session.stepIndex];
    if (nextExpected) {
      limbs.selected.value = nextExpected.move.limb;
      actions.target.value = nextExpected.move.target;
    }
  }

  function execute() {
    if (locked.value) return;
    const record = commitAction();
    if (record) advanceMirrorFromRecord(record);
    return record;
  }

  function reproduceMirrorStep() {
    const session = mirrorSession.value;
    if (!session || actions.result.value) return;
    session.error = null;
    const expected = session.plan.steps[session.stepIndex];
    if (!expected) return;

    limbs.selected.value = expected.move.limb;
    actions.target.value = expected.move.target;
    const preview = actions.preview.value;
    const energyAfter = stamina.remaining.value - (preview?.cost ?? Number.NaN);

    if (!preview
      || preview.failure
      || preview.move.limb !== expected.move.limb
      || preview.move.target !== expected.move.target
      || !sameContacts(preview.next, expected.next)
      || preview.cost !== expected.preview.cost
      || Math.abs(energyAfter - expected.energyAfter) > 0.01) {
      session.error = '当前镜墙状态或体力已偏离预览，不能逐步复现；请点击“重新复现”恢复方案。';
      return;
    }

    const record = commitAction();
    if (!record) {
      session.error = '预览动作未能执行；请重新复现方案。';
      return;
    }
    advanceMirrorFromRecord(record);
  }

  function loadSampleRecord() {
    const sample = buildSampleSuccess();
    return records.add(sample.routeId, sample.result, sample.moves);
  }

  function openMirror(item: Attempt) {
    const route = item.route ?? routes.find(candidate => candidate.id === item.routeId);
    if (!route) return;
    mirrorPlanner.openFor(item, route);
  }

  function openSourceRecord() {
    const sourceId = mirrorSession.value?.plan.sourceAttemptId;
    const item = sourceId ? records.attempts.value.find(candidate => candidate.id === sourceId) : null;
    if (item) records.open(item);
  }

  function exitMirror() {
    const sourceRouteId = mirrorSession.value?.plan.sourceRouteId;
    mirrorSession.value = null;
    if (sourceRouteId && routes.some(route => route.id === sourceRouteId)) start(sourceRouteId);
    else start(routes[0].id);
  }

  return {
    ...wall, ...limbs, ...stamina, ...actions, ...records,
    shownRoute, shownContacts, shownBalance, shownStates, targetMark, locked,
    mirrorPlanner, mirrorSession,
    start, resetChallenge, chooseLimb, execute, chooseHold: actions.choose,
    openMirror, loadSampleRecord, reproduceMirrorStep, resetMirrorRun, exitMirror, openSourceRecord,
  };
}
