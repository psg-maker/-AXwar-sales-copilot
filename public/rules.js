// W07 규칙 계산. 관련자 판정·합산·승인권한은 여기서만 한다(AI가 결정하지 않음). 금액은 정수 원.
// 근거: 00_common/approval_authority_policy.md, data_dictionary.md §4

export const LIMIT_KRW = 2_000_000; // 이하 영업지원팀 전결, 초과 영업임원
export const TEAM = '영업지원팀';
export const EXEC = '영업임원';

export const won = (s) => (s === 'NONE' ? null : parseInt(s, 10));
export const requiredApprover = (totalKrw) => (totalKrw > LIMIT_KRW ? EXEC : TEAM);

// 대표자·주소·정산계좌 중 2개 이상 일치 → 연결, 연결은 전이적으로 묶는다(union-find).
export function relatedGroups(agencies) {
  const parent = new Map(agencies.map((a) => [a.agency_id, a.agency_id]));
  const find = (x) => (parent.get(x) === x ? x : (parent.set(x, find(parent.get(x))), parent.get(x)));
  const links = [];
  for (let i = 0; i < agencies.length; i++) {
    for (let j = i + 1; j < agencies.length; j++) {
      const a = agencies[i], b = agencies[j];
      const matched = [
        a.representative_name === b.representative_name && '대표자',
        a.address === b.address && '주소',
        a.bank_account_no === b.bank_account_no && '정산계좌',
      ].filter(Boolean);
      if (matched.length >= 2) {
        links.push({ a: a.agency_id, b: b.agency_id, matched });
        parent.set(find(a.agency_id), find(b.agency_id));
      }
    }
  }
  const byRoot = new Map();
  for (const a of agencies) {
    const r = find(a.agency_id);
    byRoot.set(r, [...(byRoot.get(r) || []), a.agency_id]);
  }
  const groups = [...byRoot.values()]
    .filter((ids) => ids.length > 1)
    .map((ids) => ids.sort())
    // 그룹 번호 = 가장 작은 거래처 번호(G-011). 다른 그룹이 생겨도 번호가 바뀌지 않게 한다.
    .map((ids) => ({ group_id: `G-${ids[0].slice(2)}`, members: ids, links: links.filter((l) => ids.includes(l.a)) }));
  const groupOf = new Map();
  for (const g of groups) for (const id of g.members) groupOf.set(id, g);
  return { groups, groupOf };
}

// 판정 단위: 관련자 그룹(없으면 단독 거래처) × 정산 귀속월(period_ym).
// 가정: '월 지급액'의 월은 period_ym으로 본다(원본에 지급월 기준 명시 없음). 반려 건은 합산에서 뺀다.
export function monthlyChecks(agencies, rebates) {
  const { groupOf } = relatedGroups(agencies);
  const units = new Map();
  for (const r of rebates) {
    if (r.approval_status === '반려') continue;
    const g = groupOf.get(r.agency_id);
    const unitId = g ? g.group_id : r.agency_id;
    const key = `${unitId}|${r.period_ym}`;
    if (!units.has(key)) units.set(key, { unit_id: unitId, members: g ? g.members : [r.agency_id], period_ym: r.period_ym, total_krw: 0, rows: [] });
    const u = units.get(key);
    u.total_krw += won(r.rebate_amount_krw);
    u.rows.push(r);
  }
  return [...units.values()].map((u) => {
    const required = requiredApprover(u.total_krw);
    const approvers = [...new Set(u.rows.filter((r) => r.approval_status === '승인').map((r) => r.approver))];
    const pending = u.rows.filter((r) => r.approval_status === '미지급');
    return {
      ...u,
      required,
      approvers,
      pending_count: pending.length,
      // 승인 기록이 필요 권한과 다르면 불일치 의심(부정 확정 아님)
      mismatch: approvers.some((a) => a !== required),
    };
  });
}

