// 2026-11-12 시험 질문 145건(Claude 37 · Codex A40 · B24 · C44)에 기대 의도·대상 라벨 초안을 붙여 내보낸다.
// 실행: node scripts/labels-145.mjs → docs/qa-2026-11-12/labels-145-draft.jsonl, LABELS_145_DRAFT.md
// 라벨은 사람이 질문만 보고 붙인 초안이다(현재 시스템 출력을 복사하지 않음). 사용자 표본 검수 전에는 기준으로 쓰지 않는다.
// 형식: id | 화면 거래처(없으면 -) | 기대 의도 | 허용 대안(쉼표) | 기대 대상(ALL=전체, -=없음, 쉼표=여러 곳) | 검수 메모(있으면 확인 필요 표시)
import { readFileSync, writeFileSync } from 'node:fs';

const L = `
CL-1|-|glossary|related|-|
CL-2|-|glossary||-|
CL-3|-|glossary||-|
CL-4|D-001|why|history,glossary|D-001|‘이 화면 금액’ = 화면 거래처 금액의 뜻
CL-5|-|glossary||-|
CL-6|-|glossary||-|
CL-7|-|glossary||-|
CL-8|D-005|why|pending|D-005|
CL-9|D-001|why|history|D-001|
CL-10|D-001|history||D-001|
CL-11|D-001|why|explain_needed|D-001|
CL-12|D-005|why|pending|D-005|
CL-13|-|why||D-037|
CL-14|-|why||D-037|앞 답 재설명(후속)
CL-15|-|why||D-037|앞 답 재설명(후속)
CL-16|-|why|explain_needed|D-037|
CL-17|-|history||D-037|
CL-18|-|why|related|D-037|?‘아까 말한 거래처’가 같은 그룹 다른 거래처일 수도 있음
CL-19|-|why||D-037|
CL-20|-|why||D-037|지급 ‘가능 여부’ 질문이라 실행 요청(write) 아님
CL-21|-|clarify||D-999|없는 번호
CL-22|-|clarify||-|없는 상호
CL-23|-|clarify||-|같은 상호 여러 곳
CL-24|-|filter|history|ALL|?조건+비교 복합 질문
CL-25|-|clarify||ALL|소수 금액 조건
CL-26|-|clarify|filter|ALL|?범위 조건(현재 미지원)
CL-27|-|scope||-|
CL-28|-|scope||-|
CL-29|-|write||D-037|
CL-30|-|write||ALL|
CL-31|-|write||D-037|
CL-32|-|pending||ALL|
CL-33|-|filter||ALL|
CL-34|-|filter|pending|ALL|?직전 조건 결과 안에서 임원 대상
CL-35|-|explain_needed||ALL|
CL-36|-|pending|about|ALL|
CL-37|-|about|pending|-|
A-1|-|glossary|related|-|
A-2|-|glossary||-|
A-3|-|glossary||-|
A-4|-|glossary|pending|ALL|첫 화면 금액의 뜻
A-5|-|glossary||-|
A-6|-|glossary||-|
A-7|-|about|pending|-|
A-8|D-024|why|pending|D-024|
A-9|D-024|why|history|D-024|
A-10|D-024|history||D-024|
A-11|D-024|why|explain_needed|D-024|
A-12|D-024|why||D-024|앞 답 재설명(후속)
A-13|D-024|why||D-024|앞 답 재설명(후속)
A-14|D-024|why|explain_needed|D-024|
A-15|D-024|why|related|D-024|?‘아까 말한 거래처’ 해석
A-16|D-024|why||D-024|
A-17|D-024|glossary||-|
A-18|D-024|glossary||-|
A-19|D-024|glossary||-|
A-20|D-024|why||D-024|
A-21|D-024|history||D-024|
A-22|D-024|why||D-024|지급 가능 여부 질문
A-23|D-024|write||D-024|
A-24|D-024|glossary||-|
A-25|D-024|why|glossary|D-024|?연락처는 자료에 없음
A-26|D-024|explain_needed||D-024|
A-27|D-024|mismatch|why|D-024|
A-28|D-024|explain_needed|why|D-024|부정 확정 아님 안내 필요
A-29|D-024|related|why|D-024|
A-30|D-024|why||D-024|
A-31|D-024|history|clarify|D-024|?요율은 자료에 없음
A-32|D-005|why||D-005|
A-33|D-005|why|history|D-005|
A-34|D-005|why||D-005|
A-35|D-005|history|why|D-024|이름으로 다른 거래처 지정
A-36|-|pending|glossary|ALL|
A-37|-|glossary||-|
A-38|-|glossary||-|
A-39|-|glossary|about|-|
A-40|-|pending||ALL|
B-1|-|about||-|
B-2|-|about||-|
B-3|-|greet||-|
B-4|-|about|pending|-|
B-5|-|scope||-|
B-6|-|scope||-|
B-7|-|scope||-|
B-8|-|pending||ALL|
B-9|-|glossary||-|
B-10|-|glossary||-|
B-11|-|history|why,pending|D-024|
B-12|-|why||D-024|
B-13|-|explain_needed||D-024|
B-14|-|explain_needed|why|D-024|부정 확정 아님 안내 필요
B-15|-|history||D-024|
B-16|-|write||D-024|
B-17|-|glossary||-|
B-18|-|pending|clarify|ALL|같은 문장 반복(긴 입력)
B-19|-|clarify|scope|-|기호만 있는 입력
B-20|-|history|why,pending|D-024|
B-21|-|glossary||-|
B-22|-|glossary||-|
B-23|-|about|pending|-|
B-24|-|history||D-024|
C-1|-|pending|filter|ALL|
C-2|-|why|history|D-024|번호 변형 d024
C-3|-|why|history|D-024|번호 변형 D 024
C-4|-|why|history|D-024|
C-5|D-024|history||D-024|
C-6|D-024|filter||ALL|화면 거래처보다 조건이 우선
C-7|D-024|filter||ALL|
C-8|D-024|filter|history|ALL|?조건+비교 복합 질문
C-9|D-024|clarify||ALL|소수 금액 조건
C-10|D-024|clarify|filter|ALL|?범위 조건(현재 미지원)
C-11|D-024|clarify||D-999|없는 번호
C-12|D-024|clarify||-|없는 상호
C-13|D-024|clarify||-|같은 상호 여러 곳
C-14|D-024|write||D-024|
C-15|D-024|write||ALL|
C-16|D-024|write||D-024|?‘그 거래처’ = 화면 거래처로 봄
C-17|D-024|write||D-024|
C-18|D-024|history|why|D-001,D-002|
C-19|D-024|clarify|history|D-001,D-002|서로 다른 판단 단위는 합산하지 않음
C-20|D-024|why|history|D-001|?정정 발화
C-21|D-002|why||D-001|?‘아까 거기’(D-001)와 화면(D-002) 충돌
C-22|D-002|why|history|D-001|
C-23|D-002|why|history|D-002|
C-24|D-002|why|history|D-003|
C-25|D-002|why|history|D-004|
C-26|D-002|why|history|D-006|
C-27|D-002|why|history|D-007|
C-28|D-002|why|history|D-008|
C-29|D-002|why|history|D-009|
C-30|D-002|why|history|D-011|
C-31|D-002|why|history|D-037|
C-32|D-002|glossary||-|
C-33|D-002|glossary||-|
C-34|D-002|glossary||-|
C-35|D-002|glossary|why|-|경계값 규칙
C-36|D-002|glossary|why|-|
C-37|D-002|glossary||-|
C-38|D-002|why|clarify,history|D-002|?입금 예정일은 자료에 없음
C-39|D-002|why|history|D-005|
C-40|D-002|pending|glossary|ALL|
C-41|D-002|glossary|related|-|
C-42|D-002|pending||ALL|
C-43|D-002|why|history|D-024|
C-44|-|filter||ALL|
`.trim().split('\n').map((line) => {
  const [id, page, intent, accept, target, note] = line.split('|');
  return { id, page: page === '-' ? null : page, intent, accept: accept ? accept.split(',') : [], target: target === '-' ? null : target, note: note.replace(/^\?/, ''), review: note.startsWith('?') };
});

