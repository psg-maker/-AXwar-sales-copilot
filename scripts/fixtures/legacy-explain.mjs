// 개선 전(커밋 2a8cd9e) public/explain.js 원본 — 개선 전후 비교 전용. 운영 코드에서 쓰지 않는다.
// 코파일럿 설명 재료. 질문 의도를 고르고, 서버가 확정한 판정에서 '사실'만 뽑아 쉬운 문장으로 만든다.
// 계산·판정은 하지 않는다(rules.js 결과만 읽음). 서버·브라우저 공용, DOM 접근 없음.
const krw = (n) => (n == null ? '없음' : `${n.toLocaleString('ko-KR')}원`);
const LIMIT = 2_000_000;
const POLICY = '00_common/approval_authority_policy.md · 판매장려금 지급 한도';
const REBATE_SRC = '01_corevia/sales/sales_rebate_payment_cv.csv';
const AGENCY_SRC = '01_corevia/master/m_agency_cv.csv';
const DEPOSIT_SRC = '01_corevia/financials/fin_collection_history_cv.csv';

// 승인·반려·지급 같은 '쓰기' 요청은 실행하지 않고 안내만 한다(합의 T9).
const WRITE = /(승인|반려|지급|인계|상신|처리|확정|취소)\s*(해|해줘|해 줘|하라|해라|시켜|부탁)/;

export function classify(q) {
  if (WRITE.test(q)) return 'write';
  if (/소명.*(요청서|작성|초안)|요청서/.test(q)) return 'draft';
  if (/소명|정리|부족|증빙/.test(q)) return 'explain_needed';
  if (/왜|이유|임원/.test(q)) return 'why';
  if (/관련|대표|그룹/.test(q)) return 'related';
  if (/승인권한|문제|이상|불일치/.test(q)) return 'mismatch';
  if (/지급|대상|이번 ?달/.test(q)) return 'pending';
  return 'unknown';
}

