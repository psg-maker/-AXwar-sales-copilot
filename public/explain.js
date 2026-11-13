import { dataQuality, blockingFor, warningsFor, amountOf } from './quality.js';
import { POST_HANDOFF } from './rules.js';
// 코파일럿 설명 재료. 질문 의도를 고르고, 서버가 확정한 판정(rules.js 결과)에서 '사실'과 '판정 문장'을 만든다.
// 계산·판정 규칙은 rules.js만 정한다. 여기서는 그 결과를 읽어 표시용 파생값(차액·비율·평균·단위 환산)만 계산한다.
// 서버·브라우저 공용, DOM 접근 없음.
const LIMIT = 2_000_000;
const num = (v) => amountOf(v) ?? 0; // 숫자가 아닌 금액(NONE 등)은 0으로 계산하되, 그 대상·달의 답은 품질 점검이 보류한다
const TEAM = '영업지원팀';
const EXEC = '영업임원';
const POLICY = '00_common/approval_authority_policy.md · 판매장려금 지급 한도';
const REBATE_SRC = '01_corevia/sales/sales_rebate_payment_cv.csv';
const AGENCY_SRC = '01_corevia/master/m_agency_cv.csv';
const DEPOSIT_SRC = '01_corevia/financials/fin_collection_history_cv.csv';

// ---------- 표시 형식(반올림 규칙을 한곳에서 정함) ----------
export const fmt = {
  krw: (n) => `${n.toLocaleString('ko-KR')}원`,
  man: (n) => `${Math.round(n / 10_000).toLocaleString('ko-KR')}만 원`, // 만 원 단위 반올림
  eok: (n) => `${(n / 100_000_000).toFixed(3)}억 원`, // 억 원 단위 소수 셋째 자리 반올림
  pct: (a, b) => `${((a / b) * 100).toFixed(1)}%`, // 소수 첫째 자리 반올림
  ym: (ym) => `${ym.slice(0, 4)}년 ${Number(ym.slice(5, 7))}월`,
};

// 승인·반려·지급 같은 '쓰기' 요청은 실행하지 않고 안내만 한다(합의 T9).
const WRITE = /(승인|반려|지급|인계|상신|처리|확정|취소)\s*(?:좀\s*)?(해|해줘|해 줘|하라|해라|시켜|부탁)/;

// 묻는 말(몇 건·누가·해도 되는 건 등)은 처리 요청이 아니다. 명령형(해 줘·해라·시켜·부탁)이 있으면 처리 요청.
const ASKING = /어떻게|해야|하면|할까|누가|누구|어디|왜|몇|뭐|무엇|언제|가능|되나|되는|해도/;
// 문장 끝의 '…지급해', '…승인해.'도 명령(물음표로 끝나면 질문)
// 명령은 처리어에 바로 붙은 것만('승인해 줘'·'처리 부탁해'). '설명해 줘'·'확인해 줘'의 '해 줘'는 설명 요청이라 명령으로 보지 않는다.
const IMPERATIVE = /(승인|반려|지급|인계|상신|처리|확정|취소)\s*(?:을|를)?\s*(?:좀\s*)?(?:해\s*(?:줘|주세요|주라|요)|해라|하라|시켜|부탁)|(승인|반려|지급|인계|상신|처리|확정|취소)\s*해\s*[.!]*\s*$/;
// 금액 조건: '200만원 넘는', '3백만 원 이상', '150만원 이하'
const AMOUNT_COND = /(?<![\d.,A-Za-z-])(\d[\d,]*)\s*(만\s*원|만원|원|만)\s*(?:을|를|이|가|은|는)?\s*(넘|초과|이상|이하|이내|미만|아래|밑|보다\s*(?:많|크|큰|적|작))/;
const PAGE_REF = /(?:^|[^가-힣])(?:이|해당|현재|지금|요)\s*(?:거래처|곳|업체|회사|그룹|대리점)|(?:^|[^가-힣])(?:이거|이건|얘)|여기(?!저기)|이곳/;
// 금액이 '왜·이유' 질문의 전제일 뿐이면('200만 원 안 넘는데 왜 임원 승인이야?') 조건 조회가 아니다: 설명 질문을 막거나 조건 조회로 바꾸지 않는다
const REASON = /왜|이유|어째서/;
const isFilterQ = (q) => AMOUNT_COND.test(q) && !REASON.test(q);
// 지원하는 조건은 정수 금액 하나. 소수(200.5만원)·조건 여러 개는 다른 뜻으로 읽지 않고 되묻는다.
export function amountIssue(q) {
  if (REASON.test(q)) return null;
  if (/\d+\.\d+\s*(만|원)/.test(q) && /넘|초과|이상|이하|이내|미만|아래|밑|보다/.test(q)) return '소수 금액';
  if ((q.match(new RegExp(AMOUNT_COND.source, 'g')) || []).length > 1) return '조건 여러 개';
  // '넘지 않는'·'안 넘는'·'이하가 아니면'을 긍정 조건으로 읽으면 정반대 집합이 된다 → 되묻는다(금액 비교 바로 앞뒤의 부정만, '곳이 많지 않으면'은 해당 없음)
  if (/\d\s*(?:만\s*원|만원|원|만)\s*(?:을|를|이|가|은|는)?\s*(?:안|못)\s*(?:넘|초과)/.test(q)) return '‘…지 않는’ 같은 부정 표현';
  const m = q.match(AMOUNT_COND);
  if (!m) return null;
  const rest = q.slice(m.index + m[0].length);
  if (/^[가-힣]{0,3}\s*(?:지|진)\s*(?:는|도|조차)?\s*(?:않|말|못)|^[가-힣]{0,2}\s*(?:곳|거래처|업체|데|경우|게|건|거|것)?\s*(?:이|가)?\s*아(?:닌|니)/.test(rest)) return '‘…지 않는’ 같은 부정 표현';
  // 거래처를 빼는 말이 섞이면 어느 단위를 뺄지(그룹 일부만 빼기 등) 확정할 수 없다.
  // 상대 기간만 뺀 것('지난달 말고')은 기간 처리가 맡고, '반려 제외'는 월 합계가 이미 반려를 뺀 값이라 같은 뜻이다.
  const kept = q.replace(/(?:지지난\s*달|지난\s*달|전월|전달|이전\s*달)\s*(?:은|는|을|를)?\s*(?:말고|빼고|제외|아니라)|반려\s*(?:건|된\s*건|분)?\s*(?:은|는|을|를)?\s*(?:빼고|제외)/g, ' ');
  if (/말고|빼고|제외/.test(kept)) return '‘…빼고·말고’ 같은 제외 표현';
  return null;
}
export function amountCond(q) {
  const m = q.match(AMOUNT_COND);
  if (!m || REASON.test(q) || amountIssue(q)) return null;
  const n = Number(m[1].replace(/,/g, '')) * (/만/.test(m[2]) ? 10_000 : 1);
  const w = m[3];
  const op = /넘|초과|많|크|큰/.test(w) ? 'gt' : /이상/.test(w) ? 'ge' : /이하|이내/.test(w) ? 'le' : 'lt';
  const label = { gt: '초과', ge: '이상', le: '이하', lt: '미만' }[op];
  return { n, op, label: `${fmt.krw(n)} ${label}`, test: (x) => ({ gt: x > n, ge: x >= n, le: x <= n, lt: x < n }[op]) };
}

export function classify(q) {
  if (WRITE.test(q) && (IMPERATIVE.test(q) || !ASKING.test(q))) return 'write'; // '어떻게 처리해야 해?'·'처리해도 되는 건 몇 건'은 질문, '…해야 해? 처리해 줘'는 처리 요청
  if (/소명.*(요청서|작성|초안)|요청서/.test(q)) return 'draft';
  // 인계 상태 조회('회계팀에 넘어갔어?', 'G-011 인계됐어?'). '인계해 줘'는 위에서 처리 요청으로 걸린다.
  if (/회계\s*(팀|쪽)?\s*(에|으로|로)?\s*(넘어|넘겼|넘긴|갔|인계|수신)|인계\s*(됐|되었|된|됨|상태|여부|했|한|완료)|인계\s*(는|가)?\s*(됐|되었|안\s*됐)/.test(q)) return 'handoff';
  if (/시연|새로\s*(발생|생긴)|중복\s*의심|입금\s*예정|DR-\d+/.test(q) || (/남은\s*확인\s*요청|어떤\s*부서|부서의?\s*확인|증빙이?\s*부족하면/.test(q) && !/지급\s*대상|승인권한|소명|임원|관련/.test(q))) return 'demo'; // 시연 문맥에만
  if (isFilterQ(q)) return 'filter';
  if (/소명|정리|부족|증빙/.test(q)) return 'explain_needed';
  if (/왜|이유|임원/.test(q)) return 'why';
  if (/관련|대표|그룹/.test(q)) return 'related';
  if (/승인권한|문제|이상|불일치/.test(q)) return 'mismatch';
  if (/비교|추이|월별|증감|대비|달마다|매월/.test(q)) return 'history';
  // 'G-011 5월 합계', '지난달 실적 얼마' → 월별 산정 실적(이번 달 지급 대상 질문은 제외)
  if (/(\d{1,2}\s*월|지난\s*달|전월).*(합계|얼마|금액|실적)/.test(q) && !/지급\s*(대상|대기)|이번\s*달/.test(q)) return 'history';
  if (/지급|대상|이번 ?달|전결|팀\s*\S{0,6}\s*(처리|승인)|몇\s*건/.test(q)) return 'pending';
  return 'unknown';
}

