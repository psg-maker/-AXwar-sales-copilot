// 시연 비콘·중복 의심·타 부서 확인 요청 API 시험(격리된 로컬 테스트 DB). 원자료·운영 DB는 건드리지 않는다.
// 실행: node scripts/test-demo.mjs   (TEST_DATABASE_URL 기본 .../w07_dyntest, 이름에 test 필수)
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { duplicates } from '../server/demo.js';

const DB = process.env.TEST_DATABASE_URL || 'postgres://postgres:w07local@127.0.0.1:55432/w07_dyntest';
if (!/test/i.test(new URL(DB).pathname)) { console.error('테스트 DB 이름에 test가 없어 중단합니다.'); process.exit(1); }

// 탐지 규칙 단위 확인: 같은 식별자 2건 → 의심, 다른 식별자(분할) → 아님, 식별자 없이 모든 값 같음 → 의심, 반려·확인 완료는 제외
const S = (id, ref, amt = 100, due = '2026-07-10', extra = {}) => ({ schedule_id: id, agency_id: 'D-951', period_ym: '2026-06', ref_no: ref, amount_krw: amt, due_date: due, ...extra });
assert.equal(duplicates([S('a', 'R1'), S('b', 'R1')]).length, 1);
assert.equal(duplicates([S('a', 'R1'), S('b', 'R2')]).length, 0, '정상 분할 입금은 중복 아님');
assert.equal(duplicates([S('a', null), S('b', null)]).length, 1);
assert.equal(duplicates([S('a', null), S('b', null, 200)]).length, 0, '식별자 없고 금액 다르면 아님');
assert.equal(duplicates([S('a', 'R1'), S('b', 'R1', 100, '2026-07-10', { status: '반려' })]).length, 0);
assert.equal(duplicates([S('a', 'R1'), S('b', ' r1 ')]).length, 1, '공백·대소문자만 다른 식별자도 같음');

