// 질문 이해(결정론): 거래처명·코드 변형·후속 지시어·업무 밖 질문을 서버 데이터에 근거해 연결한다.
// 금액·판정은 만들지 않는다. 결과 질문(q)은 기존 explain.js(사실·문장 목록)와 LLM 문장 선택으로 넘어간다.
import { classify, amountIssue } from './explain.js';

const ID = /^[DTG]-\d{3}$/;
// d024, D 024, g011 → D-024, G-011 (앞뒤가 다른 영문·숫자·하이픈이면 제외: DR-001, PR-001, AR-D-001)
const CODE = /(?<![A-Za-z0-9-])([dtg])\s*-?\s*(\d{3})(?!\d)/gi;
// 직전 대상을 가리키는 말
const ANAPHORA = /(그|이|저|해당)\s*(\d+\s*곳|곳들?|거래처들?|업체들?|그룹|회사들?|쪽|데|대표)|걔네?|얘네?|쟤네?|거기|그쪽|아까|방금|위에서|앞에서/;
const FOLLOW = /^(그럼|그러면|그리고|그래서|또|그건|그거)|(합치면|합하면|더하면|비교하면)\s*\??\s*(얼마\S*)?\s*\??$/;
const GREET = /^(안녕|하이|헬로|반가|좋은\s*(아침|하루)|고마|감사|수고|ㅎㅇ|hello|hi\b)/i;
const ABOUT_SITE = /(사이트|서비스|여기|이\s*(앱|화면|프로그램|시스템|페이지)).*(뭐|무엇|뭔|어떤|소개|용도)|무슨\s*(사이트|서비스|앱)/;
const ABOUT_BOT = /(너|넌|니가|당신|챗봇|코파일럿|AI|에이아이|봇).*(뭐|누구|무엇|뭘|할\s*수|역할|소개)|누구(야|세요|니|임)/i;
const HELP = /(뭘|뭐|어떤\s*걸?)\s*(물어|질문)|사용법|어떻게\s*(써|사용|물어)|도움말|뭐\s*할\s*수|뭘\s*할\s*수/;
const WHOLE = /전체|모든|이번\s*달\s*지급|지급\s*(대상|대기)/;

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// 기본 용어 정의: 화면 툴팁(app.js)과 코파일럿이 같은 문장을 쓴다. 사용 가이드 문구를 그대로 옮긴 고정 문장(금액·판정 없음).
export const GLOSSARY = {
  판매장려금: '대리점의 판매 실적에 따라 회사가 지급하는 돈입니다.',
  상신: '팀 권한을 넘는 건을 영업임원에게 올려 승인을 요청하는 일입니다.',
  전결: '팀이 자체 권한으로 승인하는 것(팀 승인)입니다. 관련 거래처 묶음의 귀속월 합산이 200만 원 이하이면 영업지원팀이 승인하고, 넘으면 영업임원에게 상신합니다.',
  '관련 거래처 합산': '대표자·주소·정산계좌 중 2개 이상이 일치하는 거래처를 한 묶음으로 보고, 묶음의 귀속월 장려금을 합쳐 승인권자를 정하는 것입니다. 합산 200만 원 이하는 영업지원팀, 초과는 영업임원 승인 대상입니다.',
  소명: '확인이 필요한 정황에 대해 거래처에 사유와 증빙을 요청하는 절차입니다. 확인 필요는 부정 확정이 아니며, 사유가 인정돼도 관련자 합산과 승인권한은 유지됩니다.',
  '서버 확정': '업무 규칙으로 계산한 결과라는 뜻이며 실제 지급 확정이 아닙니다.',
  '지급 요청': '장려금을 주기 전에 올리는 처리 건입니다. 지급 요청 → 증빙 확인 → 팀 승인 또는 임원 상신·승인 → 회계 인계 순서로 진행되며, 승인·인계는 실제 지급 완료를 뜻하지 않습니다.',
};
const TERM_RE = [['판매장려금', /판매\s*장려금|^장려금/], ['상신', /상신/], ['전결', /전결/], ['관련 거래처 합산', /관련\s*(?:자|거래처)?\s*합산|관련자\s*(?:그룹)?/], ['소명', /소명/], ['서버 확정', /서버\s*확정/], ['지급 요청', /지급\s*요청/]];
// 뜻을 묻는 말로 문장이 끝날 때만('상신이 뭐야?', '…뭔지 모르겠어') — '소명 뭐 받아야 돼'는 용어 질문이 아님
const ASK_DEF = /(?:이|가|은|는|이란|란|라는\s*게|라는\s*건|이라는\s*게|이라는\s*건)?\s*(?:뭐|무엇|뭔|무슨\s*뜻|뜻|의미)\s*(?:야|예요|에요|이에요|이야|지|인지|니|냐|인가요?|일까요?|죠|임|이지)?\s*(?:모르겠\S*|궁금\S*|알려\s*줘\S*)?\s*[?.!~]*\s*$/;
// 상호 뒤 숫자가 거래처 번호인지: 뒤에 단위(월·만원·건 등)가 붙으면 기간·금액이다('금강상사 5월'은 금강상사5가 아님)
// 단위로 시작하는 낱말(월별·원장·명의·주소…)과 조사 '만'(24만 왜)은 단위가 아니다.
const NOT_UNIT = '(?!\\d|\\s*[-./~∼]\\s*\\d|\\s*[·,、]\\s*\\d+\\s*월|\\s*(?:월(?!별|간|급)|일(?!치|부|반|정|단|괄|자)|년|분기|번째|만(?=\\s*(?:원|넘|초과|이상(?!\\s*징후)|이하|미만|이내|보다|아래|밑|\\d))|천(?=\\s*(?:만|원))|억|백\\s*만|원(?![장래인본가칙])|건(?!강|물|별)|곳|개(?!요|월)|명(?!의|단|세|칭)|%))';
// 표시용 상호: 괄호 설명은 뺀다(시연 상호 '가람유통(가상·G-011 참고)'가 원자료 그룹 번호를 답에 섞지 않게)
const nameOf = (S, id) => S.agencies.find((a) => a.agency_id === id)?.agency_name?.replace(/\s*\(.*\)\s*$/, '') || id;
const SKILLS = '이번 달 지급 대상, 거래처별 필요한 승인자와 그 이유, 관련 거래처 묶음, 과거 승인권한 불일치, 소명이 필요한 부분, 월별 실적 비교, 금액 조건 조회(예: 기준 넘는 곳)';

