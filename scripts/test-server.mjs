// 서버 API 통합 테스트: node scripts/test-server.mjs
// 필요: 로컬 PostgreSQL(DATABASE_URL), server/data/w07.json(원본 파생, 로컬 전용). 서버를 자식 프로세스로 띄워 HTTP로 검증한다.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { relatedGroups, monthlyChecks } from '../public/rules.js';

// 가짜 LLM(로컬): 질문에 '실패'가 있으면 500, 아니면 사실 표에 없는 숫자를 섞은 문장을 돌려준다. 외부 유료 호출 없음.
const fake = createServer((req, res) => {
  if (req.method === 'GET') { res.writeHead(req.url.endsWith('/models/fake-model') ? 200 : 404, { 'content-type': 'application/json' }); return res.end('{"id":"fake-model"}'); }
  let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => {
    const fail = JSON.parse(b).messages[1].content.includes('실패');
    res.writeHead(fail ? 500 : 200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ model: 'fake-model', usage: { prompt_tokens: 321, completion_tokens: 45 }, choices: [{ message: { content: '세 거래처를 합하면 3,888,097원이라 영업임원 승인 대상입니다. 참고 9,999,999원.' } }] }));
  });
}).listen(0, '127.0.0.1');
await new Promise((r) => fake.on('listening', r));
const LLM_ENV = { LLM_API_KEY: 'test-key', LLM_MODEL: 'fake-model', LLM_BASE_URL: `http://127.0.0.1:${fake.address().port}/v1` };

const DB = process.env.DATABASE_URL || 'postgres://postgres:w07local@127.0.0.1:55432/w07';
const PORT = 8190 + Math.floor(Math.random() * 50);
const BASE = `http://127.0.0.1:${PORT}`;
const srv = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, DATABASE_URL: DB, PORT: String(PORT), W07_DATASET: '', ...LLM_ENV }, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
srv.stdout.on('data', (d) => (log += d));
srv.stderr.on('data', (d) => (log += d));

