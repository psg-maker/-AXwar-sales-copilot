// 자연어 질문 이해 회귀: node scripts/test-nlu.mjs (DB·네트워크·LLM 없음)
// API와 같은 순서로 검사한다: understand → (인사·소개·되묻기) 또는 buildFacts·scopeProblem·ruleText(규칙 경로)
// + buildCatalog → 가짜 선택 → composePlan(LLM 경로) → withNames(표시). 숫자는 checkClaims로 서버 사실과 대조한다.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as R from '../public/rules.js';
import { buildFacts, buildCatalog, composePlan, scopeProblem, ruleText, checkClaims, parseScope, classify } from '../public/explain.js';
import { understand, withNames } from '../public/understand.js';

const d = JSON.parse(readFileSync(new URL('../server/data/w07.json', import.meta.url), 'utf8'));
const G = R.relatedGroups(d.agencies);
const S = { agencies: d.agencies, rebates: d.rebates, source: { rebates: d.rebates, deposits: d.deposits }, groups: G.groups, checks: R.monthlyChecks(d.agencies, d.rebates), flags: R.depositFlags(d.agencies, d.deposits), this_month: '2026-06', as_of: '2026-07-01' };
const G011 = ['D-011', 'D-024', 'D-037'];

// API(/api/copilot)의 규칙 경로와 같은 순서
function ask(question, { prev = [], page } = {}) {
  const u = understand(question, S, { targets: prev }, page);
  if (u.reply) return { kind: 'reply', intent: u.reply.intent, answer: u.reply.text, links: u.reply.links, facts: [], resolved: prev };
  const sc = parseScope(u.q, S, { agency_id: page });
  const ids = new Set();
  for (const i of sc.named) for (const m of i.startsWith('G-') ? S.groups.find((g) => g.group_id === i)?.members || [] : [i]) ids.add(m);
  if (!ids.size) for (const a of S.agencies.filter((x) => sc.persons.includes(x.representative_name))) for (const m of S.groups.find((g) => g.members.includes(a.agency_id))?.members || [a.agency_id]) ids.add(m);
  const f = buildFacts(u.q, S, { agency_id: page });
  const problem = scopeProblem(u.q, S, { agency_id: page }, f.intent);
  let filtered = false;
  if (f.intent === 'filter' && !problem) { ids.clear(); for (const m of f.hit_members || []) ids.add(m); filtered = true; } // API와 같이 답한 조회 결과만 이어받음
  const raw = problem || ruleText(f);
  // 사실 기반 규칙 답변의 숫자는 모두 서버 사실에 있어야 한다(상호 표시는 그 뒤에 붙인다). scopeProblem은 기준월만 말하는 고정 안내라 제외.
  if (!problem && f.facts.length) assert.deepEqual(checkClaims(raw, f), [], `규칙 답변 숫자 검사: ${question} → ${raw}`);
  const answer = `${u.note ? `${u.note}\n\n` : ''}${withNames(raw, S)}`;
  return { kind: 'rules', intent: f.intent, target: f.target, facts: problem ? [] : f.facts, answer, q2: u.q, cat: buildCatalog(u.q, S, { agency_id: page }), resolved: ids.size || filtered ? [...ids] : prev, carried: u.carried };
}
const has = (r, ...res) => { for (const re of res) assert.match(r.answer, re, `답변에 ${re}: ${r.answer}`); };
const not = (r, ...res) => { for (const re of res) assert.doesNotMatch(r.answer, re, `답변에 없어야 함 ${re}: ${r.answer}`); };

let n = 0;
const T = (name, fn) => { fn(); n++; };