function examples(S) {
  const exec = S.checks.find((c) => c.period_ym === S.this_month && c.pending_count && c.required === '영업임원');
  const name = exec ? nameOf(S, exec.members.at(-1)) : S.agencies[0] && nameOf(S, S.agencies[0].agency_id);
  return `예: “이번 달 지급할 거 뭐 있어?”${name ? `, “${name} 왜 임원 승인이야?”` : ''}, “200만 원 넘는 거래처 있어?”`;
}

// 대상이 꼭 필요한데 없을 때 실제 자료에서 후보를 골라 되묻는다
function askWhich(S) {
  const exec = S.checks.filter((c) => c.period_ym === S.this_month && c.pending_count && c.required === '영업임원').flatMap((c) => c.members);
  const flagged = [...new Set((S.flags || []).map((f) => f.agency_id))];
  const cand = [...new Set([...exec, ...flagged])].slice(0, 6);
  return {
    intent: 'clarify', target: '거래처 미지정',
    text: `어느 거래처를 말씀하시는지 알려 주세요. 상호(숫자까지) 또는 ‘D-’로 시작하는 거래처 번호로 물어보시면 됩니다.${cand.length ? `\n\n이번 달 확인할 곳: ${cand.map((id) => nameOf(S, id)).join(', ')}` : ''}`,
    links: cand.slice(0, 3).map((id) => ({ href: `#/agency/${id}`, label: `${nameOf(S, id)} 보기` })),
  };
}

