// 업무 처리: 판정은 public/rules.js만 사용하고, 서버는 의도를 받아 다시 계산한 결과만 저장한다(C1·C3·C5).
// 모든 쓰기는 tx 안에서 세션 행 잠금 → (요청 행 잠금) → 재계산 → 저장 순서로 실행한다.
import {
  relatedGroups, monthlyChecks, depositFlags, won, LIMIT_KRW, TEAM, EXEC, transition, initialStatus,
  applyChanges, staleReason, CHANGE_FIELDS, requiredEvidence, EVIDENCE_STATUS, CAUSES, postReview, POST_HANDOFF, TRANSITIONS, payeeWarnings,
} from '../public/rules.js';
import { allowedActions, blockedReasons } from '../public/actions.js';
import { loadSource } from './db.js';
import { HttpError } from './http.js';

export const AS_OF = '2026-07-01';
export const THIS_MONTH = '2026-06'; // 가정: 기준일에 미지급인 6월 귀속분이 이번 달 지급 대상

// 원본은 요청마다 DB(src_*)에서 다시 읽는다. 캐시하면 DB에 추가·정정된 자료가 재기동 전까지 탐지에 반영되지 않는다.
// shortcut: 수백 행 규모라 매번 읽는다. 자료가 수만 행이 되면 변경 시각 기반 캐시로 바꾼다.
export async function source(c) { return loadSource(c); }

const pad = (n) => String(n).padStart(3, '0');

// 세션의 저장 상태 + 원본으로 현재 판정을 계산한다.
export async function compute(c, sid) {
  const src = await source(c);
  const changes = (await c.query('SELECT doc FROM master_changes WHERE session_id = $1 ORDER BY change_id', [sid])).rows.map((x) => x.doc);
  const reqRows = (await c.query('SELECT doc, version FROM payout_requests WHERE session_id = $1 ORDER BY request_id', [sid])).rows;
  const requests = reqRows.map((x) => ({ ...x.doc, version: x.version }));
  const letters = (await c.query('SELECT doc FROM letters WHERE session_id = $1 ORDER BY case_id', [sid])).rows.map((x) => x.doc);
  const agencies = applyChanges(src.agencies, changes, AS_OF);
  const G = relatedGroups(agencies);
  const checks = monthlyChecks(agencies, src.rebates);
  const flags = depositFlags(agencies, src.deposits);
  return { src, changes, requests, letters, agencies, G, checks, flags };
}

// 화면에 보내는 원본 필드(화면이 쓰는 것만). 전체 원본 행·파일은 API로 내보내지 않는다.
const AGENCY_FIELDS = ['agency_id', 'agency_name', 'representative_name', 'business_reg_no', 'address', 'bank_account_no', 'rebate_eligible', 'registered_date'];
const REBATE_FIELDS = ['rebate_id', 'agency_id', 'period_ym', 'sales_performance_krw', 'rebate_amount_krw', 'approval_status', 'approver'];
const DEPOSIT_FIELDS = ['deposit_id', 'agency_id', 'deposit_date', 'amount_krw', 'bank_account_no'];
const pick = (row, keys) => Object.fromEntries(keys.map((k) => [k, row[k]]));

// 확장(가정, 사용자 결정 2026-11-13): 지급 예정 계좌(요청 당시 등록 정산계좌)에 다른 거래처와의 공유·다른 거래처 회수 입금 관측 정황이 있거나
// 기준일 전 30일 내 정산계좌 변경이 있으면 승인 후 자동 인계를 멈추고 '계좌 확인 대기'(승인 상태 유지)로 둔다.
// 책임: 영업지원팀 담당자가 거래처 계좌 증빙을 확인하고 근거를 건별로 입력해 인계한다. 회계팀은 ERP 수신 때 그 근거를 본다.
// 실제 지급계좌·송금 결과를 확인하는 것이 아니다(원자료에 없음). 인계 뒤 새 정황이 생기면 ERP 수신·지급 기록을 막는다.
export const HOLD_DAYS = 30;
const payeesOf = (r) => r.snapshot.rows.map((x) => ({ agency_id: x.agency_id, rebate_id: x.rebate_id, amount_krw: x.rebate_amount_krw, account: r.snapshot.agencies.find((a) => a.agency_id === x.agency_id).bank_account_no }));
export function handoffHolds(s, r) {
  const recent = s.changes.filter((c) => c.field === 'bank_account_no' && r.members.includes(c.agency_id) && c.effective_date <= AS_OF && (Date.parse(AS_OF) - Date.parse(c.effective_date)) / 864e5 <= HOLD_DAYS)
    .map((c) => `${c.agency_id}: 정산계좌 변경(적용일 ${c.effective_date}, 기준일 전 ${HOLD_DAYS}일 이내)`);
  return [...payeeWarnings(payeesOf(r), s.agencies, s.src.deposits), ...recent];
}
// 인계 때 확인 근거로 덮지 못한 정황(자동 인계 뒤 새로 생긴 것 포함). 확인 메모는 그때 본 정황에만 유효하다.
const unconfirmedHolds = (s, r) => handoffHolds(s, r).filter((h) => !(r.account_check?.holds || []).includes(h));