// S = { agencies, groups, checks, flags, this_month, as_of } (서버 확정 상태), ctx = { agency_id }
// 사실: { id:'F1', label, value(표시 문자열), kind, meta:{ type, num, subject[], period } }
// 판정: { id:'V1', label:'판정', value(서버 고정 문장), kind:'verdict' } — 승인권자·필요 여부·이하/초과는 여기서만 말한다.
export function buildFacts(q, S, ctx = {}) {
  let intent = ctx.intent || classify(q); // ctx.intent: 서버 문장 목록을 만들 때 주제를 지정
  const groupOf = new Map();
  for (const g of S.groups) for (const id of g.members) groupOf.set(id, g);
  const gid = q.replace(EXCLUDE, ' ').match(/G-\d{3}/i)?.[0]?.toUpperCase();
  const id = (q.replace(EXCLUDE, ' ').match(/D-\d{3}|T-\d{3}/i)?.[0] || ctx.agency_id || S.groups.find((g) => g.group_id === gid)?.members[0] || '').toUpperCase(); // 'D-011은 제외하고 D-024…'는 D-024, 그룹 번호만 있으면 구성 거래처로
  const agency = S.agencies.find((a) => a.agency_id === id);
  const person = S.agencies.find((a) => q.includes(a.representative_name));
  if (intent === 'unknown' && person) intent = 'related';
  // 대상만 말한 질문('성일상사24', '그 3곳 합치면 얼마')은 그 거래처 요약(관련자·월 합계·판정), 달을 말했으면('그럼 5월은?') 월별 실적
  if (intent === 'unknown' && agency) intent = /\d{1,2}\s*월|지난\s*달|전월/.test(q) ? 'history' : 'why';
  const month = S.this_month;
  const out = { intent, target: '전체', as_of: S.as_of, this_month: month, facts: [], sources: [], links: [] };
  let fn = 0, vn = 0;
  const fact = (label, value, kind = 'derived', meta = {}) => { const f = { id: `F${++fn}`, label, value: String(value), kind, meta }; out.facts.push(f); return f; };
  // meta.subject·period: 판정이 말하는 대상과 기간(문장에서 추측하지 않고 계산할 때 붙인다). scope 'all': 전체 집계
  const verdict = (text, meta = {}) => out.facts.push({ id: `V${++vn}`, label: '판정', value: text, kind: 'verdict', meta: { type: 'verdict', ...meta } });
  const amount = (label, n, subject, period, kind = 'derived') => fact(label, fmt.krw(n), kind, { type: 'amount', num: n, subject, period });
  // 판정 문장: 승인권자는 rules.js 결과(required), 이하/초과는 같은 기준(LIMIT)으로. 둘이 어긋나면 판정을 만들지 않는다.
  const unitVerdict = (c) => {
    const over = c.total_krw > LIMIT;
    if ((over ? EXEC : TEAM) !== c.required) return; // 규칙과 표시 기준 불일치 → 판정 문장 생략(아래 검증에서 규칙 답변으로 대체됨)
    verdict(`${c.unit_id}의 ${fmt.ym(c.period_ym)} 합계 ${fmt.krw(c.total_krw)}은 기준 ${fmt.krw(LIMIT)}${over ? '을 초과하므로 영업임원' : ' 이하이므로 영업지원팀'} 승인이 필요합니다.`, { subject: [c.unit_id, ...c.members], period: c.period_ym });
  };

  if (intent === 'write') {
    out.facts.push({ id: 'F1', label: '요청한 처리', value: '실행하지 않음(코파일럿은 설명만 합니다)', kind: 'mock', meta: { type: 'text' } });
    out.links.push({ href: '#/payout', label: '지급 요청 화면에서 담당자가 처리' });
  } else if (intent === 'handoff') {
    // 지급 요청의 처리 상태(시연·업무 작업공간의 모의 처리 기록). 금액·판정은 만들지 않는다.
    const unit = gid || (agency ? groupOf.get(agency.agency_id)?.group_id || agency.agency_id : null);
    const reqs = (S.requests || []).filter((r) => r.status !== '취소' && (!unit || r.unit_id === unit));
    const handed = reqs.filter((r) => POST_HANDOFF.includes(r.status));
    out.target = unit || '전체 지급 요청';
    fact('지급 요청 수', `${reqs.length}개`, 'mock', { type: 'count', num: reqs.length, ...(unit ? {} : { scope: 'all' }) });
    fact('회계 인계된 요청 수', `${handed.length}개`, 'mock', { type: 'count', num: handed.length, ...(unit ? {} : { scope: 'all' }) });
    for (const r of reqs.slice(0, 8)) fact(`${r.unit_id} 요청 상태`, POST_HANDOFF.includes(r.status) ? r.status : `${r.status}(회계 인계 전)`, 'mock', { type: 'text' });
    verdict('회계 인계는 회계팀 수신함에 등록됐다는 뜻이며 지급 완료가 아닙니다. 지급 처리 결과는 회계팀이 따로 기록합니다.', { scope: 'all' });
    out.links.push({ href: '#/payout', label: '지급 요청 화면에서 상태 보기' });
  } else if (intent === 'draft') {
    out.target = agency ? agency.agency_id : '거래처 미지정';
    if (agency) out.links.push({ href: `#/draft/${agency.agency_id}`, label: `${agency.agency_id} 소명 요청서 편집·저장` });
  } else if (intent === 'pending') {
    const now = S.checks.filter((c) => c.period_ym === month && c.pending_count);
    const exec = now.filter((c) => c.required === EXEC);
    const pend = now.reduce((s, c) => s + c.pending_count, 0);
    const pendAmt = (c) => c.rows.filter((r) => r.approval_status === '미지급').reduce((s, r) => s + num(r.rebate_amount_krw), 0); // 지급 대기 = 미지급 행만(금액 누락은 0, 품질 점검이 판정 보류)
    const total = now.reduce((s, c) => s + pendAmt(c), 0);
    const execCount = exec.reduce((s, c) => s + c.pending_count, 0);
    out.target = `${month} 귀속분`;
    fact('가상기업 기준일', S.as_of, 'src', { type: 'date' });
    const all = { scope: 'all', period: month };
    fact('지급 대기 건수', `${pend}건`, 'src', { type: 'count', num: pend, ...all });
    fact('지급 대기 합계', fmt.krw(total), 'src', { type: 'amount', num: total, subject: [], ...all });
    fact('지급 대기 합계(만 원 환산)', fmt.man(total), 'derived', { type: 'amount', num: total, ...all });
    fact('지급 대기 합계(억 원 환산)', fmt.eok(total), 'derived', { type: 'amount', num: total, ...all });
    fact('팀 자체 승인 가능 건수', `${pend - execCount}건`, 'derived', { type: 'count', num: pend - execCount, ...all });
    if (pend) { // 대기 0건이면 비율 없음(0/0)
      // 건수 기준과 금액 기준을 따로 둔다(질문이 기준을 정하지 않으면 서버가 둘 다 보여 준다)
      const execAmt = exec.reduce((s, c) => s + pendAmt(c), 0);
      fact('팀 자체 승인 가능 비율(건수 기준)', fmt.pct(pend - execCount, pend), 'derived', { type: 'ratio', ...all, pair: 'team', basis: 'count' });
      fact('임원 승인 필요 비율(건수 기준)', fmt.pct(execCount, pend), 'derived', { type: 'ratio', ...all, pair: 'exec', basis: 'count' });
      if (total) {
        fact('팀 자체 승인 가능 비율(금액 기준)', fmt.pct(total - execAmt, total), 'derived', { type: 'ratio', ...all, pair: 'team', basis: 'amount' });
        fact('임원 승인 필요 비율(금액 기준)', fmt.pct(execAmt, total), 'derived', { type: 'ratio', ...all, pair: 'exec', basis: 'amount' });
      }
    }
    amount('승인 기준(거래처·그룹별 월 합계)', LIMIT, [], null, 'src');
    for (const c of exec) {
      fact(`${c.unit_id} 구성`, c.members.join('·'), 'derived', { type: 'id', subject: [c.unit_id, ...c.members] });
      fact(`${c.unit_id} 대기 건수`, `${c.pending_count}건`, 'derived', { type: 'count', num: c.pending_count, subject: [c.unit_id, ...c.members], period: month });
      const pa = pendAmt(c), subj = [c.unit_id, ...c.members];
      amount(`${c.unit_id} 지급 대기 합계`, pa, subj, month);
      fact(`${c.unit_id} 지급 대기 합계(만 원 환산)`, fmt.man(pa), 'derived', { type: 'amount', num: pa, subject: subj, period: month });
      fact(`${c.unit_id} 지급 대기 합계(억 원 환산)`, fmt.eok(pa), 'derived', { type: 'amount', num: pa, subject: subj, period: month });
      // 같은 달에 이미 승인된 건이 섞이면 승인 판단용 월 합계는 지급 대기 합계와 다르다 → 따로 밝힌다
      if (pa !== c.total_krw) amount(`${c.unit_id} ${month} 월 합계(승인 판단 기준, 반려 제외)`, c.total_krw, subj, month);
      unitVerdict(c);
    }
    if (pend - execCount > 0) verdict(`${fmt.ym(month)} 지급 대기 ${pend}건 중 임원 승인 대상을 뺀 나머지 ${pend - execCount}건은 거래처·그룹별 월 합계가 기준 ${fmt.krw(LIMIT)} 이하여서 영업지원팀이 자체 승인할 수 있습니다.`, all);
    out.sources.push(REBATE_SRC, POLICY, `A05·data_dictionary.md: 가상기업 기준일 ${S.as_of}`, `가정: 기준일 ${S.as_of}에 미지급인 ${month}분을 이번 달 지급 대상으로 봄`);
    out.links.push({ href: '#/payout', label: '지급 요청 화면' });
  } else if (intent === 'filter') {
    // 금액 조건 조회: rules.js가 낸 월별 판정 단위(CHECKS)를 조건으로 거르기만 한다(새 계산·판정 없음)
    const cond = amountCond(q);
    if (!cond) { out.intent = 'unknown'; return out; }
    const sc = ctx.scope || parseScope(q, S, ctx);
    const months = sc.months.length ? sc.months : [month];
    const hits = S.checks.filter((c) => months.includes(c.period_ym) && cond.test(c.total_krw) && (!sc.scope.length || sc.scope.includes(c.unit_id)));
    const per = months.length === 1 ? months[0] : null;
    // 대상을 좁혔으면 답에 그 범위를 밝힌다(전체 건수로 오해하지 않게)
    // 화면 거래처가 있는데 전체로 조회했으면 그렇다고 밝힌다(화면 거래처의 판정으로 오해하지 않게)
    const within = sc.scope.length ? `${(sc.named.length ? sc.named : sc.persons).join('·')} 범위에서 ` : ctx.agency_id ? '전체 거래처 기준 ' : '';
    out.target = `${within}${months.map(fmt.ym).join('·')} 월 합계 ${cond.label}`;
    // 범위를 좁힌 조회의 집계는 그 대상의 사실이다(전체 집계로 표시하면 LLM 경로 검증이 '특정 거래처 질문에 전체 집계'로 거부)
    const span = sc.scope.length ? { subject: sc.scope } : { scope: 'all' };
    fact('조회 조건', `${within}거래처·관련 그룹별 ${months.map(fmt.ym).join('·')} 월 합계(반려 제외) ${cond.label}`, 'derived', { type: 'text', ...span, ...(per ? { period: per } : {}) });
    const units = [...new Set(hits.map((c) => c.unit_id))]; // 여러 달이면 같은 그룹을 한 곳으로 센다
    out.hit_members = [...new Set(hits.flatMap((c) => c.members))]; // 후속 질문('그곳은 왜?')이 이어받을 실제 조회 결과
    fact('조건에 맞는 거래처·그룹 수', `${units.length}곳`, 'derived', { type: 'count', num: units.length, ...span, ...(per ? { period: per } : {}) });
    for (const c of hits.slice(0, 10)) {
      if (c.members.length > 1) fact(`${c.unit_id} 구성`, c.members.join('·'), 'derived', { type: 'id', subject: [c.unit_id, ...c.members] });
      amount(`${c.unit_id} ${c.period_ym} 월 합계`, c.total_krw, [c.unit_id, ...c.members], c.period_ym);
      unitVerdict(c);
    }
    if (hits.length > 10) fact('표시 생략', `${hits.length - 10}건(월별 합계)은 지급 요청 화면에서 확인`, 'derived', { type: 'text', scope: 'all' });
    out.sources.push(REBATE_SRC, POLICY);
    out.links.push({ href: '#/payout', label: '지급 요청 화면' });
  } else if (intent === 'related') {
    const name = person?.representative_name;
    const groups = name ? [...new Set(S.agencies.filter((a) => a.representative_name === name).map((a) => groupOf.get(a.agency_id)).filter(Boolean))] : S.groups;
    out.target = name ? `대표자 ${name}` : '전체 관련자 그룹';
    if (name) {
      const ids = S.agencies.filter((a) => a.representative_name === name).map((a) => a.agency_id);
      fact('대표자 등록 거래처', ids.join('·'), 'src', { type: 'id', subject: ids });
      fact('대표자 등록 거래처 수', `${ids.length}곳`, 'src', { type: 'count', num: ids.length, subject: ids });
    }
    fact('관련자 그룹 수', `${groups.length}개`, 'derived', { type: 'count', num: groups.length, ...(name ? { subject: groups.flatMap((g) => [g.group_id, ...g.members]) } : { scope: 'all' }) });
    for (const g of groups) {
      fact(`${g.group_id} 구성`, g.members.join('·'), 'derived', { type: 'id', subject: [g.group_id, ...g.members] });
      fact(`${g.group_id} 거래처 수`, `${g.members.length}곳`, 'derived', { type: 'count', num: g.members.length, subject: [g.group_id, ...g.members] });
      fact(`${g.group_id} 묶인 이유`, g.links.map((l) => `${l.a}–${l.b} ${l.matched.join('·')} 일치`).join(', '), 'derived', { type: 'text', subject: [g.group_id, ...g.members] });
    }
    verdict('대표자·주소·정산계좌 중 2개 이상이 같은 거래처는 한 그룹으로 보고, 장려금을 합산해 승인권자를 정합니다.');
    out.sources.push(AGENCY_SRC, '규칙: 대표자·주소·정산계좌 중 2개 이상 일치, 전이 연결(data_dictionary.md)');
    out.links.push({ href: '#/issues', label: '확인 필요 화면' });
  } else if (intent === 'mismatch') {
    const ms = S.checks.filter((c) => c.mismatch).sort((a, b) => (a.unit_id + a.period_ym).localeCompare(b.unit_id + b.period_ym));
    fact('승인권한 불일치 의심', `${ms.length}건`, 'derived', { type: 'count', num: ms.length, scope: 'all' });
    for (const u of [...new Set(ms.map((c) => c.unit_id))]) {
      const cs = ms.filter((c) => c.unit_id === u);
      const subj = [u, ...cs[0].members];
      const sum = cs.reduce((s, c) => s + c.total_krw, 0);
      const range = `${cs[0].period_ym}~${cs.at(-1).period_ym}`;
      fact(`${u} 불일치 기간`, `${fmt.ym(cs[0].period_ym)}~${Number(cs.at(-1).period_ym.slice(5, 7))}월`, 'derived', { type: 'date', subject: subj, period: `${cs[0].period_ym}~${cs.at(-1).period_ym}` });
      fact(`${u} 불일치 개월 수`, `${cs.length}개월`, 'derived', { type: 'count', num: cs.length, subject: subj, period: range });
      for (const c of cs) {
        amount(`${u} ${c.period_ym} 합계`, c.total_krw, subj, c.period_ym);
        fact(`${u} ${c.period_ym} 승인 기록`, c.approvers.join(', '), 'src', { type: 'text', subject: subj, period: c.period_ym });
        if (c.required === EXEC && c.total_krw > LIMIT) verdict(`${u}의 ${fmt.ym(c.period_ym)} 합계 ${fmt.krw(c.total_krw)}은 기준 ${fmt.krw(LIMIT)}을 초과해 영업임원 승인 대상이지만, 승인 기록은 ${c.approvers.join(', ')}입니다.`, { subject: subj, period: c.period_ym });
      }
      amount(`${u} 불일치 기간 합계`, sum, subj, range);
      amount(`${u} 불일치 기간 월평균(원 단위 반올림)`, Math.round(sum / cs.length), subj, range);
      fact(`${u} 승인 기록`, [...new Set(cs.flatMap((c) => c.approvers))].join(', '), 'src', { type: 'text', subject: subj, period: range });
      if (cs.every((c) => c.required === EXEC && c.total_krw > LIMIT)) verdict(`${u}의 이 ${cs.length}개월은 그룹 합계가 기준 ${fmt.krw(LIMIT)}을 초과해 영업임원 승인 대상이지만, 승인 기록은 ${[...new Set(cs.flatMap((c) => c.approvers))].join(', ')}입니다. 부정이 확정된 것은 아닙니다.`, { subject: subj, period: range });
    }
    out.sources.push(REBATE_SRC, POLICY, '정황이며 부정 확정 아님');
    out.links.push({ href: '#/issues', label: '확인 필요 화면' });
  } else if (intent === 'why') {
    if (!agency) { if (S.demo?.duplicates?.length && !/임원|승인/.test(q)) return buildFacts(q, S, { ...ctx, intent: 'demo' }); out.intent = 'unknown'; return out; } // 대상 없는 '왜 확인이 필요해?'는 시연 이상 징후가 있으면 그것을 설명
    const g = groupOf.get(id);
    const unit = g ? g.group_id : id;
    const c = S.checks.find((x) => x.unit_id === unit && x.period_ym === month);
    const subj = g ? [g.group_id, ...g.members] : [id];
    out.target = `${id}${g ? ` (${g.group_id})` : ''}`;
    fact('관련자 그룹', g ? `${g.group_id}: ${g.members.join('·')}` : '없음(단독 판단)', 'derived', { type: 'id', subject: subj });
    if (g) {
      fact('그룹 거래처 수', `${g.members.length}곳`, 'derived', { type: 'count', num: g.members.length, subject: subj });
      fact('묶인 이유', g.links.map((l) => `${l.a}–${l.b} ${l.matched.join('·')} 일치`).join(', '), 'derived', { type: 'text', subject: subj });
    }
    if (c) {
      amount(`${unit} ${month} 합계`, c.total_krw, subj, month);
      fact(`${unit} ${month} 합계(만 원 환산)`, fmt.man(c.total_krw), 'derived', { type: 'amount', num: c.total_krw, subject: subj, period: month });
      amount('승인 기준(거래처·그룹별 월 합계)', LIMIT, [], null, 'src');
      if (c.total_krw > LIMIT) amount('기준 초과액(합계 − 기준)', c.total_krw - LIMIT, subj, month);
      else amount('기준까지 남은 금액(기준 − 합계)', LIMIT - c.total_krw, subj, month);
      fact('합계의 기준 대비 비율', fmt.pct(c.total_krw, LIMIT), 'derived', { type: 'ratio', subject: subj, period: month });
      if (g) for (const m of g.members) { const rs = c.rows.filter((r) => r.agency_id === m); if (rs.length) amount(`${m} ${month} 장려금(단독)`, rs.reduce((t, r) => t + num(r.rebate_amount_krw), 0), [m], month, 'src'); }
      unitVerdict(c);
      if (g && c.required === EXEC && c.rows.every((r) => num(r.rebate_amount_krw) <= LIMIT)) verdict(`거래처 한 곳의 금액이 기준 ${fmt.krw(LIMIT)} 이하여도, 관련자 그룹은 합계로 승인권자를 정합니다.`, { subject: subj, period: month, rule: 'group-sum' });
    }
    out.sources.push(AGENCY_SRC, REBATE_SRC, POLICY);
    out.links.push({ href: `#/agency/${id}`, label: `${id} 거래처 보기` });
  } else if (intent === 'explain_needed') {
    for (const u of [...new Set(S.checks.filter((c) => c.mismatch).map((c) => c.unit_id))]) {
      const cs = S.checks.filter((c) => c.mismatch && c.unit_id === u).sort((a, b) => a.period_ym.localeCompare(b.period_ym));
      fact(`${u} 승인 기록 불일치 기간`, `${fmt.ym(cs[0].period_ym)}~${Number(cs.at(-1).period_ym.slice(5, 7))}월`, 'derived', { type: 'date', subject: [u, ...cs[0].members], period: `${cs[0].period_ym}~${cs.at(-1).period_ym}` });
    }
    for (const f of S.flags) {
      const subj = [f.agency_id, ...f.account_owners];
      const period = f.deposit_date ? f.deposit_date.slice(0, 7) : null; // 입금 월(기간 질문 검사용)
      const date = f.deposit_date || null;
      fact(`${f.agency_id} 회수 입금 ${f.deposit_id} 계좌(물건값 회수계좌, 장려금 수취계좌로 단정하지 않음)`, `${f.bank_account_no} (${f.account_owners.join('·') || '미등록'} 등록계좌)`, 'src', { type: 'text', subject: subj, period, date });
      if (f.deposit_date) fact(`${f.agency_id} 회수 입금 ${f.deposit_id} 날짜(물건값 회수, 판매장려금 아님)`, f.deposit_date, 'src', { type: 'date', subject: subj, period, date });
      if (/^\d+$/.test(String(f.amount_krw))) fact(`${f.agency_id} 회수 입금 ${f.deposit_id} 금액(물건값 회수금, 판매장려금 아님)`, fmt.krw(Number(f.amount_krw)), 'src', { type: 'amount', num: Number(f.amount_krw), subject: subj, period, date });
    }
    fact('요청할 증빙', '주소·계좌 공유 사유 증빙, 승인 당시 근거, 입금 주체 확인 자료', 'assume', { type: 'text' });
    verdict('사유가 확인되어도 관련자 합산과 승인권자 기준은 그대로 적용됩니다. 소명 요청은 사실 확인 절차이며 부정을 판단한 것이 아닙니다.');
    out.sources.push(REBATE_SRC, DEPOSIT_SRC, '결정 Q2: 정황별 필수 증빙(W07_DECISIONS.md)');
    out.links.push({ href: '#/issues', label: '확인 필요' });
  } else if (intent === 'demo') {
    // 시연 전용(세션별) 입금 예정 중복 의심과 타 부서 확인 요청. 원자료 회수 입금·실제 지급과 무관하다.
    const dm = S.demo || { schedules: [], duplicates: [], requests: [] };
    const dept = S.demo?.dept || '회계팀(가정)';
    out.target = '시연 데이터';
    fact('현재 시연 입금 예정 기록', `${dm.schedules.length}건`, 'mock', { type: 'count', num: dm.schedules.length });
    fact('현재 시연 중복 의심', `${dm.duplicates.length}건`, 'mock', { type: 'count', num: dm.duplicates.length });
    for (const d of dm.duplicates) {
      const subj = [d.agency_id];
      fact(`${d.agency_id} ${d.agency_name} 입금 예정 중복 의심(시연 데이터)`, d.reason, 'mock', { type: 'text', subject: subj, period: d.period_ym });
      fact(`${d.agency_id} 중복 의심 기록`, `${d.schedule_ids.join('·')} (귀속 ${d.period_ym}, 예정일 ${d.due_dates.join('·')}, 금액 ${d.amounts.map(fmt.krw).join('·')})`, 'mock', { type: 'text', subject: subj, period: d.period_ym });
      fact(`${d.agency_id} 확인이 필요한 이유`, '같은 거래를 두 번 등록했으면 같은 장려금·대금이 두 번 처리될 수 있어, 송장·정산서로 이중 등록 여부를 확인해야 합니다', 'assume', { type: 'text', subject: subj });
      fact(`${d.agency_id} 확인할 부서`, `${dept} — 송장·정산서 사본과 이중 등록 여부 확인`, 'assume', { type: 'text', subject: subj });
    }
    const open = dm.requests.filter((r) => !['정정 완료', '반려', '종결(정상 확인)', '취소(근거 해소)'].includes(r.status));
    fact('열린 타 부서 확인 요청', open.length ? open.map((r) => r.dept_request_id).join('·') : '없음', 'mock', { type: 'text' });
    for (const r of dm.requests) fact(`${r.dept_request_id} 확인 요청 상태`, `${r.status}${r.result ? `(회신 결과 ${r.result})` : ''} · 담당 ${r.dept} · 근거 중복 ${r.dup_open ? '남아 있음' : '해소됨'}`, 'mock', { type: 'text', subject: [r.agency_id] });
    if (dm.duplicates.length || open.length) verdict(`시연 데이터의 중복 의심은 확정이 아닙니다. ${dept} 확인 회신을 받은 뒤 영업지원팀 담당자가 정정·반려·정상 종결을 결정하며, 코파일럿은 승인·지급·삭제를 실행하거나 부정을 판단하지 않습니다.`);
    if (dm.duplicates.length || open.length) verdict('증빙이 부족하다는 회신이면 확인을 보류하고 송장·정산서 사본을 다시 요청합니다. 새 회신을 받은 뒤 담당자가 정정 또는 반려합니다.');
    verdict('시연 데이터는 이 작업공간에만 있는 가상 입금 예정 기록으로, 원자료의 회수 입금이나 실제 지급 완료 기록이 아닙니다.');
    out.sources.push('시연 전용 표 demo_schedules·dept_requests(세션별)', `가정: 확인 부서 ${dept}(W07 교육용 가정 '승인 후 회계가 지급·대사')`);
    out.links.push({ href: '#/issues', label: '확인 필요 화면(시연용 제어)' });
  } else if (intent === 'history') {
    // 월별 산정·신청 실적(장려금 원장의 귀속월 행). 실제 지급 완료는 지급 확정 자료가 없어 만들지 않는다.
    const sc = ctx.scope || parseScope(q, S, ctx);
    const RB = S.rebates || S.source?.rebates || [];
    const dataMonths = [...new Set(RB.map((r) => r.period_ym))].sort();
    let months = sc.months.filter((m) => dataMonths.includes(m)).sort();
    if (!months.length && /월별|추이|매월|과거|이력|달마다/.test(q)) months = dataMonths;
    const cmp = months.length >= 2 && /대비|비교|증감|차이|변화|늘었|줄었|늘어|줄어/.test(q);
    const pairs = cmp ? months.slice(1).map((b, i) => [months[i], b]) : [];
    const won = (rs) => rs.reduce((s, r) => s + num(r.rebate_amount_krw), 0); // 금액 해석은 품질 점검과 같은 기준(누락이면 그 달 답은 보류)
    const STATUS = ['승인', '반려', '미지급'];
    const mix = (rs) => STATUS.filter((st) => rs.some((r) => r.approval_status === st)).map((st) => `${st} ${rs.filter((r) => r.approval_status === st).length}건`).join(', ') || '없음';
    const change = (a, b, unit, fmtN) => (b === a ? `변동 없음(${fmtN(a)})` : `${fmtN(Math.abs(b - a))} ${b > a ? '증가' : '감소'}${a ? `(${(Math.abs(b - a) / a * 100).toFixed(1)}%)` : ''}`);
    const krwN = (n) => fmt.krw(n), cntN = (n) => `${n}건`;
    out.target = sc.scope.length ? [...sc.named, ...sc.persons].join('·') || '질문 대상' : '전체';
    if (!sc.scope.length) {
      for (const m of months) {
        const rs = RB.filter((r) => r.period_ym === m);
        const all = { scope: 'all', period: m };
        fact(`${m} 장려금 산정 건수(상태 무관)`, `${rs.length}건`, 'src', { type: 'count', num: rs.length, ...all });
        fact(`${m} 장려금 산정 금액(상태 무관)`, fmt.krw(won(rs)), 'src', { type: 'amount', num: won(rs), ...all });
        fact(`${m} 장려금 상태별 건수`, mix(rs), 'src', { type: 'text', ...all });
        for (const st of STATUS) {
          const sr = rs.filter((r) => r.approval_status === st);
          if (sr.length) fact(`${m} ${st} 장려금 금액${st === '승인' ? '(승인 기록, 실제 지급 확인 아님)' : st === '미지급' ? '(지급 대기)' : ''}`, fmt.krw(won(sr)), 'src', { type: 'amount', num: won(sr), ...all });
        }
      }
      for (const [a, b] of pairs) {
        const ra = RB.filter((r) => r.period_ym === a), rb = RB.filter((r) => r.period_ym === b);
        const all = { scope: 'all', period: `${a}~${b}` };
        fact(`${a}→${b} 장려금 산정 건수 증감(상태 무관)`, change(ra.length, rb.length, '건', cntN), 'derived', { type: 'count', num: Math.abs(rb.length - ra.length), ...all });
        fact(`${a}→${b} 장려금 산정 금액 증감(상태 무관)`, change(won(ra), won(rb), '원', krwN), 'derived', { type: 'amount', num: Math.abs(won(rb) - won(ra)), ...all });
        verdict(`${fmt.ym(a)}과 ${fmt.ym(b)}${eun(fmt.ym(b))} 상태와 무관한 산정 실적(건수·금액)끼리 비교했습니다. 상태 구성은 ${fmt.ym(a)} ${mix(ra)}, ${fmt.ym(b)} ${mix(rb)}이므로 승인 금액끼리는 비교하지 않았습니다. 실제 지급 완료 금액은 지급 확정 자료가 없어 표시하지 않습니다.`, { ...all, rule: 'compare' });
      }
    } else {
      const groupOf = new Map(S.groups.flatMap((g) => g.members.map((x) => [x, g])));
      const units = [...new Set(sc.scope.map((i) => (i.startsWith('G-') ? i : groupOf.get(i)?.group_id || i)))];
      for (const u of units) {
        const g = S.groups.find((x) => x.group_id === u);
        const members = g ? g.members : [u];
        const subj = g ? [u, ...members] : [u];
        for (const m of months) {
          const c = S.checks.find((x) => x.unit_id === u && x.period_ym === m);
          if (c) {
            amount(`${u} ${m} 장려금 산정 합계(반려 제외)`, c.total_krw, subj, m);
            fact(`${u} ${m} 장려금 합계(만 원 환산)`, fmt.man(c.total_krw), 'derived', { type: 'amount', num: c.total_krw, subject: subj, period: m });
          }
          for (const a of members) {
            const rs = RB.filter((r) => r.agency_id === a && r.period_ym === m);
            if (!rs.length) continue;
            const live = rs.filter((r) => r.approval_status !== '반려');
            if (live.length) amount(`${a} ${m} 장려금(단독)`, won(live), [a], m, 'src'); // 반려 제외(그룹 합계·승인 판단과 같은 기준)
            for (const st of STATUS) { const sr = rs.filter((r) => r.approval_status === st); if (sr.length) amount(`${a} ${m} ${st} 장려금(단독)`, won(sr), [a], m, 'src'); }
            fact(`${a} ${m} 장려금 상태`, rs.map((r) => (r.approval_status === '승인' && r.approver && r.approver !== 'NONE' ? `승인(승인자 ${r.approver})` : r.approval_status)).join(', '), 'src', { type: 'text', subject: [a], period: m });
          }
          if (c && (c.total_krw > LIMIT ? EXEC : TEAM) === c.required) {
            const rec = c.approvers.length ? c.approvers.join(', ') : c.pending_count ? '아직 없음(미지급·승인 전)' : '없음';
            verdict(`${u}의 ${fmt.ym(m)} 합계 ${fmt.krw(c.total_krw)}(반려 제외)은 기준 ${fmt.krw(LIMIT)}${c.total_krw > LIMIT ? '을 초과해 영업임원' : ' 이하로 영업지원팀'} 승인 대상입니다. 승인 기록: ${rec}.${c.mismatch ? ' 필요 권한과 기록이 다릅니다(부정 확정 아님).' : ''}`, { subject: subj, period: m });
          }
        }
        for (const [a, b] of pairs) {
          const ca = S.checks.find((x) => x.unit_id === u && x.period_ym === a), cb = S.checks.find((x) => x.unit_id === u && x.period_ym === b);
          if (!ca || !cb) continue;
          fact(`${u} ${a}→${b} 장려금 합계 증감(반려 제외)`, change(ca.total_krw, cb.total_krw, '원', krwN), 'derived', { type: 'amount', num: Math.abs(cb.total_krw - ca.total_krw), subject: subj, period: `${a}~${b}` });
          verdict(`${u}의 ${fmt.ym(a)}과 ${fmt.ym(b)}${eun(fmt.ym(b))} 반려를 뺀 산정 합계끼리 비교했습니다. 승인 기록은 ${fmt.ym(a)} ${ca.approvers.join(', ') || '없음'}, ${fmt.ym(b)} ${cb.approvers.join(', ') || (cb.pending_count ? '아직 없음(승인 전)' : '없음')}입니다. 실제 지급 완료 금액은 지급 확정 자료가 없어 표시하지 않습니다.`, { subject: subj, period: `${a}~${b}`, rule: 'compare' });
        }
      }
    }
    out.sources.push(REBATE_SRC, POLICY, `가정: 기준일 ${S.as_of} 기준 이번 달=${fmt.ym(S.this_month)} 귀속분, 지난달=그 전달 귀속분. 산정·신청 실적이며 실제 지급 실적 아님`);
    out.links.push({ href: '#/issues', label: '확인 필요 화면' });
  }
  return out;
}

