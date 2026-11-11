// 업무 처리: 판정은 public/rules.js만 사용하고, 서버는 의도를 받아 다시 계산한 결과만 저장한다(C1·C3·C5).
// 모든 쓰기는 tx 안에서 세션 행 잠금 → (요청 행 잠금) → 재계산 → 저장 순서로 실행한다.
import {
  relatedGroups, monthlyChecks, depositFlags, won, LIMIT_KRW, TEAM, EXEC, transition, initialStatus,
  applyChanges, staleReason, CHANGE_FIELDS, requiredEvidence, EVIDENCE_STATUS, CAUSES, postReview, POST_HANDOFF,
} from '../public/rules.js';
import { allowedActions, blockedReasons } from '../public/actions.js';
import { loadSource } from './db.js';
import * as Demo from './demo.js';
import { HttpError } from './http.js';

export const AS_OF = '2026-07-01';
export const THIS_MONTH = '2026-06'; // 가정: 기준일에 미지급인 6월 귀속분이 이번 달 지급 대상

// 원본은 요청마다 DB(src_*)에서 다시 읽는다. 캐시하면 DB에 추가·정정된 자료가 재기동 전까지 탐지에 반영되지 않는다.
// shortcut: 수백 행 규모라 매번 읽는다. 자료가 수만 행이 되면 변경 시각 기반 캐시로 바꾼다.
export async function source() { return loadSource(); }

const pad = (n) => String(n).padStart(3, '0');

// 세션의 저장 상태 + 원본으로 현재 판정을 계산한다.
export async function compute(c, sid) {
  const src = await source();
  const changes = (await c.query('SELECT doc FROM master_changes WHERE session_id = $1 ORDER BY change_id', [sid])).rows.map((x) => x.doc);
  const reqRows = (await c.query('SELECT doc, version FROM payout_requests WHERE session_id = $1 ORDER BY request_id', [sid])).rows;
  const requests = reqRows.map((x) => ({ ...x.doc, version: x.version }));
  const letters = (await c.query('SELECT doc FROM letters WHERE session_id = $1 ORDER BY case_id', [sid])).rows.map((x) => x.doc);
  const agencies = applyChanges(src.agencies, changes, AS_OF);
  const G = relatedGroups(agencies);
  const checks = monthlyChecks(agencies, src.rebates);
  const flags = depositFlags(agencies, src.deposits);
  const demo = await Demo.load(c, sid); // 시연 전용(세션별)
  return { src, changes, requests, letters, agencies, G, checks, flags, demo };
}

// 화면에 보내는 원본 필드(화면이 쓰는 것만). 전체 원본 행·파일은 API로 내보내지 않는다.
const AGENCY_FIELDS = ['agency_id', 'agency_name', 'representative_name', 'business_reg_no', 'address', 'bank_account_no', 'rebate_eligible', 'registered_date'];
const REBATE_FIELDS = ['rebate_id', 'agency_id', 'period_ym', 'sales_performance_krw', 'rebate_amount_krw', 'approval_status', 'approver'];
const DEPOSIT_FIELDS = ['deposit_id', 'agency_id', 'deposit_date', 'amount_krw', 'bank_account_no'];
const pick = (row, keys) => Object.fromEntries(keys.map((k) => [k, row[k]]));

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
    requests: s.requests.map((r) => ({ ...r, allowed_actions: allowedActions(r), blocked_reasons: blockedReasons(r) })),
    demo: { ...s.demo, dept: Demo.DEPT },
  };
}

export async function lockSession(c, sid) {
  const r = await c.query('SELECT session_id FROM sessions WHERE session_id = $1 FOR UPDATE', [sid]);
  if (!r.rowCount) throw new HttpError(401, 'NO_SESSION', '작업공간을 찾을 수 없습니다. 새로 시작합니다.');
  await c.query('UPDATE sessions SET last_seen = now() WHERE session_id = $1', [sid]);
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
export async function act(c, sid, requestId, action, { note = '', expectedVersion, cause } = {}) {
  const req = await lockReq(c, sid, requestId);
  if (expectedVersion != null && expectedVersion !== req.version) {
    throw new HttpError(409, 'STALE', '다른 작업으로 내용이 바뀌었습니다. 최신 내용을 확인해 주세요.', { request_id: requestId });
  }
  if (action !== 'withdraw') {
    // 처리 시점에 다시 계산해 요청 당시 판정과 달라졌으면 진행하지 않는다(정정과의 경쟁 방지).
    const s = await compute(c, sid);
    const why = staleReason(req, s.checks);
    if (why && !POST_HANDOFF.includes(req.status) && !['재검토 필요', '취소'].includes(req.status)) {
      throw new HttpError(409, 'RULE_BLOCKED', `요청 당시와 판정이 달라져 처리할 수 없습니다(${why}). 재검토가 필요합니다.`, { request_id: requestId });
    }
  }
  if (action === 'handoff' && !note) note = '회계팀 지급 준비 업무 생성(모의) · 수취계좌 = 요청 당시 등록계좌';
  if (action === 'mock_paid' && !note) note = '회계팀 모의 회신 · 실제 은행 송금 확인 아님';
  let next;
  try { next = transition(req, action, { at: new Date().toISOString(), note }); } catch (e) {
    throw new HttpError(409, 'RULE_BLOCKED', e.message, { request_id: requestId });
  }
  if (action === 'handoff') {
    next.payees = next.snapshot.rows.map((x) => ({ agency_id: x.agency_id, rebate_id: x.rebate_id, amount_krw: x.rebate_amount_krw, account: next.snapshot.agencies.find((a) => a.agency_id === x.agency_id).bank_account_no }));
  }
  if (action === 'internal_review' && cause) {
    if (!CAUSES.includes(cause)) throw new HttpError(400, 'BAD_INPUT', '원인 판단 값이 올바르지 않습니다.');
    next.cause = { value: cause, note, at: new Date().toISOString() };
  }
  if (action === 'withdraw') await c.query('UPDATE request_rebates SET active = false WHERE session_id = $1 AND request_id = $2', [sid, requestId]);
  await saveReq(c, sid, next);
  await event(c, sid, requestId, action, req.status, next.status, next.history.at(-1).note);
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
    try { await act(c, sid, id, action, { note }); await c.query('RELEASE SAVEPOINT b'); } catch (e) {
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
  return u ? `${u.unit_id}(${u.members.join('·')}) ${u.total_krw.toLocaleString('ko-KR')}원 → ${u.required}` : `${id} 6월 장려금 없음`;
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
  for (const t of ['request_events', 'request_rebates', 'payout_requests', 'master_changes', 'letters', 'idempotency_keys', 'dept_requests', 'demo_schedules']) {
    await c.query(`DELETE FROM ${t} WHERE session_id = $1`, [sid]);
  }
}