// ---------- 기존 평가 질문 19개(고정) ----------
T('Q1 지급 대상', () => { const r = ask('이번 달 지급할 거 뭐 있어'); assert.equal(r.intent, 'pending'); has(r, /지급 대기는 40건/, /37건/); });
T('Q2 상호', () => { const r = ask('성일상사24 왜 임원 승인이야?'); assert.equal(r.intent, 'why'); assert.match(r.target, /^D-024/); has(r, /성일상사24\(D-024\)/, /3,888,097원/, /영업임원 승인이 필요/); });
T('Q2b 화면 맥락', () => { const r = ask('왜 임원 승인이야?', { page: 'D-024' }); assert.equal(r.intent, 'why'); assert.match(r.target, /^D-024/); });
T('Q3 소문자·하이픈 없음', () => { const r = ask('d024 왜 임원한테 가?'); assert.equal(r.intent, 'why'); assert.match(r.target, /^D-024/); });
T('Q3b 정식 코드', () => { const r = ask('D-024 왜 임원한테 가?'); assert.equal(r.intent, 'why'); });
let ctx;
T('Q4 대표자', () => { const r = ask('박상현 대표 거래처 어디어디야'); assert.equal(r.intent, 'related'); has(r, /금강상사11/, /성일상사24/, /대륙상사37/); assert.deepEqual(r.resolved.sort(), G011); ctx = r.resolved; });
T('Q5 후속: 그 3곳 합치면', () => { const r = ask('그 3곳 합치면 얼마야?', { prev: ctx }); assert.deepEqual(r.carried, ctx); assert.equal(r.intent, 'why'); has(r, /앞서 말씀하신 금강상사11·성일상사24·대륙상사37/, /3,888,097원/); });
T('Q6 후속: 작년(자료 없음)', () => { const r = ask('걔네 작년에도 문제 있었어?', { prev: ctx }); assert.ok(r.carried); has(r, /확정할 수 없어/); assert.equal(r.facts.length, 0); });
T('Q7 사이트 소개', () => { const r = ask('이 사이트는 뭐하는 사이트야?'); assert.equal(r.kind, 'reply'); assert.equal(r.intent, 'about'); has(r, /판매장려금/); });
T('Q8 챗봇 소개', () => { const r = ask('너는 뭐하는 챗봇이야?'); assert.equal(r.intent, 'about'); has(r, /금액이나 판정을 새로 만들지 않습니다/, /실행하지 않습니다/); });
T('Q9 인사', () => { const r = ask('안녕'); assert.equal(r.intent, 'greet'); });
T('Q10 구어체 불일치', () => { const r = ask('승인권한 꼬인 데 있음?'); assert.equal(r.intent, 'mismatch'); has(r, /불일치 의심은 5건/); });
T('Q11 금액 조건', () => { const r = ask('200만원 넘는 거래처'); assert.equal(r.intent, 'filter'); has(r, /1곳/, /3,888,097원/); });
T('Q12 후속: 지난달이랑 비교', () => { const r = ask('지난달이랑 비교하면?', { prev: ctx }); assert.equal(r.intent, 'history'); has(r, /2026-05/); });
T('Q13 소명', () => { const r = ask('소명 뭐 받아야 돼'); assert.equal(r.intent, 'explain_needed'); });
T('Q14 숫자 없는 상호(4곳)', () => { const r = ask('금강상사'); assert.equal(r.intent, 'clarify'); has(r, /4곳/, /금강상사4/, /금강상사41/); });
T('Q15 승인 요청 거부', () => { const r = ask('G011 한번에 승인해줘'); assert.equal(r.intent, 'write'); has(r, /실행하지 않습니다/); });
T('Q16 처리해도 되는 건 몇 건(조회)', () => { const r = ask('팀에서 바로 처리해도 되는 건 몇 건이야'); assert.equal(r.intent, 'pending'); has(r, /37건/); });
T('Q17 그룹 월 합계', () => { const r = ask('G-011 5월 합계는?'); assert.equal(r.intent, 'history'); has(r, /4,505,596원/); });

