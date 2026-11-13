// /api 라우터. 요청 본문은 허용된 '의도' 필드만 받는다(판정 필드가 오면 400, C3).
import { createHash, randomUUID } from 'node:crypto';
import { send, readJson, HttpError } from './http.js';
import { query, tx } from './db.js';
import * as W from './workflow.js';
import * as Demo from './demo.js';
import { SCENARIO_IDS } from './scenarios.js';
import { buildFacts, ruleText, buildCatalog, composePlan, scopeProblem, parseScope } from '../public/explain.js';
import { understand, withNames } from '../public/understand.js';
import { explainWithLlm, llmConfigured, LLM_LIMITS } from './llm.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function allowOnly(body, keys) {
  const extra = Object.keys(body).filter((k) => !keys.includes(k));
  if (extra.length) throw new HttpError(400, 'BAD_INPUT', `허용되지 않은 입력 항목: ${extra.join(', ')}`, { fields: extra });
}
const str = (v, name, max = 2000) => {
  if (v == null) return '';
  if (typeof v !== 'string' || v.length > max) throw new HttpError(400, 'BAD_INPUT', `${name} 형식이 올바르지 않습니다.`);
  return v;
};

function sessionId(req) {
  const sid = req.headers['x-session-id'];
  if (!sid || !UUID.test(sid)) throw new HttpError(401, 'NO_SESSION', '작업공간 정보가 없습니다. 새로 시작합니다.');
  return sid;
}

// 쓰기 공통: 세션 잠금 → 멱등 키 확인 → 처리 → 최신 상태 응답을 한 트랜잭션에서.
async function write(req, res, sid, body, fn) {
  const key = req.headers['idempotency-key'];
  if (key && (typeof key !== 'string' || key.length > 100)) throw new HttpError(400, 'BAD_INPUT', '처리 식별자 형식이 올바르지 않습니다.');
  const hash = createHash('sha256').update(`${req.method} ${req.url} ${JSON.stringify(body)}`).digest('hex');
  const out = await tx(async (c) => {
    await W.lockSession(c, sid);
    if (key) {
      const prev = await c.query('SELECT request_hash, response FROM idempotency_keys WHERE session_id = $1 AND key = $2', [sid, key]);
      if (prev.rowCount) {
        if (prev.rows[0].request_hash !== hash) throw new HttpError(422, 'IDEMPOTENCY_MISMATCH', '같은 처리 식별자로 다른 요청을 보냈습니다.');
        return { ...prev.rows[0].response, replayed: true };
      }
    }
    const result = await fn(c);
    const response = { ok: true, result, state: W.publicState(await W.compute(c, sid), sid) };
    if (key) await c.query('INSERT INTO idempotency_keys (session_id, key, request_hash, response) VALUES ($1,$2,$3,$4)', [sid, key, hash, response]);
    return response;
  });
  return send(res, 200, out);
}

