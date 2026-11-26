<script setup lang="ts">
import { ChevronRight, CopyPlus, History } from 'lucide-vue-next';
import type { Attempt } from '../../../shared/types';
import { routes } from '../../wall';

defineProps<{ attempts: Attempt[]; stored: boolean }>();
defineEmits<{ open: [item: Attempt]; mirror: [item: Attempt]; loadSample: [] }>();

function routeName(item: Attempt) {
  return item.route?.name ?? routes.find(route => route.id === item.routeId)?.name ?? item.routeId;
}
</script>

<template>
  <section class="attempts" aria-label="挑战记录">
    <div class="section-heading"><h2><History :size="17" /> 挑战记录</h2><span>{{ attempts.length }} 次尝试</span></div>
    <p v-if="!stored" role="status" class="action-warning">浏览器未能保存此次记录</p>
    <div v-if="!attempts.length" class="empty-state">
      <p class="empty">还没有完成的尝试</p>
      <button class="sample-button" type="button" data-testid="load-sample-attempt" @click="$emit('loadSample')">
        载入示例完攀记录，体验镜像练另一侧
      </button>
    </div>
    <div v-else class="attempt-list">
      <div v-for="item in attempts" :key="item.id" class="attempt-row">
        <button class="attempt-open" @click="$emit('open', item)">
          <span class="outcome" :class="item.result">{{ item.result === 'success' ? '完攀' : '坠落' }}</span>
          <b>{{ routeName(item) }}</b>
          <span>{{ item.moves.length }} 步</span>
          <span v-if="item.mirror" class="mirror-record-tag">镜像</span>
          <ChevronRight :size="15" />
        </button>
        <button class="mirror-entry" type="button" data-testid="open-mirror-planner"
          :disabled="item.result !== 'success'" :title="item.result === 'success' ? '拿到左右镜像墙练另一侧' : '只有完攀记录可以规划镜像'"
          :aria-label="'将 ' + routeName(item) + ' 的完攀记录用于镜像训练'"
          @click="$emit('mirror', item)">
          <CopyPlus :size="16" />
          <span>镜像练另一侧</span>
        </button>
      </div>
    </div>
  </section>
</template>
