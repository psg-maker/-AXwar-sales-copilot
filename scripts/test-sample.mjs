// 합성 시험 데이터 회귀 테스트: node scripts/test-sample.mjs (로컬 PostgreSQL 필요)
// 원자료와 무관하게 판정·상태 전이·API 노출 범위가 유지되는지 작은 데이터로 확인한다.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import pg from 'pg';

const DB = process.env.TEST_DATABASE_URL || 'postgres://postgres:w07local@127.0.0.1:55432/w07_sampletest';
const u = new URL(DB);
if (u.hostname !== '127.0.0.1' || u.port !== '55432' || !/test/i.test(u.pathname)) { console.error('로컬 격리 시험 DB만 허용합니다.'); process.exit(1); }
const admin = new pg.Client({ connectionString: Object.assign(new URL(DB), { pathname: '/postgres' }).href });
await admin.connect();
if (!(await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [u.pathname.slice(1)])).rowCount) await admin.query(`CREATE DATABASE "${u.pathname.slice(1)}"`);
await admin.end();
const PORT = 8250 + Math.floor(Math.random() * 50);
const BASE = `http://127.0.0.1:${PORT}`;
const srv = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, DATABASE_URL: DB, PORT: String(PORT), W07_DATASET: 'sample', LLM_API_KEY: '' }, stdio: 'ignore' });
const call = async (method, path, sid, body) => {
  const r = await fetch(BASE + path, { method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-session-id': sid } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};
try {
  for (let i = 0; i < 60; i++) {
    if ((await fetch(BASE + '/api/health').then((r) => r.json()).catch(() => null))?.dataset === 'sample') break;
    await new Promise((r) => setTimeout(r, 250));
  }
  const s = (await call('POST', '/api/session', null, {})).json.state;
  assert.equal(s.dataset, 'sample');
  const june = Object.fromEntries(s.checks.filter((c) => c.period_ym === '2026-06').map((c) => [c.unit_id, [c.total_krw, c.required]]));
  assert.deepEqual(june, { 'G-001': [2_300_000, '영업임원'], 'T-003': [950_000, '영업지원팀'] });
  assert.ok(s.checks.some((c) => c.unit_id === 'G-001' && c.period_ym === '2026-05' && c.mismatch));
  // 노출 범위: 화면이 쓰지 않는 필드는 응답에 없음
  assert.ok(!('payment_date' in s.source.rebates[0]));
  assert.ok(!('matched_ar_id' in s.source.deposits[0]));
  assert.ok(!('matched_ar_id' in s.flags[0]));
  const sid = s.session_id;
  const c = await call('POST', '/api/requests', sid, { unit_ids: ['G-001', 'T-003'] });
  const st = Object.fromEntries(c.json.state.requests.map((r) => [r.unit_id, r.status]));
  assert.deepEqual(st, { 'G-001': '소명 대기', 'T-003': '작성됨' });
  const t3 = c.json.state.requests.find((r) => r.unit_id === 'T-003');
  assert.equal((await call('POST', `/api/requests/${t3.request_id}/actions`, sid, { action: 'team_approve', expected_version: t3.version })).status, 200);
  assert.equal((await call('GET', '/data/w07.json')).status, 404); // 정적 경로로 원본 파일 제공 안 함
  console.log('sample regression OK');
} finally {
  srv.kill();
}