// 회수(입금) 계좌가 자기 등록계좌와 다르면 정황으로 표시. 지급 수취계좌로 단정하지 않는다.
export function depositFlags(agencies, deposits) {
  const byAccount = new Map();
  for (const a of agencies) byAccount.set(a.bank_account_no, [...(byAccount.get(a.bank_account_no) || []), a.agency_id]);
  const own = new Map(agencies.map((a) => [a.agency_id, a.bank_account_no]));
  return deposits
    .filter((d) => d.bank_account_no !== own.get(d.agency_id))
    .map((d) => ({ ...d, registered_account: own.get(d.agency_id), account_owners: byAccount.get(d.bank_account_no) || [] }));
}

// ---------- 지급 요청(상신) 상태 전이 ----------
// 원본 규칙: 필요 승인자는 그룹 합산액으로 정해지고, 사람이 승인해야 회계로 넘어간다.
// 가정(교육용, 사용자 결정 2026-11-09): 정황(과거 승인 불일치·입금 계좌 정황)이 있으면 소명 회신 전 상신·승인 금지,
// 회신 후 영업지원팀 내부 검토를 권장(생략하면 이력에 남김). 승인·회신 세부 절차는 모의로 처리한다.
const AFTER_REPLY = ['회신 확인', '내부 검토 완료'];
export const TRANSITIONS = {
  receive_reply: { from: ['소명 대기'], to: '회신 확인', noteRequired: '회신 내용 요약' }, // 필수 증빙이 모두 '받음'이어야 함(Q2)
  internal_review: { from: ['회신 확인'], to: '내부 검토 완료', noteRequired: '내부 검토 의견' },
  team_approve: { from: ['작성됨', '반려', ...AFTER_REPLY], to: '승인', needs: TEAM },
  team_reject: { from: ['작성됨', ...AFTER_REPLY], to: '반려', needs: TEAM, noteRequired: '반려 사유' },
  submit_exec: { from: ['작성됨', '반려', ...AFTER_REPLY], to: '임원 승인 대기', needs: EXEC },
  exec_approve: { from: ['임원 승인 대기'], to: '승인', needs: EXEC },
  exec_reject: { from: ['임원 승인 대기'], to: '반려', needs: EXEC, noteRequired: '반려 사유' },
  request_more: { from: ['반려'], to: '소명 대기', noteRequired: '보완 요청 내용' },
  handoff: { from: ['승인'], to: '회계 인계' },
  // 회계팀 모의 회신(Q4). 실제 은행 확인이 아니다. 처리 기록은 요청당 한 번(이후 전이 없음).
  mock_paid: { from: ['회계 인계'], to: '지급 처리 기록(모의)' },
  mock_failed: { from: ['회계 인계'], to: '지급 실패(모의)', noteRequired: '실패 사유' },
  acct_reject: { from: ['회계 인계'], to: '반려', noteRequired: '회계 반려 사유' },
  reprocess: { from: ['지급 실패(모의)'], to: '승인', noteRequired: '재처리 내용' },
  // 거래처 정보가 바뀌어 요청 당시 근거와 현재 판정이 달라지면 재검토로 돌린다.
  flag_recheck: { from: ['소명 대기', ...AFTER_REPLY, '작성됨', '임원 승인 대기', '반려', '승인'], to: '재검토 필요', noteRequired: '재검토 사유' },
  withdraw: { from: ['재검토 필요'], to: '취소', noteRequired: '취소 사유' },
};

// 정황이 있으면 요청을 소명 대기로 시작한다.
export const hasConcern = (snapshot) => snapshot.past_mismatch.length > 0 || snapshot.deposit_flags.length > 0;
export const initialStatus = (snapshot) => (hasConcern(snapshot) ? '소명 대기' : '작성됨');