// S = { agencies, groups, checks, flags, this_month } (서버 확정 상태), ctx = { agency_id }
export function buildFacts(q, S, ctx = {}) {
  let intent = classify(q);
  const groupOf = new Map();
  for (const g of S.groups) for (const id of g.members) groupOf.set(id, g);
  const id = (q.match(/D-\d{3}|T-\d{3}/i)?.[0] || ctx.agency_id || '').toUpperCase();
  const agency = S.agencies.find((a) => a.agency_id === id);
  const person = S.agencies.find((a) => q.includes(a.representative_name));
  if (intent === 'unknown' && person) intent = 'related';
  const month = S.this_month;
  const out = { intent, target: '전체', as_of: S.as_of, facts: [], sources: [], links: [] };
  const fact = (label, value, kind = 'derived') => out.facts.push({ label, value: String(value), kind });

  if (intent === 'write') {
    out.facts.push({ label: '요청한 처리', value: '실행하지 않음(코파일럿은 설명만 합니다)', kind: 'mock' });
    out.links.push({ href: '#/payout', label: '지급 요청 화면에서 담당자가 처리' });
  } else if (intent === 'draft') {
    out.target = agency ? agency.agency_id : '거래처 미지정';
    if (agency) out.links.push({ href: `#/draft/${agency.agency_id}`, label: `${agency.agency_id} 소명 요청서 편집·저장` });
  } else if (intent === 'pending') {
    const now = S.checks.filter((c) => c.period_ym === month && c.pending_count);
    const exec = now.filter((c) => c.required === '영업임원');
    const pend = now.reduce((s, c) => s + c.pending_count, 0);
    out.target = `${month} 귀속분`;
    fact('가상기업 기준일', S.as_of, 'src');
    fact('지급 대기 건수', `${pend}건`, 'src');
    fact('지급 대기 합계', krw(now.reduce((s, c) => s + c.total_krw, 0)), 'src');
    fact('팀 자체 승인 가능', `${pend - exec.reduce((s, c) => s + c.pending_count, 0)}건`);
    fact('승인 기준', `${krw(LIMIT)} 이하 영업지원팀 / 초과 영업임원`, 'src');
    for (const c of exec) fact(`임원 승인 필요 ${c.unit_id}`, `${c.members.join('·')} ${c.pending_count}건 합계 ${krw(c.total_krw)}`);
    out.sources.push(REBATE_SRC, POLICY, `A05·data_dictionary.md: 가상기업 기준일 ${S.as_of}`, `가정: 기준일 ${S.as_of}에 미지급인 ${month}분을 이번 달 지급 대상으로 봄`);
    out.links.push({ href: '#/payout', label: '지급 요청 화면' });
  } else if (intent === 'related') {
    const name = person?.representative_name;
    const groups = name ? [...new Set(S.agencies.filter((a) => a.representative_name === name).map((a) => groupOf.get(a.agency_id)).filter(Boolean))] : S.groups;
    out.target = name ? `대표자 ${name}` : '전체 관련자 그룹';
    if (name) fact('대표자 등록 거래처', S.agencies.filter((a) => a.representative_name === name).map((a) => a.agency_id).join('·'), 'src');
    fact('관련자 그룹 수', `${groups.length}개`);
    for (const g of groups) fact(g.group_id, `${g.members.join('·')} (${g.links.map((l) => `${l.a}–${l.b} ${l.matched.join('·')} 일치`).join(', ')})`);
    out.sources.push(AGENCY_SRC, '규칙: 대표자·주소·정산계좌 중 2개 이상 일치, 전이 연결(data_dictionary.md)');
    out.links.push({ href: '#/issues', label: '확인 필요 화면' });
  } else if (intent === 'mismatch') {
    const ms = S.checks.filter((c) => c.mismatch);
    fact('승인권한 불일치 의심', `${ms.length}건`);
    for (const c of ms) fact(`${c.unit_id} ${c.period_ym}`, `합계 ${krw(c.total_krw)} · 필요 ${c.required} · 기록 ${c.approvers.join(', ')}`);
    out.sources.push(REBATE_SRC, POLICY, '정황이며 부정 확정 아님');
    out.links.push({ href: '#/issues', label: '확인 필요 화면' });
  } else if (intent === 'why') {
    if (!agency) { out.intent = 'unknown'; return out; }
    const g = groupOf.get(id);
    const unit = g ? g.group_id : id;
    const c = S.checks.find((x) => x.unit_id === unit && x.period_ym === month);
    out.target = `${id}${g ? ` (${g.group_id})` : ''}`;
    fact('관련자 그룹', g ? `${g.group_id}: ${g.members.join('·')}` : '없음(단독 판단)');
    if (g) fact('묶인 이유', g.links.map((l) => `${l.a}–${l.b} ${l.matched.join('·')} 일치`).join(', '));
    fact(`${month} 합계`, c ? krw(c.total_krw) : '없음');
    fact('승인 기준', `${krw(LIMIT)} 이하 영업지원팀 / 초과 영업임원`, 'src');
    fact('필요 승인', c ? c.required : '-');
    out.sources.push(AGENCY_SRC, REBATE_SRC, POLICY);
    out.links.push({ href: `#/agency/${id}`, label: `${id} 거래처 보기` });
  } else if (intent === 'explain_needed') {
    const units = [...new Set(S.checks.filter((c) => c.mismatch).map((c) => c.unit_id))];
    for (const u of units) fact(`${u} 승인 기록`, `${S.checks.filter((c) => c.mismatch && c.unit_id === u).map((c) => c.period_ym).join(', ')}: 필요 권한과 기록이 다름`);
    for (const f of S.flags) fact(`${f.agency_id} 입금 ${f.deposit_id}`, `${f.bank_account_no} (${f.account_owners.join('·') || '미등록'} 등록계좌)`, 'src');
    fact('요청할 증빙', '주소·계좌 공유 사유 증빙, 승인 당시 근거, 입금 주체 확인 자료', 'assume');
    out.sources.push(REBATE_SRC, DEPOSIT_SRC, '결정 Q2: 정황별 필수 증빙(W07_DECISIONS.md)');
    out.links.push({ href: '#/payout', label: '증빙 접수 관리' });
  }
  return out;
}

// 규칙 기반 설명 문장(LLM이 없거나 실패할 때). 숫자는 facts에 있는 값만 쓴다.
export function ruleText(f) {
  const v = (label) => f.facts.find((x) => x.label === label)?.value;
  switch (f.intent) {
    case 'write': return '승인·반려·지급 같은 처리는 코파일럿이 실행하지 않습니다. 지급 요청 화면에서 담당자가 직접 처리해 주세요.';
    case 'draft': return f.links.length ? `${f.target} 소명 요청서 초안을 열어 내용을 확인한 뒤 저장하세요. 사실 확인 절차이며 부정을 판단한 것이 아닙니다.` : '어느 거래처의 요청서를 만들까요? 예: "D-024 소명 요청서 작성해 줘"';
    case 'pending': return `지급 대기는 ${v('지급 대기 건수')}입니다. 이 중 ${v('팀 자체 승인 가능')}은 팀이 자체 승인할 수 있고, 관련자 합계가 200만 원을 넘는 그룹은 영업임원 승인이 필요합니다.`;
    case 'related': return `관련자 그룹은 ${v('관련자 그룹 수')}입니다. 대표자·주소·계좌 중 2개 이상이 같으면 한 그룹으로 묶고 장려금을 합산합니다.`;
    case 'mismatch': return `승인권한 불일치 의심은 ${v('승인권한 불일치 의심')}입니다. 그룹 합계로는 영업임원 승인 대상인데 영업지원팀 승인으로 기록된 달입니다. 부정이 확정된 것은 아닙니다.`;
    case 'why': return v('관련자 그룹')?.startsWith('없음') ? `관련자 그룹이 없어 단독으로 판단합니다. 필요 승인은 ${v('필요 승인')}입니다.` : `한 거래처만 보면 200만 원 이하일 수 있지만, 관련자 그룹으로 합산하면 ${Object.values(f.facts).find((x) => x.label.endsWith('합계'))?.value}입니다. 그래서 필요 승인은 ${v('필요 승인')}입니다. 판단은 규칙 코드가 했고, 저는 결과를 설명합니다.`;
    case 'explain_needed': return '소명이 필요한 부분은 사실 표의 승인 기록 불일치와 입금 계좌 정황입니다. 공유 사유를 확인할 증빙을 요청하세요. 사유가 확인되어도 관련자 합산과 임원 승인은 유지됩니다.';
    default: return '아직 이해하지 못한 질문입니다. 아래 추천 질문을 눌러 보세요.';
  }
}