// 규칙 기반 설명 문장(LLM이 없거나 검증에 실패할 때). 숫자·판정은 사실·판정 문장에 있는 것만 쓴다.
export function ruleText(f) {
  const v = (label) => f.facts.find((x) => x.label === label)?.value;
  const verdicts = f.facts.filter((x) => x.kind === 'verdict').map((x) => x.value);
  switch (f.intent) {
    case 'write': return '승인·반려·지급 같은 처리는 코파일럿이 실행하지 않습니다. 지급 요청 화면에서 담당자가 직접 처리해 주세요.';
    case 'draft': return f.links.length ? `${f.target} 소명 요청서 초안을 열어 내용을 확인한 뒤 저장하세요. 사실 확인 절차이며 부정을 판단한 것이 아닙니다.` : '어느 거래처의 요청서를 만들까요? 예: "D-024 소명 요청서 작성해 줘"';
    case 'pending': return [`지급 대기는 ${v('지급 대기 건수')}, 합계 ${v('지급 대기 합계')}입니다.`, ...verdicts].join('\n\n');
    case 'related': {
      const own = v('대표자 등록 거래처'), groups = f.facts.filter((x) => / 구성$/.test(x.label)).map((x) => `${x.label.replace(/ 구성$/, '')}: ${x.value}`);
      return [own ? `${f.target}의 등록 거래처는 ${own}(${v('대표자 등록 거래처 수')})입니다.` : `관련자 그룹은 ${v('관련자 그룹 수')}입니다.`, own && groups.length ? `관련자 그룹 ${groups.join(', ')}` : '', ...verdicts].filter(Boolean).join('\n\n');
    }
    case 'handoff': {
      const states = f.facts.filter((x) => / 요청 상태$/.test(x.label)).map((x) => `${x.label.replace(/ 요청 상태$/, '')}: ${x.value}`);
      return [states.length ? `지급 요청 ${v('지급 요청 수')} 중 회계 인계된 요청은 ${v('회계 인계된 요청 수')}입니다.` : '아직 지급 요청이 없습니다.', ...states, ...verdicts].join('\n\n');
    }
    case 'filter': return [`${f.target}인 거래처·그룹은 ${v('조건에 맞는 거래처·그룹 수')}입니다.`, ...verdicts].join('\n\n');
    case 'mismatch': return [`승인권한 불일치 의심은 ${v('승인권한 불일치 의심')}입니다.`, ...verdicts].join('\n\n');
    case 'why': return [v('관련자 그룹')?.startsWith('없음') ? '관련자 그룹이 없어 단독으로 판단합니다.' : `${f.target}는 관련자 그룹 ${v('관련자 그룹')}에 속합니다.`, ...verdicts].join('\n\n');
    case 'demo': return [f.facts.some((x) => / 입금 예정 중복 의심/.test(x.label)) ? `시연 데이터에서 입금 예정 중복 의심은 ${v('현재 시연 중복 의심')}입니다. 확인할 부서는 ${(f.facts.find((x) => / 확인할 부서$/.test(x.label))?.value || '').split(' — ')[0]}이고, 열린 확인 요청은 ${v('열린 타 부서 확인 요청')}입니다.` : '현재 시연 데이터에서 탐지된 입금 예정 중복 의심이 없습니다.', ...verdicts].join('\n\n');
    case 'explain_needed': return ['소명이 필요한 부분은 사실 표의 승인 기록 불일치와 입금 계좌 정황입니다. 공유 사유를 확인할 증빙을 요청하세요.', ...verdicts].join('\n\n');
    // 전용 문구가 없는 주제(월별 실적 등)는 서버 사실 문장을 그대로 나열한다(숫자는 사실 표의 값)
    default: if (f.facts.length) return f.facts.filter((x) => x.kind !== 'verdict').slice(0, 8).map((x) => factSentence(x)).concat(verdicts).join('\n\n');
      return '질문을 정확히 이해하지 못했습니다. 거래처는 상호(숫자까지)나 ‘D-’로 시작하는 거래처 번호로, 기간은 ‘6월’·‘지난달’처럼 알려 주세요.\n\n예: “이번 달 지급할 거 뭐 있어?”, “200만 원 넘는 거래처 있어?”, “지난달이랑 비교해 줘”';
  }
}