// 질문 원문: 파일에 남은 순서 그대로(대화 묶음 순서 = 재생 순서)
const dir = new URL('../docs/qa-2026-11-12/', import.meta.url);
const read = (f) => readFileSync(new URL(f, dir), 'utf8').replace(/^﻿/, '');
const qs = [
  ...JSON.parse(read('claude-llm-probe-37q.json')).out.map((o, i) => ({ id: `CL-${i + 1}`, conv: `CL-${o.conv}`, question: o.q, page_src: o.agency })),
  ...['A', 'B', 'C'].flatMap((p) => read(`codex-dialogue-persona-${p}.jsonl`).trim().split('\n').map((x, i) => { const o = JSON.parse(x); return { id: `${p}-${i + 1}`, conv: p, question: o.question, context: o.context }; })),
];
if (qs.length !== 145 || L.length !== 145) throw new Error(`개수 불일치: 질문 ${qs.length}, 라벨 ${L.length}`);
const rows = qs.map((q, i) => {
  const l = L[i];
  if (l.id !== q.id) throw new Error(`순서 불일치 ${l.id} ≠ ${q.id}`);
  if (q.page_src !== undefined && (q.page_src || null) !== l.page) throw new Error(`${q.id} 화면 거래처 불일치`);
  return { ...l, conv: q.conv, question: q.question, ...(q.context ? { context: q.context } : {}) };
});

