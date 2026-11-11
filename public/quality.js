// 원자료 품질 점검(규칙 밖). rules.js의 판정은 바꾸지 않고, 그 판정을 그대로 믿기 어려운 입력을 찾아 표시·보류한다.
// level 'block': 해당 대상의 합계·판정을 보류(화면·코파일럿에서 정상 판정처럼 보이지 않게). 'warn': 표기 확인 필요.
import { relatedGroups } from './rules.js';

const EMPTY = (v) => v == null || String(v).trim() === '' || String(v).trim().toUpperCase() === 'NONE';
const norm = (v) => String(v ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
const digits = (v) => String(v ?? '').replace(/\D/g, '');
const FIELD = { 대표자: 'representative_name', 주소: 'address', 정산계좌: 'bank_account_no' };
const APPROVERS = new Set(['영업지원팀', '영업임원']);
// 장려금 금액 해석(모든 계산이 같은 기준): 앞뒤 공백 허용, 정수 숫자만, 안전한 정수 범위만. 아니면 null(판정 보류 대상)
export const amountOf = (v) => { const t = String(v ?? '').trim(); return /^\d+$/.test(t) && Number.isSafeInteger(Number(t)) ? Number(t) : null; };

export function dataQuality(agencies, rebates, deposits = []) {
  const out = [];
  const { groups, groupOf } = relatedGroups(agencies);
  const byAg = new Map(agencies.map((a) => [a.agency_id, a]));
  const unitOf = (id) => { const g = groupOf.get(id); return g ? [g.group_id, ...g.members] : [id]; };
  // 1) 그룹 번호 충돌: 번호를 '가장 작은 거래처 번호의 숫자'로 만들어 D-011·T-011처럼 다른 그룹이 같은 번호가 되면 월 합계가 섞인다
  const byId = new Map();
  for (const g of groups) byId.set(g.group_id, [...(byId.get(g.group_id) || []), g]);
  for (const [id, gs] of byId) if (gs.length > 1) out.push({ kind: '그룹 번호 충돌', level: 'block', subject: [id, ...gs.flatMap((g) => g.members)], text: `관련자 그룹 번호 ${id}가 서로 다른 그룹(${gs.map((g) => g.members.join('·')).join(' / ')})에 함께 붙어 월 합계가 섞입니다. 이 번호의 합계·판정을 보류합니다.` });
  // 2) 빈 값이 같아서 묶임: 대표자·주소·계좌가 비었거나 NONE인 것끼리 '일치'로 세면 실제 일치 항목이 2개 미만일 수 있다
  for (const g of groups) for (const l of g.links) {
    const empty = l.matched.filter((f) => EMPTY(byAg.get(l.a)?.[FIELD[f]]));
    if (l.matched.length - empty.length < 2) out.push({ kind: '빈 값 일치로 묶임', level: 'block', subject: [g.group_id, ...g.members], text: `${l.a}–${l.b}는 빈 값(${empty.join('·')})이 같아 묶였습니다. 실제로 같은 항목이 2개 미만이므로 ${g.group_id} 그룹의 합계·판정을 보류합니다.` });
  }
  // 3) 장려금 금액 누락·숫자 아님(반려 제외): 합계가 적게 잡혀 판정이 바뀔 수 있다
  for (const r of rebates) if (amountOf(r.rebate_amount_krw) === null)
    out.push({ kind: '금액 누락', level: 'block', subject: unitOf(r.agency_id), period: r.period_ym, text: `${r.rebate_id}(${r.agency_id}, ${r.period_ym}${r.approval_status === '반려' ? ', 반려' : ''}) 장려금 금액이 비었거나 숫자가 아니거나 너무 큽니다(${String(r.rebate_amount_krw)}). 이 달 합계·판정을 보류합니다.` });
  // 4) 표기 차이로 관련자 판정이 빠졌을 수 있음: 공백·대소문자·계좌 구분자만 다른 값을 같게 보면 2개 이상 일치
  for (let i = 0; i < agencies.length; i++) for (let j = i + 1; j < agencies.length; j++) {
    const a = agencies[i], b = agencies[j];
    const raw = Object.values(FIELD).filter((k) => !EMPTY(a[k]) && a[k] === b[k]).length;
    const loose = ['representative_name', 'address'].filter((k) => !EMPTY(a[k]) && norm(a[k]) === norm(b[k])).length + (!EMPTY(a.bank_account_no) && digits(a.bank_account_no) && digits(a.bank_account_no) === digits(b.bank_account_no) ? 1 : 0);
    if (raw < 2 && loose >= 2) out.push({ kind: '표기 차이', level: 'warn', subject: [a.agency_id, b.agency_id], text: `${a.agency_id}·${b.agency_id}는 공백·대소문자·계좌 구분자만 다르면 같은 항목이 ${loose}개입니다. 표기가 정리되면 관련자로 묶일 수 있어 원본 확인이 필요합니다.` });
  }
  // 5) 승인자 표기가 규정 명칭과 다름(예: '영업 임원'): 불일치로 표시될 수 있다
  for (const r of rebates) if (r.approval_status === '승인' && !APPROVERS.has(r.approver))
    out.push({ kind: '승인자 표기', level: 'warn', subject: unitOf(r.agency_id), period: r.period_ym, text: `${r.rebate_id}의 승인자 표기 '${r.approver}'가 규정 명칭(영업지원팀·영업임원)과 달라 승인권한 불일치로 표시될 수 있습니다.` });
  // 6) 입금 계좌 표기만 다름: 입금 계좌 정황이 표기 차이 때문일 수 있다
  for (const d of deposits) {
    const own = byAg.get(d.agency_id)?.bank_account_no;
    if (own && digits(own) && d.bank_account_no !== own && digits(d.bank_account_no) === digits(own)) out.push({ kind: '계좌 표기 차이', level: 'warn', subject: [d.agency_id], text: `${d.deposit_id}의 입금 계좌(${d.bank_account_no})는 등록계좌(${own})와 숫자가 같고 표기만 다릅니다. 입금 계좌 정황이 표기 차이 때문일 수 있습니다.` });
  }
  return out;
}

// 이 대상(거래처·그룹 ID 목록)에 판정을 보류할 품질 문제가 있는가
// months를 주면 그 귀속월의 문제만(다른 달 금액 누락으로 정상 달까지 보류하지 않음)
const inScope = (x, ids, months) => (!ids?.length || x.subject.some((s) => ids.includes(s))) && (!x.period || !months?.length || months.includes(x.period));
export const blockingFor = (issues, ids, months) => issues.filter((x) => x.level === 'block' && inScope(x, ids, months));
export const warningsFor = (issues, ids, months) => issues.filter((x) => x.level === 'warn' && ids?.length && inScope(x, ids, months));