// prev: 직전 답에서 서버가 돌려준 { targets, months } (클라이언트 보관). 여기서 다시 검증한다.
export function understand(question, S, prev = {}, pageAgency = null) {
  let q = question.replace(CODE, (_, l, d) => `${l.toUpperCase()}-${d}`);
  // 기본 용어의 뜻을 묻는 질문('상신이 뭐야?')은 화면 툴팁·사용 가이드와 같은 고정 문장으로 답한다(LLM 미호출)
  for (const [name, re] of TERM_RE) {
    if (new RegExp(`(?:${re.source})\\s*${ASK_DEF.source}`).test(q)) return { q, resolved: {}, reply: { intent: 'glossary', target: `용어: ${name}`, text: `${name}: ${GLOSSARY[name]}\n\n업무 순서 전체는 왼쪽 ‘사용 가이드’에서 볼 수 있습니다.`, links: [] } };
  }
  // 전체 상호(띄어쓰기 변형 포함): 긴 이름부터, 이름 뒤에 숫자가 이어지면 다른 거래처
  const byLen = [...S.agencies].sort((a, b) => nameOf(S, b.agency_id).length - nameOf(S, a.agency_id).length);
  for (const a of byLen) {
    const nm = nameOf(S, a.agency_id), m = nm.match(/^(.*?)(\d+)$/);
    if (nm.length < 2) continue;
    const re = new RegExp(`(?<![가-힣])${m ? `${esc(m[1])}\\s*${m[2]}${NOT_UNIT}` : `${esc(nm)}(?!\\d)`}`, 'g');
    // 계산용 질문에는 코드만 남긴다('성일상사24 말고 D-001' → 'D-024 말고 D-001': 기존 제외 문법을 그대로 쓴다). 원문은 LLM·로그에 따로 간다.
    if (re.test(q)) { q = q.replace(re, a.agency_id); }
  }
  // 숫자 없는 상호: 한 곳이면 확정, 여러 곳이면 추측하지 않고 되묻는다
  const bases = new Map();
  for (const a of S.agencies) { const b = a.agency_name.replace(/\d+$/, ''); if (b !== a.agency_name) bases.set(b, [...(bases.get(b) || []), a.agency_id]); }
  // 위에서 맞는 거래처로 바뀌지 않고 남은 상호(숫자 없음, '상호 5월'처럼 단위가 붙은 숫자, 없는 번호)를 처리한다
  for (const [b, ids] of bases) {
    const re = new RegExp(`(?<![가-힣])${esc(b)}(?!\\s*\\d+${NOT_UNIT})`, 'g');
    const wrong = q.match(new RegExp(`(?<![가-힣])${esc(b)}\\s*(\\d+)${NOT_UNIT}`));
    if (wrong) return { q, resolved: {}, reply: { intent: 'clarify', target: b, text: `‘${b}${wrong[1]}’은(는) 자료에 없는 거래처입니다. ‘${b}’는 자료에 ${ids.length}곳 있습니다: ${ids.map((id) => nameOf(S, id)).join(', ')}. 상호를 숫자까지 정확히 알려 주세요.`,
      links: ids.slice(0, 3).map((id) => ({ href: `#/agency/${id}`, label: `${nameOf(S, id)} 보기` })) } };
    if (!re.test(q)) continue;
    // 바로 뒤에 숫자(6월·200만원·2025-06)가 붙어 있으면 띄어 쓴다: 'D-0246월'처럼 번호와 숫자가 합쳐지지 않게
    if (ids.length === 1) { q = q.replace(re, (m, off, s) => (/\d/.test(s[off + m.length] || '') ? `${ids[0]} ` : ids[0])); continue; }
    return { q, reply: { intent: 'clarify', target: b, text: `‘${b}’는 자료에 ${ids.length}곳 있습니다: ${ids.map((id) => nameOf(S, id)).join(', ')}. 어느 거래처인지 숫자까지 알려 주세요.`,
      links: ids.slice(0, 3).map((id) => ({ href: `#/agency/${id}`, label: `${nameOf(S, id)} 보기` })) }, resolved: {} };
  }
  // 위에서 자료의 상호로 바뀌지 않고 남은 '○○상사' 같은 상호는 자료에 없는 거래처다: 전체 합계로 답하지 않고 되묻는다
  const unknownCo = q.match(/(?<![가-힣])([가-힣]{1,8}(?:상사|무역|상회|물산|유통))(?:\s*\d+)?(?=[은는이가을를의도에랑과와만]?(?![가-힣]))/);
  if (unknownCo) return { q, resolved: {}, reply: { intent: 'clarify', target: unknownCo[1], text: `‘${unknownCo[0]}’은(는) 자료에 없는 거래처입니다. 거래처·지급 관리 목록에서 상호를 확인해 숫자까지 알려 주세요(예: ${nameOf(S, S.agencies[0]?.agency_id)}).`, links: [{ href: '#/agencies', label: '거래처 목록 보기' }] } };
  const issue = amountIssue(q);
  if (issue) return { q, resolved: {}, reply: { intent: 'clarify', target: '금액 조건', text: `이 금액 조건은 그대로 계산하면 뜻이 달라질 수 있어 답하지 않았습니다(이유: ${issue}). 조건 하나를 정수 금액으로 물어봐 주세요. 예: “200만 원 넘는 거래처”, “200만 원 이하인 곳”(‘넘지 않는’은 ‘이하’로)`, links: [] } };
  const explicit = Boolean(pageAgency) || /\b[DTG]-\d{3}\b/.test(q) || S.agencies.some((a) => a.representative_name && q.includes(a.representative_name));
  const intent = classify(q);

  // 업무 밖 질문: 업무 질문(주제어·대상)이 없을 때만
  if (intent === 'unknown' && !explicit) {
    if (ABOUT_SITE.test(q)) return { q, resolved: {}, reply: { intent: 'about', target: '사이트 소개', text: `이 사이트는 가상 기업 Corevia Cosmetics 영업지원팀이 대리점 판매장려금을 지급하기 전에 확인할 일을 정리하는 업무 화면입니다. 관련 거래처를 묶어 월 합계로 필요한 승인자(영업지원팀 또는 영업임원)를 정하고, 과거 승인 기록 불일치나 입금 계좌 정황처럼 확인이 필요한 사항을 보여 줍니다. 승인·지급은 담당자가 직접 처리합니다.\n\n${examples(S)}`, links: [{ href: '#/', label: '이번 달 할 일' }] } };
    if (ABOUT_BOT.test(q) || HELP.test(q)) return { q, resolved: {}, reply: { intent: 'about', target: '코파일럿 소개', text: `저는 이 화면의 AI 코파일럿입니다. 서버가 원자료와 업무 규칙으로 계산한 사실만 골라 설명하고, 금액이나 판정을 새로 만들지 않습니다. 승인·반려·지급은 실행하지 않습니다.\n\n물어볼 수 있는 것: ${SKILLS}.\n\n${examples(S)}`, links: [] } };
    if (GREET.test(q.trim())) return { q, resolved: {}, reply: { intent: 'greet', target: '인사', text: `안녕하세요. 영업지원 코파일럿입니다. 판매장려금 지급 전에 확인할 내용을 서버 자료로 찾아 설명해 드립니다.\n\n${examples(S)}`, links: [] } };
  }

  // 후속 질문: 대상이 없고 지시어나 짧은 이어 묻기이면 직전 대상을 이어받는다(서버 자료에 있는 ID만)
  const known = (id) => S.agencies.some((a) => a.agency_id === id) || S.groups.some((g) => g.group_id === id);
  const prevTargets = (Array.isArray(prev.targets) ? prev.targets : []).filter((t) => typeof t === 'string' && ID.test(t) && known(t)).slice(0, 10);
  let carried = null;
  if (!explicit && prevTargets.length && !WHOLE.test(q) && (ANAPHORA.test(q) || (q.length <= 20 && FOLLOW.test(q.trim())))) {
    carried = prevTargets;
    // 이어받은 대상이 서로 다른 승인 판단 단위(그룹·단독)면 첫 곳만 답하지 않고 되묻는다(서로 다른 단위의 금액은 합산하지 않음)
    const unitOf = (id) => S.groups.find((g) => g.group_id === id || g.members.includes(id))?.group_id || id;
    const units = [...new Set(carried.map(unitOf))];
    if (units.length > 1) return { q, resolved: {}, reply: { intent: 'clarify', target: '대상 여러 곳', text: `앞서 말씀하신 거래처는 서로 다른 승인 판단 단위입니다: ${carried.map((id) => nameOf(S, id)).join(', ')}. 어느 곳을 볼지 알려 주세요. 서로 다른 단위의 금액은 합산하지 않습니다.`, links: carried.slice(0, 3).map((id) => ({ href: `#/agency/${id}`, label: `${nameOf(S, id)} 보기` })) } };
    q = `${carried.join(' ')} ${q}`; // 앞에 붙인다: 문장 끝 명령('…지급해') 판별을 깨지 않게
  }
  // 대상이 꼭 필요한 질문인데 대상이 없으면 되묻기(시연 이상 징후 '왜 확인 필요'는 기존대로)
  if (!explicit && !carried && intent === 'why' && /임원|승인/.test(q)) return { q, reply: askWhich(S), resolved: {} };

  const note = carried ? `앞서 말씀하신 ${carried.map((id) => nameOf(S, id)).join('·')} 기준으로 답합니다.` : '';
  return { q, reply: null, carried, note };
}

// 답변 표시용: 상호를 앞에, 코드는 뒤 괄호에 붙인다(검증이 끝난 문장에만 적용, 숫자·판정은 그대로).
// 코드는 화면에서 기본으로 숨기므로(계약 docs/CONTRACT_ERP_SPLIT.md §3) 등장할 때마다 상호를 붙인다. 이미 괄호 안의 코드는 그대로 둔다.
export function withNames(text, S) {
  return text.replace(/(?<![A-Za-z0-9(-])([DT]-\d{3}|G-\d{3})(?!\d)(?!\s*같은)/g, (id) => {
    if (id.startsWith('G-')) { const g = S.groups.find((x) => x.group_id === id); return g ? `${g.members.map((m) => nameOf(S, m)).join('·')}(${id})` : id; }
    const n = nameOf(S, id);
    return n === id ? id : `${n}(${id})`;
  });
}