// 허용되지 않은 전이는 예외를 던진다(화면 버튼과 무관하게 여기서 막는다).
export function transition(req, action, { at, note = '' } = {}) {
  const t = TRANSITIONS[action];
  if (!t) throw new Error(`알 수 없는 처리: ${action}`);
  if (!t.from.includes(req.status)) throw new Error(`${req.status} 상태에서는 '${action}' 처리를 할 수 없습니다.`);
  if (t.needs && t.needs !== req.required) throw new Error(`이 요청은 ${req.required} 승인 대상이라 '${action}' 처리를 할 수 없습니다.`);
  if (t.noteRequired && !note.trim()) throw new Error(`${t.noteRequired}을(를) 입력해야 합니다.`);
  if (action === 'receive_reply') {
    const missing = (req.evidence || []).filter((e) => e.status !== '받음');
    if (missing.length) throw new Error(`필수 증빙 ${missing.length}건이 아직 접수되지 않았습니다: ${missing.map((e) => e.label).join(', ')}`);
  }
  const skipped = req.status === '회신 확인' && ['submit_exec', 'team_approve'].includes(action);
  const fullNote = [note, skipped && '내부 검토 생략'].filter(Boolean).join(' / ');
  return { ...req, status: t.to, history: [...req.history, { at, from: req.status, to: t.to, action, note: fullNote }] };
}

// 같은 장려금 건은 요청 하나에만 담는다. 반려 건은 같은 요청을 다시 올린다(중복 지급 방지). 취소된 요청만 풀어 준다.
export function blockedRebateIds(requests) {
  return new Set(requests.filter((r) => r.status !== '취소').flatMap((r) => r.rebate_ids));
}

// ---------- 거래처 정보 변경 이력(추가 자료, 원본은 그대로) ----------
export const CHANGE_FIELDS = { representative_name: '대표자', address: '주소', bank_account_no: '정산계좌' };

// 적용일이 기준일 이하인 변경만 적용 순서(적용일 → 기록 시점)대로 덮어쓴 '현재 거래처 정보'를 만든다.
export function applyChanges(agencies, changes, asOf) {
  const cur = new Map(agencies.map((a) => [a.agency_id, { ...a }]));
  [...changes]
    .filter((c) => c.effective_date <= asOf)
    .sort((x, y) => x.effective_date.localeCompare(y.effective_date) || x.recorded_at.localeCompare(y.recorded_at))
    .forEach((c) => {
      if (!(c.field in CHANGE_FIELDS)) throw new Error(`변경할 수 없는 항목: ${c.field}`);
      cur.get(c.agency_id)[c.field] = c.new_value;
    });
  return [...cur.values()];
}

// 요청 당시 판정(구성원·합계·필요 승인자)이 현재 판정과 다르면 이유를 돌려준다. 같으면 ''.
export function staleReason(req, checks) {
  const now = checks.filter((c) => c.rows.some((r) => req.rebate_ids.includes(r.rebate_id)));
  if (now.length !== 1) return `요청에 담긴 건이 현재 ${now.length}개 단위로 나뉨`;
  const c = now[0];
  const reasons = [];
  if (c.members.join() !== req.members.join()) reasons.push(`구성 ${req.members.join('·')} → ${c.members.join('·')}`);
  if (c.total_krw !== req.total_krw) reasons.push(`합계 ${req.total_krw} → ${c.total_krw}`);
  if (c.required !== req.required) reasons.push(`필요 승인 ${req.required} → ${c.required}`);
  return reasons.join(', ');
}

// 회계 인계 이후 상태(정정 시 상태는 바꾸지 않고 회계팀 확인 대상으로만 표시)
export const POST_HANDOFF = ['회계 인계', '지급 처리 기록(모의)', '지급 실패(모의)'];

// ---------- Q2 정황별 필수 증빙(가정) ----------
export const EVIDENCE = {
  address: ['사업장 임대차계약서(주소 공유 사유)', '사업자등록증(사업장 주소 확인)'],
  account: ['예금주가 보이는 통장 사본', '계좌 사용 동의서·위임장(계좌 공유 사유)'],
  rep: ['각 사업자의 등기·사업자등록 자료', '독립 운영 증빙(직원·매입·매출 분리)'],
  deposit: ['대금 입금 주체 확인 자료(송금 확인서 등)'],
  past: ['승인 당시 근거 자료와 그룹 합산 확인 여부(영업지원팀 내부 소명)'],
};
export const EVIDENCE_STATUS = ['미제출', '받음', '불충분'];
export function requiredEvidence(snapshot) {
  const matched = new Set(snapshot.group_links.flatMap((l) => l.matched));
  const kinds = [
    matched.has('주소') && 'address',
    matched.has('정산계좌') && 'account',
    matched.has('대표자') && 'rep',
    snapshot.deposit_flags.length && 'deposit',
    snapshot.past_mismatch.length && 'past',
  ].filter(Boolean);
  return kinds.flatMap((k) => EVIDENCE[k].map((label, i) => ({ id: `${k}-${i}`, kind: k, label, status: '미제출', note: '' })));
}

