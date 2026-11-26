<script setup lang="ts">
import { computed, ref } from 'vue';
import {
  Ban, Check, Crosshair, Lock, LockOpen, Move, Sparkles, TriangleAlert, Wand2, X,
} from 'lucide-vue-next';
import type { Hold } from '../../../shared/types';
import { grip } from '../../wall';
import { WallBoard } from '../../wall';
import { ClimberPose, limbNames } from '../../limbs';
import { angleDelta, mirrorAngle, MIRROR_WIDTH } from '../lib/mirrorWall';
import type { MirrorPlannerController } from '../model/useMirrorPlanner';

const props = defineProps<{ controller: MirrorPlannerController }>();
const controller = props.controller;
const drawing = ref<{ x0: number; y0: number; x: number; y: number } | null>(null);

const sourceAttempt = computed(() => controller.state.sourceAttempt);
const sourceRoute = computed(() => controller.state.sourceRoute);
const mirrorRoute = computed(() => controller.state.mirrorRoute);
const result = computed(() => controller.state.result);
const plan = computed(() => result.value?.plan ?? null);
const selectedStep = computed(() => controller.state.selectedStep);
const step = computed(() => (plan.value && selectedStep.value >= 0
  ? plan.value.steps[selectedStep.value]
  : null));
const shownContacts = computed(() => step.value?.next ?? plan.value?.start ?? sourceRoute.value?.start ?? null);

const usedSourceIds = computed(() => {
  const ids: string[] = [];
  const add = (id?: string) => {
    if (id && !ids.includes(id)) ids.push(id);
  };
  add(sourceAttempt.value?.moves[0]?.before.lh);
  add(sourceAttempt.value?.moves[0]?.before.rh);
  add(sourceAttempt.value?.moves[0]?.before.lf);
  add(sourceAttempt.value?.moves[0]?.before.rf);
  for (const move of sourceAttempt.value?.moves ?? []) add(move.move.target);
  return ids;
});

function sourceHold(id: string) {
  return sourceRoute.value?.holds.find(hold => hold.id === id);
}

function candidateOptions(sourceId: string): Hold[] {
  const source = sourceHold(sourceId);
  if (!source || !mirrorRoute.value) return [];
  return mirrorRoute.value.holds
    .filter(hold => hold.kind === source.kind)
    .filter(hold => angleDelta(hold.angle, mirrorAngle(source.angle)) <= 45)
    .sort((a, b) => a.id.localeCompare(b.id));
}

function selectValue(sourceId: string) {
  return controller.state.locks[sourceId] ?? plan.value?.map[sourceId] ?? candidateOptions(sourceId)[0]?.id ?? '';
}

function isLocked(sourceId: string) {
  return Object.prototype.hasOwnProperty.call(controller.state.locks, sourceId);
}

function onLockCheckbox(sourceId: string, event: Event) {
  const checked = (event.target as HTMLInputElement).checked;
  controller.setLock(sourceId, selectValue(sourceId), checked);
}

const conflictSources = computed(() => new Set(
  result.value?.conflicts.flatMap(conflict => conflict.sourceIds ?? []) ?? [],
));

const wallStates = computed<Record<string, string>>(() => {
  const states: Record<string, string> = {};
  const route = mirrorRoute.value;
  if (!route) return states;
  for (const hold of route.holds) {
    const classes: string[] = [];
    if (controller.isHoldForbidden(hold)) classes.push('forbidden');
    if (plan.value?.movedContactIds.includes(hold.id)) classes.push('moved-contact');
    if (plan.value && Object.values(plan.value.map).includes(hold.id)) classes.push('mapped');
    if (step.value?.rejectedTargetIds.includes(hold.id)) classes.push('rejected');
    if (shownContacts.value && Object.values(shownContacts.value).includes(hold.id)) classes.push('occupied');
    if (step.value?.move.target === hold.id) classes.push('target');
    if (controller.state.selectedHoldId === hold.id) classes.push('selected-edit');
    states[hold.id] = classes.join(' ');
  }
  return states;
});

const caption = computed(() => {
  if (controller.state.mode === 'forbid') return '禁区模式：点击镜像岩点将其封入/移出禁区';
  if (controller.state.mode === 'move') return '挪点模式：点击一个岩点后使用方向按钮，最多挪动 3 个';
  if (controller.state.mode === 'zone') return '禁区模式：在空白岩壁上拖出矩形禁区';
  if (step.value) {
    return `预览第 ${step.value.index}/${plan.value?.steps.length ?? 0} 步：${limbNames[step.value.move.limb]} → ${step.value.move.target}`;
  }
  return '镜像起攀姿态：左右肢体已交换';
});