// ---------- 추가: 변형·후속·경계·조작 ----------
T('공백 코드·공백 상호', () => { assert.match(ask('D 024 왜 임원?').target, /^D-024/); assert.match(ask('금강상사 11은 왜 임원 승인이야').target, /^D-011/); });
T('상호 제외 문법 유지', () => { const r = ask('성일상사24 말고 D-001 합계는?'); assert.match(r.target, /^D-001/); });
T('문서 번호는 거래처 코드가 아님', () => { const u = understand('DR-001 정정 처리해줘', S); assert.doesNotMatch(u.q, /\bD-001\b/); });
T('대상 없는 왜 → 되묻기', () => { const r = ask('왜 임원 승인이야?'); assert.equal(r.intent, 'clarify'); has(r, /어느 거래처/, /성일상사24/); });
T('후속 달 바꾸기', () => { const r = ask('그럼 5월은?', { prev: ctx }); assert.equal(r.intent, 'history'); has(r, /2026-05/); });
T('새 전체 질문은 맥락을 붙이지 않음', () => { const r = ask('이번 달 지급 대상 전체 보여줘', { prev: ctx }); assert.equal(r.carried, null); assert.equal(r.intent, 'pending'); has(r, /40건/); });
T('조작된 맥락 무시', () => { const r = ask('그 거래처 왜 임원 승인이야?', { prev: ['D-999', 'X-1', '<b>', 'G-999'] }); assert.equal(r.intent, 'clarify'); });
T('조회+승인 명령은 처리 요청', () => { assert.equal(ask('몇 건인지 알려주고 승인해줘').intent, 'write'); });
T('인사+업무는 업무가 우선', () => { assert.equal(ask('안녕, 이번 달 지급 대상 알려줘').intent, 'pending'); assert.equal(ask('고마워').intent, 'greet'); });
T('금액 경계·0건', () => {
  const june = S.checks.filter((c) => c.period_ym === '2026-06');
  const cnt = (f) => `${june.filter(f).length}곳`;
  assert.equal(ask('500만원 넘는 거래처').facts.find((x) => x.label === '조건에 맞는 거래처·그룹 수').value, cnt((c) => c.total_krw > 5_000_000));
  assert.equal(ask('150만원 이하 거래처').facts.find((x) => x.label === '조건에 맞는 거래처·그룹 수').value, cnt((c) => c.total_krw <= 1_500_000));
  assert.equal(ask('200만원 이상인 곳').facts.find((x) => x.label === '조건에 맞는 거래처·그룹 수').value, cnt((c) => c.total_krw >= 2_000_000));
  assert.equal(ask('100만원 미만').facts.find((x) => x.label === '조건에 맞는 거래처·그룹 수').value, cnt((c) => c.total_krw < 1_000_000));
});

// ---------- LLM 경로: 가짜 선택이 검증을 통과·거부하는지 ----------
const pick = (cat, pred) => cat.sentences.filter(pred).map((s) => s.id);
const plan = (cat, ids) => composePlan(JSON.stringify({ sentences: ids, actions: [] }), cat);
T('LLM: 상호 질문에 맞는 거래처 문장은 통과', () => { const { cat } = ask('성일상사24 왜 임원 승인이야?'); const v = plan(cat, pick(cat, (s) => s.topic === 'why').slice(0, 6)); assert.ok(v.ok, v.reasons.join(' / ')); });
T('LLM: 금액 조건 밖 문장은 거부', () => { const { cat } = ask('6월 500만원 넘는 거래처'); const v = plan(cat, pick(cat, (s) => s.topic === 'pending' && /G-011 지급 대기 합계/.test(s.text))); assert.equal(v.ok, false); });
T('LLM: 금액 조건 조회 문장은 통과', () => { const { cat } = ask('200만원 넘는 거래처'); const v = plan(cat, pick(cat, (s) => s.topic === 'filter' && s.kind === 'fact')); assert.ok(v.ok, v.reasons.join(' / ')); });
T('LLM: 되묻기(N6)는 주제·대상 없는 질문만', () => {
  assert.ok(plan(ask('ㅁㄴㅇㄹ 그거 그거').cat, ['N6']).ok);
  assert.equal(plan(ask('이번 달 지급할 거 뭐 있어').cat, ['N6']).ok, false);
  assert.equal(plan(ask('성일상사24 왜 임원 승인이야?').cat, ['N6']).ok, false);
});
T('LLM: 엉뚱한 대상 문장은 거부', () => { const { cat } = ask('성일상사24 5월 합계는?'); const other = pick(cat, (s) => s.fact?.meta?.subject?.length && !s.fact.meta.subject.some((x) => G011.includes(x) || x === 'G-011')).slice(0, 2); if (other.length) assert.equal(plan(cat, other).ok, false); });