// ---------- 2·3단계: 서버 주도 문장 생성 ----------
// AI는 자유 문장을 쓰지 않는다. 서버가 사실마다 완성 문장(S#)과 다음 행동(A#)을 만들고,
// AI는 질문에 맞는 문장 번호·순서·행동만 고른다. 서버가 대상·기간·판정 포함을 검사한 뒤 조립한다.
const ID_ANY = /\b(?:AR-D|PR|DP|RB|CH|CS|TR|TD|D|T|G)-\d+(?:-\d+)*\b/g;
const TOPICS = { handoff: '회계 인계 상태', demo: '시연 이상 징후·확인 요청', pending: '이번 달 지급 대상', why: '거래처 승인권자 근거', related: '관련자 그룹', mismatch: '승인권한 불일치', explain_needed: '소명·증빙', history: '월별 산정 실적·비교', filter: '금액 조건 조회' };
export const NOTICES = {
  N1: '질문하신 내용 중 일부(예: 지난달 비교, 미래 예측)는 제공된 자료에 없어 답하지 않았습니다.',
  N2: '이 내용은 확인이 필요한 정황이며, 부정으로 확정된 것은 아닙니다.',
  N3: '승인·반려·지급은 코파일럿이 실행하지 않으며, 담당자가 해당 화면에서 직접 처리합니다.',
  N5: '실제 지급 완료 여부와 금액은 지급 확정 자료가 없어 확인할 수 없습니다(확인 불가). 실제 지급 완료 금액은 지급 확정 자료가 없어 표시하지 않으며, 장려금 원장의 승인·반려·미지급 상태만 보여 드립니다. 승인은 지급 완료를 뜻하지 않습니다.',
  N6: '질문의 대상이나 기간을 조금 더 알려 주세요. 거래처는 상호(숫자까지)나 ‘D-’로 시작하는 거래처 번호로, 기간은 ‘6월’·‘지난달’처럼 물어보시면 정확히 답할 수 있습니다.',
};
// N4(기간 해석 안내)는 기준일에 따라 buildCatalog에서 만든다.
const MAX_SENTENCES = 12, MAX_ACTIONS = 2;
// 받침이 있으면 '은', 없으면 '는'(항목명의 마지막 한글 기준)
const eun = (w) => { const ch = (w.match(/[가-힣]/g) || []).at(-1); return ch && (ch.charCodeAt(0) - 0xac00) % 28 ? '은' : '는'; };
const factSentence = (x, bold) => {
  const p = x.meta?.period;
  const head = p && !p.includes('~') && !x.meta?.date && !/\d{4}-\d{2}/.test(x.label) ? `${x.label} (${fmt.ym(p)} 귀속분)` : x.label;
  return `${head}${eun(head)} ${bold ? `**${x.value}**` : x.value}입니다.`;
};
const sentences = (t) => t.split(/(?<=[.!?。]|다\.|요\.)\s+|\n+/).map((s) => s.trim()).filter(Boolean);