function svgPoint(event: PointerEvent) {
  const svg = (event.currentTarget as SVGRectElement).ownerSVGElement;
  if (!svg) return { x: 0, y: 0 };
  const ctm = svg.getScreenCTM();
  if (!ctm) return { x: 0, y: 0 };
  const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(ctm.inverse());
  return { x: point.x, y: point.y };
}

function startZone(event: PointerEvent) {
  if (controller.state.mode !== 'zone') return;
  const point = svgPoint(event);
  drawing.value = { x0: point.x, y0: point.y, x: point.x, y: point.y };
  (event.currentTarget as Element).setPointerCapture?.(event.pointerId);
}

function moveZone(event: PointerEvent) {
  if (!drawing.value) return;
  const point = svgPoint(event);
  drawing.value = { ...drawing.value, x: point.x, y: point.y };
}

function finishZone() {
  if (!drawing.value) return;
  const { x0, y0, x, y } = drawing.value;
  controller.addZone({
    x: Math.min(x0, x),
    y: Math.min(y0, y),
    width: Math.abs(x - x0),
    height: Math.abs(y - y0),
  });
  drawing.value = null;
}

const selectedHold = computed(() => mirrorRoute.value?.holds
  .find(hold => hold.id === controller.state.selectedHoldId) ?? null);
const movedMarkers = computed(() => (plan.value?.movedContactIds ?? [])
  .map((id) => mirrorRoute.value?.holds.find(hold => hold.id === id))
  .filter((hold): hold is Hold => Boolean(hold))
  .map(hold => ({ id: hold.id, x: hold.x + 20, y: hold.y - 24 })));

const draggingHoldId = ref<string | null>(null);

function clientToSvgPoint(clientX: number, clientY: number) {
  const svg = window.document.querySelector<SVGSVGElement>('.mirror-modal svg.wall-graphics');
  const ctm = svg?.getScreenCTM();
  if (!svg || !ctm) return { x: clientX, y: clientY };
  return new DOMPoint(clientX, clientY).matrixTransform(ctm.inverse());
}

function onHoldPointerDown(event: PointerEvent) {
  if (controller.state.mode !== 'move') return;
  const target = event.target as Element | null;
  const holdElement = target?.closest?.('[data-hold]');
  const holdId = holdElement?.getAttribute('data-hold');
  if (!holdId) return;
  controller.chooseHold(holdId);
  draggingHoldId.value = holdId;
  window.addEventListener('pointermove', onHoldPointerMove);
  window.addEventListener('pointerup', onHoldPointerUp, { once: true });
}

function onHoldPointerMove(event: PointerEvent) {
  if (!draggingHoldId.value) return;
  const point = clientToSvgPoint(event.clientX, event.clientY);
  controller.updateHoldPosition(draggingHoldId.value, point);
}

function onHoldPointerUp() {
  draggingHoldId.value = null;
  window.removeEventListener('pointermove', onHoldPointerMove);
}
</script>