// 화면에 보낼 상태. 판정·가능 행동은 서버 계산값이다.
export function publicState(s, sid) {
  return {
    session_id: sid,
    as_of: AS_OF,
    this_month: THIS_MONTH,
    dataset: s.src.dataset,
    source: {
      agencies: s.src.agencies.map((r) => pick(r, AGENCY_FIELDS)),
      rebates: s.src.rebates.map((r) => pick(r, REBATE_FIELDS)),
      deposits: s.src.deposits.map((r) => pick(r, DEPOSIT_FIELDS)),
      source_dir: s.src.source_dir,
    },
    agencies: s.agencies.map((r) => pick(r, AGENCY_FIELDS)),
    groups: s.G.groups,
    checks: s.checks.map((c) => ({ ...c, rows: c.rows.map((r) => pick(r, REBATE_FIELDS)) })),
    flags: s.flags.map(({ matched_ar_id, ...f }) => f),
    changes: s.changes,
    letters: s.letters,
    requests: s.requests.map((r) => {
      const stale = ACTIVE(r) ? staleReason(r, s.checks) : '';
      const hold = r.status === '승인' ? handoffHolds(s, r) : [];
      const recheck = r.status === '회계 인계' ? unconfirmedHolds(s, r) : [];
      const allowed = allowedActions(r).filter((a) => a.action !== 'mock_paid' || (r.erp_receipt && !stale && !recheck.length)).map((a) => (a.action === 'handoff' && hold.length ? { ...a, note_required: '계좌 확인 근거(영업지원팀)' } : a));
      return { ...r, stale_reason: stale, handoff_hold: hold, account_recheck: recheck, allowed_actions: allowed, blocked_reasons: blockedReasons(r) };
    }),
    review_items: reviewItems(s),
    accounting: accountingView(s.requests),
  };
}

const ACTIVE = (r) => !['취소', '재검토 필요'].includes(r.status);
// 시연 '확인 필요' 항목 상태(사용자 결정 2026-11-11). 과거 기록은 바꾸지 않고, 항목별 처리 근거로 미해결/완료만 계산한다.
// 증빙 부족 → 미해결, 증빙 충족 → 담당자 검토 필요, 내부 검토 기록 → 완료, 내부 검토 없이 임원 상신 → 지급 요청 화면에서 관리.
// 과거 승인권한 불일치는 명시적 사후 검토 기록(post_review)이 있어야만 완료.
function reviewItems(s) {
  const out = [];
  const units = [...new Set([...s.checks.filter((c) => c.mismatch).map((c) => c.unit_id), ...s.requests.filter((r) => ACTIVE(r) && r.evidence?.length).map((r) => r.unit_id)])];
  for (const u of units) {
    const r = s.requests.find((x) => ACTIVE(x) && x.unit_id === u);
    if (r?.evidence?.length) {
      const left = r.evidence.filter((e) => e.status !== '받음');
      const reviewed = r.history.some((h) => h.action === 'internal_review');
      const [state, done] = left.length ? [`미해결 · 증빙 부족(${left.length}/${r.evidence.length}건 미접수)`, false]
        : reviewed ? ['검토 완료 · 내부 검토 기록', true]
        : r.history.some((h) => h.action === 'submit_exec') ? ['지급 요청 화면에서 관리 · 내부 검토 없이 임원 상신', false] // 상신 이후 승인·인계돼도 유지
        : ['담당자 검토 필요 · 증빙 모두 접수', false];
      out.push({ unit_id: u, kind: 'evidence', label: '소명 증빙', request_id: r.request_id, state, done });
    }
    const months = s.checks.filter((c) => c.unit_id === u && c.mismatch).map((c) => c.period_ym).sort();
    if (months.length) {
      const pr = r?.post_review;
      const done = Boolean(pr && months.every((m) => pr.months.includes(m)));
      out.push({ unit_id: u, kind: 'past', label: `과거 승인권한 불일치(${months.join(', ')})`, request_id: r?.request_id || null, state: done ? '검토 완료 · 사후 검토 기록' : '미해결 · 사후 검토 근거 없음', done, months });
    }
  }
  for (const r of s.requests.filter((x) => x.status === '반려')) {
    out.push({ unit_id: r.unit_id, kind: 'rejection', label: '승인 반려', request_id: r.request_id,
      state: `미해결 · ${r.history.findLast((h) => ['exec_reject', 'team_reject', 'acct_reject'].includes(h.action))?.note || '반려 사유 확인 필요'}`, done: false });
  }
  return out;
}