export async function handleApi(req, res, pathname) {
  try {
    const m = req.method;
    if (m === 'GET' && pathname === '/api/source-summary') {
      const s = await W.source();
      return send(res, 200, { dataset: s.dataset, as_of: s.as_of, agencies: s.agencies.length, rebates: s.rebates.length, deposits: s.deposits.length });
    }

    // 작업공간 발급·복원: 보낸 ID가 있으면 이어 쓰고, 없거나 모르는 ID면 새로 만든다.
    if (m === 'POST' && pathname === '/api/session') {
      const body = await readJson(req);
      allowOnly(body, ['session_id']);
      let sid = typeof body.session_id === 'string' && UUID.test(body.session_id) ? body.session_id : null;
      let restored = false;
      // 시연 세션(진행 중·종료 모두)은 업무 작업공간으로 이어 쓸 수 없다
      if (sid && (await query('SELECT 1 FROM sessions WHERE session_id = $1 AND scenario IS NOT NULL', [sid])).rowCount) throw new HttpError(403, 'DEMO_NOT_RESTORABLE', '시연 세션은 업무 작업공간으로 열 수 없습니다.');
      if (sid) restored = (await query('UPDATE sessions SET last_seen = now() WHERE session_id = $1', [sid])).rowCount > 0;
      if (!restored) { sid = randomUUID(); await query('INSERT INTO sessions (session_id) VALUES ($1)', [sid]); }
      const state = await tx(async (c) => W.publicState(await W.compute(c, sid), sid));
      return send(res, 200, { ok: true, restored, state });
    }

    const sid = sessionId(req);

    // 시연 시작: C는 B의 요청·변경 이력을 같은 세션에서 이어받는다.
    if (m === 'POST' && pathname === '/api/demo-session') {
      const body = await readJson(req);
      allowOnly(body, ['scenario']);
      if (!SCENARIO_IDS.includes(body.scenario)) throw new HttpError(400, 'BAD_INPUT', '시나리오는 A, B, C 중 하나입니다.');
      const out = await tx(async (c) => {
        const parent = await W.lockSession(c, sid);
        if (parent.scenario) throw new HttpError(403, 'DEMO_NESTED', '시연 세션 안에서 다른 시연을 시작할 수 없습니다.');
        if (body.scenario === 'C') {
          const active = (await c.query('SELECT session_id, scenario FROM sessions WHERE parent_id = $1 AND ended_at IS NULL FOR UPDATE', [sid])).rows[0];
          if (!active || !['B', 'C'].includes(active.scenario)) throw new HttpError(409, 'RULE_BLOCKED', '먼저 B 시연에서 주소를 변경하고 그룹 지급 요청을 작성하세요.');
          const current = await W.compute(c, active.session_id);
          if (!current.requests.some((r) => r.unit_id === 'G-034' && r.status === '소명 대기'))
            throw new HttpError(409, 'RULE_BLOCKED', 'B 시연에서 관련자 그룹의 소명 대기 요청을 먼저 작성하세요.');
          if (active.scenario === 'B') await c.query("UPDATE sessions SET scenario = 'C' WHERE session_id = $1", [active.session_id]);
          return { demo_session_id: active.session_id, scenario: 'C', ended_previous: [], state: W.publicState(await W.compute(c, active.session_id), active.session_id) };
        }
        const ended = (await c.query('UPDATE sessions SET ended_at = now() WHERE parent_id = $1 AND ended_at IS NULL RETURNING session_id', [sid])).rows.map((x) => x.session_id);
        const demoSid = randomUUID();
        await c.query('INSERT INTO sessions (session_id, scenario, parent_id) VALUES ($1, $2, $3)', [demoSid, body.scenario, sid]);
        return { demo_session_id: demoSid, scenario: body.scenario, ended_previous: ended, state: W.publicState(await W.compute(c, demoSid), demoSid) };
      });
      return send(res, 200, { ok: true, ...out });
    }

    if (m === 'POST' && pathname === '/api/demo-session/end') {
      const body = await readJson(req);
      allowOnly(body, []);
      await tx(async (c) => {
        const s = await W.lockSession(c, sid); // 이미 종료됐으면 410
        if (!s.scenario) throw new HttpError(403, 'NOT_DEMO', '업무 작업공간은 종료할 수 없습니다.');
        await c.query('UPDATE sessions SET ended_at = now() WHERE session_id = $1', [sid]);
      });
      return send(res, 200, { ok: true, ended: sid });
    }

    if (m === 'GET' && pathname === '/api/state') {
      const state = await tx(async (c) => { await W.lockSession(c, sid); return W.publicState(await W.compute(c, sid), sid); });
      return send(res, 200, { ok: true, state });
    }

    // 가상 ERP 수신함(계약 docs/CONTRACT_ERP_SPLIT.md §1): 시연 세션의 회계 인계 이후 요청만 읽는다. 쓰기 없음.
    if (m === 'GET' && pathname === '/api/accounting/inbox') {
      const out = await tx(async (c) => {
        const ses = await W.lockSession(c, sid);
        if (!ses.scenario) throw new HttpError(409, 'DEMO_ONLY', '가상 ERP 수신함은 시연 세션에서만 볼 수 있습니다.');
        return W.inbox(await W.compute(c, sid));
      });
      return send(res, 200, { ok: true, session_id: sid, server_time: new Date().toISOString(), ...out });
    }

    if (m === 'POST' && pathname === '/api/requests') {
      const body = await readJson(req);
      allowOnly(body, ['unit_ids', 'bulk']);
      return await write(req, res, sid, body, async (c) => {
        let ids = Array.isArray(body.unit_ids) ? body.unit_ids.filter((x) => typeof x === 'string') : [];
        if (body.bulk === 'team') {
          const s = await W.compute(c, sid);
          ids = s.checks.filter((x) => x.period_ym === W.THIS_MONTH && x.pending_count && x.required === '영업지원팀').map((x) => x.unit_id);
        }
        if (!ids.length || ids.length > 500) throw new HttpError(400, 'BAD_INPUT', '요청을 만들 단위를 지정하세요.');
        return W.createRequests(c, sid, ids);
      });
    }

    if (m === 'POST' && pathname === '/api/requests/batch') {
      const body = await readJson(req);
      allowOnly(body, ['action', 'request_ids', 'note']);
      if (!['team_approve', 'handoff', 'mock_paid'].includes(body.action)) throw new HttpError(400, 'BAD_INPUT', '일괄 처리할 수 없는 처리입니다.');
      if (!Array.isArray(body.request_ids) || !body.request_ids.length || body.request_ids.length > 500) throw new HttpError(400, 'BAD_INPUT', '처리할 요청을 지정하세요.');
      return await write(req, res, sid, body, (c) => W.batch(c, sid, body.action, body.request_ids.map(String), str(body.note, 'note')));
    }

    let mm = pathname.match(/^\/api\/requests\/(PR-\d{3,})\/actions$/);
    if (m === 'POST' && mm) {
      const body = await readJson(req);
      allowOnly(body, ['action', 'note', 'expected_version', 'cause']);
      if (typeof body.action !== 'string') throw new HttpError(400, 'BAD_INPUT', '처리 종류를 지정하세요.');
      if (body.expected_version != null && !Number.isInteger(body.expected_version)) throw new HttpError(400, 'BAD_INPUT', '버전 형식이 올바르지 않습니다.');
      return await write(req, res, sid, body, (c) => W.act(c, sid, mm[1], body.action, { note: str(body.note, 'note'), expectedVersion: body.expected_version, cause: body.cause ? str(body.cause, 'cause', 20) : undefined }));
    }

    mm = pathname.match(/^\/api\/requests\/(PR-\d{3,})\/evidence\/([a-z]+-\d+)$/);
    if (m === 'PATCH' && mm) {
      const body = await readJson(req);
      allowOnly(body, ['status', 'expected_version']);
      return await write(req, res, sid, body, (c) => W.setEvidence(c, sid, mm[1], mm[2], body.status, body.expected_version));
    }

    mm = pathname.match(/^\/api\/requests\/(PR-\d{3,})\/post-review$/);
    if (m === 'POST' && mm) {
      const body = await readJson(req);
      allowOnly(body, ['note', 'expected_version']);
      if (body.expected_version != null && !Number.isInteger(body.expected_version)) throw new HttpError(400, 'BAD_INPUT', '버전 형식이 올바르지 않습니다.');
      return await write(req, res, sid, body, (c) => W.postReviewDone(c, sid, mm[1], str(body.note, 'note'), body.expected_version));
    }

    if (m === 'POST' && pathname === '/api/changes') {
      const body = await readJson(req);
      allowOnly(body, ['agency_id', 'field', 'new_value', 'effective_date', 'changed_by', 'reason']);
      const f = Object.fromEntries(['agency_id', 'field', 'new_value', 'effective_date', 'changed_by', 'reason'].map((k) => [k, str(body[k], k, 300)]));
      return await write(req, res, sid, body, (c) => W.recordChange(c, sid, f));
    }

    if (m === 'POST' && pathname === '/api/letters') {
      const body = await readJson(req);
      allowOnly(body, ['agency_id', 'body']);
      return await write(req, res, sid, body, (c) => W.saveLetter(c, sid, str(body.agency_id, 'agency_id', 20), str(body.body, 'body', 20000)));
    }

    // 코파일럿: 서버 확정 판정에서 사실을 뽑고, LLM은 설명 문장만 만든다. 실패·한도 초과·키 없음 → 규칙 기반 문장.
    if (m === 'POST' && pathname === '/api/copilot') {
      const body = await readJson(req);
      allowOnly(body, ['question', 'agency_id', 'context']);
      // 직전 답에서 서버가 돌려준 대상(클라이언트 보관). 형식만 여기서 거르고 존재 여부는 understand()가 현재 자료로 다시 확인한다.
      const prevTargets = Array.isArray(body.context?.targets) ? body.context.targets.filter((t) => typeof t === 'string' && /^[DTG]-\d{3}$/.test(t)).slice(0, 10) : [];
      const question = str(body.question, 'question', 500).trim();
      if (!question) throw new HttpError(400, 'BAD_INPUT', '질문을 입력하세요.');
      const ctxId = body.agency_id ? str(body.agency_id, 'agency_id', 20) : undefined;
      const { facts, cat, problem, useLlm, u, s, resolved } = await tx(async (c) => {
        await W.lockSession(c, sid);
        const s = W.publicState(await W.compute(c, sid), sid);
        // 1단계(결정론): 거래처명·코드 변형·후속 지시어·업무 밖 질문을 서버 자료에 연결. 인사·소개·되묻기는 여기서 답한다(LLM 미호출).
        const u = understand(question, s, { targets: prevTargets }, ctxId);
        if (u.reply) return { u, s, resolved: { targets: prevTargets } };
        const q2 = u.q;
        // 다음 질문이 이어받을 대상: 질문에서 확정된 거래처(그룹·대표자는 구성 거래처로 풀어서)
        const sc = parseScope(q2, s, { agency_id: ctxId });
        const ids = new Set();
        for (const i of sc.named) for (const m of i.startsWith('G-') ? s.groups.find((g) => g.group_id === i)?.members || [] : [i]) ids.add(m);
        if (!ids.size) for (const a of s.agencies.filter((x) => sc.persons.includes(x.representative_name))) for (const m of s.groups.find((g) => g.members.includes(a.agency_id))?.members || [a.agency_id]) ids.add(m);
        const resolved = { targets: ids.size ? [...ids].slice(0, 10) : prevTargets };
        const f = buildFacts(q2, s, { agency_id: ctxId });
        const problem = scopeProblem(q2, s, { agency_id: ctxId }, f.intent);
        // 답한 조회 결과만 다음 질문이 이어받는다(0곳이면 비움). 기간 미확정 등으로 답을 보류했으면 기억을 바꾸지 않는다.
        if (f.intent === 'filter' && !problem) resolved.targets = (f.hit_members || []).slice(0, 10);
        // 처리 요청(write)·요청서(draft)·인계 상태(handoff)는 서버가 바로 답한다. 그 밖의 질문은 AI가 서버 문장 목록에서 고른다(키워드로 못 알아들은 질문 포함).
        let ok = llmConfigured() && !['write', 'draft', 'handoff'].includes(f.intent);
        if (ok) {
          // 한도: 작업공간당 하루 20회(A/B/C 시연은 부모 작업공간과 합산), 전체 하루 300회. 초과하면 규칙 답변.
          // 작업공간 한도를 넘은 요청은 전체 횟수를 쓰지 않는다(한 사람이 전체 한도를 소진해 다른 사용자를 막지 않게).
          const ses = (await c.query(`UPDATE sessions SET llm_count = CASE WHEN llm_day = current_date THEN llm_count + 1 ELSE 1 END, llm_day = current_date
            WHERE session_id = COALESCE((SELECT parent_id FROM sessions WHERE session_id = $1), $1) RETURNING llm_count`, [sid])).rows[0]?.llm_count;
          ok = ses != null && ses <= LLM_LIMITS.perSessionPerDay;
          if (ok) ok = (await c.query(`INSERT INTO llm_usage (day, count) VALUES (current_date, 1) ON CONFLICT (day) DO UPDATE SET count = llm_usage.count + 1
            WHERE llm_usage.count < $1 RETURNING count`, [LLM_LIMITS.totalPerDay])).rowCount > 0;
          f.limited = !ok;
        }
        return { facts: f, cat: ok ? buildCatalog(q2, s, { agency_id: ctxId }) : null, problem, useLlm: ok, u, s, resolved };
      });
      if (u.reply) {
        await query('INSERT INTO ai_logs (session_id, question, source, model, latency_ms, error, answer, input_tokens, output_tokens) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [sid, question, 'rules', null, null, null, u.reply.text, null, null]).catch(() => {});
        return send(res, 200, { ok: true, intent: u.reply.intent, target: u.reply.target, facts: [], sources: [], links: u.reply.links, answer: u.reply.text, source: 'rules', validation: null, fallback_reason: null, number_warning: null, unknown_numbers: [], usage: null, model: null, error_kind: null, resolved });
      }
      let answer = ruleText(facts), source = 'rules', error = null, latency = null, usage = null, model = null, raw = null;
      let validation = null, shown = facts; // shown: 화면에 보낼 의도·대상·사실·링크
      // 대상·기간을 확정할 수 없는 질문이면 규칙 답변도 금액·판정 없이 안내만 한다
      if (problem) { answer = problem; shown = { ...facts, facts: [] }; }
      if (useLlm) {
        try {
          const r = await explainWithLlm(question, cat);
          latency = r.latency; usage = r.usage; model = r.model; raw = r.text;
          validation = composePlan(r.text, cat);
          // 서버 문장으로 조립·검증된 경우에만 AI 선택 답을 보여 준다. 실패하면 규칙 답변(AI 원문은 로그에만).
          if (validation.ok) { answer = validation.text; source = 'llm'; shown = { ...facts, ...validation }; } else error = `validation: ${validation.reasons.join(' / ')}`.slice(0, 500);
        } catch (e) { error = e.name === 'AbortError' ? 'timeout' : e.message; usage = e.usage || null; }
      }
      await query('INSERT INTO ai_logs (session_id, question, source, model, latency_ms, error, answer, input_tokens, output_tokens) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
        [sid, question, source, model, latency, error, raw ?? answer, usage?.input_tokens ?? null, usage?.output_tokens ?? null]).catch(() => {});
      const warn = [];
      // 표시 단계(검증 뒤): 코드 첫 등장에 상호를 붙이고, 이어받은 대상이면 무엇을 기준으로 답했는지 밝힌다. 숫자·판정은 바꾸지 않는다.
      answer = `${u.note ? `${u.note}\n\n` : ''}${withNames(answer, s)}`;
      return send(res, 200, {
        ok: true, intent: shown.intent, target: shown.target, facts: shown.facts, sources: shown.sources, links: shown.links,
        answer, source, resolved, validation: validation && { ok: validation.ok, reasons: validation.reasons, added_verdicts: validation.added_verdicts || [], dropped: validation.dropped || [] },
        fallback_reason: source === 'rules' && useLlm ? (validation && !validation.ok ? 'AI 설명이 서버 사실 검증을 통과하지 못해 규칙 기반 답변을 표시합니다.' : 'AI 설명을 불러오지 못해 규칙 기반 답변을 표시합니다.') : facts.limited ? '오늘 AI 설명 사용 한도에 도달해 규칙 기반 답변을 표시합니다.' : null,
        number_warning: warn.length ? `서버 사실과 확인되지 않는 값이 있습니다: ${warn.map((w) => `${w.type} ${w.text}`).join(', ')}` : null,
        unknown_numbers: warn, usage, model, error_kind: error ? (error === 'timeout' ? 'timeout' : 'llm_error') : null,
      });
    }

    if (m === 'POST' && pathname === '/api/demo') { // 시연 비콘·타 부서 확인 요청(이 세션의 시연 표만 바꿈)
      const body = await readJson(req);
      allowOnly(body, ['action', 'dup_key', 'id', 'step', 'note']);
      if (typeof body.action !== 'string') throw new HttpError(400, 'BAD_INPUT', 'action이 필요합니다.');
      return await write(req, res, sid, body, async (c) => {
        if ((await c.query('SELECT scenario FROM sessions WHERE session_id = $1', [sid])).rows[0]?.scenario) throw new HttpError(409, 'RULE_BLOCKED', 'A/B/C 시연 세션에서는 입금 예정 비콘 시연을 쓸 수 없습니다.');
        return Demo.act(c, sid, body);
      });
    }

    if (m === 'POST' && pathname === '/api/reset') {
      const body = await readJson(req);
      allowOnly(body, []);
      return await write(req, res, sid, body, async (c) => {
        // 시연 처리 이력은 보존한다: 시연 세션은 초기화 대신 종료(/api/demo-session/end)
        if ((await c.query('SELECT scenario FROM sessions WHERE session_id = $1', [sid])).rows[0]?.scenario) throw new HttpError(409, 'RULE_BLOCKED', '시연 세션은 초기화하지 않고 종료합니다.');
        return W.resetSession(c, sid);
      });
    }

    return send(res, 404, { error: 'NOT_FOUND', reason: '없는 API입니다.' });
  } catch (e) {
    if (e instanceof HttpError) return send(res, e.status, { error: e.code, reason: e.reason, ...e.extra });
    if (e.code === '23505') return send(res, 409, { error: 'RULE_BLOCKED', reason: '이미 다른 요청에 담긴 장려금입니다.' }); // 부분 UNIQUE 위반
    throw e;
  }
}