<template>
  <Teleport to="body">
    <div v-if="controller.state.isOpen && sourceRoute && mirrorRoute && sourceAttempt"
      class="mirror-overlay" data-testid="mirror-planner-overlay" @click.self="controller.close()">
      <section class="mirror-modal" role="dialog" aria-modal="true" aria-labelledby="mirror-title"
        data-testid="mirror-planner">
        <header class="mirror-header">
          <div>
            <h2 id="mirror-title"><Wand2 :size="20" /> 镜像墙预览 · 另一侧训练</h2>
            <p>
              蓝本：{{ sourceRoute.name }} · 成功记录 {{ sourceAttempt.moves.length }} 步 ·
              原体力 {{ sourceAttempt.moves[0]?.energyBefore }}→{{ sourceAttempt.moves.at(-1)?.energyAfter }}；
              接受前不会改动原记录。
            </p>
          </div>
          <button class="icon-button" aria-label="关闭镜像规划" @click="controller.close()"><X :size="18" /></button>
        </header>

        <div class="mirror-layout">
          <div class="mirror-wall-column">
            <div class="mirror-tools" role="toolbar" aria-label="镜像墙编辑">
              <button :class="{ active: controller.state.mode === 'inspect' }"
                data-testid="mirror-inspect-mode" @click="controller.setMode('inspect')">
                <Crosshair :size="15" /> 预览
              </button>
              <button :class="{ active: controller.state.mode === 'forbid' }"
                data-testid="mirror-forbid-mode" @click="controller.setMode('forbid')">
                <Ban :size="15" /> 禁用岩点
              </button>
              <button :class="{ active: controller.state.mode === 'zone' }"
                data-testid="mirror-zone-mode" @click="controller.setMode('zone')">
                <Ban :size="15" /> 框出禁区
              </button>
              <button :class="{ active: controller.state.mode === 'move' }"
                data-testid="mirror-move-mode" @click="controller.setMode('move')">
                <Move :size="15" /> 挪动岩点
              </button>
              <button class="resolve-button" data-testid="mirror-resolve" @click="controller.solve()">
                <Sparkles :size="15" /> 重新求解
              </button>
            </div>

            <WallBoard :route="mirrorRoute" :states="wallStates" :locked="false" :caption="caption"
              reset-label="重置镜像配置"
              @choose="controller.chooseHold" @reset="controller.openFor(sourceAttempt, sourceRoute)"
              @pointerdown="onHoldPointerDown">
              <template #default>
                <g class="mirror-zones">
                  <rect v-for="(zone, index) in controller.state.zones" :key="zone.id"
                    :x="zone.x" :y="zone.y" :width="zone.width" :height="zone.height" rx="8"
                    class="forbidden-zone" @click.stop="controller.removeZone(index)">
                    <title>点击移除禁区</title>
                  </rect>
                  <text v-for="zone in controller.state.zones" :key="zone.id + '-label'"
                    :x="zone.x + 8" :y="zone.y + 20" class="zone-label">禁区</text>
                  <rect class="zone-draw-surface" x="0" y="0" :width="MIRROR_WIDTH" height="555"
                    :style="{ pointerEvents: controller.state.mode === 'zone' ? 'all' : 'none', cursor: controller.state.mode === 'zone' ? 'crosshair' : 'default' }"
                    @pointerdown="startZone" @pointermove="moveZone" @pointerup="finishZone"
                    @pointercancel="drawing = null" />
                  <rect v-if="drawing" class="forbidden-zone drawing"
                    :x="Math.min(drawing.x0, drawing.x)" :y="Math.min(drawing.y0, drawing.y)"
                    :width="Math.abs(drawing.x - drawing.x0)" :height="Math.abs(drawing.y - drawing.y0)" />
                </g>
              </template>
              <template #climber>
                <g class="moved-markers" aria-hidden="true">
                  <g v-for="marker in movedMarkers" :key="'moved-' + marker.id"
                    :transform="'translate(' + marker.x + ' ' + marker.y + ')'">
                    <circle r="10" class="moved-marker-bg" />
                    <text y="4" class="moved-marker-text">挪</text>
                  </g>
                </g>
                <ClimberPose v-if="shownContacts" :route="mirrorRoute" :contacts="shownContacts"
                  :selected="step?.move.limb ?? 'lh'" />
              </template>
            </WallBoard>

            <div v-if="controller.state.notice" class="mirror-notice" role="status">{{ controller.state.notice }}</div>

            <div v-if="controller.state.mode === 'move' && selectedHold" class="nudge-pad" data-testid="mirror-nudge-pad">
              <b>挪动 {{ selectedHold.id }}</b>
              <button aria-label="向上挪动" @click="controller.nudgeSelected(0, -1)">↑</button>
              <button aria-label="向左挪动" @click="controller.nudgeSelected(-1, 0)">←</button>
              <button aria-label="向下挪动" @click="controller.nudgeSelected(0, 1)">↓</button>
              <button aria-label="向右挪动" @click="controller.nudgeSelected(1, 0)">→</button>
              <button class="reset-hold" @click="controller.resetSelectedPosition()">归位</button>
            </div>

            <div v-if="controller.state.zones.length" class="zone-list">
              <span v-for="(zone, index) in controller.state.zones" :key="zone.id">
                禁区 {{ index + 1 }}
                <button :aria-label="'移除禁区 ' + (index + 1)" @click="controller.removeZone(index)"><X :size="12" /></button>
              </span>
            </div>
          </div>

          <aside class="mirror-plan-column" aria-label="镜像求解结果">
            <div v-if="plan" class="mirror-stats">
              <div><span>总位置偏差</span><b data-testid="mirror-total-deviation">{{ plan.totalDeviation.toFixed(1) }}</b></div>
              <div><span>剩余体力</span><b data-testid="mirror-energy-after">{{ plan.energyAfter }}</b></div>
              <div><span>退回选点</span><b>{{ plan.backtracks.length }}</b></div>
              <div><span>挪动接触</span><b>{{ plan.movedContactIds.length }}</b></div>
            </div>

            <div v-for="(conflict, index) in result?.conflicts ?? []" :key="conflict.code + index"
              class="mirror-conflict" role="alert" data-testid="mirror-conflict">
              <TriangleAlert :size="17" />
              <div>
                <p>{{ conflict.message }}</p>
                <button v-if="conflict.deadEndStep" class="text-button"
                  @click="controller.selectStep(conflict.deadEndStep - 1)">定位第 {{ conflict.deadEndStep }} 步</button>
              </div>
            </div>

            <div v-for="(trace, index) in plan?.backtracks ?? []" :key="'trace-' + index"
              class="mirror-backtrack" data-testid="mirror-backtrack">
              <Wand2 :size="15" />
              <p>{{ trace.message }}</p>
            </div>

            <section class="mapping-section">
              <h3><Lock :size="15" /> 锁定岩点对应</h3>
              <div class="mapping-list">
                <div v-for="sourceId in usedSourceIds" :key="sourceId" class="mapping-row"
                  :class="{ conflict: conflictSources.has(sourceId), locked: isLocked(sourceId) }">
                  <div class="mapping-source">
                    <b>{{ sourceId }}</b>
                    <small>{{ sourceHold(sourceId) ? grip[sourceHold(sourceId)!.kind].name : '未知' }}</small>
                  </div>
                  <span class="mapping-arrow">→</span>
                  <select :aria-label="'原点 ' + sourceId + ' 的镜像对应'" :value="selectValue(sourceId)"
                    :data-testid="'mirror-lock-select-' + sourceId"
                    @change="controller.lockTarget(sourceId, ($event.target as HTMLSelectElement).value)">
                    <option v-for="candidate in candidateOptions(sourceId)" :key="candidate.id" :value="candidate.id">
                      {{ candidate.id }} · {{ grip[candidate.kind].name }}<template v-if="controller.isHoldForbidden(candidate)"> · 禁区</template><template v-if="candidate.moved"> · 已挪动</template>
                    </option>
                  </select>
                  <label class="lock-check" :title="isLocked(sourceId) ? '解除锁定' : '锁定此对应'">
                    <input type="checkbox" :checked="isLocked(sourceId)"
                      :aria-label="'锁定原点 ' + sourceId + ' 的对应'"
                      @change="onLockCheckbox(sourceId, $event)" />
                    <Lock v-if="isLocked(sourceId)" :size="14" />
                    <LockOpen v-else :size="14" />
                  </label>
                </div>
              </div>
              <p class="mapping-hint">勾选锁定后点击“重新求解”；重复使用的原点始终使用同一镜像点。</p>
            </section>

            <section v-if="plan" class="plan-steps-section">
              <h3><Check :size="15" /> 可完成动作预览</h3>
              <div class="step-switch">
                <button :class="{ active: selectedStep === -1 }" @click="controller.selectStep(-1)">起攀</button>
                <button :disabled="selectedStep <= 0" @click="controller.selectStep(selectedStep - 1)">上一步</button>
                <span>{{ selectedStep < 0 ? '起点' : selectedStep + 1 + ' / ' + plan.steps.length }}</span>
                <button :disabled="selectedStep >= plan.steps.length - 1" @click="controller.selectStep(selectedStep + 1)">下一步</button>
              </div>
              <ol class="plan-step-list">
                <li v-for="item in plan.steps" :key="item.index">
                  <button :class="{ active: selectedStep === item.index - 1, backtracked: item.backtracked }"
                    :data-testid="'mirror-step-' + item.index"
                    @click="controller.selectStep(item.index - 1)">
                    <span class="step-no">{{ item.index }}</span>
                    <span class="step-copy">
                      <b>{{ limbNames[item.move.limb] }} {{ item.sourceMove.target }}→{{ item.move.target }}</b>
                      <small>偏差 {{ item.deviation.toFixed(1) }} · 余体力 {{ item.energyAfter }}</small>
                    </span>
                    <span v-if="item.backtracked" class="badge fallback">已退回</span>
                    <span v-if="item.movedContact" class="badge moved" data-testid="mirror-moved-badge">被挪动</span>
                  </button>
                </li>
              </ol>
            </section>

            <div class="mirror-actions">
              <button class="cancel-button" @click="controller.close()">暂不开始</button>
              <button class="accept-button" :disabled="!plan" data-testid="mirror-accept"
                @click="controller.accept()">
                <Check :size="17" /> 接受方案，开始镜墙挑战
              </button>
            </div>
          </aside>
        </div>
      </section>
    </div>
  </Teleport>
</template>