// ---------- AI 문장 검증(합의 T9) ----------
// AI 문장에서 날짜·문서/거래처 ID·금액·건수·기타 숫자를 종류별로 뽑아, 서버 사실(항목·값·대상·근거·기준일)에
// 같은 종류로 있는 것만 통과시킨다. 사실에 없는 값은 종류와 원문을 함께 돌려준다(근거 없는 숫자를 무조건 허용하지 않음).
const DATE_KR = /(\d{4})\s*년\s*(\d{1,2})\s*월(?:\s*(\d{1,2})\s*일)?/g;
const DATE_ISO = /(\d{4})-(\d{2})(?:-(\d{2}))?/g;
const ID = /\b(?:AR-D|PR|DP|RB|CH|CS|TR|TD|D|T|G)-\d{2,}\b/g;
const AMOUNT = /(\d{1,3}(?:,\d{3})+|\d+)\s*(만\s*)?원/g;
const COUNT = /(\d+)\s*(건|개월|곳|개)/g;
const BARE = /\d[\d,]*\d|\d/g;
const pad2 = (n) => String(n).padStart(2, '0');

function scan(text) {
  const out = { date: [], id: [], amount: [], count: [], number: [] };
  let rest = text;
  const take = (re, fn) => { rest = rest.replace(re, (...m) => { fn(m); return ' '; }); };
  take(DATE_KR, (m) => out.date.push({ text: m[0], value: m[3] ? `${m[1]}-${pad2(m[2])}-${pad2(m[3])}` : `${m[1]}-${pad2(m[2])}` }));
  take(DATE_ISO, (m) => out.date.push({ text: m[0], value: m[3] ? `${m[1]}-${m[2]}-${m[3]}` : `${m[1]}-${m[2]}` }));
  take(ID, (m) => out.id.push({ text: m[0], value: m[0] }));
  take(AMOUNT, (m) => out.amount.push({ text: m[0], value: String(Number(m[1].replace(/,/g, '')) * (m[2] ? 10000 : 1)) }));
  take(COUNT, (m) => out.count.push({ text: m[0], value: `${Number(m[1])}${m[2]}` }));
  take(BARE, (m) => out.number.push({ text: m[0], value: m[0].replace(/,/g, '') }));
  return out;
}

export function checkClaims(text, f) {
  const corpus = [f.target, f.as_of, ...f.sources, ...f.facts.map((x) => `${x.label} ${x.value}`)].filter(Boolean).join(' \n ');
  const known = scan(corpus);
  const k = Object.fromEntries(Object.entries(known).map(([t, xs]) => [t, new Set(xs.map((x) => x.value))]));
  // 사실 값에 나열된 ID 개수(예: 'D-011·D-024·D-037' → 3곳/3개)도 확인된 건수로 본다.
  for (const x of f.facts) {
    const n = (x.value.match(ID) || []).length;
    if (n > 1) for (const u of ['곳', '개', '건']) k.count.add(`${n}${u}`);
  }
  const claims = scan(text);
  const unknown = [];
  for (const c of claims.date) {
    const ok = k.date.has(c.value) || (c.value.length === 7 && [...k.date].some((d) => d.startsWith(c.value)));
    if (!ok) unknown.push({ type: '날짜', text: c.text });
  }
  for (const c of claims.id) if (!k.id.has(c.value)) unknown.push({ type: c.value.startsWith('D-') || c.value.startsWith('T-') || c.value.startsWith('G-') ? '거래처·그룹 ID' : '문서 ID', text: c.text });
  for (const c of claims.amount) if (!k.amount.has(c.value)) unknown.push({ type: '금액', text: c.text });
  for (const c of claims.count) if (!k.count.has(c.value)) unknown.push({ type: '건수', text: c.text });
  // 단위 없는 숫자: 1~9 같은 서수·문장 숫자는 건너뛰고, 두 자리 이상만 사실에 있는지 본다.
  const knownBare = new Set([...k.number, ...k.amount, ...[...k.count].map((x) => x.replace(/\D/g, ''))]);
  for (const c of claims.number) if (c.value.length >= 2 && !knownBare.has(c.value)) unknown.push({ type: '숫자', text: c.text });
  return unknown.filter((u, i, a) => a.findIndex((x) => x.type === u.type && x.text === u.text) === i);
}
