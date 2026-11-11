// A/B 시연 시나리오 가상 데이터. 원자료(src_*)를 대신해 시연 세션의 compute()에만 넘긴다. 판정은 rules.js 그대로.
// 실제 거래처·계좌·G-011 처리 결과가 아니다. B는 G-011과 같은 구조(대표자 동일 + 다른 항목 공유 시 관련자)를 본뜬 별도 가상 그룹이다.
const ag = (id, name, rep, address, account) => ({ agency_id: id, agency_name: name, representative_name: rep, business_reg_no: `999-99-${id.slice(2)}00`, address, bank_account_no: account, rebate_eligible: 'True', registered_date: '2025-01-02' });
const rb = (id, agency, ym, amount, status, approver = 'NONE', paid = 'NONE') => ({ rebate_id: id, agency_id: agency, period_ym: ym, sales_performance_krw: String(amount * 8), rebate_amount_krw: String(amount), approval_status: status, approver, payment_date: paid });
const dp = (id, agency, date, amount, account) => ({ deposit_id: id, agency_id: agency, deposit_date: date, amount_krw: String(amount), bank_account_no: account });

const SCENARIOS = {
  // A: 관련자·정황 없음, 모두 200만 원 이하 → 확인 필요 0건, 팀 승인 → 회계 인계
  A: {
    title: 'A 정상 업무 시연',
    agencies: [
      ag('D-901', '해솔상회(가상)', '서하늘', '시연시 해솔로 1', '시연 901-00-000001'),
      ag('D-902', '라온상사(가상)', '문가온', '시연시 라온길 2', '시연 902-00-000002'),
      ag('D-903', '미리내유통(가상)', '진미리', '시연시 은하로 3', '시연 903-00-000003'),
    ],
    rebates: [
      rb('DA-0001', 'D-901', '2026-05', 900000, '승인', '영업지원팀', '2026-06-04'),
      rb('DA-0002', 'D-902', '2026-05', 700000, '승인', '영업지원팀', '2026-06-04'),
      rb('DA-0003', 'D-903', '2026-05', 1100000, '승인', '영업지원팀', '2026-06-04'),
      rb('DA-0004', 'D-901', '2026-06', 950000, '미지급'),
      rb('DA-0005', 'D-902', '2026-06', 800000, '미지급'),
      rb('DA-0006', 'D-903', '2026-06', 1200000, '미지급'),
    ],
    deposits: [
      dp('DD-0001', 'D-901', '2026-06-03', 7600000, '시연 901-00-000001'),
      dp('DD-0002', 'D-902', '2026-06-05', 6400000, '시연 902-00-000002'),
      dp('DD-0003', 'D-903', '2026-06-07', 9600000, '시연 903-00-000003'),
    ],
  },
  // B: 처음엔 대표자만 같아 관련자 아님(각각 팀 승인). 주소 공유 증빙을 기록하면 G-961로 묶여 임원 승인·과거 불일치가 드러난다.
  B: {
    title: 'B 조건 변경·정보 부족 시연',
    agencies: [
      ag('D-961', '가람상회(가상·G-011 참고)', '한가람', '시연시 중앙로 61', '시연 961-00-000001'),
      ag('D-962', '가람유통(가상·G-011 참고)', '한가람', '시연시 남로 62', '시연 962-00-000002'),
    ],
    rebates: [
      rb('DB-0001', 'D-961', '2026-05', 1300000, '승인', '영업지원팀', '2026-06-04'),
      rb('DB-0002', 'D-962', '2026-05', 1100000, '승인', '영업지원팀', '2026-06-04'),
      rb('DB-0003', 'D-961', '2026-06', 1500000, '미지급'),
      rb('DB-0004', 'D-962', '2026-06', 1200000, '미지급'),
    ],
    deposits: [
      dp('DD-0101', 'D-961', '2026-06-03', 12000000, '시연 961-00-000001'),
      dp('DD-0102', 'D-962', '2026-06-05', 9600000, '시연 962-00-000002'),
    ],
    // 시연 단계에서 기록할 '관련자 증빙 접수'(기존 /api/changes로 저장): D-962 주소를 D-961과 같게
    evidence_change: { agency_id: 'D-962', field: 'address', new_value: '시연시 중앙로 61', effective_date: '2026-05-01', changed_by: '영업지원팀(시연)', reason: '관련자 증빙 접수(모의): D-962 사업장 임대차계약서상 주소가 D-961과 같음' },
  },
};

export const SCENARIO_IDS = Object.keys(SCENARIOS);
export const titleOf = (id) => SCENARIOS[id]?.title || null;
export const evidenceChangeOf = (id) => SCENARIOS[id]?.evidence_change || null;

// loadSource()와 같은 모양. 매번 새 사본을 돌려 호출 측이 바꿔도 상수가 오염되지 않게 한다.
export function scenarioSource(id) {
  const s = SCENARIOS[id];
  if (!s) throw new Error(`알 수 없는 시나리오: ${id}`);
  return structuredClone({ agencies: s.agencies, rebates: s.rebates, deposits: s.deposits, dataset: `demo-${id}`, source_dir: `시연 가상 데이터 ${id}(원자료 아님)`, as_of: '2026-07-01' });
}