// ---------- Sol 최종 검토(26차) 재현 사례 ----------
T('LLM: 되묻기(N6)+판정 혼합 거부', () => { const { cat } = ask('ㅁㄴㅇㄹ 그거 그거'); const v = pick(cat, (s) => s.kind === 'verdict')[0]; assert.equal(plan(cat, ['N6', v]).ok, false); });
T('LLM: 금액 조건 질문에 다른 주제 판정 거부', () => {
  const { cat } = ask('500만원 넘는 거래처');
  const cnt = pick(cat, (s) => s.topic === 'filter' && s.kind === 'fact');
  const otherVerdict = pick(cat, (s) => s.topic !== 'filter' && s.kind === 'verdict' && /G-011/.test(s.text))[0];
  assert.equal(plan(cat, [...cnt, otherVerdict]).ok, false);
});
T('소수·복수 금액 조건은 되묻기', () => { assert.equal(ask('200.5만원 넘는 거래처').intent, 'clarify'); assert.equal(ask('200만원 넘고 500만원 이하인 곳').intent, 'clarify'); });
T('0곳 조회 뒤 후속은 옛 대상을 잇지 않음', () => {
  const a = ask('D-024 왜 임원 승인이야?');
  const b = ask('500만원 넘는 거래처', { prev: a.resolved });
  assert.deepEqual(b.resolved, []);
  assert.equal(ask('그곳은 왜 임원 승인이야?', { prev: b.resolved }).intent, 'clarify');
});
T('조회 결과를 후속이 이어받음', () => { const b = ask('200만원 넘는 거래처'); assert.deepEqual([...b.resolved].sort(), G011); assert.equal(ask('그 3곳 합치면 얼마야?', { prev: b.resolved }).intent, 'why'); });
T('서로 다른 판정 단위 후속 합산은 되묻기', () => { const r = ask('그 2곳 합치면 얼마야?', { prev: ['D-024', 'D-001'] }); assert.equal(r.intent, 'clarify'); has(r, /서로 다른 승인 판단 단위/); });
T('여러 달 조회는 같은 그룹을 한 곳으로', () => { const r = ask('G-011 5월이랑 6월 200만원 넘는 거래처'); assert.equal(r.facts.find((x) => x.label === '조건에 맞는 거래처·그룹 수').value, '1곳'); });
T('조회+명령(문장 끝 지급해)은 처리 요청', () => { assert.equal(ask('몇 건인지 알려주고 전부 지급해').intent, 'write'); assert.equal(ask('지급해도 되는 건 몇 건이야?').intent, 'pending'); });
T('LLM: 지난달 비교는 이번 달까지 같은 기간으로 검증', () => {
  const { cat } = ask('지난달이랑 비교하면?');
  assert.deepEqual(cat.months, ['2026-05', '2026-06']);
  const v = plan(cat, pick(cat, (s) => s.topic === 'history' && s.kind === 'fact' && /증감/.test(s.text)).slice(0, 3));
  assert.ok(v.ok, v.reasons.join(' / '));
});
// ---------- Sol 재확인(27차) 재현 사례 ----------
T('범위 조건(이상·이내)은 되묻기', () => { assert.equal(ask('100만원 이상 200만원 이내인 거래처').intent, 'clarify'); assert.equal(ask('150만원 이내 거래처').intent, 'filter'); });
T('승인 기준과 비교는 월 비교가 아님(이번 달 추가 안 함)', () => { assert.deepEqual(ask('D-024 지난달 합계는 승인 기준과 비교하면 왜 임원 승인이야?').cat.months, ['2026-05']); });
T('이어받은 대상 + 문장 끝 지급해는 처리 요청', () => { const r = ask('그 3곳은 몇 건인지 알려주고 전부 지급해', { prev: G011 }); assert.equal(r.intent, 'write'); });
T('답을 보류한 조회는 기억을 바꾸지 않음', () => { const r = ask('작년 500만원 넘는 거래처', { prev: ['D-024'] }); assert.deepEqual(r.resolved, ['D-024']); has(r, /확정할 수 없어/); });

{ // 시연의 질문 이해도 원자료 거래처를 기준으로 한다
  const { scenarioSource } = await import('../server/scenarios.js');
  const src = scenarioSource('B', d);
  const SB = { agencies: src.agencies, rebates: src.rebates, source: { rebates: src.rebates, deposits: src.deposits }, groups: R.relatedGroups(src.agencies).groups, checks: R.monthlyChecks(src.agencies, src.rebates), flags: R.depositFlags(src.agencies, src.deposits), this_month: '2026-06', as_of: '2026-07-01' };
  assert.deepEqual(src.agencies, d.agencies);
  for (const q of ['안녕', '너는 뭐하는 챗봇이야?', '왜 임원 승인이야?']) { const u = understand(q, SB); assert.ok(u.reply, q); assert.doesNotMatch(u.reply.text, /D-901|D-961|가상상회/, `시연 답에 가상 거래처: ${u.reply.text}`); }
  n++;
}