// 회계팀 영향: 인계 가능 여부는 rules.js 전이(handoff는 승인 상태에서만)로 판단하고, 막힌 이유는 요청 상태에서 읽는다.
const HOLD_REASON = { '소명 대기': '증빙 부족(소명 회신 전)', '회신 확인': '승인 전(담당자 검토)', '내부 검토 완료': '승인 전(상신 필요)', 작성됨: '승인 전', '임원 승인 대기': '임원 승인 대기', 반려: '반려', '재검토 필요': '판정 변경으로 재검토 필요' };
function accountingView(requests) {
  const live = requests.filter((r) => r.status !== '취소');
  return {
    blocked: live.filter((r) => HOLD_REASON[r.status]).map((r) => ({ request_id: r.request_id, unit_id: r.unit_id, status: r.status, total_krw: r.total_krw,
      reason: r.status === '소명 대기' && r.evidence?.every((e) => e.status === '받음') ? '증빙 모두 접수 · 회신 확인 전' : HOLD_REASON[r.status] })),
    ready: live.filter((r) => allowedActions(r).some((a) => a.action === 'handoff')).map((r) => ({ request_id: r.request_id, unit_id: r.unit_id, total_krw: r.total_krw })),
    tasks: live.filter((r) => POST_HANDOFF.includes(r.status)).map((r) => ({ request_id: r.request_id, unit_id: r.unit_id, status: r.status, total_krw: r.total_krw, payees: r.payees || [] })),
  };
}

// 가상 ERP 수신함: 회계 인계 이후 요청을 최근 인계 순으로. 상호는 '(가상)' 같은 괄호 꼬리표를 뺀다.
export function inbox(s) {
  const name = (id) => s.agencies.find((a) => a.agency_id === id)?.agency_name || id;
  const openUnits = new Set(reviewItems(s).filter((x) => !x.done).map((x) => x.unit_id)); // receiveErp와 같은 미해결 소명·사후 검토 조건
  const items = s.requests.filter((r) => POST_HANDOFF.includes(r.status)).map((r) => {
    const i = r.history.findLastIndex((h) => h.action === 'handoff');
    const prev = r.history[i - 1];
    const why = staleReason(r, s.checks);
    const recheck = r.status === '회계 인계' ? unconfirmedHolds(s, r) : [];
    const reviewOpen = openUnits.has(r.unit_id) || Boolean(r.evidence?.some((x) => x.status !== '받음'));
    return {
      request_id: r.request_id, unit_id: r.unit_id,
      unit_name: r.members.map((id) => name(id).replace(/\s*\(.*\)\s*$/, '')).join('·'),
      members: r.members.map((id) => ({ agency_id: id, name: name(id) })),
      total_krw: r.total_krw, required: r.required, status: r.status,
      handed_off_at: r.history[i]?.at || null,
      received_at: r.erp_receipt?.at || null,
      receipt_status: r.erp_receipt ? '수신 완료' : '수신 대기',
      stale_reason: why,
      can_receive: r.status === '회계 인계' && !r.erp_receipt && !why && !recheck.length && !reviewOpen,
      review_open: !r.erp_receipt && reviewOpen,
      account_recheck: recheck.length > 0, account_check_note: r.account_check?.note || null,
      approved_action: ['team_approve', 'exec_approve'].includes(prev?.action) && r.history[i].note?.includes('자동 인계') ? prev.action : null, // 수동 인계는 null
      payees: (r.payees || []).map((p) => ({ ...p, amount_krw: Number(p.amount_krw), name: name(p.agency_id) })),
    };
  }).sort((a, b) => String(b.handed_off_at).localeCompare(String(a.handed_off_at)));
  return { count: items.length, items };
}