let srv, log = '';
const PORT = 8300 + Math.floor(Math.random() * 40), BASE = `http://127.0.0.1:${PORT}`;
const start = async () => {
  log = '';
  srv = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, DATABASE_URL: DB, PORT: String(PORT), W07_DATASET: '', LLM_API_KEY: '', LLM_MODEL: '', LLM_BASE_URL: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
  srv.stdout.on('data', (b) => (log += b)); srv.stderr.on('data', (b) => (log += b));
  for (let i = 0; i < 120 && !/db ready/.test(log); i++) await new Promise((r) => setTimeout(r, 250));
};
const stop = () => new Promise((r) => { srv.once('exit', r); srv.kill(); });
const call = async (m, p, { sid, body, key } = {}) => { const r = await fetch(BASE + p, { method: m, headers: { 'content-type': 'application/json', ...(sid ? { 'x-session-id': sid } : {}), ...(key ? { 'idempotency-key': key } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, json: await r.json().catch(() => null) }; };
const demo = (sid, body, key) => call('POST', '/api/demo', { sid, body, key });
const session = async () => (await call('POST', '/api/session', { body: {} })).json.state.session_id;

try {
  await start();
  const a = await session(), b = await session();
  const base = (await call('GET', '/api/state', { sid: a })).json.state;
  const sig = (st) => JSON.stringify({ m: st.checks.filter((c) => c.mismatch).map((c) => `${c.unit_id}|${c.period_ym}`), f: st.flags.map((f) => f.deposit_id), n: st.source.rebates.length + st.source.agencies.length + st.source.deposits.length });
  assert.equal(base.demo.duplicates.length, 0, '시연 전 중복 의심 없음');

  // B 조건 변경: 비콘(연속 클릭 3번) → DB에 3건만, 중복 의심 1건(SC-01·SC-02), 분할 SC-03은 제외
  const r1 = await demo(a, { action: 'create' });
  await Promise.all([demo(a, { action: 'create' }), demo(a, { action: 'create' })]);
  const st1 = (await call('GET', '/api/state', { sid: a })).json.state;
  assert.equal(r1.status, 200);
  assert.equal(st1.demo.schedules.length, 3, '연속 클릭에도 3건');
  assert.deepEqual(st1.demo.duplicates.map((d) => d.schedule_ids), [['SC-01', 'SC-02']], '중복 의심은 같은 식별자 2건만');
  // 세션 격리: B 세션에는 시연 기록이 없다. 세션 없이 요청하면 거부
  assert.equal((await call('GET', '/api/state', { sid: b })).json.state.demo.schedules.length, 0, '다른 세션 영향 없음');
  assert.equal((await demo(undefined, { action: 'create' })).status, 401, '세션 없는 요청 거부');
  assert.equal((await demo('00000000-0000-4000-8000-000000000000', { action: 'create' })).status, 401, '없는 세션 거부');
  assert.equal((await demo(a, { action: 'create', extra: 1 })).status, 400, '허용 밖 입력 거부');

  // C 정보 부족 → 보류 → 재요청 → 회신 → 정정
  const key = st1.demo.duplicates[0].key;
  const q1 = await demo(a, { action: 'request', dup_key: key, note: '중복 등록 여부 확인 요청' });
  const q2 = await demo(a, { action: 'request', dup_key: key });
  assert.equal(q2.json.result.existed, true, '같은 중복에 열린 요청은 하나');
  const id = q1.json.result.dept_request_id;
  const step = (s, note = '') => demo(a, { action: 'step', id, step: s, note });
  assert.equal((await step('correct')).status, 409, '회신 전 정정 불가');
  assert.equal((await step('reply_lack', '송장 사본 없음')).json.state.demo.requests[0].status, '증빙 부족');
  assert.equal((await step('hold', '증빙 올 때까지 보류')).json.state.demo.requests[0].status, '보류');
  assert.equal((await step('request_more', '송장 사본 재요청')).json.state.demo.requests[0].status, '확인 대기');
  assert.equal((await step('reply_dup', '동일 송장 이중 등록 확인')).json.state.demo.requests[0].result, '중복 맞음');
  assert.equal((await step('confirm_ok')).status, 409, '중복 맞음 회신에 정상 종결 불가');
  // 같은 처리 식별자로 다시 보내면 한 번만 적용(API 중복 호출)
  const k1 = await demo(a, { action: 'step', id, step: 'correct', note: '이중 등록분 삭제' }, 'corr-1');
  const k2 = await demo(a, { action: 'step', id, step: 'correct', note: '이중 등록분 삭제' }, 'corr-1');
  assert.ok(k2.json.replayed, '멱등 재전송');
  const st2 = k1.json.state;
  assert.equal(st2.demo.requests[0].status, '정정 완료');
  assert.equal(st2.demo.duplicates.length, 0, 'D 정정 후 경고 사라짐');
  assert.deepEqual(st2.demo.schedules.map((s) => s.schedule_id), ['SC-01', 'SC-03']);
  assert.equal(st2.demo.requests[0].history.length, 6, '이력 추적');

  // 정상 분할 회신 경로 + 오류 삭제 후 남은 요청 표시
  await demo(a, { action: 'reset' }); await demo(a, { action: 'create' });
  const k = (await call('GET', '/api/state', { sid: a })).json.state.demo.duplicates[0].key;
  await demo(a, { action: 'request', dup_key: k });
  const del = await demo(a, { action: 'delete_dup' });
  assert.equal(del.json.state.demo.duplicates.length, 0);
  assert.equal(del.json.state.demo.requests[0].status, '취소(근거 해소)', '오류 삭제 시 열린 요청은 자동 취소');
  // 다시 생성해도 예전(취소된) 요청으로는 처리 불가, 새 요청을 만든다
  await demo(a, { action: 'create' });
  assert.equal((await demo(a, { action: 'step', id: 'DR-001', step: 'reply_dup' })).status, 409, '취소된 요청 처리 불가');
  const k3 = (await call('GET', '/api/state', { sid: a })).json.state.demo.duplicates[0].key;
  const nq = await demo(a, { action: 'request', dup_key: k3 });
  assert.equal(nq.json.result.dept_request_id, 'DR-002');
  // 정상 분할 회신 경로: 정상 확인 종결 → 중복 의심에서 제외
  await demo(a, { action: 'step', id: 'DR-002', step: 'reply_split' });
  assert.equal((await demo(a, { action: 'step', id: 'DR-002', step: 'correct' })).status, 409, '정상 분할 회신에 정정 불가');
  const ok2 = await demo(a, { action: 'step', id: 'DR-002', step: 'confirm_ok' });
  assert.equal(ok2.json.state.demo.duplicates.length, 0, '정상 확인 종결 후 경고 없음');

  // 서버 재시작: 시연 기록·요청은 DB에 남는다(원자료는 파일에서 다시 적재)
  await stop(); await start();
  const st3 = (await call('GET', '/api/state', { sid: a })).json.state;
  assert.equal(st3.demo.requests.length, 2, '재시작 후 요청 보존');
  assert.equal(sig(st3), sig(base), '재시작 후 원자료·G-011 탐지 동일');

  // D 초기화(반복): 이 세션 시연 기록·요청만 삭제, 원자료·G-011 그대로, 다른 세션 그대로
  await demo(b, { action: 'create' });
  await demo(a, { action: 'reset' }); const rr = await demo(a, { action: 'reset' });
  assert.equal(rr.status, 200, '반복 초기화');
  assert.equal(rr.json.state.demo.schedules.length + rr.json.state.demo.requests.length, 0);
  assert.equal(sig(rr.json.state), sig(base), '초기화 후 원자료·G-011 탐지 동일');
  assert.equal((await call('GET', '/api/state', { sid: b })).json.state.demo.schedules.length, 3, '다른 세션 시연 기록은 유지');
  await demo(b, { action: 'reset' });
  console.log('demo beacon OK');
} catch (e) { console.error(log.slice(-1500)); throw e; } finally { if (srv && srv.exitCode === null) await stop(); }
