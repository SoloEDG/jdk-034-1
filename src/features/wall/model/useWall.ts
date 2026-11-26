import { computed, ref } from 'vue';
import type { Route } from '../../../shared/types';
import { routes } from '../lib/routes';

export function useWall() {
  const routeId = ref(routes[0].id);
  const customRoute = ref<Route | null>(null);
  const route = computed(() => customRoute.value
    ?? routes.find(item => item.id === routeId.value)
    ?? routes[0]);

  function choose(id: string) {
    if (routes.some(item => item.id === id)) {
      routeId.value = id;
      customRoute.value = null;
    }
  }

  function chooseCustom(next: Route) {
    customRoute.value = next;
    routeId.value = next.id;
  }

  function clearCustom() {
    customRoute.value = null;
  }

  return { routeId, route, customRoute, choose, chooseCustom, clearCustom };
}
