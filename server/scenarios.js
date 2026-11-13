// 시연은 원자료를 공유한다. A만 G-011을 계산 입력에서 제외하며, B/C의 변경은 세션 이력으로 적용한다.
const FOCUS = { A: ['D-001', 'D-002', 'D-003'], B: ['D-034', 'D-041'], C: ['D-034', 'D-041'] };
const TITLES = { A: '팀 전결 정상 흐름 시연', B: '주소 변경으로 승인권한 재검토', C: '증빙 부족·임원 반려와 재상신' };
const EXCLUDED_A = new Set(['D-011', 'D-024', 'D-037']);

export const SCENARIO_IDS = Object.keys(TITLES);
export const titleOf = (id) => TITLES[id] || null;
export const focusOf = (id) => FOCUS[id] || [];
export const evidenceChangeOf = (id) => id === 'B' ? {
  agency_id: 'D-041', field: 'address', new_value: '대전시 중앙로 260', effective_date: '2026-01-01',
  changed_by: '영업지원팀(시연)', reason: '시연용 가정: 금강상사41의 주소가 한라인상사34와 같았다고 가정',
} : null;

export function scenarioSource(id, source) {
  if (!TITLES[id]) throw new Error(`알 수 없는 시나리오: ${id}`);
  if (id !== 'A') return source;
  return {
    ...source,
    agencies: source.agencies.filter((r) => !EXCLUDED_A.has(r.agency_id)),
    rebates: source.rebates.filter((r) => !EXCLUDED_A.has(r.agency_id)),
    deposits: source.deposits.filter((r) => !EXCLUDED_A.has(r.agency_id)),
  };
}