async function call(method, path, { sid, body, key } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (sid) headers['x-session-id'] = sid;
  if (key) headers['idempotency-key'] = key;
  const r = await fetch(BASE + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
}
const reqOf = (state, unit) => state.requests.find((r) => r.unit_id === unit && r.status !== '취소');

try {
  for (let i = 0; i < 60; i++) {
    const h = await fetch(BASE + '/api/health').then((r) => r.json()).catch(() => null);
    if (h?.ok) break;
    await new Promise((r) => setTimeout(r, 250));
  }

  // 1. 세션 발급 + 서버 판정 = rules.js 직접 계산(골든)
  const s1 = await call('POST', '/api/session', { body: {} });
  assert.equal(s1.status, 200);
  const sid = s1.json.state.session_id;
  let st = s1.json.state;
  assert.equal(st.dataset, 'original', 'server/data/w07.json(원본 파생)이 필요합니다');
  const d = JSON.parse(readFileSync(new URL('../server/data/w07.json', import.meta.url), 'utf8'));
  const golden = monthlyChecks(d.agencies, d.rebates);
  const gid = relatedGroups(d.agencies).groupOf.get('D-024').group_id;
  assert.equal(gid, 'G-011');
  assert.deepEqual(st.checks.map((c) => [c.unit_id, c.period_ym, c.total_krw, c.required]), golden.map((c) => [c.unit_id, c.period_ym, c.total_krw, c.required]));
  const g = st.checks.filter((c) => c.unit_id === 'G-011');
  assert.equal(g.filter((c) => c.period_ym <= '2026-05').reduce((s, c) => s + c.total_krw, 0), 22_238_349);
  assert.equal(g.find((c) => c.period_ym === '2026-06').total_krw, 3_888_097);

  // 2. 신뢰 경계: 판정 필드를 보내면 400
  const bad = await call('POST', '/api/requests', { sid, body: { unit_ids: ['G-011'], total_krw: 1 } });
  assert.equal(bad.status, 400);
  assert.equal(bad.json.error, 'BAD_INPUT');
  const bad2 = await call('POST', '/api/requests/PR-001/actions', { sid, body: { action: 'handoff', status: '승인' } });
  assert.equal(bad2.status, 400);

  // 3. 요청 생성(멱등 키 재전송 시 같은 결과, 중복 생성 없음)
  const c1 = await call('POST', '/api/requests', { sid, body: { unit_ids: ['G-011'] }, key: 'k-create-1' });
  const c2 = await call('POST', '/api/requests', { sid, body: { unit_ids: ['G-011'] }, key: 'k-create-1' });
  assert.equal(c1.status, 200);
  assert.equal(c2.json.replayed, true);
  assert.equal(c2.json.state.requests.length, 1);
  const mismatch = await call('POST', '/api/requests', { sid, body: { unit_ids: ['D-001'] }, key: 'k-create-1' });
  assert.equal(mismatch.status, 422);
  const dup = await call('POST', '/api/requests', { sid, body: { unit_ids: ['G-011'] } });
  assert.equal(dup.json.result.created.length, 0); // 같은 장려금은 한 요청에만
  st = c1.json.state;
  let pr = reqOf(st, 'G-011');
  assert.equal(pr.status, '소명 대기');
  assert.equal(pr.required, '영업임원');
  assert.deepEqual(pr.allowed_actions.map((a) => a.action), []); // 회신 전에는 할 수 있는 처리 없음
  assert.match(pr.blocked_reasons[0], /필수 증빙 8건/);

  // 4. 회신 전 상신 409 RULE_BLOCKED
  const early = await call('POST', `/api/requests/${pr.request_id}/actions`, { sid, body: { action: 'submit_exec' } });
  assert.equal(early.status, 409);
  assert.equal(early.json.error, 'RULE_BLOCKED');

  // 5. 증빙 접수 → 보류 해제. 오래된 버전으로 처리하면 STALE
  const v0 = pr.version;
  for (const e of pr.evidence) {
    const r = await call('PATCH', `/api/requests/${pr.request_id}/evidence/${e.id}`, { sid, body: { status: '받음' } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    st = r.json.state;
  }
  const stale = await call('POST', `/api/requests/${pr.request_id}/actions`, { sid, body: { action: 'receive_reply', note: '회신', expected_version: v0 } });
  assert.equal(stale.status, 409);
  assert.equal(stale.json.error, 'STALE');
  pr = reqOf(st, 'G-011');
  const rr = await call('POST', `/api/requests/${pr.request_id}/actions`, { sid, body: { action: 'receive_reply', note: '주소 공유: 동일 건물 임차', expected_version: pr.version } });
  assert.equal(rr.status, 200);
  assert.equal(reqOf(rr.json.state, 'G-011').status, '회신 확인');
  const noTeam = await call('POST', `/api/requests/${pr.request_id}/actions`, { sid, body: { action: 'team_approve' } });
  assert.equal(noTeam.status, 409); // 임원 대상은 팀 승인 불가

  // 6. 팀 대상 일괄 요청 → 일괄 승인 → 일괄 인계, 다시 인계하면 전부 취소(원자성)
  const bulk = await call('POST', '/api/requests', { sid, body: { bulk: 'team' } });
  assert.equal(bulk.json.result.created.length, 37);
  const teamIds = bulk.json.state.requests.filter((r) => r.required === '영업지원팀').map((r) => r.request_id);
  const ap = await call('POST', '/api/requests/batch', { sid, body: { action: 'team_approve', request_ids: teamIds, note: '일괄 승인' } });
  assert.equal(ap.status, 200);
  const ho = await call('POST', '/api/requests/batch', { sid, body: { action: 'handoff', request_ids: teamIds } });
  assert.equal(ho.status, 200);
  const ho2 = await call('POST', '/api/requests/batch', { sid, body: { action: 'handoff', request_ids: [teamIds[0], pr.request_id] } });
  assert.equal(ho2.status, 409);
  assert.equal(ho2.json.error, 'BATCH_FAILED');
  assert.equal(ho2.json.failures.length, 2);
  st = (await call('GET', '/api/state', { sid })).json.state;
  assert.equal(st.requests.filter((r) => r.status === '회계 인계').length, 37);
  assert.ok(st.requests.find((r) => r.request_id === teamIds[0]).payees.length >= 1);

  // 7. 정정: D-037 계좌 변경(3월 소급) → G-011 요청 재검토, 사후 검토 9건, 처리 시점 재계산
  const ch = await call('POST', '/api/changes', { sid, body: { agency_id: 'D-037', field: 'bank_account_no', new_value: '신한 100-20-300400', effective_date: '2026-03-01', changed_by: '영업지원팀 담당자', reason: '시험' } });
  assert.equal(ch.status, 200, JSON.stringify(ch.json));
  assert.deepEqual(ch.json.result.impact.rechecked, [pr.request_id]);
  assert.equal(ch.json.result.impact.post_review.length, 9);
  assert.equal(reqOf(ch.json.state, 'G-011').status, '재검토 필요');
  const blocked = await call('POST', `/api/requests/${pr.request_id}/actions`, { sid, body: { action: 'submit_exec' } });
  assert.equal(blocked.status, 409);
  const wd = await call('POST', `/api/requests/${pr.request_id}/actions`, { sid, body: { action: 'withdraw', note: '새 판정으로 재작성' } });
  assert.equal(wd.status, 200);
  const re = await call('POST', '/api/requests', { sid, body: { unit_ids: ['G-011', 'D-037'] } });
  assert.equal(re.json.result.created.length, 2); // 취소 후 같은 장려금으로 다시 요청 가능

  // 7-1. 코파일럿: 사실은 서버 판정, LLM은 설명만. 숫자 경고·실패 시 규칙 답변·쓰기 요청 거절
  const why = await call('POST', '/api/copilot', { sid, body: { question: 'D-011은 왜 임원 승인이 필요해?' } });
  assert.equal(why.status, 200);
  assert.equal(why.json.source, 'llm');
  assert.ok(why.json.facts.some((f) => f.value.includes('영업임원')));
  assert.ok(why.json.number_warning); // 9,999,999는 사실 표에 없음
  assert.deepEqual(why.json.unknown_numbers, [{ type: '금액', text: '3,888,097원' }, { type: '금액', text: '9,999,999원' }]); // 정정 후 G-011 합계는 2,562,561원이라 3,888,097원도 사실 밖
  assert.match(why.json.number_warning, /금액 9,999,999원/);
  assert.equal(why.json.usage.input_tokens, 321);
  const h = await fetch(BASE + '/api/health').then((r) => r.json());
  assert.equal(h.llm_model_check.status, 'available');
  assert.ok(!JSON.stringify(h).includes('test-key')); // 상태 응답에 키 없음
  const failCase = await call('POST', '/api/copilot', { sid, body: { question: '실패 테스트: 이번 달 지급 대상 보여줘' } });
  assert.equal(failCase.json.source, 'rules');
  assert.match(failCase.json.fallback_reason, /규칙 기반/);
  assert.match(failCase.json.answer, /지급 대기는/);
  const write = await call('POST', '/api/copilot', { sid, body: { question: 'PR-001 승인해 줘' } });
  assert.equal(write.json.intent, 'write');
  assert.equal(write.json.source, 'rules');
  assert.match(write.json.answer, /실행하지 않습니다/);
  const extra = await call('POST', '/api/copilot', { sid, body: { question: '지급 대상', required: '영업지원팀' } });
  assert.equal(extra.status, 400);

  // 8. 세션 격리와 초기화
  const other = (await call('POST', '/api/session', { body: {} })).json.state;
  assert.equal(other.requests.length, 0);
  assert.equal(other.checks.find((c) => c.unit_id === 'G-011' && c.period_ym === '2026-06').total_krw, 3_888_097); // 다른 세션의 정정 영향 없음
  const restored = await call('POST', '/api/session', { body: { session_id: sid } });
  assert.equal(restored.json.restored, true);
  const rs = await call('POST', '/api/reset', { sid, body: {} });
  assert.equal(rs.json.state.requests.length, 0);
  assert.equal(rs.json.state.changes.length, 0);
  const noSid = await call('GET', '/api/state', {});
  assert.equal(noSid.status, 401);

  console.log('server API OK');
} catch (e) {
  console.error(log);
  throw e;
} finally {
  srv.kill();
  fake.close();
}
