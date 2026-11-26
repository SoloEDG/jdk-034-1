import type { Contacts, Hold, Limb, Point, Route } from '../../../shared/types';

/** SVG  viewBox 宽为 720，左右镜像轴为 x=360。 */
export const MIRROR_WIDTH = 720;
export const MIRROR_AXIS_X = MIRROR_WIDTH / 2;
export const MAX_MOVED_HOLDS = 3;

export function mirrorX(x: number, width = MIRROR_WIDTH) {
  return width - x;
}

export function mirrorPoint(point: Point, width = MIRROR_WIDTH): Point {
  return { x: mirrorX(point.x, width), y: point.y };
}

/** 屏幕坐标系中左右翻转会把握持倾角取反。 */
export function mirrorAngle(angle: number) {
  return -angle;
}

export function mirrorLimb(limb: Limb): Limb {
  const swapped = { lh: 'rh', rh: 'lh', lf: 'rf', rf: 'lf' } as const;
  return swapped[limb];
}

/**
 * 原记录的左手在镜像墙上由右手完成，因此构造初始触点时交换 key，
 * 但保留“原点 -> 镜像点”的映射函数。
 */
export function mirrorContacts(contacts: Contacts, mapId: (sourceId: string) => string): Contacts {
  return {
    lh: mapId(contacts.rh),
    rh: mapId(contacts.lh),
    lf: mapId(contacts.rf),
    rf: mapId(contacts.lf),
  };
}

export function canonicalMirrorHolds(source: Route): Hold[] {
  return source.holds.map(hold => ({
    ...hold,
    x: mirrorX(hold.x),
    angle: mirrorAngle(hold.angle),
    moved: false,
    forbidden: false,
  }));
}

export interface MirrorRouteOptions {
  id?: string;
  name?: string;
  color?: string;
  /** 已被玩家挪动的镜像岩点坐标；未提供时使用标准左右镜像坐标。 */
  positions?: Record<string, Point>;
}

export function createMirrorRoute(source: Route, options: MirrorRouteOptions = {}): Route {
  const canonical = canonicalMirrorHolds(source);
  const positions = options.positions ?? {};
  const holds = canonical.map(hold => {
    const position = positions[hold.id];
    if (!position) return hold;
    const moved = Math.hypot(position.x - hold.x, position.y - hold.y) > 0.5;
    return { ...hold, x: position.x, y: position.y, moved };
  });

  return {
    ...source,
    id: options.id ?? `mirror-${source.id}`,
    name: options.name ?? `镜像 · ${source.name}`,
    color: options.color ?? '#82d8ff',
    start: mirrorContacts(source.start, id => id),
    finish: source.finish,
    holds,
  };
}

export function angleDelta(a: number, b: number) {
  const full = 360;
  const delta = Math.abs(a - b) % full;
  return delta > 180 ? full - delta : delta;
}

export interface RectZone extends Point {
  width: number;
  height: number;
}

export function pointInZone(point: Point, zone: RectZone) {
  return point.x >= zone.x && point.x <= zone.x + zone.width
    && point.y >= zone.y && point.y <= zone.y + zone.height;
}

export function holdBlockedByZones(hold: Point, zones: readonly RectZone[] = []) {
  return zones.some(zone => pointInZone(hold, zone));
}
