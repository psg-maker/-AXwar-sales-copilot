// A/B 시연 하위 세션 시험(격리된 로컬 테스트 DB). 원자료·운영 DB는 건드리지 않는다.
// 실행: npm run test:scenario   (TEST_DATABASE_URL 기본 .../w07_scntest, 이름에 test 필수. 없으면 먼저 만든다)
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import pg from 'pg';
import { readFileSync } from 'node:fs';

const DB = process.env.TEST_DATABASE_URL || 'postgres://postgres:w07local@127.0.0.1:55432/w07_scntest';
const u = new URL(DB);
if (!/test/i.test(u.pathname)) { console.error('테스트 DB 이름에 test가 없어 중단합니다.'); process.exit(1); }
{ // 테스트 DB 준비(없으면 생성)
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
const open = (st) => st.review_items.filter((x) => !x.done);
// 업무 작업공간·원자료 서명: 원본 행 수와 판정·요청·변경·요청서·이력 수
const sig = (st) => JSON.stringify({ n: [st.source.agencies.length, st.source.rebates.length, st.source.deposits.length], ds: st.dataset, m: st.checks.filter((c) => c.mismatch).map((c) => `${c.unit_id}|${c.period_ym}`), f: st.flags.map((f) => f.deposit_id), r: st.requests.map((r) => `${r.request_id}|${r.status}|${r.version}`), ch: st.changes.length, l: st.letters.length });

try {
  await start();
  const main = (await ok(call('POST', '/api/session', { body: {} }))).state.session_id;
  // 업무 작업공간에 기존 업무 기록 하나(요청 1건)를 만들어 둔다
  const m0 = await state(main);
  const unit = m0.checks.find((c) => c.period_ym === m0.this_month && c.pending_count && c.required === '영업지원팀').unit_id;
  await ok(call('POST', '/api/requests', { sid: main, body: { unit_ids: [unit] } }));
  const mainSig = sig(await state(main));
  const srcRows = async () => { const c = new pg.Client({ connectionString: DB }); await c.connect(); const r = (await c.query("SELECT (SELECT md5(string_agg(row::text, ',' ORDER BY agency_id)) FROM src_agencies) a, (SELECT md5(string_agg(row::text, ',' ORDER BY rebate_id)) FROM src_rebates) b, (SELECT md5(string_agg(row::text, ',' ORDER BY deposit_id)) FROM src_deposits) d")).rows[0]; await c.end(); return JSON.stringify(r); };
  const src0 = await srcRows();

  // 입력 검증
  assert.equal((await call('POST', '/api/demo-session', { sid: main, body: { scenario: 'Z' } })).status, 400);
  assert.equal((await call('POST', '/api/demo-session', { body: { scenario: 'A' } })).status, 401, '부모 작업공간 없이 시작 불가');

  // ---------- A: 정상 업무 ----------
  const A = await ok(call('POST', '/api/demo-session', { sid: main, body: { scenario: 'A' } }));
  const a = A.demo_session_id;
  assert.notEqual(a, main);
  assert.equal(A.state.scenario.id, 'A');
  assert.match(A.state.dataset, /^demo-A$/);
  assert.ok(A.state.source.agencies.every((x) => /가상/.test(x.agency_name)), 'A는 가상 거래처만');
  const aCheck = (st) => {
    assert.equal(st.checks.filter((c) => c.mismatch).length, 0, 'A 과거 불일치 0');
    assert.equal(st.flags.length, 0, 'A 입금 계좌 정황 0');
    assert.equal(open(st).length, 0, 'A 미해결 확인 항목 0');
  };
  aCheck(A.state);
  assert.equal((await call('POST', '/api/demo-session', { sid: a, body: { scenario: 'B' } })).status, 403, '시연 안에서 시연 시작 불가');
  assert.equal((await call('POST', '/api/reset', { sid: a, body: {} })).status, 409, '시연은 초기화 대신 종료');
  assert.equal((await call('POST', '/api/demo', { sid: a, body: { action: 'create' } })).status, 409, '비콘 시연 혼합 차단');
  const made = await ok(call('POST', '/api/requests', { sid: a, body: { bulk: 'team' } }));
  assert.deepEqual(made.result.created, ['PR-001', 'PR-002', 'PR-003']);
  let st = made.state;
  assert.ok(st.requests.every((r) => r.status === '작성됨'));
  assert.equal(st.accounting.blocked.length, 3, '승인 전에는 회계 인계 차단');
  assert.equal((await act(a, 'PR-001', 'handoff')).status, 409, '승인 전 인계 거부');
  st = (await ok(call('POST', '/api/requests/batch', { sid: a, body: { action: 'team_approve', request_ids: ['PR-001', 'PR-002', 'PR-003'], note: '일괄 승인' } }))).state;
  // 시연: 팀 전결 승인과 같은 트랜잭션에서 회계팀 자동 인계(별도 인계 조작 없음)
  assert.ok(st.requests.every((r) => r.status === '회계 인계'), '팀 승인과 함께 자동 인계');
  assert.deepEqual(st.requests[0].history.slice(-2).map((h) => [h.action, h.to]), [['team_approve', '승인'], ['handoff', '회계 인계']]);
  assert.ok(st.requests[0].history.slice(-2).every((h) => h.note.startsWith('[시연]')), '시연 처리 표시');
  assert.equal(st.accounting.ready.length, 0);
  assert.equal(st.accounting.tasks.length, 3, '승인 후 회계 업무 생성');
  assert.equal((await act(a, 'PR-001', 'team_approve')).status, 409, '같은 승인 재요청 거부');
  assert.equal((await act(a, 'PR-001', 'handoff')).status, 409, '이미 인계된 요청 재인계 거부');
  assert.equal((await call('POST', '/api/requests/batch', { sid: a, body: { action: 'handoff', request_ids: ['PR-001', 'PR-002', 'PR-003'] } })).status, 409, '일괄 인계 경로도 중복 인계 거부');
  assert.equal((await state(a)).accounting.tasks.length, 3, '중복 요청 뒤에도 요청당 인계 1건');
  assert.ok(st.accounting.tasks.every((t) => t.payees.length === 1 && t.payees[0].account.startsWith('시연 ')));
  st = (await ok(call('POST', '/api/requests/batch', { sid: a, body: { action: 'mock_paid', request_ids: ['PR-001', 'PR-002', 'PR-003'] } }))).state;
  assert.ok(st.requests.every((r) => r.status === '지급 처리 기록(모의)'));
  aCheck(st);
  assert.equal(sig(await state(main)), mainSig, 'A 처리 후 업무 작업공간 불변');

  // ---------- B: 조건 변경·정보 부족 (A는 자동 종료) ----------
  const B = await ok(call('POST', '/api/demo-session', { sid: main, body: { scenario: 'B' } }));
  const b = B.demo_session_id;
  assert.deepEqual(B.ended_previous, [a], '새 시연 시작 시 이전 시연 종료');
  assert.equal((await call('GET', '/api/state', { sid: a })).status, 410, '종료된 A 접근 거부');
  // 410은 브라우저가 임의 캐시할 수 있다 → 같은 URL의 업무 작업공간 조회까지 410이 되지 않게 no-store 필수
  assert.equal((await fetch(`${BASE}/api/state`, { headers: { 'x-session-id': a } })).headers.get('cache-control'), 'no-store');
  assert.equal((await act(a, 'PR-001', 'mock_failed', { note: 'x' })).status, 410, '종료된 A 쓰기 거부');
  assert.equal((await call('POST', '/api/copilot', { sid: a, body: { question: '지급 대상 보여줘' } })).status, 410, '종료된 A 코파일럿 거부');
  assert.equal((await call('POST', '/api/session', { body: { session_id: a } })).status, 403, '종료된 시연을 업무 작업공간으로 복원 거부');
  assert.equal((await call('POST', '/api/session', { body: { session_id: b } })).status, 403, '진행 중 시연도 업무 작업공간으로 복원 거부');
  st = B.state;
  assert.equal(st.requests.length, 0, 'B는 A의 요청과 섞이지 않음');
  assert.equal(st.groups.length, 0, '증빙 전: 대표자만 같아 관련자 아님');
  assert.deepEqual(st.checks.filter((c) => c.period_ym === '2026-06').map((c) => c.required), ['영업지원팀', '영업지원팀']);
  assert.equal(open(st).length, 0);
  st = (await ok(call('POST', '/api/requests', { sid: b, body: { unit_ids: ['D-961', 'D-962'] } }))).state;
  assert.deepEqual(st.requests.map((r) => [r.request_id, r.status, r.required]), [['PR-001', '작성됨', '영업지원팀'], ['PR-002', '작성됨', '영업지원팀']]);
  // 관련자 증빙 접수(모의): 기존 정보 변경 API
  const ch = await ok(call('POST', '/api/changes', { sid: b, body: { agency_id: 'D-962', field: 'address', new_value: '시연시 중앙로 61', effective_date: '2026-05-01', changed_by: '영업지원팀(시연)', reason: '관련자 증빙 접수(모의)' } }));
  st = ch.state;
  assert.deepEqual(st.groups.map((g) => [g.group_id, g.members.join('·')]), [['G-961', 'D-961·D-962']]);
  const jun = st.checks.find((c) => c.unit_id === 'G-961' && c.period_ym === '2026-06');
  assert.equal(jun.total_krw, 2700000); assert.equal(jun.required, '영업임원', '그룹 합산 → 임원 승인');
  assert.ok(st.checks.find((c) => c.unit_id === 'G-961' && c.period_ym === '2026-05').mismatch, '과거 승인 불일치 드러남');
  assert.deepEqual(ch.result.impact.rechecked, ['PR-001', 'PR-002'], '판정 변경 → 재검토');
  assert.ok(st.requests.every((r) => r.status === '재검토 필요'));
  assert.ok(st.requests.every((r) => r.history.at(-1).note.startsWith('[시연]')), '자동 재검토 이력도 시연 표시');
  assert.equal(st.accounting.blocked.length, 2);
  for (const id of ['PR-001', 'PR-002']) await ok(act(b, id, 'withdraw', { note: '관련자 합산으로 다시 작성' }));
  st = (await ok(call('POST', '/api/requests', { sid: b, body: { unit_ids: ['G-961'] } }))).state;
  let r3 = req(st, 'PR-003');
  assert.equal(r3.status, '소명 대기'); assert.equal(r3.required, '영업임원');
  assert.deepEqual(r3.evidence.map((e) => e.kind), ['address', 'address', 'rep', 'rep', 'past']);
  const items = (s) => Object.fromEntries(s.review_items.map((x) => [x.kind, x]));
  assert.match(items(st).evidence.state, /^미해결 · 증빙 부족\(5\/5/);
  assert.match(items(st).past.state, /^미해결/);
  assert.equal((await act(b, 'PR-003', 'handoff')).status, 409, '증빙 부족 → 인계 차단');
  assert.equal(st.accounting.blocked.find((x) => x.request_id === 'PR-003').reason, '증빙 부족(소명 회신 전)');
  // 증빙 부족 → 보류(소명 대기 유지) → 재요청(요청서) → 모의 회신
  for (const e of r3.evidence.slice(0, 4)) await ok(evidence(b, 'PR-003', e.id, '받음'));
  st = (await ok(evidence(b, 'PR-003', 'past-0', '불충분'))).state;
  assert.equal(req(st, 'PR-003').status, '소명 대기');
  assert.match(req(st, 'PR-003').blocked_reasons[0], /필수 증빙 1건/);
  assert.equal((await act(b, 'PR-003', 'receive_reply', { note: '회신' })).status, 409, '증빙 부족이면 회신 확인 불가');
  assert.match(items(st).evidence.state, /증빙 부족\(1\/5/);
  await ok(call('POST', '/api/letters', { sid: b, body: { agency_id: 'D-961', body: '[시연] 승인 당시 근거 자료 보완 요청' } }));
  st = (await ok(evidence(b, 'PR-003', 'past-0', '받음'))).state;
  assert.match(items(st).evidence.state, /^담당자 검토 필요/, '증빙 충족 → 담당자 검토 필요(완료 아님)');
  assert.equal(items(st).evidence.done, false);
  st = (await ok(act(b, 'PR-003', 'receive_reply', { note: '모의 회신: 임대차계약서·승인 당시 자료 접수' }))).state;
  assert.equal(req(st, 'PR-003').status, '회신 확인');
  assert.match(items(st).evidence.state, /^담당자 검토 필요/);
  // 과거 불일치는 사후 검토 근거 없이는 완료가 아님(내부 검토만으로 해결 안 됨)
  st = (await ok(act(b, 'PR-003', 'internal_review', { note: '주소 공유 확인, 합산 대상 유지', cause: '자료 분산' }))).state;
  assert.equal(items(st).evidence.done, true);
  assert.equal(items(st).past.done, false, '사후 검토 기록 전 과거 불일치 미해결');
  assert.equal((await call('POST', '/api/requests/PR-003/post-review', { sid: b, body: { note: '' } })).status, 400);
  assert.equal((await call('POST', '/api/requests/PR-001/post-review', { sid: b, body: { note: 'x' } })).status, 409, '취소된 요청에 사후 검토 불가');
  assert.equal((await call('POST', '/api/requests/PR-001/post-review', { sid: main, body: { note: 'x' } })).status, 409, '업무 작업공간에서는 사후 검토 기록 불가');
  st = (await ok(call('POST', '/api/requests/PR-003/post-review', { sid: b, body: { note: '2026-05 승인 당시 그룹 합산 미확인 확인, 재발 방지 안내' } }))).state;
  assert.equal(items(st).past.done, true);
  assert.equal(open(st).length, 0);
  assert.ok(st.checks.find((c) => c.unit_id === 'G-961' && c.period_ym === '2026-05').mismatch, '과거 불일치 기록 자체는 그대로');
  assert.ok(req(st, 'PR-003').history.some((h) => h.action === 'post_review'), '처리 이력 보존');
  // 임원 승인 대기 → 인계 차단, 승인 후 회계 업무 생성
  assert.equal((await act(b, 'PR-003', 'team_approve')).status, 409, '임원 대상은 팀 승인 불가');
  st = (await ok(act(b, 'PR-003', 'submit_exec'))).state;
  assert.equal(st.accounting.blocked.find((x) => x.request_id === 'PR-003').reason, '임원 승인 대기');
  assert.equal((await act(b, 'PR-003', 'handoff')).status, 409, '임원 승인 대기 → 인계 차단');
  st = (await ok(act(b, 'PR-003', 'exec_approve'))).state;
  assert.equal(st.accounting.ready.length, 0, '임원 승인과 함께 자동 인계');
  assert.deepEqual(st.accounting.tasks[0].payees.map((p) => p.agency_id), ['D-961', 'D-962'], '승인 후 회계 업무 생성');
  st = (await ok(act(b, 'PR-003', 'mock_paid'))).state;
  r3 = req(st, 'PR-003');
  assert.equal(r3.status, '지급 처리 기록(모의)');
  // 작성(소명 대기) + 증빙 6번(상태 유지) → 회신 확인 → 내부 검토 완료 → 사후 검토(상태 유지) → 임원 승인 대기 → 승인 → 회계 인계 → 모의 지급 기록
  assert.deepEqual(r3.history.map((h) => h.to), [...Array(7).fill('소명 대기'), '회신 확인', '내부 검토 완료', '내부 검토 완료', '임원 승인 대기', '승인', '회계 인계', '지급 처리 기록(모의)']);
  assert.ok(r3.history.slice(1).every((h) => h.note.startsWith('[시연]')), '시연 처리 이력 표시');

  // 코파일럿: 시연 세션 상태로 근거를 고른다(LLM 없이 규칙 답변). 원자료 G-011이 섞이지 않는다.
  const cp = await ok(call('POST', '/api/copilot', { sid: b, body: { question: 'D-962는 왜 임원 승인이 필요해?' } }));
  assert.equal(cp.target, 'D-962 (G-961)');
  assert.match(cp.answer, /G-961/); assert.match(cp.answer, /영업임원/);
  assert.doesNotMatch(JSON.stringify(cp), /G-011|D-011|D-024/, '원자료 사례와 혼합 없음');
  const cpMain = await ok(call('POST', '/api/copilot', { sid: main, body: { question: 'D-962는 왜 임원 승인이 필요해?' } }));
  assert.doesNotMatch(JSON.stringify(cpMain.facts), /G-961/, '업무 작업공간 코파일럿에는 시연 그룹 없음');

  // B 변형: 내부 검토 없이 임원 상신 → 승인·인계 후에도 '지급 요청 화면에서 관리'(완료 아님), 증빙 모두 접수 시 차단 사유
  const B2 = (await ok(call('POST', '/api/demo-session', { sid: main, body: { scenario: 'B' } }))).demo_session_id;
  assert.equal((await call('GET', '/api/state', { sid: b })).status, 410, '두 번째 B 시작으로 첫 B 종료');
  await ok(call('POST', '/api/changes', { sid: B2, body: B.state.scenario.evidence_change }));
  st = (await ok(call('POST', '/api/requests', { sid: B2, body: { unit_ids: ['G-961'] } }))).state;
  assert.equal(st.requests.length, 1, '두 번째 B는 첫 B의 요청과 섞이지 않음');
  for (const e of req(st, 'PR-001').evidence) st = (await ok(evidence(B2, 'PR-001', e.id, '받음'))).state;
  assert.equal(st.accounting.blocked[0].reason, '증빙 모두 접수 · 회신 확인 전');
  await ok(act(B2, 'PR-001', 'receive_reply', { note: '모의 회신' }));
  st = (await ok(act(B2, 'PR-001', 'submit_exec'))).state;
  assert.match(items(st).evidence.state, /^지급 요청 화면에서 관리/);
  st = (await ok(act(B2, 'PR-001', 'exec_approve'))).state;
  assert.match(items(st).evidence.state, /^지급 요청 화면에서 관리/, '상신 이후에도 관리 위치 유지');
  assert.equal(items(st).evidence.done, false);
  assert.equal(items(st).past.done, false, '사후 검토 없이 과거 불일치 미해결');
  await ok(call('POST', '/api/demo-session/end', { sid: B2, body: {} }));

  // ---------- C: 원자료 G-011과 같은 수치의 가상 재현 ----------
  const raw = JSON.parse(readFileSync(new URL('../server/data/w07.json', import.meta.url), 'utf8')); // 읽기 전용 대조
  const G11 = ['D-011', 'D-024', 'D-037'];
  const C = await ok(call('POST', '/api/demo-session', { sid: main, body: { scenario: 'C' } }));
  const cs = C.demo_session_id;
  st = C.state;
  const rebKey = (r) => [r.agency_id, r.period_ym, r.rebate_amount_krw, r.sales_performance_krw, r.approval_status, r.approver].join('|');
  const depKey = (d) => [d.agency_id, d.deposit_date, d.amount_krw].join('|');
  assert.deepEqual(st.source.rebates.map(rebKey).sort(), raw.rebates.filter((r) => G11.includes(r.agency_id)).map(rebKey).sort(), 'C 장려금 18건 = 원자료 G-011');
  assert.deepEqual(st.source.deposits.map(depKey).sort(), raw.deposits.filter((d) => G11.includes(d.agency_id)).map(depKey).sort(), 'C 입금 4건 = 원자료 G-011');
  assert.ok(st.source.agencies.every((x) => /가상/.test(x.agency_name) && !raw.agencies.some((o) => o.agency_name === x.agency_name || o.bank_account_no === x.bank_account_no || o.representative_name === x.representative_name)), 'C 상호·대표자·계좌는 가상');
  assert.deepEqual(st.groups.map((g) => [g.group_id, g.members.join('·')]), [['G-011', 'D-011·D-024·D-037']]);
  const cJun = st.checks.find((c) => c.unit_id === 'G-011' && c.period_ym === '2026-06');
  const mJun = (await state(main)).checks.find((c) => c.unit_id === 'G-011' && c.period_ym === '2026-06');
  assert.deepEqual([cJun.total_krw, cJun.pending_count, cJun.required], [3888097, 3, '영업임원']);
  assert.deepEqual([mJun.total_krw, mJun.pending_count, mJun.required], [cJun.total_krw, cJun.pending_count, cJun.required], '원본과 같은 6월 판정');
  assert.deepEqual(st.checks.filter((c) => c.mismatch).map((c) => c.period_ym), ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05']);
  assert.deepEqual(st.flags.map((f) => f.agency_id), ['D-024', 'D-024'], '입금 계좌 정황 2건');
  st = (await ok(call('POST', '/api/requests', { sid: cs, body: { unit_ids: ['G-011'] } }))).state;
  const rc = req(st, 'PR-001');
  assert.deepEqual([rc.status, rc.required, rc.total_krw], ['소명 대기', '영업임원', 3888097]);
  assert.equal(st.accounting.tasks.length, 0, '승인 전 회계 인계 0건');
  // 가상 ERP 수신함 API(계약 §1): 시연 세션만, 읽기 전용, no-store
  const inbox = (sid) => call('GET', '/api/accounting/inbox', { sid });
  const ib0 = await ok(inbox(cs));
  assert.deepEqual([ib0.count, ib0.items.length, ib0.scenario, ib0.session_id], [0, 0, 'C', cs], '승인 전 수신함 0건');
  assert.equal((await fetch(`${BASE}/api/accounting/inbox`, { headers: { 'x-session-id': cs } })).headers.get('cache-control'), 'no-store');
  const ibMain = await inbox(main);
  assert.deepEqual([ibMain.status, ibMain.json.error], [409, 'DEMO_ONLY'], '업무 작업공간은 수신함 없음');
  assert.equal((await inbox(undefined)).status, 401);
  assert.equal((await act(cs, 'PR-001', 'exec_approve')).status, 409, '소명 미비 → 승인·인계 차단');
  for (const e of rc.evidence) await ok(evidence(cs, 'PR-001', e.id, '받음'));
  await ok(act(cs, 'PR-001', 'receive_reply', { note: '모의 회신' }));
  st = (await ok(act(cs, 'PR-001', 'submit_exec'))).state;
  assert.equal(st.accounting.tasks.length, 0, '임원 승인 대기 → 인계 0건');
  const ver = req(st, 'PR-001').version;
  const both = await Promise.all([1, 2].map(() => act(cs, 'PR-001', 'exec_approve', { expected_version: ver })));
  assert.deepEqual(both.map((x) => x.status).sort(), [200, 409], '동시 승인 2회 → 1회만 성공');
  st = await state(cs);
  assert.equal(st.accounting.tasks.length, 1, '임원 승인 후 별도 조작 없이 인계 1건');
  const ib1 = await ok(inbox(cs));
  assert.equal(ib1.count, 1, '임원 승인 후 수신함 1건');
  const it = ib1.items[0];
  assert.deepEqual([it.request_id, it.unit_id, it.unit_name, it.total_krw, it.required, it.status, it.approved_action], ['PR-001', 'G-011', '한결상사·두리상사·미르상사', 3888097, '영업임원', '회계 인계', 'exec_approve']);
  assert.ok(!Number.isNaN(Date.parse(it.handed_off_at)));
  assert.deepEqual(it.members.map((m) => m.name), ['한결상사(가상)', '두리상사(가상)', '미르상사(가상)']);
  assert.deepEqual(it.payees.map((x) => [x.name, x.amount_krw]), [['한결상사(가상)', 1373515], ['두리상사(가상)', 1189046], ['미르상사(가상)', 1325536]]);
  assert.deepEqual(st.accounting.tasks[0].payees.map((x) => [x.agency_id, Number(x.amount_krw)]), [['D-011', 1373515], ['D-024', 1189046], ['D-037', 1325536]]);
  {
    const c = new pg.Client({ connectionString: DB }); await c.connect();
    const ev = (await c.query("SELECT action, count(*)::int n FROM request_events WHERE session_id = $1 AND action IN ('exec_approve','handoff') GROUP BY action ORDER BY action", [cs])).rows;
    await c.end();
    assert.deepEqual(ev, [{ action: 'exec_approve', n: 1 }, { action: 'handoff', n: 1 }], '승인·인계 이벤트 각 1건');
  }
  st = (await ok(act(cs, 'PR-001', 'mock_paid'))).state;
  assert.equal(req(st, 'PR-001').status, '지급 처리 기록(모의)');
  const cpC = await ok(call('POST', '/api/copilot', { sid: cs, body: { question: 'G-011 6월 합계 얼마야?' } }));
  assert.match(cpC.answer, /한결상사/); assert.doesNotMatch(JSON.stringify(cpC), /금강상사|성일상사|대륙상사|박상현/, 'C 코파일럿에 원본 상호 없음');
  const cpM = await ok(call('POST', '/api/copilot', { sid: main, body: { question: 'G-011 6월 합계 얼마야?' } }));
  assert.doesNotMatch(JSON.stringify(cpM), /한결상사|두리상사|미르상사|윤가온/, '업무 작업공간 코파일럿에 C 상호 없음');
  // 인계 상태 질문: 규칙 답변(LLM 없음), 상태는 서버 요청 기록, 인계 ≠ 지급
  const cpH = await ok(call('POST', '/api/copilot', { sid: cs, body: { question: 'G-011 회계팀에 넘어갔어?' } }));
  assert.equal(cpH.intent, 'handoff'); assert.equal(cpH.source, 'rules');
  assert.match(cpH.answer, /회계 인계된 요청은 1개/); assert.match(cpH.answer, /지급 처리 기록\(모의\)/); assert.match(cpH.answer, /지급 완료가 아닙니다/);
  assert.equal((await ok(inbox(cs))).items[0].status, '지급 처리 기록(모의)', '수신함 상태도 갱신');
  await ok(call('POST', '/api/demo-session/end', { sid: cs, body: {} }));
  assert.equal((await inbox(cs)).status, 410, '종료된 시연 수신함 거부');

  // 격리: 다른 업무 작업공간은 B 상태를 보지 못하고, 업무 작업공간·원자료는 불변
  const other = (await ok(call('POST', '/api/session', { body: {} }))).state;
  assert.equal(other.requests.length, 0); assert.equal(other.scenario, null);
  assert.equal(sig(await state(main)), mainSig, 'B 처리 후 업무 작업공간 불변');
  assert.equal((await state(main)).scenario, null);
  // 종료: 접근 차단, 업무 작업공간 ID·상태 유지, 종료 기록 보존
  // b는 두 번째 B 시작 때, B2는 명시적 종료로 끝났다. 다시 종료해도 410
  assert.equal((await call('POST', '/api/demo-session/end', { sid: b, body: {} })).status, 410);
  assert.equal((await call('POST', '/api/demo-session/end', { sid: B2, body: {} })).status, 410);
  assert.equal((await call('GET', '/api/state', { sid: b })).status, 410);
  assert.equal((await call('POST', '/api/demo-session/end', { sid: main, body: {} })).status, 403, '업무 작업공간은 종료 불가');
  const restored = await ok(call('POST', '/api/session', { body: { session_id: main } }));
  assert.equal(restored.restored, true); assert.equal(restored.state.session_id, main, '종료 후 업무 작업공간 ID 보존');
  assert.equal(sig(restored.state), mainSig);
  const c = new pg.Client({ connectionString: DB }); await c.connect();
  const kept = (await c.query('SELECT s.ended_at IS NOT NULL ended, (SELECT count(*)::int FROM request_events e WHERE e.session_id = s.session_id) events FROM sessions s WHERE session_id = ANY($1) ORDER BY scenario', [[a, b]])).rows;
  await c.end();
  assert.ok(kept.length === 2 && kept.every((x) => x.ended && x.events > 0), '종료 기록·처리 이력 보존');
  assert.equal(await srcRows(), src0, '원자료 표 불변');

  // 재기동 후에도 종료 상태 유지
  await stop(); log = ''; await start();
  assert.equal((await call('GET', '/api/state', { sid: a })).status, 410);
  assert.equal(sig(await state(main)), mainSig);
  console.log('test-scenario: 모두 통과 (A 팀 전결 정상 흐름·C 관련 거래처 합산·임원 결재·B 증빙 기록 후 관련자 합산·자동 인계·회계 영향·종료·복원 거부·격리·원자료 불변)');
} catch (e) {
  console.error(log.slice(-2000));
  throw e;
} finally {
  if (srv && srv.exitCode === null) await stop();
}