export async function lockSession(c, sid) {
  const r = await c.query('SELECT session_id, scenario, parent_id, ended_at FROM sessions WHERE session_id = $1 FOR UPDATE', [sid]);
  if (!r.rowCount) throw new HttpError(401, 'NO_SESSION', '작업공간을 찾을 수 없습니다. 새로 시작합니다.');
  if (r.rows[0].ended_at) throw new HttpError(410, 'DEMO_ENDED', '종료된 시연입니다. 다시 열 수 없습니다.'); // 종료 기록은 보존, 접근만 차단
  await c.query('UPDATE sessions SET last_seen = now() WHERE session_id = $1', [sid]);
  return r.rows[0];
}


function snapshotOf(s, unit) {
  const g = s.G.groups.find((x) => x.group_id === unit.unit_id);
  const agency = (id) => s.agencies.find((a) => a.agency_id === id);
  return {
    taken_at: new Date().toISOString(),
    data_source: s.src.source_dir,
    rule: `월 합산 ${LIMIT_KRW.toLocaleString('ko-KR')}원 이하 ${TEAM} 전결, 초과 ${EXEC} 승인 / 관련자 합산(approval_authority_policy.md)`,
    assumption: '월 기준 = 정산 귀속월(period_ym)',
    agencies: unit.members.map((id) => ({ ...agency(id) })),
    group_links: g ? g.links : [],
    rows: unit.rows.map((r) => ({ rebate_id: r.rebate_id, agency_id: r.agency_id, rebate_amount_krw: won(r.rebate_amount_krw) })),
    total_krw: unit.total_krw,
    required: unit.required,
    deposit_flags: s.flags.filter((f) => unit.members.includes(f.agency_id)).map((f) => ({ deposit_id: f.deposit_id, agency_id: f.agency_id, bank_account_no: f.bank_account_no, account_owners: f.account_owners })),
    past_mismatch: s.checks.filter((x) => x.unit_id === unit.unit_id && x.mismatch).map((x) => x.period_ym),
  };
}

async function nextId(c, sid, table, col, prefix) {
  const r = await c.query(`SELECT count(*)::int AS n FROM ${table} WHERE session_id = $1`, [sid]);
  return `${prefix}-${pad(r.rows[0].n + 1)}`;
}

async function event(c, sid, requestId, action, from, to, note) {
  await c.query('INSERT INTO request_events (session_id, request_id, action, from_status, to_status, note) VALUES ($1,$2,$3,$4,$5,$6)', [sid, requestId, action, from, to, note]);
}

async function saveReq(c, sid, req, bump = true) {
  const { version, allowed_actions, blocked_reasons, ...doc } = req;
  await c.query('UPDATE payout_requests SET doc = $3, status = $4, version = version + $5 WHERE session_id = $1 AND request_id = $2', [sid, req.request_id, doc, req.status, bump ? 1 : 0]);
}

// unitIds: 6월 미지급 단위 ID 목록. 이미 다른 요청에 담긴 장려금이 있으면 그 단위는 건너뛴다.
export async function createRequests(c, sid, unitIds) {
  const s = await compute(c, sid);
  const created = [], skipped = [];
  for (const unitId of unitIds) {
    const unit = s.checks.find((x) => x.period_ym === THIS_MONTH && x.unit_id === unitId);
    const rows = unit ? unit.rows.filter((r) => r.approval_status === '미지급') : [];
    if (!rows.length) { skipped.push({ unit_id: unitId, reason: '6월 지급 대기 건이 없습니다.' }); continue; }
    const taken = await c.query('SELECT rebate_id FROM request_rebates WHERE session_id = $1 AND active AND rebate_id = ANY($2)', [sid, rows.map((r) => r.rebate_id)]);
    if (taken.rowCount) { skipped.push({ unit_id: unitId, reason: '이미 다른 요청에 담긴 장려금이 있습니다.' }); continue; }
    const snapshot = snapshotOf(s, unit);
    const status = initialStatus(snapshot);
    const id = await nextId(c, sid, 'payout_requests', 'request_id', 'PR');
    const note = status === '소명 대기' ? '정황 있음 → 소명 회신 전까지 상신·승인 보류' : '지급 요청 작성 · 근거 저장';
    const doc = {
      request_id: id, unit_id: unit.unit_id, members: unit.members, period_ym: unit.period_ym,
      rebate_ids: rows.map((r) => r.rebate_id), total_krw: unit.total_krw, required: unit.required, status,
      snapshot, evidence: status === '소명 대기' ? requiredEvidence(snapshot) : [], cause: null,
      history: [{ at: new Date().toISOString(), from: null, to: status, action: 'create', note }],
    };
    await c.query('INSERT INTO payout_requests (session_id, request_id, status, doc) VALUES ($1,$2,$3,$4)', [sid, id, status, doc]);
    for (const rid of doc.rebate_ids) await c.query('INSERT INTO request_rebates (session_id, request_id, rebate_id) VALUES ($1,$2,$3)', [sid, id, rid]);
    await event(c, sid, id, 'create', null, status, note);
    created.push(id);
  }
  return { created, skipped };
}