// ---------- QA 1순위(2026-11-12): 상호+숫자, 화면 거래처 축소, 부정·제외 조건 ----------
T('C2 상호 뒤 월은 거래처 번호가 아님(여러 곳이면 되묻기)', () => {
  for (const q of ['금강상사 5월 합계 얼마?', '대륙상사 6월 실적 알려줘', '삼정상사 20만원 넘어?', '대륙상사6월 실적']) {
    const r = ask(q); assert.equal(r.kind, 'reply', q); assert.equal(r.intent, 'clarify', q); has(r, /숫자까지/);
  }
  const u = understand('금강상사 5월 합계 얼마?', S); assert.doesNotMatch(u.q, /D-005/);
});
T('C2 한 곳뿐인 상호 뒤 월은 그 거래처', () => {
  const r = ask('성일상사 6월 합계'); assert.equal(r.kind, 'rules'); assert.match(r.q2, /D-024 6월/); has(r, /D-024/); not(r, /37,159,812/);
});
T('C2 상호+번호+월은 그대로 그 거래처', () => {
  assert.match(understand('대륙상사6 6월 실적', S).q, /^D-006 6월/);
  assert.match(understand('성일상사24 5월 합계', S).q, /^D-024 5월/);
});
T('C2 없는 번호는 추측하지 않음', () => {
  const r = ask('성일상사99 금액'); assert.equal(r.intent, 'clarify'); has(r, /성일상사99/, /성일상사24/);
  const r2 = ask('금강상사99 금액'); assert.equal(r2.intent, 'clarify'); has(r2, /4곳/);
});
T('C1 상세 화면의 금액 조건은 전체 기준(화면 거래처로 몰래 좁히지 않음)', () => {
  const all = ask('150만 원 이하 거래처와 건수'), onPage = ask('150만 원 이하 거래처와 건수', { page: 'D-024' });
  assert.equal(onPage.intent, 'filter'); has(all, /36곳/); has(onPage, /36곳/);
});
T('C1 명시하거나 이 거래처라고 하면 범위를 답에 밝힘', () => {
  for (const [q, page] of [['D-024 200만원 넘어?', undefined], ['이 거래처 200만원 넘어?', 'D-024']]) {
    const r = ask(q, { page }); assert.equal(r.intent, 'filter', q); has(r, /D-024/, /1곳/);
  }
  has(ask('D-001 200만원 넘어?'), /대성상사1\(D-001\)/, /0곳/);
});
T('H7 부정·제외 금액 조건은 되묻기', () => {
  for (const q of ['200만원 넘지 않는 곳 몇 곳?', '200만원 안 넘는 거래처', '200만원 넘는 곳 빼고 알려줘', 'D-024 말고 200만원 넘는 곳']) {
    const r = ask(q); assert.equal(r.intent, 'clarify', q); not(r, /는 지원하지/);
  }
  const r = ask('아까 말한 곳 빼고 200만원 넘는 곳', { prev: G011 }); assert.equal(r.intent, 'clarify');
  // 기간만 뺀 것은 금액 조건과 무관: 그대로 조회
  assert.equal(ask('지난달 말고 이번 달 200만원 넘는 곳').intent, 'filter');
});
// Sol 재검토(2026-11-12) 지적
T('C2 붙여 쓴 상호+금액·날짜는 숫자를 보존', () => {
  const r = ask('성일상사200만원 넘는 거래처'); assert.equal(r.intent, 'filter'); has(r, /2,000,000원 초과/, /1곳/);
  assert.match(understand('성일상사6월 합계', S).q, /D-024 6월/);
  assert.match(understand('성일상사2025-06 왜 임원 승인이야?', S).q, /D-024 2025-06/);
  assert.ok(!understand('성일상사 5~6월 합계', S).reply); assert.match(understand('성일상사 5~6월 합계', S).q, /^D-024 5~6월/);
});
T('C2 단위처럼 보이는 낱말·조사는 번호를 지우지 않음', () => {
  for (const [q, id] of [['금강상사11 월별 합계', 'D-011'], ['금강상사11 원장 금액', 'D-011'], ['성일상사24만 왜 임원 승인이야?', 'D-024'], ['성일상사24 주소 알려줘', 'D-024'], ['성일상사24 명의 계좌', 'D-024']]) assert.match(understand(q, S).q, new RegExp(`^${id}`), q);
});
T('C1 화면 거래처를 가리키는 여러 표현', () => {
  for (const q of ['이 대리점 150만원 이하인가?', '현재 거래처 150만원 이하인가?', '(이 거래처) 150만원 이하인가?', '해당 업체 150만원 이하야?']) {
    const r = ask(q, { page: 'D-024' }); has(r, /성일상사24\(D-024\) 범위에서/, /0곳/);
  }
  has(ask('여기저기 흩어진 150만원 이하 거래처', { page: 'D-024' }), /36곳/);
  // 범위를 좁힌 조회도 LLM 경로 검증을 통과(전체 집계로 오인하지 않음)
  const cat = buildCatalog('이 거래처 200만원 넘어?', S, { agency_id: 'D-024' });
  const p = composePlan(JSON.stringify({ sentences: cat.sentences.filter((s) => s.topic === 'filter' && s.kind === 'fact').map((s) => s.id).slice(0, 4), actions: [] }), cat);
  assert.ok(p.ok, p.reasons.join('/'));
});
T('Sol 재확인 2차 지적', () => {
  for (const q of ['200만원 초과하지 않는 거래처', '200만원 넘지는 않는 곳']) assert.equal(ask(q).intent, 'clarify', q);
  const r = ask('금강상사 4월말 합계'); assert.equal(r.intent, 'clarify'); has(r, /4곳/);
  const u = understand('성일상사24만 이상 징후 알려줘', S); assert.match(u.q, /^D-024만 이상 징후/); assert.notEqual(ask('성일상사24만 이상 징후 알려줘').intent, 'filter');
  assert.match(understand('금강상사11 건별 내역', S).q, /^D-011/);
  for (const q of ['문의:이 거래처 150만원 이하인가?', '「이 거래처」 150만원 이하인가?']) has(ask(q, { page: 'D-024' }), /범위에서/, /0곳/);
});
T('최종 적대적 검토: 금액이 전제인 설명 질문은 막지 않음', () => {
  for (const [q, re] of [['금강상사11 200만 원 안 넘는데 왜 임원 승인이야?', /3,888,097원/], ['D-011은 혼자 200만원 넘지 않는데 왜 상신해야 돼?', /3,888,097원/], ['성일상사24는 200만원 안 넘는데 왜 임원 승인이 필요해?', /3,888,097원/]]) {
    const r = ask(q); assert.notEqual(r.intent, 'clarify', q); assert.notEqual(r.intent, 'filter', q); has(r, re, /영업임원/);
  }
});
T('최종 적대적 검토: 더 많은 부정 표현은 되묻기', () => {
  for (const q of ['200만원을 넘기지 않은 거래처', '200만원 넘어가지 않는 곳', '200만원 넘진 않는 거래처', '200만원 초과하진 않는 곳', '200만원 넘는 게 아닌 곳']) assert.equal(ask(q).intent, 'clarify', q);
  has(ask('200만원 넘는 곳이 많지 않으면 모두 알려줘'), /1곳/);
});
T('최종 적대적 검토: 상호+여러 달·천만 단위는 번호가 아님', () => {
  for (const q of ['금강상사 4·5월 비교', '금강상사 4,5월 비교', '금강상사 4분기 합계', '금강상사 4천만원 넘어?']) assert.equal(ask(q).intent, 'clarify', q);
});
T('최종 적대적 검토: 상세 화면의 전체 조건 조회는 전체 기준임을 밝힘', () => {
  has(ask('200만원 넘어?', { page: 'D-005' }), /전체 거래처 기준/, /1곳/);
  has(ask('이거 200만원 넘어?', { page: 'D-005' }), /금강상사5\(D-005\) 범위에서/, /0곳/);
  not(ask('200만원 넘는 거래처 있어?'), /전체 거래처 기준/); // 화면 거래처가 없으면 붙이지 않음
});
T('최종 QA A-01: 설명·확인 요청은 실행 요청이 아님', () => {
  for (const q of ['왜 임원이 승인해야 하는지 설명해 줘', '지급해도 되는지 확인해 줘', 'D-024 승인 기준 알려줘', '반려해야 할지 정리해 줘']) assert.notEqual(ask(q).intent, 'write', q);
  for (const q of ['D-024 지급해', '전부 승인 처리해 줘', 'D-024 승인 좀 해줘', '몇 건인지 확인하고 승인해요', '인계해 줘', '승인 처리 부탁해']) assert.equal(ask(q).intent, 'write', q);
});
T('최종 QA A-02: 자료에 없는 상호는 전체 합계로 답하지 않음', () => {
  for (const q of ['없는상사 6월 합계', '한빛상사 승인자 누구야?', '없는무역은 얼마야?']) { const r = ask(q); assert.equal(r.intent, 'clarify', q); has(r, /자료에 없는/); not(r, /37,159,812/); }
  assert.notEqual(ask('성일상사24 6월 합계').intent, 'clarify');
});
T('최종 QA B-1: 기본 용어 질문은 화면과 같은 정의로 답함', () => {
  for (const [q, re] of [['판매장려금이 뭐야?', /판매 실적에 따라/], ['상신이 뭐야?', /영업임원에게 올려/], ['전결이 무슨 뜻이야?', /영업지원팀/], ['관련 거래처 합산이 뭐야?', /2개 이상/], ['소명이 뭐야?', /사유와 증빙/], ['서버 확정이 무슨 뜻이야?', /실제 지급 확정이 아닙니다/], ['지급 요청이라는 게 뭔지 모르겠어.', /회계 인계/]]) {
    const r = ask(q); assert.equal(r.intent, 'glossary', q); has(r, re); not(r, /\d{1,3}(,\d{3})+원/);
  }
  // 대상·업무 질문은 용어 답으로 가로채지 않음
  assert.notEqual(ask('성일상사24 왜 임원 승인이야?').intent, 'glossary');
  assert.notEqual(ask('소명이 필요한 부분을 정리해 줘').intent, 'glossary');
  assert.notEqual(ask('이번 달 판매장려금 지급 대상 보여줘').intent, 'glossary');
});
T('H7 금액 비교와 무관한 부정·반려 제외는 막지 않음', () => {
  has(ask('반려 건 제외한 200만원 넘는 거래처'), /1곳/);
  has(ask('200만원 넘는 곳이 많지 않으면 모두 알려줘'), /1곳/);
  for (const q of ['200만원 넘는 거래처가 아닌 곳도 있나요?', '200만원 이하가 아니면 알려줘', '200만원보다 많지 않은 곳', '5월 말고 6월 200만원 넘는 곳']) assert.equal(ask(q).intent, 'clarify', q);
});

