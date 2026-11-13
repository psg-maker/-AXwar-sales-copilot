// A 정상 → B 조건 변경 → 같은 세션 C 증빙 부족·반려. 로컬 격리 시험 DB만 사용한다.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import pg from 'pg';

const DB = process.env.TEST_DATABASE_URL || 'postgres://postgres:w07local@127.0.0.1:55432/w07_scntest';
const u = new URL(DB);
if (u.hostname !== '127.0.0.1' || u.port !== '55432' || !/test/i.test(u.pathname)) {
  console.error('127.0.0.1:55432의 이름에 test가 있는 DB만 허용합니다.'); process.exit(1);
}
{
  const admin = new pg.Client({ connectionString: Object.assign(new URL(DB), { pathname: '/postgres' }).href });
  await admin.connect();
  const name = u.pathname.slice(1);
  if (!(await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name])).rowCount) await admin.query(`CREATE DATABASE "${name}"`);
  await admin.end();
}

let srv, log = '';
const PORT = 8340 + Math.floor(Math.random() * 40), BASE = `http://127.0.0.1:${PORT}`;
const start = async () => {
  srv = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, DATABASE_URL: DB, PORT: String(PORT), W07_DATASET: '', LLM_API_KEY: '', LLM_MODEL: '', LLM_BASE_URL: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
  srv.stdout.on('data', (b) => (log += b)); srv.stderr.on('data', (b) => (log += b));
  for (let i = 0; i < 120 && !/db ready/.test(log); i++) await new Promise((r) => setTimeout(r, 250));
  assert.match(log, /db ready/, '서버가 준비되지 않음');
};
const stop = () => new Promise((r) => { srv.once('exit', r); srv.kill(); });
const call = async (m, p, { sid, body } = {}) => {
  const r = await fetch(BASE + p, { method: m, headers: { 'content-type': 'application/json', ...(sid ? { 'x-session-id': sid } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const ok = async (p) => { const r = await p; assert.equal(r.status, 200, JSON.stringify(r.json)); return r.json; };
const state = async (sid) => (await ok(call('GET', '/api/state', { sid }))).state;
const act = (sid, id, action, extra = {}) => call('POST', `/api/requests/${id}/actions`, { sid, body: { action, ...extra } });
const evidence = (sid, id, item, status) => call('PATCH', `/api/requests/${id}/evidence/${item}`, { sid, body: { status } });
const req = (st, id) => st.requests.find((r) => r.request_id === id);
const sig = (st) => JSON.stringify({ n: [st.source.agencies.length, st.source.rebates.length, st.source.deposits.length], ds: st.dataset, m: st.checks.filter((c) => c.mismatch).map((c) => `${c.unit_id}|${c.period_ym}`), f: st.flags.map((f) => f.deposit_id), r: st.requests.map((r) => `${r.request_id}|${r.status}|${r.version}`), ch: st.changes.length, l: st.letters.length });
const dbRead = async (sql, params = []) => { const c = new pg.Client({ connectionString: DB }); await c.connect(); try { return (await c.query(sql, params)).rows; } finally { await c.end(); } };
const srcRows = async () => JSON.stringify((await dbRead("SELECT (SELECT md5(string_agg(row::text, ',' ORDER BY agency_id)) FROM src_agencies) a, (SELECT md5(string_agg(row::text, ',' ORDER BY rebate_id)) FROM src_rebates) b, (SELECT md5(string_agg(row::text, ',' ORDER BY deposit_id)) FROM src_deposits) d"))[0]);
const records = async (sid) => JSON.stringify((await dbRead(`SELECT
  (SELECT jsonb_agg(doc ORDER BY request_id) FROM payout_requests WHERE session_id=$1) requests,
  (SELECT jsonb_agg(jsonb_build_object('request_id',request_id,'action',action,'note',note,'to',to_status) ORDER BY id) FROM request_events WHERE session_id=$1) events,
  (SELECT jsonb_agg(doc ORDER BY change_id) FROM master_changes WHERE session_id=$1) changes,
  (SELECT jsonb_agg(doc ORDER BY case_id) FROM letters WHERE session_id=$1) letters,
  (SELECT count(*)::int FROM request_rebates WHERE session_id=$1) rebate_links`, [sid]))[0]);

try {
  await start();
  const raw = JSON.parse(readFileSync(new URL('../server/data/w07.json', import.meta.url), 'utf8'));
  const main = (await ok(call('POST', '/api/session', { body: {} }))).state.session_id;
  await ok(call('POST', '/api/requests', { sid: main, body: { unit_ids: ['D-001'] } }));
  const mainSig = sig(await state(main)), mainRecords = await records(main), src0 = await srcRows();
  assert.equal((await call('POST', '/api/demo-session', { sid: main, body: { scenario: 'C' } })).status, 409, 'C는 B 요청 없이 시작 불가');
  assert.equal((await call('POST', '/api/demo-session', { body: { scenario: 'A' } })).status, 401);

  const A = await ok(call('POST', '/api/demo-session', { sid: main, body: { scenario: 'A' } }));
  const a = A.demo_session_id;
  assert.notEqual(a, main);
  assert.deepEqual(A.state.scenario.focus_ids, ['D-001', 'D-002', 'D-003']);
  assert.deepEqual(A.state.source.agencies, raw.agencies.filter((x) => !['D-011', 'D-024', 'D-037'].includes(x.agency_id)), 'A의 상호·대표자·주소·계좌도 원본 그대로');
  assert.deepEqual([A.state.source.agencies.length, A.state.source.rebates.length, A.state.source.deposits.length], [47, 222, 28]);
  assert.ok(!A.state.checks.some((c) => c.unit_id === 'G-011'));
  assert.equal(A.state.checks.filter((c) => c.mismatch).length, 0);
  assert.equal(A.state.flags.length, 0);
  assert.equal(A.state.review_items.filter((x) => !x.done).length, 0, 'A 확인 필요 0건은 필터 후 재계산 결과');
  assert.equal((await call('POST', '/api/session', { body: { session_id: a } })).status, 403);
  assert.equal((await call('POST', '/api/demo', { sid: a, body: { action: 'create' } })).status, 409);
  let st = (await ok(call('POST', '/api/requests', { sid: a, body: { unit_ids: ['D-001', 'D-002', 'D-003'] } }))).state;
  assert.deepEqual(st.requests.map((r) => [r.total_krw, r.required, r.status]), [[988932, '영업지원팀', '작성됨'], [799699, '영업지원팀', '작성됨'], [655149, '영업지원팀', '작성됨']]);
  assert.equal((await act(a, 'PR-001', 'handoff')).status, 409, '승인 전 인계 차단');
  st = (await ok(call('POST', '/api/requests/batch', { sid: a, body: { action: 'team_approve', request_ids: ['PR-001', 'PR-002', 'PR-003'] } }))).state;
  assert.ok(st.requests.every((r) => r.status === '회계 인계'));
  assert.equal(st.accounting.tasks.length, 3);
  assert.equal((await act(a, 'PR-001', 'team_approve')).status, 409);
  st = (await ok(call('POST', '/api/requests/batch', { sid: a, body: { action: 'mock_paid', request_ids: ['PR-001', 'PR-002', 'PR-003'] } }))).state;
  assert.ok(st.requests.every((r) => r.status === '지급 처리 기록(모의)'));
  assert.equal(sig(await state(main)), mainSig);
  assert.equal(await records(main), mainRecords, 'A 처리 기록이 업무 작업공간에 섞이지 않음');

  const B = await ok(call('POST', '/api/demo-session', { sid: main, body: { scenario: 'B' } }));
  const b = B.demo_session_id;
  assert.deepEqual(B.ended_previous, [a]);
  assert.equal((await call('GET', '/api/state', { sid: a })).status, 410);
  assert.equal((await act(a, 'PR-001', 'mock_paid')).status, 410);
  assert.equal(B.state.requests.length, 0);
  assert.equal(B.state.changes.length, 0);
  assert.deepEqual(B.state.source.agencies, raw.agencies, 'B의 상호·대표자·주소·계좌 모두 원본 그대로');
  assert.deepEqual(B.state.source.rebates.map((x) => x.rebate_amount_krw), raw.rebates.map((x) => x.rebate_amount_krw));
  assert.equal(B.state.checks.find((c) => c.unit_id === 'D-034' && c.period_ym === '2026-06').total_krw, 1353657);
  assert.equal(B.state.checks.find((c) => c.unit_id === 'D-041' && c.period_ym === '2026-06').total_krw, 902052);
  st = (await ok(call('POST', '/api/requests', { sid: b, body: { unit_ids: ['D-034', 'D-041'] } }))).state;
  assert.deepEqual(st.requests.map((r) => [r.unit_id, r.status]), [['D-034', '작성됨'], ['D-041', '작성됨']]);
  assert.equal((await call('POST', '/api/demo-session', { sid: main, body: { scenario: 'C' } })).status, 409, '주소 변경 전 C 불가');
  const ch = await ok(call('POST', '/api/changes', { sid: b, body: B.state.scenario.evidence_change }));
  st = ch.state;
  assert.deepEqual(st.groups.find((g) => g.group_id === 'G-034').members, ['D-034', 'D-041']);
  assert.deepEqual(st.checks.filter((c) => c.unit_id === 'G-034' && c.mismatch).map((c) => c.period_ym), ['2026-01', '2026-02', '2026-03']);
  assert.deepEqual([st.checks.find((c) => c.unit_id === 'G-034' && c.period_ym === '2026-06').total_krw, st.checks.find((c) => c.unit_id === 'G-034' && c.period_ym === '2026-06').required], [2255709, '영업임원']);
  assert.deepEqual(ch.result.impact.rechecked, ['PR-001', 'PR-002']);
  assert.ok(st.requests.every((r) => r.status === '재검토 필요'));
  assert.equal(st.source.agencies.find((x) => x.agency_id === 'D-041').address, '고양시 중앙로 128', '원자료 주소는 그대로');
  assert.equal(st.agencies.find((x) => x.agency_id === 'D-041').address, '대전시 중앙로 260', '시연 세션에만 변경 적용');
  assert.equal((await state(main)).agencies.find((x) => x.agency_id === 'D-041').address, '고양시 중앙로 128');
  for (const id of ['PR-001', 'PR-002']) await ok(act(b, id, 'withdraw', { note: '관련자 합산으로 다시 작성' }));
  st = (await ok(call('POST', '/api/requests', { sid: b, body: { unit_ids: ['G-034'] } }))).state;
  assert.deepEqual([req(st, 'PR-003').status, req(st, 'PR-003').required, req(st, 'PR-003').evidence.length], ['소명 대기', '영업임원', 5]);
  const beforeC = await records(b);

  const C = await ok(call('POST', '/api/demo-session', { sid: main, body: { scenario: 'C' } }));
  assert.equal(C.demo_session_id, b, 'C는 B 세션 ID 유지');
  assert.equal(C.state.scenario.id, 'C');
  assert.equal(await records(b), beforeC, 'C 전환은 요청·이력을 바꾸지 않음');
  assert.equal((await call('POST', '/api/session', { body: { session_id: b } })).status, 403);
  assert.equal((await act(b, 'PR-003', 'submit_exec')).status, 409, '증빙 부족은 임원 상신 차단');
  assert.equal((await act(b, 'PR-003', 'exec_approve')).status, 409);
  assert.equal((await act(b, 'PR-003', 'handoff')).status, 409);
  assert.equal((await ok(call('GET', '/api/accounting/inbox', { sid: b }))).count, 0);
  const items = req(C.state, 'PR-003').evidence;
  for (const e of items.slice(0, 4)) await ok(evidence(b, 'PR-003', e.id, '받음'));
  st = (await ok(evidence(b, 'PR-003', items[4].id, '불충분'))).state;
  assert.equal(req(st, 'PR-003').status, '소명 대기');
  assert.equal((await act(b, 'PR-003', 'receive_reply', { note: '회신' })).status, 409, '불충분은 반려가 아닌 제출 차단');
  st = (await ok(evidence(b, 'PR-003', items[4].id, '받음'))).state;
  st = (await ok(act(b, 'PR-003', 'receive_reply', { note: '자료 접수(모의)' }))).state;
  assert.equal(req(st, 'PR-003').status, '회신 확인');
  st = (await ok(act(b, 'PR-003', 'submit_exec'))).state;
  assert.equal(req(st, 'PR-003').status, '임원 승인 대기');
  const beforeReject = st.review_items.filter((x) => !x.done).length;
  st = (await ok(act(b, 'PR-003', 'exec_reject', { note: '주소 공유 근거를 다시 확인해 주세요' }))).state;
  assert.equal(req(st, 'PR-003').status, '반려');
  assert.equal(st.review_items.filter((x) => !x.done).length, beforeReject + 1, '반려가 확인 필요 건수에 반영');
  assert.match(st.review_items.find((x) => x.kind === 'rejection').state, /주소 공유 근거/);
  assert.equal(st.accounting.tasks.length, 0);
  assert.equal((await act(b, 'PR-003', 'handoff')).status, 409, '반려는 인계 차단');
  st = (await ok(act(b, 'PR-003', 'request_more', { note: '주소 공유 자료 보완 요청' }))).state;
  assert.equal(req(st, 'PR-003').status, '소명 대기');
  await ok(evidence(b, 'PR-003', items[4].id, '불충분'));
  assert.equal((await act(b, 'PR-003', 'receive_reply', { note: '재회신' })).status, 409);
  await ok(evidence(b, 'PR-003', items[4].id, '받음'));
  await ok(act(b, 'PR-003', 'receive_reply', { note: '보완 자료 접수(모의)' }));
  await ok(act(b, 'PR-003', 'internal_review', { note: '보완 자료 확인' }));
  st = (await ok(act(b, 'PR-003', 'submit_exec'))).state;
  assert.equal(req(st, 'PR-003').history.filter((h) => h.action === 'submit_exec').length, 2);
  st = (await ok(act(b, 'PR-003', 'exec_approve'))).state;
  assert.equal(req(st, 'PR-003').status, '회계 인계');
  const inbox = await ok(call('GET', '/api/accounting/inbox', { sid: b }));
  assert.deepEqual([inbox.count, inbox.scenario, inbox.items[0].unit_name, inbox.items[0].total_krw], [1, 'C', '한라인상사34·금강상사41', 2255709]);
  st = (await ok(act(b, 'PR-003', 'mock_paid'))).state;
  assert.equal(req(st, 'PR-003').status, '지급 처리 기록(모의)');
  assert.equal((await act(b, 'PR-003', 'mock_paid')).status, 409, '중복 지급 기록 차단');
  const bEvents = await dbRead('SELECT action, note FROM request_events WHERE session_id=$1 AND request_id=$2 ORDER BY id', [b, 'PR-003']);
  assert.ok(bEvents.some((x) => x.action === 'exec_reject' && /주소 공유 근거/.test(x.note)));
  assert.equal(bEvents.filter((x) => x.action === 'handoff').length, 1);
  assert.equal((await dbRead('SELECT count(*)::int n FROM master_changes WHERE session_id=$1', [b]))[0].n, 1);
  assert.equal((await dbRead('SELECT count(*)::int n FROM master_changes WHERE session_id=$1', [main]))[0].n, 0);
  assert.equal(sig(await state(main)), mainSig);
  assert.equal(await records(main), mainRecords, 'B/C 요청·변경·이벤트 내용과 행 수가 업무 세션에 섞이지 않음');
  assert.equal(await srcRows(), src0, 'src_* 원자료 표 MD5 불변');

  const B2 = await ok(call('POST', '/api/demo-session', { sid: main, body: { scenario: 'B' } }));
  assert.deepEqual(B2.ended_previous, [b]);
  assert.equal(B2.state.requests.length, 0);
  assert.equal(B2.state.changes.length, 0, '새 B는 이전 B/C 변경을 이어받지 않음');
  assert.equal((await call('GET', '/api/state', { sid: b })).status, 410);
  assert.equal((await act(b, 'PR-003', 'mock_paid')).status, 410);
  await ok(call('POST', '/api/demo-session/end', { sid: B2.demo_session_id, body: {} }));
  assert.equal((await call('GET', '/api/state', { sid: B2.demo_session_id })).status, 410);
  assert.equal((await call('POST', '/api/session', { body: { session_id: B2.demo_session_id } })).status, 403);
  assert.equal((await state(main)).groups.some((g) => g.group_id === 'G-011'), true, '업무 작업공간 원본 G-011 유지');
  assert.equal(sig(await state(main)), mainSig);
  assert.equal(await records(main), mainRecords);
  assert.equal(await srcRows(), src0);
  await stop(); log = ''; await start();
  assert.equal((await call('GET', '/api/state', { sid: a })).status, 410);
  assert.equal((await call('GET', '/api/state', { sid: b })).status, 410);
  assert.equal(sig(await state(main)), mainSig);
  console.log('test-scenario: A 정상·G-011 시연 제외, B 변경, B→C 반려·재상신, 세션 기록 격리, src_* MD5 불변 통과');
} catch (e) {
  console.error(log.slice(-2000));
  throw e;
} finally {
  if (srv && srv.exitCode === null) await stop();
}