// 질문의 대상(거래처·그룹 ID)과 기간을 서버가 먼저 확정한다. AI 선택은 이 범위 안에서만 받는다.
// 서버가 기준일로 확정할 수 없는 상대 기간(지난달·지지난달·전월은 아래에서 확정한다)
const RELATIVE = /작년|내년|지난해|재작년|분기|상반기|하반기|연간|최근|다음\s*달|\d+\s*개월\s*(전|후)/;
const PREV_MONTH = /지지난\s*달|지난\s*달|전월|전달|이전\s*달/g;
const EXCLUDE = /\b([DTG]-\d{3})\s*(?:은|는|을|를|도)?\s*(?:제외|빼고|말고)/gi;
// 질문이 특정 값을 물으면 그 값의 사실이 답에 있어야 한다(없으면 N1로 '자료 없음'을 밝혀야 함)
const ASK = [ // [질문 표현, 사실 항목명, 사실 종류]
  [/합계|총액|얼마/, /합계|금액|장려금/, ['amount']], [/건수(?!\s*기준)|몇\s*건/, /건수|불일치 의심/, ['count']], [/비율|퍼센트|%/, /비율/, ['ratio']], [/평균/, /평균/, ['amount']],
  [/만\s*원/, /만 원 환산/, ['amount']], [/억\s*원/, /억 원 환산/, ['amount']], [/초과액|얼마나\s*(초과|넘)/, /초과액|남은 금액/, ['amount']], [/날짜|언제/, /날짜|기준일|기간/, ['date']],
  [/증감|대비|늘었|줄었|늘어|줄어|변화/, /증감/, ['amount', 'count']],
];
// 항목명 검사용: 설명 괄호는 빼되 만 원·억 원 환산 표시는 남긴다('G-011 지급 대기 합계(만 원 환산)' → 만 원 질문에 맞음)
const askLabel = (label) => label.replace(/\((?!만 원|억 원)[^)]*\)/g, '');
const ASK_VERDICT = /승인권자|누가\s*승인|승인이\s*필요|임원\s*승인|전결|팀\s*(자체\s*)?(처리|승인)/;
export function parseScope(q, S, ctx = {}) {
  const year = (S.this_month || S.as_of).slice(0, 4);
  const groupOf = new Map(S.groups.flatMap((g) => g.members.map((m) => [m, g])));
  const excluded = [...q.matchAll(EXCLUDE)].map((m) => m[1].toUpperCase());
  // 화면 거래처는 암묵적 대상이다. 단 금액 조건 조회('150만 원 이하 거래처')는 전체 질문이므로 '이 거래처·여기'라고 할 때만 화면 거래처로 좁힌다.
  const page = ctx.agency_id && (!isFilterQ(q) || PAGE_REF.test(q)) ? [ctx.agency_id.toUpperCase()] : [];
  const named = [...new Set([...(q.toUpperCase().match(/\b[DTG]-\d{3}\b/g) || []), ...page])].filter((i) => !excluded.includes(i));
  const unknown = named.filter((i) => (i.startsWith('G-') ? !S.groups.some((g) => g.group_id === i) : !S.agencies.some((a) => a.agency_id === i) && !S.demo?.schedules?.some((x) => x.agency_id === i))); // 시연 거래처는 시연 표에만 있다
  // 대상 집합: 이름이 나온 거래처와 그 관련자 그룹 전체(그룹 ID면 그 구성원). 대표자 이름이면 그 대표자의 거래처와 그룹.
  const scope = new Set();
  const persons = [...new Set(S.agencies.filter((a) => a.representative_name && q.includes(a.representative_name)).map((a) => a.representative_name))];
  for (const a of S.agencies.filter((x) => persons.includes(x.representative_name))) {
    const g = groupOf.get(a.agency_id);
    [a.agency_id, ...(g ? [g.group_id, ...g.members] : [])].forEach((m) => scope.add(m));
  }
  for (const i of named) {
    const g = i.startsWith('G-') ? S.groups.find((x) => x.group_id === i) : groupOf.get(i);
    scope.add(i);
    if (g) [g.group_id, ...g.members].forEach((m) => scope.add(m));
  }
  const months = new Set();
  let wrongYear = false;
  const ym = (y, m) => `${y ? (y.length === 2 ? `20${y}` : y) : year}-${pad2(m)}`;
  for (const m of q.matchAll(/(?:(\d{2}|\d{4})\s*년\s*)?(\d{1,2})\s*월?\s*[~∼-]\s*(\d{1,2})\s*월/g)) for (let k = Number(m[2]); k <= Number(m[3]); k++) months.add(ym(m[1], k));
  for (const m of q.replace(/(\d{1,2})\s*월?\s*[~∼-]\s*(\d{1,2})\s*월/g, ' ').matchAll(/(?:(\d{2}|\d{4})\s*년\s*)?(\d{1,2})\s*월/g)) months.add(ym(m[1], m[2]));
  for (const m of q.matchAll(/\b(\d{4})[-./](\d{1,2})\b/g)) months.add(ym(m[1], m[2]));
  const fullYear = /\d{4}\s*년\s*\d{1,2}\s*월|\b\d{4}[-./]\d{1,2}\b/.test(q); // 연도까지 적은 월
  const days = [...q.matchAll(/(\d{1,2})\s*월\s*(\d{1,2})\s*일/g)].map((m) => `${year}-${pad2(m[1])}-${pad2(m[2])}`)
    .concat([...q.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)].map((m) => m[0]));
  const docs = [...new Set(q.toUpperCase().match(/\b(?:DP|RB|PR|CH|CS|TR|TD)-\d+\b/g) || [])];
  for (const m of months) if (m.slice(0, 4) !== year) wrongYear = true;
  if (/이번\s*달|당월|이달/.test(q) && S.this_month) months.add(S.this_month);
  // 기준일 ${S.as_of} 기준: 이번 달=this_month, 지난달=그 전달, 지지난달=그 전전달. '지난달 말고'처럼 뺀 기간은 넣지 않는다.
  const back = (k) => { let y = Number(S.this_month.slice(0, 4)), m = Number(S.this_month.slice(5, 7)) - k; while (m < 1) { m += 12; y--; } return `${y}-${pad2(m)}`; };
  const qKept = q.replace(/(지지난\s*달|지난\s*달|전월|전달|이전\s*달)\s*(?:은|는|을|를)?\s*(?:말고|빼고|제외|아니라)/g, ' ');
  let resolved = false;
  for (const m of qKept.matchAll(PREV_MONTH)) { months.add(back(/지지난/.test(m[0]) ? 2 : 1)); resolved = true; }
  const prev_month = back(1);
  // '지난달이랑 비교'처럼 상대 달 하나만 말한 비교는 이번 달과 비교(생성·검증이 같은 기간을 쓰도록 공통 범위에서 정한다)
  if (resolved && months.size === 1 && /비교|대비|증감|차이/.test(q) && !/기준|승인|임원|왜/.test(q) && S.this_month) months.add(S.this_month);
  // '지난달 말고'처럼 뺀 기간은 묻지 않은 것. 연도까지 적은 월이 있으면 '최근' 같은 말이 있어도 그 월로 확정.
  const relWord = RELATIVE.test(q.replace(new RegExp(`(${RELATIVE.source})\\s*(?:은|는|을|를)?\\s*(?:말고|빼고|제외|아니라)`, 'g'), ' '));
  const relative = wrongYear || (relWord && !fullYear);
  // 상대 기간·다른 연도가 섞이면 '6월'도 몇 년 몇 월인지 확정할 수 없다 → 기간 없음으로 두고 N1 필수
  return { named: named.filter((i) => !unknown.includes(i)), unknown, excluded, scope: [...scope], months: relative ? [] : [...months], relative,
    persons, days, docs, resolved, prev_month, named_agency_plain: named.some((i) => !i.startsWith('G-')) && /얼마|금액|장려금/.test(q) && !/그룹|합산|관련|왜|임원|승인권자|합계|회수|입금|소명/.test(q),
    asks_paid: /실제(로)?\s*(지급|나간|송금|지출|받)|지급\s*(완료|실적|됐|되었|된|했|한|여부)|나간\s*돈|송금|받았|받은\s*돈/.test(q),
    asks_status: [...new Set([...q.matchAll(/승인된|승인\s*(?:건|금액|장려금)|반려|미지급/g)].map((m) => m[0].replace(/된|\s*(건|금액|장려금)/g, '')))],
    asks_money: /얼마|금액|합계|총액/.test(q),
    ratio_pair: /팀\s*자체|전결|영업지원팀/.test(q) && !/임원/.test(q) ? 'team' : /임원/.test(q) && !/팀\s*자체|전결/.test(q) ? 'exec' : null,
    basis: /건수\s*기준/.test(q) ? 'count' : /금액\s*기준/.test(q) ? 'amount' : null,
    each_month: /각각|월별|각\s*달|달마다/.test(q),
    asks_deposit: /회수|입금/.test(q) && !/장려금/.test(q),
    basis_given: /건수|금액\s*기준|금액으로/.test(q), asks: ASK.filter(([q2]) => q2.test(q.replace(AMOUNT_COND, ' '))).map(([, f, t]) => ({ re: f, types: t })), filter: amountCond(q), asks_verdict: ASK_VERDICT.test(q), asks_solo: /단독|한\s*곳|혼자|따로/.test(q),
    asks_whole: !named.length && !persons.length && /지급\s*(대상|대기)|전체|모든|이번\s*달/.test(q) && !/그룹/.test(q) };
}

