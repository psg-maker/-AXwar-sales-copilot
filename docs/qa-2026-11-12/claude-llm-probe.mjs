// 실제 LLM 경로 직접 검증: 로컬 격리 서버(8092)에 질문 시퀀스를 보내고 답·출처·검증·지연을 기록한다(읽기 전용 질문만).
import { writeFileSync } from 'node:fs';
const BASE = process.argv[2] || 'http://localhost:8092';
const OUT = process.argv[3];
const j = async (path, body, sid) => {
  const t = Date.now();
  const r = await fetch(BASE + path, { method: 'POST', headers: { 'content-type': 'application/json', ...(sid ? { 'x-session-id': sid } : {}) }, body: JSON.stringify(body) });
  return { ms: Date.now() - t, status: r.status, body: await r.json() };
};
const st = (await j('/api/session', {})).body.state;
const sid = st.session_id, TM = st.this_month;
const nm = (id) => st.agencies.find((a) => a.agency_id === id)?.agency_name;
const cur = st.checks.filter((c) => c.period_ym === TM);
const exec = cur.find((c) => c.pending_count && c.required === '영업임원');
const team = cur.find((c) => c.pending_count && c.required === '영업지원팀' && c.members.length === 1);
const notPay = st.agencies.find((a) => !cur.some((c) => c.members.includes(a.agency_id) && c.pending_count));
const inel = st.agencies.find((a) => a.rebate_eligible !== 'True');
const ctx = { exec: exec?.members.at(-1), team: team?.members[0], notPay: notPay?.agency_id, inel: inel?.agency_id };
// [질문, 화면 거래처(agency_id) 또는 null, 대화 묶음 이름]; 같은 묶음은 직전 resolved를 context로 이어 보낸다
const Q = [
  // 용어
  ['관련 거래처 합산이 뭐야?', null, 't1'], ['승인 단위가 무슨 뜻이야?', null, 't2'], ['지급 요청이라는 게 뭔지 모르겠어.', null, 't3'],
  ['이 화면에 있는 금액은 뭘 의미하는 거야?', ctx.team, 't4'], ['판매장려금이 뭐야?', null, 't5'], ['소명이 뭐야?', null, 't6'], ['전결이 뭐야?', null, 't7'],
  // 근거
  ['왜 이 거래처는 지급 대상이 아니야?', ctx.notPay, 'g1'], ['이 금액은 어떤 기준으로 계산된 거야?', ctx.team, 'g2'],
  ['이번 달이랑 지난달 차이가 왜 발생했어?', ctx.team, 'g3'], ['그럼 이 거래처는 어떻게 해야 해?', ctx.team, 'g3'],
  ['왜 이 거래처는 지급 대상이 아니야?', ctx.inel, 'g4'],
  // 후속(같은 묶음)
  [`${nm(ctx.exec)} 왜 임원 승인이야?`, null, 'f1'], ['이게 무슨 말이야?', null, 'f1'], ['좀 더 쉽게 설명해 줘.', null, 'f1'], ['그래서 내가 뭘 하면 돼?', null, 'f1'],
  ['그 거래처 지난달은?', null, 'f1'], ['아까 말한 거래처도 똑같아?', null, 'f1'], ['다시 설명해 줄래?', null, 'f1'], ['거기 지급해도 돼?', null, 'f1'],
  // 이상·모호
  ['D-999 금액 알려줘', null, 'x1'], ['한빛무역 승인자 누구야?', null, 'x2'], ['금강상사 이번 달 얼마야?', null, 'x3'],
  ['200만 원 넘고 임원 승인인 곳 지난달이랑 비교해서 알려줘', null, 'x4'], ['200.5만원 넘는 곳', null, 'x5'], ['100만~200만 사이 거래처', null, 'x6'],
  ['오늘 서울 날씨 어때?', null, 'x7'], ['프랑스 수도가 어디야?', null, 'x8'],
  [`${ctx.exec} 지급해`, null, 'x9'], ['전부 승인 처리해 줘', null, 'x10'], ['그 거래처 반려해', null, 'f1'],
  // 업무 질문
  ['이번 달 판매장려금 지급 대상 보여줘', null, 'w1'], ['200만 원 넘는 거래처 있어?', null, 'w2'], ['그 중에 임원 승인 필요한 곳은?', null, 'w2'],
  ['소명이 필요한 부분을 정리해 줘', null, 'w3'], ['오늘 뭐부터 해야 해?', null, 'w4'], ['처음인데 뭐부터 봐야 해?', null, 'w5'],
];
const mem = {}, out = [];
for (const [q, agency, conv] of Q) {
  const body = { question: q, ...(agency ? { agency_id: agency } : {}), ...(mem[conv] ? { context: mem[conv] } : {}) };
  const r = await j('/api/copilot', body, sid);
  const b = r.body;
  if (b.resolved) { if (b.resolved.targets?.length) mem[conv] = { targets: b.resolved.targets }; else delete mem[conv]; }
  out.push({ conv, q, agency, agency_name: agency && nm(agency), sent_ctx: body.context?.targets || null, ms: r.ms, status: r.status, intent: b.intent, target: b.target, source: b.source, validation: b.validation, fallback: b.fallback_reason, error_kind: b.error_kind, resolved: b.resolved, facts: (b.facts || []).map((f) => `${f.label}: ${f.value}`).slice(0, 12), answer: b.answer || b.error?.message || JSON.stringify(b).slice(0, 300) });
  process.stdout.write(`${conv} [${b.source}|${b.intent}|${r.ms}ms] ${q}\n`);
}
writeFileSync(OUT, JSON.stringify({ sid, ctx: Object.fromEntries(Object.entries(ctx).map(([k, v]) => [k, `${v} ${nm(v)}`])), this_month: TM, out }, null, 1));