async function lockReq(c, sid, requestId) {
  const r = await c.query('SELECT doc, version FROM payout_requests WHERE session_id = $1 AND request_id = $2 FOR UPDATE', [sid, requestId]);
  if (!r.rowCount) throw new HttpError(404, 'NOT_FOUND', `${requestId} 요청을 찾을 수 없습니다.`);
  return { ...r.rows[0].doc, version: r.rows[0].version };
}

// 한 건 처리. expectedVersion이 다르면 STALE, 규칙상 불가면 RULE_BLOCKED.
export async function act(c, sid, requestId, action, { note = '', expectedVersion, cause, inBatch = false } = {}) {
  const req = await lockReq(c, sid, requestId);
  if (expectedVersion != null && expectedVersion !== req.version) {
    throw new HttpError(409, 'STALE', '다른 작업으로 내용이 바뀌었습니다. 최신 내용을 확인해 주세요.', { request_id: requestId });
  }
  const s = await compute(c, sid);
  if (action !== 'withdraw') {
    // 처리 시점에 다시 계산해 요청 당시 판정과 달라졌으면 진행하지 않는다(정정과의 경쟁 방지).
    const why = staleReason(req, s.checks);
    if (why && POST_HANDOFF.includes(req.status) && action === 'mock_paid') {
      throw new HttpError(409, 'RULE_BLOCKED', `인계 후 판정이 달라져 지급 처리 결과를 기록할 수 없습니다(${why}). 회계 반려 후 요청을 취소하고 새 판정으로 다시 요청하세요.`, { request_id: requestId });
    }
    if (why && !POST_HANDOFF.includes(req.status) && !['재검토 필요', '취소'].includes(req.status)) {
      throw new HttpError(409, 'RULE_BLOCKED', `요청 당시와 판정이 달라져 처리할 수 없습니다(${why}). 재검토가 필요합니다.`, { request_id: requestId });
    }
  }
  if (action === 'mock_paid' && !req.erp_receipt) throw new HttpError(409, 'RULE_BLOCKED', 'ERP 수신 완료 후 처리 결과를 기록하세요.');
  if (action === 'mock_paid' && unconfirmedHolds(s, req).length) throw new HttpError(409, 'RULE_BLOCKED', `인계 뒤 정산계좌 정황이 새로 생겨 지급 처리 결과를 기록할 수 없습니다(${unconfirmedHolds(s, req).join('; ')}). 회계 반려 후 다시 승인·확인하세요.`, { request_id: requestId });
  const approve = ['team_approve', 'exec_approve'].includes(action);
  const holds = approve || (action === 'handoff' && req.status === '승인') ? handoffHolds(s, req) : [];
  if (action === 'handoff' && holds.length) {
    if (inBatch) throw new HttpError(409, 'RULE_BLOCKED', '계좌 확인 대기 요청은 한 건씩 확인 근거를 입력해 인계하세요.', { request_id: requestId });
    if (!note.trim()) throw new HttpError(409, 'RULE_BLOCKED', `계좌 확인 대기 요청입니다. 영업지원팀의 계좌 확인 근거를 입력해야 인계할 수 있습니다(${holds.join('; ')}).`, { request_id: requestId });
    note = `계좌 확인 후 인계(영업지원팀): ${note.trim()} · 지급 예정 계좌 = 요청 당시 등록 정산계좌`;
  }
  if (action === 'handoff' && !note) note = '회계팀 지급 준비 업무 생성(모의) · 수취계좌 = 요청 당시 등록계좌';
  if (action === 'mock_paid' && !note) note = '회계팀 모의 회신 · 실제 은행 송금 확인 아님';
  let next;
  try { next = transition(req, action, { at: new Date().toISOString(), note }); } catch (e) {
    throw new HttpError(409, 'RULE_BLOCKED', e.message, { request_id: requestId });
  }
  // 최종 승인과 같은 트랜잭션에서 rules.js의 handoff 전이를 이어서 실행(회계팀 자동 인계, 사용자 결정 2026-11-13). 재처리 후 승인은 수동 인계.
  const auto = approve && !holds.length;
  if (approve && holds.length) next.history.at(-1).note = [next.history.at(-1).note, `계좌 확인 대기(자동 인계 보류): ${holds.join('; ')}`].filter(Boolean).join(' / ');
  if (auto) {
    await event(c, sid, requestId, action, req.status, next.status, next.history.at(-1).note);
    next = transition(next, 'handoff', { at: new Date().toISOString(), note: '최종 승인과 함께 회계팀 자동 인계(모의) · 수취계좌 = 요청 당시 등록계좌' });
  }
  if (action === 'handoff' || auto) next.payees = payeesOf(next);
  if (action === 'handoff' || auto) next.account_check = action === 'handoff' && holds.length ? { holds, note: next.history.at(-1).note, at: next.history.at(-1).at } : null; // 이번 인계에서 확인한 정황만 기록(재인계 때 이전 메모 재사용 금지)
  if (action === 'internal_review' && cause) {
    if (!CAUSES.includes(cause)) throw new HttpError(400, 'BAD_INPUT', '원인 판단 값이 올바르지 않습니다.');
    next.cause = { value: cause, note, at: new Date().toISOString() };
  }
  if (action === 'withdraw') await c.query('UPDATE request_rebates SET active = false WHERE session_id = $1 AND request_id = $2', [sid, requestId]);
  await saveReq(c, sid, next);
  await event(c, sid, requestId, auto ? 'handoff' : action, auto ? '승인' : req.status, next.status, next.history.at(-1).note);
  if (!POST_HANDOFF.includes(next.status) && TRANSITIONS.flag_recheck.from.includes(next.status)) {
    const why = staleReason(next, s.checks);
    if (why) {
      const flagged = transition(next, 'flag_recheck', { at: new Date().toISOString(), note: `인계 후 판정 변경: ${why}` });
      await saveReq(c, sid, flagged);
      await event(c, sid, requestId, 'flag_recheck', next.status, flagged.status, flagged.history.at(-1).note);
    }
  }
  return next.request_id;
}