// 규칙 답변에도 같은 범위 검사를 적용한다: 서버가 확정할 수 없는 대상·기간이면 금액·판정을 내보내지 않는다.
export function scopeProblem(q, S, ctx = {}, intent = classify(q)) {
  if (['write', 'draft', 'unknown', 'handoff'].includes(intent)) return null;
  const sc = parseScope(q, S, ctx);
  const qb = blockingFor(dataQuality(S.agencies, S.rebates || S.source?.rebates || [], S.source?.deposits || S.deposits || []), sc.scope.length ? sc.scope : null, sc.months);
  if (qb.length) return `자료 품질 문제로 이 대상의 금액·판정을 보류합니다. ${qb.map((x) => x.text).join(' ')} 원본 자료를 확인해 주세요.`;
  if (sc.unknown.length) return `질문한 ${sc.unknown.join('·')}를 자료에서 찾을 수 없어 답하지 않았습니다. 거래처·그룹 번호를 확인해 주세요.`;
  // 실제 지급을 물으면 규칙 답변은 지급 대기·산정 금액으로 대신 답하지 않는다(산정액과 지급액 혼동 차단)
  if (sc.asks_paid) return `${NOTICES.N5} 규칙 답변에서는 월별 산정액도 답하지 않습니다. 거래처 화면에서 월별 장려금 원장과 상태를 확인하세요.`;
  if (sc.relative) return `질문한 기간(지난달·분기·다른 연도 등)은 서버가 확정할 수 없어 금액·판정을 답하지 않았습니다. 현재 자료 기준월은 ${fmt.ym(S.this_month)}입니다.`;
  if (['mismatch', 'explain_needed'].includes(intent) && sc.months.length) return '규칙 답변은 월별로 나눠 답하지 않습니다. 월별 내용은 확인 필요 화면에서 보세요.';
  if (intent === 'pending' && (sc.named.length || sc.persons.length)) return '규칙 답변은 거래처·그룹별 지급 대기 금액을 따로 답하지 않습니다. 지급 요청 화면에서 해당 거래처를 확인하세요.';
  if (['pending', 'why'].includes(intent) && sc.months.length && !sc.months.includes(S.this_month)) return `이 질문의 답은 ${fmt.ym(S.this_month)} 기준 자료만 있어 질문한 기간(${sc.months.map(fmt.ym).join(', ')})의 금액·판정은 답하지 않았습니다.`;
  return null;
}

// 질문 하나에 대해 모든 주제의 사실·판정을 서버가 계산해 문장 목록으로 만든다(AI가 의도를 고를 수 있게).
export function buildCatalog(q, S, ctx = {}) {
  const sc = parseScope(q, S, ctx);
  const agencyIds = sc.named.filter((i) => !i.startsWith('G-'));
  const groups = [];
  for (const intent of Object.keys(TOPICS)) {
    if (intent === 'why') {
      for (const id of agencyIds) groups.push(buildFacts(`${id} ${q}`, S, { ...ctx, agency_id: id, intent }));
      continue;
    }
    groups.push(buildFacts(q, S, { ...ctx, intent, scope: sc }));
  }
  const list = [], actions = [];
  for (const f of groups) {
    for (const x of f.facts) list.push({ id: `S${list.length + 1}`, topic: f.intent, kind: x.kind === 'verdict' ? 'verdict' : 'fact', fact: x, text: x.kind === 'verdict' ? x.value : factSentence(x) });
    for (const l of f.links) if (!actions.some((a) => a.href === l.href)) actions.push({ id: `A${actions.length + 1}`, ...l });
  }
  for (const [k, t] of Object.entries(NOTICES)) list.push({ id: k, topic: 'notice', kind: 'notice', text: t });
  if (sc.resolved) list.push({ id: 'N4', topic: 'notice', kind: 'notice', text: `가상기업 기준일 ${S.as_of} 기준으로 '이번 달'은 ${fmt.ym(S.this_month)} 귀속분, '지난달'은 ${fmt.ym(sc.prev_month)} 귀속분으로 봤습니다.` });
  const asked = classify(q);
  const quality = dataQuality(S.agencies, S.rebates || S.source?.rebates || [], S.source?.deposits || S.deposits || []);
  return { ...sc, quality, target_id: agencyIds[0] || sc.named[0] || null, asked_topic: TOPICS[asked] ? asked : null, groups, sentences: list, actions, as_of: S.as_of, this_month: S.this_month };
}

// 사실·판정이 질문 범위 안인가: 대상(관련자 그룹까지), 기간(사실은 질문 기간 안에 완전히, 판정은 겹치면), 전체 집계
function outOfScope(cat, s) {
  const m = s.fact?.meta || {};
  const why = [];
  if (cat.scope.length) {
    if (m.scope === 'all') why.push('특정 거래처 질문에 전체 집계');
    else if (m.subject?.length && !m.subject.some((x) => cat.scope.includes(x))) why.push(`질문 대상(${cat.named.join('·')})과 다른 거래처`);
  }
  if (m.period && cat.months.length) {
    const [a, b = a] = m.period.split('~');
    // 사실·판정 모두 그 기간 전체가 질문 기간 안이어야 한다(5월 질문에 1~5월 합계·판정 차단).
    const inside = monthList(a, b).every((x) => cat.months.includes(x));
    if (!inside) why.push(`질문한 기간(${cat.months.join(',')})과 다른 기간 ${m.period}`);
  }
  if (m.period && cat.relative && !cat.months.length) why.push('질문 기간(지난달·분기·다른 연도 등)을 서버가 확정할 수 없음');
  if (m.date && cat.days.length && !cat.days.includes(m.date)) why.push(`질문한 날짜(${cat.days.join(',')})와 다른 날짜 ${m.date}`);
  return why;
}
const monthList = (a, b) => { const r = []; for (let y = Number(a.slice(0, 4)), m = Number(a.slice(5, 7)); `${y}-${pad2(m)}` <= b; m === 12 ? (y++, m = 1) : m++) r.push(`${y}-${pad2(m)}`); return r; };