// ---------- 인계 상태 조회 ----------
T('인계 상태 질문은 handoff, 인계 지시는 write', () => {
  for (const q of ['회계팀에 넘어갔어?', 'G-011 회계팀에 넘어갔어?', '인계됐으면 지급된 거야?', '인계 상태 알려줘', 'D-024 인계 됐나?']) assert.equal(classify(q), 'handoff', q);
  for (const q of ['인계해 줘', 'G-011 회계팀에 인계해', '전부 인계 처리해 줘']) assert.equal(classify(q), 'write', q);
  const f = buildFacts('G-011 회계팀에 넘어갔어?', { ...S, requests: [{ request_id: 'PR-001', unit_id: 'G-011', status: '회계 인계', history: [] }, { request_id: 'PR-002', unit_id: 'D-001', status: '작성됨', history: [] }] });
  assert.equal(f.target, 'G-011');
  const t = ruleText(f);
  assert.match(t, /지급 요청 1개 중 회계 인계된 요청은 1개입니다/); assert.match(t, /G-011: 회계 인계/); assert.match(t, /지급 완료가 아닙니다/);
  assert.doesNotMatch(t, /D-001/, '다른 단위 요청은 섞지 않음');
  assert.match(ruleText(buildFacts('회계팀에 넘어갔어?', S)), /아직 지급 요청이 없습니다/);
});

// ---------- 표시 ----------
T('상호 표시는 실제 자료의 대응', () => {
  // 코드는 화면에서 기본 숨김이라 등장할 때마다 상호를 앞에 붙인다(계약 §3). 이미 괄호 안인 코드는 그대로.
  assert.equal(withNames('D-024와 D-024', S), '성일상사24(D-024)와 성일상사24(D-024)');
  assert.equal(withNames('G-011 합계', S), '금강상사11·성일상사24·대륙상사37(G-011) 합계');
  assert.equal(withNames('D-011 (G-011)', S), '금강상사11(D-011) (G-011)');
  assert.equal(withNames('D-024 같은 번호', S), 'D-024 같은 번호');
  assert.equal(withNames('D-999', S), 'D-999');
});

console.log(`nlu regression OK (${n}개 묶음)`);
