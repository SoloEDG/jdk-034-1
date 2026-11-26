import type { Attempt, Move, MoveRecord } from '../../../shared/types';
import { routes } from '../../wall';
import { evaluate } from '../../actions/lib/evaluate';
import { settle } from '../../actions/lib/settle';

/** 一条已验证可完攀的雪松脊线动作，用于在空记录环境中体验镜像规划。 */
const sampleMoves: Move[] = [
  { limb: 'lh', target: '10' },
  { limb: 'lh', target: '12' },
  { limb: 'rh', target: '09' },
  { limb: 'lh', target: '10' },
  { limb: 'lh', target: '03' },
  { limb: 'rf', target: '06' },
  { limb: 'lh', target: '10' },
  { limb: 'lh', target: '12' },
  { limb: 'rf', target: '17' },
  { limb: 'lh', target: '10' },
  { limb: 'lh', target: '03' },
  { limb: 'rf', target: '18' },
  { limb: 'lh', target: '10' },
  { limb: 'rf', target: '07' },
  { limb: 'lh', target: '12' },
  { limb: 'rf', target: '18' },
  { limb: 'lf', target: '06' },
  { limb: 'lh', target: '10' },
  { limb: 'lf', target: '17' },
  { limb: 'lh', target: '12' },
  { limb: 'rh', target: '14' },
  { limb: 'rh', target: '16' },
];

export function buildSampleSuccess(): Omit<Attempt, 'id' | 'at'> {
  const route = routes[0];
  let contacts = { ...route.start };
  let energy = route.energy;
  const records: MoveRecord[] = [];

  for (const move of sampleMoves) {
    const preview = evaluate(route, contacts, move, energy);
    if (!preview || preview.failure) {
      throw new Error('示例完攀动作在 ' + move.limb + '→' + move.target + ' 不可执行');
    }
    const settled = settle(route, contacts, energy, preview);
    records.push(settled.record);
    energy = settled.record.energyAfter;
    contacts = preview.next;
  }

  return { routeId: route.id, result: 'success', moves: records };
}
