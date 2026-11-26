<script setup lang="ts">
import { computed } from 'vue';
import { Check, Footprints, RotateCcw, ShieldCheck, X } from 'lucide-vue-next';
import type { Preview } from '../../../shared/types';
import { limbNames } from '../../limbs';
import type { MirrorSessionState } from '../model/mirrorSession';

const props = defineProps<{
  session: MirrorSessionState;
  preview: Preview | null;
  finished: boolean;
}>();
defineEmits<{
  reproduce: [];
  restart: [];
  exit: [];
  openSource: [];
}>();

const expected = computed(() => props.session.plan.steps[props.session.stepIndex] ?? null);
const complete = computed(() => props.finished || props.session.stepIndex >= props.session.plan.steps.length);
const previewMatches = computed(() => {
  if (!expected.value || !props.preview) return false;
  return props.preview.move.limb === expected.value.move.limb
    && props.preview.move.target === expected.value.move.target
    && !props.preview.failure;
});
</script>

<template>
  <section class="console-section mirror-runner" aria-label="镜像方案执行" data-testid="mirror-runner">
    <div class="section-heading">
      <h2><Footprints :size="16" /> 逐步复现预览</h2>
      <span>{{ Math.min(session.stepIndex, session.plan.steps.length) }}/{{ session.plan.steps.length }}</span>
    </div>

    <div class="mirror-progress" aria-hidden="true">
      <i :style="{ width: (Math.min(session.stepIndex, session.plan.steps.length) / session.plan.steps.length * 100) + '%' }" />
    </div>

    <div v-if="complete" class="mirror-complete" role="status">
      <ShieldCheck :size="20" />
      <div>
        <b>镜像墙方案已复现完攀</b>
        <small>总偏差 {{ session.plan.totalDeviation.toFixed(1) }} · 剩余体力 {{ session.plan.energyAfter }}</small>
      </div>
    </div>

    <template v-else-if="expected">
      <dl class="action-data">
        <div>
          <dt>第 {{ expected.index }} 步</dt>
          <dd>{{ limbNames[expected.move.limb] }} → {{ expected.move.target }}</dd>
        </div>
        <div><dt>原点动作</dt><dd>{{ limbNames[expected.sourceMove.limb] }} → {{ expected.sourceMove.target }}</dd></div>
        <div><dt>偏差 / 体力</dt><dd>{{ expected.deviation.toFixed(1) }} / −{{ expected.preview.cost }}</dd></div>
        <div><dt>执行后余体力</dt><dd>{{ expected.energyAfter }}</dd></div>
      </dl>
      <div class="expected-badges">
        <span v-if="expected.backtracked" class="badge fallback">已从最近点退回</span>
        <span v-if="expected.movedContact" class="badge moved">被挪动接触</span>
        <span v-if="previewMatches" class="badge matches"><Check :size="12" /> 与预览一致</span>
      </div>
      <p v-if="session.error" class="action-warning" role="alert" data-testid="mirror-execute-error">{{ session.error }}</p>
      <button class="execute mirror-execute" data-testid="mirror-reproduce" @click="$emit('reproduce')">
        按预览复现第 {{ expected.index }} 步 <Check :size="17" />
      </button>
    </template>

    <div class="runner-actions">
      <button class="secondary-button" @click="$emit('restart')"><RotateCcw :size="15" /> 重新复现</button>
      <button class="secondary-button" @click="$emit('openSource')">查看原记录</button>
      <button class="icon-button" aria-label="退出镜像挑战" title="退出镜像挑战" @click="$emit('exit')"><X :size="16" /></button>
    </div>
  </section>
</template>