// ---------- Q1 합산 누락 원인 후보(원본 구조에서 확인되는 근거만) ----------
export const CAUSES = ['자료 분산', '승인 단위', '둘 다', '확인 불가'];
export function causeHints(agencies, rebates) {
  const hints = [];
  if (!Object.keys(agencies[0]).some((k) => /group|related/i.test(k)))
    hints.push({ cause: '자료 분산', evidence: '거래처 마스터(m_agency_cv)에 관련자 그룹 칸이 없어 대표자·주소·계좌를 직접 교차 비교해야 합니다.' });
  if (rebates.every((r) => 'approver' in r) && !Object.keys(rebates[0]).some((k) => /group/i.test(k)))
    hints.push({ cause: '승인 단위', evidence: '장려금 기록(sales_rebate_payment_cv)의 승인자가 거래처별 행마다 기록되고, 그룹 합산 승인 기록이 없습니다.' });
  return hints;
}

// ---------- Q3 적용일 이후 지급 완료분 사후 검토 ----------
// 변경 전/후 판정을 비교해, fromYm 이후 귀속월의 승인(지급 기록) 건 중 구성원 또는 필요 승인자가 달라진 건을 돌려준다.
export function postReview(beforeChecks, afterChecks, fromYm) {
  const out = [];
  for (const a of afterChecks) {
    if (a.period_ym < fromYm) continue;
    for (const r of a.rows.filter((x) => x.approval_status === '승인')) {
      const b = beforeChecks.find((c) => c.rows.some((x) => x.rebate_id === r.rebate_id));
      if (b && b.members.join() === a.members.join() && b.required === a.required) continue;
      out.push({
        rebate_id: r.rebate_id, agency_id: r.agency_id, period_ym: a.period_ym, approver: r.approver,
        before: b ? `${b.members.join('·')} ${b.total_krw} → ${b.required}` : '없음',
        after: `${a.members.join('·')} ${a.total_krw} → ${a.required}`,
        mismatch_now: r.approver !== a.required,
      });
    }
  }
  return out;
}

// ---------- Q4 수취계좌 대사 경고 ----------
// payees: [{ agency_id, account }]. 회수계좌는 수취계좌로 단정하지 않고 '같은 계좌가 관측됨'만 알린다.
export function payeeWarnings(payees, agencies, deposits) {
  const w = [];
  for (const p of payees) {
    const cur = agencies.find((a) => a.agency_id === p.agency_id);
    if (cur && cur.bank_account_no !== p.account) w.push(`${p.agency_id}: 수취계좌가 현재 등록계좌(${cur.bank_account_no})와 다름`);
    const others = agencies.filter((a) => a.agency_id !== p.agency_id && a.bank_account_no === p.account).map((a) => a.agency_id);
    if (others.length) w.push(`${p.agency_id}: 수취계좌가 ${others.join('·')}의 등록계좌와 같음`);
    const seen = deposits.filter((d) => d.agency_id !== p.agency_id && d.bank_account_no === p.account).map((d) => `${d.deposit_id}(${d.agency_id})`);
    if (seen.length) w.push(`${p.agency_id}: 수취계좌가 다른 거래처 대금 입금(회수) 기록에서 관측됨 ${seen.join(', ')}`);
  }
  const dup = payees.filter((p, i) => payees.findIndex((q) => q.account === p.account) !== i);
  for (const p of dup) w.push(`${p.agency_id}: 같은 요청 안에서 다른 거래처와 같은 수취계좌로 지급 예정`);
  return [...new Set(w)];
}