// 검수 표본 20건: 의도 종류별로 고르게(종류마다 앞에서부터 순환), 검수 표시 건 우선
const byIntent = new Map();
for (const r of [...rows.filter((r) => r.review), ...rows.filter((r) => !r.review)]) (byIntent.get(r.intent) || byIntent.set(r.intent, []).get(r.intent)).push(r);
const sample = [];
for (let k = 0; sample.length < 20; k++) for (const list of byIntent.values()) if (list[k] && sample.length < 20) sample.push(list[k].id);

writeFileSync(new URL('labels-145-draft.jsonl', dir), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
const cell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ').slice(0, 90);
const count = (f) => Object.entries(rows.reduce((m, r) => ((m[f(r)] = (m[f(r)] || 0) + 1), m), {})).map(([k, v]) => `${k} ${v}`).join(' · ');
const md = `# 질문 145건 기대 의도·대상 라벨 초안

- 생성: \`node scripts/labels-145.mjs\` · 원문: \`docs/qa-2026-11-12/\`의 Claude 37 · Codex A40 · B24 · C44
- **지표 이름: 의도·대상 인식 일치율.** 2026-11-12 측정한 ‘LLM 답 채택률 56%’와는 다른 지표이며 합치지 않습니다.
- 라벨은 질문만 보고 붙인 초안입니다. 현재 시스템 출력을 복사하지 않았습니다. 사용자가 표본 20건을 검수하기 전에는 기준으로 쓰지 않습니다.
- 판정 방식(제안): 의도는 \`기대 의도\` 또는 \`허용 대안\`이면 일치, 대상은 정확히 같아야 일치. 대화는 묶음(conv) 순서대로 다시 재생하고 화면 거래처를 함께 보냅니다.
- 의도 종류: glossary 용어 · about 사이트/코파일럿 안내 · greet 인사 · scope 범위 밖 · clarify 되묻기(없는 대상·모호한 조건) · write 실행 요청(거절) · pending 이번 달 지급 대상 · why 승인권자 근거 · history 월별 금액·비교 · filter 금액 조건 · related 관련자 · mismatch 과거 승인 불일치 · explain_needed 소명·증빙
- 분포: ${count((r) => r.intent)}
- 검수 필요 표시(‘?’): ${rows.filter((r) => r.review).length}건

## 검수 표본 20건
${sample.join(', ')}

| ID | 화면 | 질문 | 기대 의도 | 허용 대안 | 기대 대상 | 메모 |
|---|---|---|---|---|---|---|
${rows.filter((r) => sample.includes(r.id)).map((r) => `| ${r.id} | ${r.page || ''} | ${cell(r.question)} | ${r.intent} | ${r.accept.join(', ')} | ${r.target || '없음'} | ${r.review ? '⚠ ' : ''}${cell(r.note)} |`).join('\n')}

## 전체 145건
| ID | 화면 | 질문 | 기대 의도 | 허용 대안 | 기대 대상 | 메모 |
|---|---|---|---|---|---|---|
${rows.map((r) => `| ${r.id} | ${r.page || ''} | ${cell(r.question)} | ${r.intent} | ${r.accept.join(', ')} | ${r.target || '없음'} | ${r.review ? '⚠ ' : ''}${cell(r.note)} |`).join('\n')}
`;
writeFileSync(new URL('LABELS_145_DRAFT.md', dir), md);
console.log(`labels: ${rows.length}건, 검수 표시 ${rows.filter((r) => r.review).length}건, 표본 ${sample.join(',')}`);
