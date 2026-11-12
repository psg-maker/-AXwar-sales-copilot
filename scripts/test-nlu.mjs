// 자연어 질문 이해 회귀: node scripts/test-nlu.mjs (DB·네트워크·LLM 없음)
// API와 같은 순서로 검사한다: understand → (인사·소개·되묻기) 또는 buildFacts·scopeProblem·ruleText(규칙 경로)
// + buildCatalog → 가짜 선택 → composePlan(LLM 경로) → withNames(표시). 숫자는 checkClaims로 서버 사실과 대조한다.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as R from '../public/rules.js';
import { buildFacts, buildCatalog, composePlan, scopeProblem, ruleText, checkClaims, parseScope } from '../public/explain.js';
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

{ // 시연 소개·되묻기에 원자료 그룹 번호가 섞이지 않음
  const { scenarioSource } = await import('../server/scenarios.js');
  const src = scenarioSource('B');
  const SB = { agencies: src.agencies, rebates: src.rebates, source: { rebates: src.rebates, deposits: src.deposits }, groups: R.relatedGroups(src.agencies).groups, checks: R.monthlyChecks(src.agencies, src.rebates), flags: R.depositFlags(src.agencies, src.deposits), this_month: '2026-06', as_of: '2026-07-01' };
  for (const q of ['안녕', '너는 뭐하는 챗봇이야?', '왜 임원 승인이야?']) { const u = understand(q, SB); assert.ok(u.reply, q); assert.doesNotMatch(u.reply.text, /G-011|D-011|D-024/, `시연 답에 원자료 코드: ${u.reply.text}`); }
  n++;
}

// ---------- 표시 ----------
T('상호 표시는 실제 자료의 대응', () => {
  assert.equal(withNames('D-024와 D-024', S), '성일상사24(D-024)와 D-024');
  assert.equal(withNames('G-011 합계', S), 'G-011(금강상사11·성일상사24·대륙상사37) 합계');
  assert.equal(withNames('D-024 같은 번호', S), 'D-024 같은 번호');
  assert.equal(withNames('D-999', S), 'D-999');
});

console.log(`nlu regression OK (${n}개 묶음)`);