export async function setEvidence(c, sid, requestId, itemId, status, expectedVersion) {
  if (!EVIDENCE_STATUS.includes(status)) throw new HttpError(400, 'BAD_INPUT', '증빙 상태 값이 올바르지 않습니다.');
  const req = await lockReq(c, sid, requestId);
  if (expectedVersion != null && expectedVersion !== req.version) throw new HttpError(409, 'STALE', '다른 작업으로 내용이 바뀌었습니다. 최신 내용을 확인해 주세요.', { request_id: requestId });
  if (req.status !== '소명 대기') throw new HttpError(409, 'RULE_BLOCKED', '소명 대기 상태에서만 증빙 접수 상태를 바꿀 수 있습니다.', { request_id: requestId });
  const item = (req.evidence || []).find((x) => x.id === itemId);
  if (!item) throw new HttpError(404, 'NOT_FOUND', '증빙 항목을 찾을 수 없습니다.');
  item.status = status;
  const note = `증빙 '${item.label}' → ${status}`;
  req.history.push({ at: new Date().toISOString(), from: req.status, to: req.status, action: 'evidence', note });
  await saveReq(c, sid, req);
  await event(c, sid, requestId, 'evidence', req.status, req.status, note);
}

// 일괄 처리: 전부 성공 또는 전부 취소(합의 T2). 실패 목록을 모아 한 번에 돌려준다.
export async function batch(c, sid, action, requestIds, note) {
  const failures = [];
  for (const id of [...requestIds].sort()) {
    await c.query('SAVEPOINT b');
    try { await act(c, sid, id, action, { note, inBatch: true }); await c.query('RELEASE SAVEPOINT b'); } catch (e) {
      await c.query('ROLLBACK TO SAVEPOINT b');
      if (!(e instanceof HttpError)) throw e;
      failures.push({ request_id: id, code: e.code, reason: e.reason });
    }
  }
  if (failures.length) throw new HttpError(409, 'BATCH_FAILED', `처리 0건, 확인 필요 ${failures.length}건. 아무것도 반영하지 않았습니다.`, { failures });
  return requestIds.length;
}