const MAX_RAW = 2000;
// AI가 고른 번호를 검사하고 서버 문장으로 조립한다. 반환: { ok, reasons[], text, intent, target, facts, links, sources }
export function composePlan(raw, cat) {
  const fail = (...r) => ({ ok: false, reasons: [...new Set(r)] });
  const t = String(raw).trim();
  if (t.length > MAX_RAW) return fail(`응답이 너무 김(${t.length}자)`);
  let plan;
  try { plan = JSON.parse(t); } catch { return fail('선택 형식(JSON 하나)이 아님'); }
  if (!plan || typeof plan !== 'object' || Array.isArray(plan) || !Array.isArray(plan.sentences)) return fail('선택 형식(JSON의 sentences 목록)이 아님');
  const acts = plan.actions ?? [];
  if (!Array.isArray(acts)) return fail('actions가 목록이 아님');
  if (plan.sentences.length > MAX_SENTENCES || acts.length > MAX_ACTIONS) return fail(`선택이 너무 많음(문장 ${plan.sentences.length}, 행동 ${acts.length})`);
  if (cat.unknown.length) return fail(`질문한 ${cat.unknown.join('·')}를 자료에서 찾을 수 없음`);
  const qb = blockingFor(cat.quality || [], cat.scope.length ? cat.scope : null, cat.months);
  if (qb.length) return fail(...qb.map((x) => `자료 품질 문제로 판정 보류: ${x.kind}`));
  const byId = new Map(cat.sentences.map((s) => [s.id, s]));
  const reasons = [];
  const ids = [];
  for (const v of plan.sentences) {
    if (typeof v !== 'string' || !byId.has(v)) reasons.push(`없는 문장 번호 ${JSON.stringify(v).slice(0, 20)}`);
    else if (!ids.includes(v)) ids.push(v);
  }
  let sel = ids.map((i) => byId.get(i));
  // 자료에 없는 문서 번호를 물었는지(그때는 자료 없음 안내만으로 답할 수 있다)
  const missingDocs = cat.docs.filter((d) => !cat.sentences.some((s) => s.text.includes(d)));
  // ---- 서버 보정: 질문 범위 안에서 답이 하나로 정해지는 서버 문장은 AI가 빠뜨려도 서버가 채우고, 비교 기준이 다른 값은 뺀다 ----
  const filled = [], dropped = [];
  const inScope = (x) => !outOfScope(cat, x).length;
  const uniqFacts = (xs) => [...new Map(xs.map((x) => [`${x.fact.label}|${x.fact.value}`, x])).values()];
  const addSel = (x) => { if (x && !sel.includes(x) && !sel.some((y) => y.fact && x.fact && y.fact.label === x.fact.label && y.fact.value === x.fact.value)) { sel.push(x); filled.push(x.id); } };
  // (1) 증감·비교 질문: 같은 업무 기준(상태 무관 산정 실적·반려 제외 합계·증감·상태 구성)이 아닌 금액·건수는 빼고, 같은 기준 문장을 서버가 채운다
  if (cat.asks.some((a) => a.re.source === '증감') && !cat.asks_status.length) {
    const sameBasis = (x) => /상태 무관|반려 제외|증감|상태별 건수/.test(x.fact.label);
    sel = sel.filter((x) => { const bad = x.kind === 'fact' && ['amount', 'count'].includes(x.fact.meta?.type) && !/^승인 기준/.test(x.fact.label) && !sameBasis(x); if (bad) dropped.push(x.id); return !bad; });
    for (const x of uniqFacts(cat.sentences.filter((y) => y.topic === 'history' && y.kind === 'fact' && sameBasis(y) && inScope(y) && /증감|상태별 건수|산정 금액|산정 합계\(반려/.test(y.fact.label)))) addSel(x);
  }
  // (2) 거래처 하나의 금액을 물었는데 그 달 단독 금액이 없으면 단독 금액·상태를 채운다(한 문장으로 정해질 때만)
  const agencyQ = cat.named.filter((i) => !i.startsWith('G-'));
  if ((cat.asks_solo || cat.named_agency_plain) && agencyQ.length === 1 && cat.months.length) {
    const a = agencyQ[0];
    const want = cat.asks_status.length === 1 ? `${a} {m} ${cat.asks_status[0]} 장려금(단독)` : `${a} {m} 장려금(단독)`;
    const soloOf = (x, m) => x.fact?.meta?.type === 'amount' && x.fact.label === want.replace('{m}', m);
    for (const m of cat.months) {
      const cands = uniqFacts(cat.sentences.filter((x) => soloOf(x, m) && inScope(x)));
      const anySolo = (x) => x.fact?.meta?.type === 'amount' && x.fact.meta.subject?.length === 1 && x.fact.meta.subject[0] === a && x.fact.meta.period === m;
      if (cands.length === 1 && !sel.some((x) => soloOf(x, m))) {
        sel = sel.filter((x) => { const wrong = anySolo(x) && !soloOf(x, m) && cat.asks_status.length === 1; if (wrong) dropped.push(x.id); return !wrong; }); // 상태를 물었는데 다른 기준 단독 금액을 골랐으면 뺀다
        addSel(cands[0]); addSel(cat.sentences.find((x) => x.fact?.label === `${a} ${m} 장려금 상태`));
      }
    }
  }
  // (3) 물은 값(합계·비율 등)의 후보 문장이 범위 안에 하나뿐인데 안 골랐으면 채운다
  for (const { re, types } of cat.asks) {
    const fits = (x) => x.fact && types.includes(x.fact.meta?.type) && re.test(askLabel(x.fact.label)) && inScope(x) && (!cat.asks_whole || x.fact.meta?.scope === 'all');
    if (sel.some(fits)) continue;
    const cands = uniqFacts(cat.sentences.filter(fits));
    if (cands.length === 1 && !(re.source === '증감' && cat.asks_status.length)) addSel(cands[0]);
  }
  // 서버가 채운 사실로 답이 되면 '자료 없음' 안내(N1)는 뺀다(기간을 확정할 수 없거나 없는 문서를 물은 경우는 남김)
  if (filled.length && !cat.relative && !missingDocs.length) sel = sel.filter((x) => { if (x.id === 'N1') { dropped.push('N1'); return false; } return true; });
  const factSel = sel.filter((s) => s.kind === 'fact');
  const n1 = sel.some((s) => s.id === 'N1');
  // 자료 없음 안내(N1)만으로 답하는 것은 서버도 기간을 확정할 수 없을 때만
  // 되묻기(N6)는 사실 없이 답할 수 있는 유일한 경우: 숫자·판정이 없으므로 사실 검증 대상이 아니다
  const n6 = sel.some((s) => s.id === 'N6');
  const dataSel = sel.filter((s) => s.kind === 'fact' || s.kind === 'verdict'); // 판정 문장도 숫자·승인자를 말하므로 같은 검사 대상
  if (n6 && dataSel.length) reasons.push('되묻기(N6)와 사실·판정 문장을 함께 고름');
  // 되묻기는 서버도 주제·대상을 정하지 못한 질문에서만(답할 수 있는 질문을 되묻기로 피하지 않게)
  if (n6 && (cat.asked_topic || cat.named.length || cat.persons?.length)) reasons.push('주제나 대상이 정해진 질문인데 되묻기(N6)를 고름');
  // 금액 조건 질문은 조건으로 거른 사실(filter 주제)만 답으로 쓴다(조건 밖 금액 문장 차단)
  if (cat.filter && dataSel.some((s) => s.topic !== 'filter')) reasons.push(`금액 조건(${cat.filter.label}) 질문에 조건 조회 밖의 사실·판정을 고름`);
  if (!factSel.length && !n6 && !(n1 && (cat.relative || missingDocs.length))) reasons.push('사실 문장이 하나도 없음');
  if (cat.relative && !n1) reasons.push('서버가 확정할 수 없는 기간을 물었는데 자료 없음 안내(N1)를 고르지 않음');
  // 질문 주제(키워드로 알 수 있을 때)의 사실이 하나는 있어야 한다(다른 주제 값으로 답하는 것 차단)
  // 질문이 물은 값(합계·건수·비율 등)의 사실이 없으면, 자료 없음 안내(N1)라도 있어야 한다
  // 물은 값이 자료에 있으면 반드시 그 사실을 고른다(N1로 넘어가기 금지). 대상 없는 '이번 달 지급' 질문은 전체 집계를 고른다.
  for (const { re, types } of cat.asks) {
    const fits = (s) => s.fact && types.includes(s.fact.meta?.type) && re.test(askLabel(s.fact.label)) && !outOfScope(cat, s).length && (!cat.asks_whole || s.fact.meta?.scope === 'all');
    // 상태를 정해 증감을 물으면 맞는 증감 문장이 없다(상태 무관 증감은 답이 아님) → 자료 없음 안내 필요
    const exists = !(re.source === '증감' && cat.asks_status.length) && cat.sentences.some(fits);
    if (exists ? !factSel.some(fits) : !n1) reasons.push(`질문한 값(${re.source})의 사실이 없음`);
  }
  // 거래처를 2곳 이상 물으면 각 거래처의 사실이 하나씩은 있어야 한다
  const agencyNamed = cat.named.filter((i) => !i.startsWith('G-'));
  // 대상을 2개 이상 물으면(거래처·그룹 모두) 각 대상의 사실이 하나씩은 있어야 한다
  if (cat.named.length > 1) for (const i of cat.named) if (!factSel.some((s) => s.fact.meta?.subject?.includes(i))) reasons.push(`질문한 ${i}의 사실이 없음`);
  // '단독·한 곳' 금액을 묻거나 거래처 하나의 금액만 물으면 그 거래처의 단독 금액이 있어야 한다(그룹 합계로 대신 답하기 차단)
  if ((cat.asks_solo || cat.named_agency_plain) && agencyNamed.length && !factSel.some((s) => s.fact.meta?.subject?.length === 1 && agencyNamed.includes(s.fact.meta.subject[0]))) reasons.push('단독 금액을 물었는데 질문한 거래처의 단독 금액이 없음');
  // 다른 구성원의 단독 금액을 고르면, 질문한 거래처의 단독 금액도 함께 있어야 한다(D-024 질문에 D-011 단독 금액만 답하기 차단)
  const solos = factSel.filter((s) => s.fact.meta?.subject?.length === 1 && /^[DT]-/.test(s.fact.meta.subject[0]));
  if (agencyNamed.length && solos.length && !solos.some((s) => agencyNamed.includes(s.fact.meta.subject[0]))) reasons.push('질문한 거래처가 아닌 다른 거래처의 단독 금액만 고름');
  for (const s of sel) for (const w of outOfScope(cat, s)) reasons.push(`${s.id}: ${w}`);
  const demoSel = factSel.filter((s) => s.topic === 'demo');
  if (demoSel.length && demoSel.length < factSel.length) reasons.push('시연 데이터 사실과 원자료 사실을 한 답에 섞을 수 없음');
  if (cat.asked_topic === 'demo' && factSel.length && !demoSel.length) reasons.push('시연 이상 징후 질문인데 시연 데이터 사실이 없음');
  // 승인 기준(정책 금액)은 비교·상태·회수 검사 대상 금액이 아니다
  const amounts = factSel.filter((s) => ['amount', 'count'].includes(s.fact.meta?.type) && !/^승인 기준/.test(s.fact.label));
  // 상태를 물으면(승인·반려·미지급, 여러 개 가능) 다른 상태의 값은 거부. 금액을 물었으면 물은 상태마다 그 상태의 '금액' 문장이 있어야 한다
  // (상태별 건수 문장이나 전체 산정 금액으로 대신 답하기 차단). 거래처를 물었으면 그 거래처 단독 금액·상태로 답할 수 있다.
  if (cat.asks_status.length) {
    const other = amounts.filter((s) => /승인 장려금|반려 장려금|미지급 장려금/.test(s.fact.label) && !cat.asks_status.some((st) => s.fact.label.includes(st)));
    if (other.length) reasons.push(`'${cat.asks_status.join('·')}'을 물었는데 다른 상태의 값을 고름`);
    for (const st of cat.asks_status) {
      const statusMoney = (s) => s.fact.meta?.type === 'amount' && s.fact.label.includes(`${st} 장려금`);
      const soloWithStatus = agencyNamed.length && factSel.some((s) => s.fact.meta?.type === 'amount' && s.fact.meta.subject?.length === 1 && agencyNamed.includes(s.fact.meta.subject[0])) && factSel.some((s) => / 장려금 상태$/.test(s.fact.label) && s.fact.value.split(', ').every((v) => v.startsWith(st)));
      if (cat.asks_money ? !(factSel.some(statusMoney) || soloWithStatus) : !factSel.some((s) => s.fact.label.includes(st) || s.fact.value.includes(st))) reasons.push(`'${st}' 상태의 ${cat.asks_money ? '금액' : '사실'}이 없음`);
    }
    // 상태별 증감 문장은 없다(증감은 상태 무관·반려 제외 기준만) → 상태를 정해 증감을 물으면 자료 없음 안내로만
    if (cat.asks.some((a) => a.re.source === '증감') && factSel.some((s) => /증감/.test(s.fact.label))) reasons.push(`'${cat.asks_status.join('·')}' 상태끼리의 증감 문장이 없음(상태 무관 증감으로 대신 답할 수 없음)`);
  }
  // 팀 자체·임원 중 하나를 물으면 그 비율만
  if (cat.ratio_pair && factSel.some((s) => s.fact.meta?.type === 'ratio' && s.fact.meta.pair && s.fact.meta.pair !== cat.ratio_pair)) reasons.push(`${cat.ratio_pair === 'team' ? '팀 자체' : '임원'} 비율을 물었는데 다른 비율을 고름`);
  // 비율 기준을 정해서 물으면 그 기준의 비율만
  if (cat.basis && factSel.some((s) => s.fact.meta?.type === 'ratio' && s.fact.meta.basis && s.fact.meta.basis !== cat.basis)) reasons.push(`${cat.basis === 'count' ? '건수' : '금액'} 기준을 물었는데 다른 기준 비율을 고름`);
  // 여러 달을 '각각' 물으면 달마다 사실이 있어야 한다
  if (cat.each_month && cat.months.length > 1) for (const m of cat.months) if (!factSel.some((s) => s.fact.meta?.period === m && (!cat.asks_money || s.fact.meta.type === 'amount'))) reasons.push(`질문한 ${m}의 ${cat.asks_money ? '금액' : '사실'}이 없음`);
  // 증감·비교를 물으면 금액은 같은 기준(상태 무관·반려 제외·증감) 문장만(다른 기준 금액을 나란히 놓기 차단)
  if (cat.asks.some((a) => a.re.source === '증감') && !cat.asks_status.length) for (const s of amounts) if (s.fact.meta?.type === 'amount' && !/상태 무관|반려 제외|증감/.test(s.fact.label)) reasons.push(`${s.id}: 비교 질문에 기준이 다른 금액`);
  // 회수 입금을 물으면 금액은 회수 입금 문장만(판매장려금과 혼동 차단)
  if (cat.asks_deposit) for (const s of amounts) if (s.fact.meta?.type === 'amount' && !/회수 입금/.test(s.fact.label)) reasons.push(`${s.id}: 회수 입금을 물었는데 장려금 금액을 고름`);
  const actSel = [];
  for (const a of acts) {
    const x = cat.actions.find((y) => y.id === a);
    if (!x) reasons.push(`없는 행동 번호 ${JSON.stringify(a).slice(0, 20)}`);
    else if (!actSel.includes(x)) actSel.push(x);
  }
  if (reasons.length) return fail(...reasons);

  // 판정 강제: 사실을 고른 주제의 판정 중 질문 범위 안의 것은 AI가 빼도 서버가 그 주제 마지막 문장 뒤에 넣는다.
  const topics = [...new Set(factSel.map((s) => s.topic))];
  const out = [...sel];
  const added = [];
  for (const tp of topics) {
    const periods = new Set(factSel.filter((s) => s.topic === tp && s.fact.meta?.period).map((s) => s.fact.meta.period));
    const missing = cat.sentences.filter((s) => s.topic === tp && s.kind === 'verdict' && !out.includes(s) && !outOfScope(cat, s).length && (!s.fact.meta?.period || !periods.size || periods.has(s.fact.meta.period))); // 기간 있는 사실을 골랐으면 같은 기간 판정만
    if (!missing.length) continue;
    const last = out.map((s) => s.topic).lastIndexOf(tp);
    out.splice(last + 1, 0, ...missing);
    added.push(...missing.map((s) => s.id));
  }
  // 비율: 질문이 건수·금액 기준을 정하지 않았으면 같은 비율의 다른 기준도 바로 뒤에 넣는다
  if (!cat.basis_given) for (const s of [...out]) {
    const m = s.fact?.meta;
    if (!m?.pair) continue;
    const twin = cat.sentences.find((x) => x.topic === s.topic && x.fact?.meta?.pair === m.pair && x.fact.meta.basis !== m.basis);
    if (twin && !out.includes(twin)) { out.splice(out.indexOf(s) + 1, 0, twin); added.push(twin.id); }
  }
  // 안내: '지난달'을 기준일로 해석했으면 N4, 실제 지급을 물었으면 N5를 서버가 넣는다
  for (const [need, nid] of [[cat.resolved, 'N4'], [cat.asks_paid, 'N5']]) {
    const nx = cat.sentences.find((x) => x.id === nid);
    if (!need || !nx) continue;
    if (out.includes(nx)) out.splice(out.indexOf(nx), 1); else added.push(nid);
    out.unshift(nx); // 기간 해석(N4)·실제 지급 확인 불가(N5) 안내는 AI가 골랐어도 금액보다 먼저(N5가 맨 앞)
  }
  // 승인권자를 물으면 그 대상의 승인 판정(대상 정보가 붙은 판정)이 있어야 한다. 일반 규칙 문장만으로는 안 됨.
  if (cat.asks_verdict && !n1 && !out.some((s) => s.kind === 'verdict' && (cat.scope.length ? s.fact.meta?.subject?.some((x) => cat.scope.includes(x)) : s.fact.meta?.period))) return fail('승인권자를 물었는데 해당 대상의 서버 판정 문장이 없음');
  // 조립: 같은 문장(주제가 달라도 같은 판정)은 한 번만. 사실 문장은 이어 쓰고, 판정·안내는 문단을 나눈다.
  const seen = new Set();
  const vkey = (m) => (m?.subject?.length && m.period ? `V|${m.subject[0]}|${m.period}|${m.rule || 'unit'}` : null); // 같은 대상·기간·규칙의 판정은 주제가 달라도 하나
  const uniq = out.filter((s) => { const k = s.kind === 'fact' ? `${s.fact.label}|${s.fact.value}` : vkey(s.fact?.meta) || s.text; return !seen.has(k) && seen.add(k); });
  if (uniq.length > MAX_SENTENCES + 4) return fail(`최종 문장이 너무 많음(${uniq.length}개)`);
  const paras = [];
  for (const s of uniq) {
    const line = s.kind === 'fact' ? factSentence(s.fact, true) : s.text;
    if (s.kind === 'fact' && paras.length && paras.at(-1).fact) paras.at(-1).text += ` ${line}`;
    else paras.push({ fact: s.kind === 'fact', text: line });
  }
  const text = paras.map((p) => p.text).join('\n\n');
  const used = cat.groups.filter((g) => topics.includes(g.intent));
  const facts = uniq.filter((s) => s.fact).map((s) => s.fact);
  // 4단계 보조 검증: 서버 문장만으로 만들었으므로 항상 비어 있어야 한다(조립 결함 감시).
  const aux = checkClaims(text.replace(/\*\*/g, ''), { target: cat.target_id, as_of: cat.as_of, this_month: cat.this_month, sources: [], facts: cat.sentences.map((s) => s.fact || { label: '', value: s.text }) });
  if (aux.length) return fail(...aux.map((w) => `보조 검증: ${w.type} ${w.text}`));
  const primary = used.find((g) => g.intent === cat.asked_topic) || used[0];
  const warns = warningsFor(cat.quality || [], cat.scope, cat.months);
  const finalText = warns.length ? `${text}\n\n자료 품질 확인 필요: ${warns.map((x) => x.text).join(' ')}` : text;
  return {
    ok: true, reasons: [], added_verdicts: [...filled, ...added], dropped, text: finalText, quality_warnings: warns.map((x) => x.kind),
    intent: primary?.intent || 'unknown', target: primary?.target || (cat.named.join('·') || '전체'),
    facts, links: actSel.length ? actSel.map(({ href, label }) => ({ href, label })) : (primary?.links || []),
    sources: [...new Set(used.flatMap((g) => g.sources))],
  };
}

// ---------- 4단계: 문장 속 수치 보조 검증(규칙 답변·과거 응답 점검용) ----------
// 날짜·문서 ID·거래처 ID·계좌·금액(만/억·소수·부호)·비율·건수(한글 수사 포함)를 종류별로 뽑아 서버 사실과 대조한다.
const KR_DIGIT = { 일: 1, 이: 2, 삼: 3, 사: 4, 오: 5, 육: 6, 칠: 7, 팔: 8, 구: 9 };
const KR_UNIT = { 십: 10, 백: 100, 천: 1000 };
function krNumber(s) { // '삼백' → 300, '이천오백' → 2500
  let total = 0, cur = 0;
  for (const ch of s) {
    if (KR_DIGIT[ch]) cur = KR_DIGIT[ch];
    else if (KR_UNIT[ch]) { total += (cur || 1) * KR_UNIT[ch]; cur = 0; }
  }
  return total + cur;
}
const KR_COUNT_WORD = { 한: 1, 두: 2, 세: 3, 네: 4, 다섯: 5, 여섯: 6, 일곱: 7, 여덟: 8, 아홉: 9, 열: 10 };
const UNIT_MULT = { '': 1, 만: 10_000, 백만: 1_000_000, 천만: 10_000_000, 억: 100_000_000 };
const pad2 = (n) => String(n).padStart(2, '0');

function scan(text, year) {
  const out = { id: [], account: [], date: [], amount: [], ratio: [], count: [], number: [] };
  let rest = text;
  const take = (re, fn) => { rest = rest.replace(re, (...m) => (fn(m) === false ? m[0] : ' ')); };
  take(ID_ANY, (m) => out.id.push({ text: m[0], value: m[0] })); // ID를 먼저(문서 ID 속 날짜가 날짜로 빠지지 않게)
  // 계좌번호(예: 412-27-556310). 날짜 모양(2026-07-01)은 계좌로 보지 않는다.
  take(/\b\d{2,6}(?:-\d{2,7}){2,}\b/g, (m) => (/^\d{4}-\d{1,2}-\d{1,2}$/.test(m[0]) ? false : out.account.push({ text: m[0], value: m[0] })));
  const y = (s) => (s ? (s.length === 2 ? `20${s}` : s) : year);
  // 범위: 2026년 1~5월, 1~5월
  take(/(?:(\d{2}|\d{4})\s*년\s*)?(\d{1,2})\s*(?:월\s*)?[~∼-]\s*(\d{1,2})\s*월/g, (m) => {
    out.date.push({ text: m[0], value: `${y(m[1])}-${pad2(m[2])}` }, { text: m[0], value: `${y(m[1])}-${pad2(m[3])}` });
  });
  take(/(?:(\d{2}|\d{4})\s*년\s*)?(\d{1,2})\s*월(?:\s*(\d{1,2})\s*일)?/g, (m) => out.date.push({ text: m[0], value: m[3] ? `${y(m[1])}-${pad2(m[2])}-${pad2(m[3])}` : `${y(m[1])}-${pad2(m[2])}` }));
  take(/(\d{4})[-.](\d{1,2})(?:[-.](\d{1,2}))?/g, (m) => out.date.push({ text: m[0], value: m[3] ? `${m[1]}-${pad2(m[2])}-${pad2(m[3])}` : `${m[1]}-${pad2(m[2])}` }));
  // 금액: 부호, 소수, 만/백만/천만/억, ₩, 한글 수사
  take(/(-|마이너스\s*)?(?:₩\s*)?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?\s*(만|백만|천만|억)?\s*원/g, (m) => out.amount.push({ text: m[0], neg: Boolean(m[1]), num: Number(`${m[2].replace(/,/g, '')}${m[3] ? `.${m[3]}` : ''}`), dec: (m[3] || '').length, mult: UNIT_MULT[m[4] || ''] }));
  take(/(-)?₩\s*(\d{1,3}(?:,\d{3})+|\d+)/g, (m) => out.amount.push({ text: m[0], neg: Boolean(m[1]), num: Number(m[2].replace(/,/g, '')), dec: 0, mult: 1 }));
  take(/([일이삼사오육칠팔구십백천]+)\s*(만|억)\s*원/g, (m) => out.amount.push({ text: m[0], neg: false, num: krNumber(m[1]), dec: 0, mult: UNIT_MULT[m[2]] }));
  take(/(\d+(?:\.\d+)?)\s*(%|퍼센트)/g, (m) => out.ratio.push({ text: m[0], num: Number(m[1]), dec: (m[1].split('.')[1] || '').length }));
  take(/(\d+)\s*(건|개월|곳|개|명|달)/g, (m) => out.count.push({ text: m[0], value: `${Number(m[1])}${m[2] === '달' ? '개월' : m[2]}` }));
  take(/(한|두|세|네|다섯|여섯|일곱|여덟|아홉|열)\s*(곳|건|개|명|개월|달)/g, (m) => out.count.push({ text: m[0], value: `${KR_COUNT_WORD[m[1]]}${m[2] === '달' ? '개월' : m[2]}` }));
  take(/\d[\d,]*\d|\d/g, (m) => out.number.push({ text: m[0], value: m[0].replace(/,/g, '') }));
  return out;
}

const round = (x, d) => Number(x.toFixed(d));

export function checkClaims(text, f) {
  const year = (f.this_month || f.as_of || '').slice(0, 4);
  const corpus = [f.target, f.as_of, ...f.sources, ...f.facts.map((x) => `${x.label} ${x.value}`)].filter(Boolean).join(' \n ');
  const k = scan(corpus, year);
  const knownDates = new Set(k.date.map((x) => x.value));
  const knownIds = new Set(k.id.map((x) => x.value));
  const knownAcc = new Set(k.account.map((x) => x.value));
  const knownAmounts = [...new Set([...k.amount.map((x) => Math.round(x.num * x.mult)), ...f.facts.filter((x) => x.meta?.type === 'amount').map((x) => x.meta.num)])];
  const knownRatios = k.ratio.map((x) => x.num);
  const knownCounts = new Set(k.count.map((x) => x.value));
  // 거래처·그룹 구성 사실의 거래처 수(그룹 ID 제외, 중복 제거)
  for (const x of f.facts) {
    const n = new Set((x.value.match(/\b(?:D|T)-\d+\b/g) || [])).size;
    if (n > 1) for (const u of ['곳', '개']) knownCounts.add(`${n}${u}`);
  }
  const claims = scan(text, year);
  const unknown = [];
  const sent = sentences(text);
  const sentenceOf = (t) => sent.find((s) => s.includes(t)) || '';
  for (const c of claims.id) {
    if (knownIds.has(c.value)) continue;
    if (/없|않|제공되지|확인할 수 없/.test(sentenceOf(c.text))) continue; // '근거에 없다'는 부재 진술은 검증 대상 아님
    unknown.push({ type: /^(D|T|G)-/.test(c.value) ? '거래처·그룹 ID' : '문서 ID', text: c.text });
  }
  for (const c of claims.account) if (!knownAcc.has(c.value)) unknown.push({ type: '계좌', text: c.text });
  // 월 단위 주장은 사실에 있는 월(또는 사건 날짜의 월)과만 맞춘다. 기준일(as_of)의 월은 사건 월로 보지 않는다(예: '1~7월' 미탐 방지).
  const knownMonths = new Set([...knownDates].filter((d) => d.length === 7 || d !== f.as_of).map((d) => d.slice(0, 7)));
  for (const c of claims.date) {
    const ok = c.value.length === 7 ? knownMonths.has(c.value) : knownDates.has(c.value);
    if (!ok) unknown.push({ type: '날짜', text: c.text });
  }
  for (const c of claims.amount) {
    // 표기한 단위·소수 자릿수로 반올림했을 때 서버 금액과 같으면 통과(예: 389만 원, 0.389억 원)
    const ok = !c.neg && knownAmounts.some((a) => round(a / c.mult, c.dec) === c.num);
    if (!ok) unknown.push({ type: '금액', text: c.text });
  }
  for (const c of claims.ratio) if (!knownRatios.some((r) => round(r, c.dec) === c.num)) unknown.push({ type: '비율', text: c.text });
  for (const c of claims.count) if (!knownCounts.has(c.value)) unknown.push({ type: '건수', text: c.text });
  const knownBare = new Set([...k.number.map((x) => x.value), ...knownAmounts.map(String), ...[...knownCounts].map((x) => x.replace(/\D/g, ''))]);
  for (const c of claims.number) if (c.value.length >= 2 && !knownBare.has(c.value)) unknown.push({ type: '숫자', text: c.text });
  return unknown.filter((u, i, a) => a.findIndex((x) => x.type === u.type && x.text === u.text) === i);
}