const unitSummary = (s, ids) => [...new Set(ids.map((id) => {
  const u = s.checks.find((x) => x.period_ym === THIS_MONTH && x.members.includes(id));
  return u ? `${u.members.map((m) => s.agencies.find((a) => a.agency_id === m)?.agency_name || m).join('·')} ${u.total_krw.toLocaleString('ko-KR')}원 → ${u.required}` : `${id} 6월 장려금 없음`;
}))];

// 거래처 정보 변경: 기록 → 재계산 → 판정이 바뀐 진행 중 요청은 재검토, 인계 이후는 회계 확인 표시, 소급분은 사후 검토(Q3).
export async function recordChange(c, sid, f) {
  if (!(f.field in CHANGE_FIELDS)) throw new HttpError(400, 'BAD_INPUT', '변경할 수 없는 항목입니다.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.effective_date || '')) throw new HttpError(400, 'BAD_INPUT', '적용일 형식이 올바르지 않습니다.');
  for (const k of ['new_value', 'changed_by', 'reason']) if (!String(f[k] || '').trim()) throw new HttpError(400, 'BAD_INPUT', '바꿀 값·변경자·사유를 모두 입력하세요.');
  const before = await compute(c, sid);
  const cur = before.agencies.find((a) => a.agency_id === f.agency_id);
  if (!cur) throw new HttpError(404, 'NOT_FOUND', '거래처를 찾을 수 없습니다.');
  if (cur[f.field] === f.new_value.trim()) throw new HttpError(400, 'BAD_INPUT', '현재 값과 같습니다.');
  const watch = [...new Set([f.agency_id, ...(before.G.groupOf.get(f.agency_id)?.members || [])])];
  const change = {
    change_id: await nextId(c, sid, 'master_changes', 'change_id', 'CH'), agency_id: f.agency_id, field: f.field,
    new_value: f.new_value.trim(), effective_date: f.effective_date, changed_by: f.changed_by.trim(), reason: f.reason.trim(),
    old_value: cur[f.field], recorded_at: new Date().toISOString(),
  };
  await c.query('INSERT INTO master_changes (session_id, change_id, doc) VALUES ($1,$2,$3)', [sid, change.change_id, change]);
  const after = await compute(c, sid);
  const rechecked = [], notify = [];
  for (const r of after.requests) {
    const why = staleReason(r, after.checks);
    if (!why || ['재검토 필요', '취소'].includes(r.status)) continue;
    if (POST_HANDOFF.includes(r.status)) { notify.push(`${r.request_id}(${why})`); continue; }
    const next = transition(r, 'flag_recheck', { at: new Date().toISOString(), note: `${change.change_id} 정보 변경: ${why}` });
    await saveReq(c, sid, next);
    await event(c, sid, r.request_id, 'flag_recheck', r.status, next.status, next.history.at(-1).note);
    rechecked.push(r.request_id);
  }
  const pending = f.effective_date > AS_OF;
  const watchAfter = [...new Set([...watch, ...(after.G.groupOf.get(f.agency_id)?.members || [])])];
  change.impact = {
    before: unitSummary(before, watch), after: unitSummary(after, watchAfter), rechecked, notify_accounting: notify,
    post_review: pending ? [] : postReview(before.checks, after.checks, f.effective_date.slice(0, 7)), pending_effective: pending,
  };
  await c.query('UPDATE master_changes SET doc = $3 WHERE session_id = $1 AND change_id = $2', [sid, change.change_id, change]);
  return change;
}

// 과거 장려금 기록은 바꾸지 않고 현재 요청에 검토 근거·이력만 더한다.
export async function postReviewDone(c, sid, requestId, note, expectedVersion) {
  if (!note.trim()) throw new HttpError(400, 'BAD_INPUT', '사후 검토 근거를 입력하세요.');
  const req = await lockReq(c, sid, requestId);
  if (expectedVersion != null && expectedVersion !== req.version) throw new HttpError(409, 'STALE', '다른 작업으로 내용이 바뀌었습니다. 최신 내용을 확인해 주세요.', { request_id: requestId });
  if (['취소', '재검토 필요'].includes(req.status)) throw new HttpError(409, 'RULE_BLOCKED', `${req.status} 요청에는 사후 검토를 기록할 수 없습니다.`, { request_id: requestId });
  if (req.post_review) throw new HttpError(409, 'RULE_BLOCKED', '이미 사후 검토를 기록했습니다.', { request_id: requestId });
  const s = await compute(c, sid);
  const months = s.checks.filter((x) => x.unit_id === req.unit_id && x.mismatch).map((x) => x.period_ym).sort();
  if (!months.length) throw new HttpError(409, 'RULE_BLOCKED', '이 요청의 단위에는 과거 승인권한 불일치가 없습니다.', { request_id: requestId });
  const full = `사후 검토(${months.join(', ')}): ${note.trim()}`;
  req.post_review = { months, note: note.trim(), by: '영업지원팀', at: new Date().toISOString() };
  req.history.push({ at: req.post_review.at, from: req.status, to: req.status, action: 'post_review', note: full });
  await saveReq(c, sid, req);
  await event(c, sid, requestId, 'post_review', req.status, req.status, full);
  return requestId;
}

export async function receiveErp(c, sid, requestId) {
  const req = await lockReq(c, sid, requestId);
  if (req.status !== '회계 인계' || req.erp_receipt) throw new HttpError(409, 'RULE_BLOCKED', '회계 인계된 미수신 요청만 수신할 수 있습니다.');
  const state = await compute(c, sid);
  const changed = staleReason(req, state.checks);
  if (changed) throw new HttpError(409, 'RULE_BLOCKED', `인계 후 판정이 달라져 ERP 수신을 완료할 수 없습니다(${changed}). 회계팀 확인이 필요합니다.`);
  const recheck = unconfirmedHolds(state, req);
  if (recheck.length) throw new HttpError(409, 'RULE_BLOCKED', `인계 뒤 정산계좌 정황이 새로 생겨 ERP 수신을 완료할 수 없습니다(${recheck.join('; ')}). 회계 반려 후 다시 승인·확인하세요.`);
  const unresolved = reviewItems(state).filter((x) => x.unit_id === req.unit_id && !x.done);
  if (unresolved.length || req.evidence?.some((x) => x.status !== '받음')) throw new HttpError(409, 'RULE_BLOCKED', '소명·사후 검토가 미해결이라 ERP 수신을 완료할 수 없습니다.');
  const at = new Date().toISOString();
  req.erp_receipt = { at, status: '수신 완료' };
  req.history.push({ at, from: req.status, to: req.status, action: 'erp_receive', note: '회계팀 ERP 수신 완료(모의)' });
  await saveReq(c, sid, req);
  await event(c, sid, requestId, 'erp_receive', req.status, req.status, '회계팀 ERP 수신 완료(모의)');
  return req.erp_receipt;
}

export async function saveLetter(c, sid, agencyId, body) {
  if (!String(body || '').trim()) throw new HttpError(400, 'BAD_INPUT', '요청서 내용이 비어 있습니다.');
  if (body.length > 20000) throw new HttpError(400, 'BAD_INPUT', '요청서가 너무 깁니다.');
  const s = await compute(c, sid);
  if (!s.agencies.some((a) => a.agency_id === agencyId)) throw new HttpError(404, 'NOT_FOUND', '거래처를 찾을 수 없습니다.');
  const id = await nextId(c, sid, 'letters', 'case_id', 'CS');
  const doc = { case_id: id, agency_id: agencyId, unit_id: s.G.groupOf.get(agencyId)?.group_id || agencyId, body, history: [{ at: new Date().toISOString(), note: '소명 요청서 저장(발송은 모의)' }] };
  await c.query('INSERT INTO letters (session_id, case_id, doc) VALUES ($1,$2,$3)', [sid, id, doc]);
  return id;
}

export async function resetSession(c, sid) {
  // 구 시연 표, 코드에서 더 쓰지 않음 — 과거 기록 초기화만 유지.
  for (const t of ['request_events', 'request_rebates', 'payout_requests', 'master_changes', 'letters', 'idempotency_keys', 'dept_requests', 'demo_schedules']) {
    await c.query(`DELETE FROM ${t} WHERE session_id = $1`, [sid]);
  }
}
