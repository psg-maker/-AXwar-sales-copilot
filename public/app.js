import { renderMarkdown } from './markdown.js';
import { NOTICES } from './explain.js';
import { GLOSSARY, withNames } from './understand.js';
import { dataQuality, blockingFor } from './quality.js';
import { relatedGroups, monthlyChecks, depositFlags, won, LIMIT_KRW, TEAM, EXEC, transition, blockedRebateIds, initialStatus, TRANSITIONS, applyChanges, staleReason, CHANGE_FIELDS, requiredEvidence, EVIDENCE_STATUS, causeHints, CAUSES, postReview, payeeWarnings, POST_HANDOFF } from './rules.js';

// 가정: 기준일 2026-07-01에 지급을 기다리는 건은 6월 귀속분(원본에서 6월 건만 미지급).
const THIS_MONTH = '2026-06';
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// 용어 설명: 화면에는 지정한 두 용어(판매장려금·상신)만. 문장은 코파일럿 용어 답과 같은 GLOSSARY(understand.js).
const term = (w) => `<button type="button" class="term-tip" data-term="${w}">${w}</button>`; // 점선 밑줄 글자 자체가 설명을 연다
const krw = (n) => (n == null ? '없음' : n.toLocaleString('ko-KR') + '원');
const tag = (kind) => `<span class="tag ${kind}">${{ src: '원본', derived: '도출', assume: '가정', mock: '모의' }[kind]}</span>`;
// 화면에는 거래처명을 먼저 보여 주고 링크를 건다. 코드는 상세·근거 영역에 남긴다.
const nameOf = (id) => agency(id)?.agency_name || id;
const agn = (id) => `<a href="#/agency/${esc(id)}">${esc(nameOf(id))}</a>`;
const who = (members) => (members.length > 1 ? `관련 거래처 ${members.length}곳` : esc(nameOf(members[0])));
const codeNote = (text) => `<span class="code ref" data-ref="code">${esc(text)}</span>`; // 계약 §3: .ref는 기본 숨김
// 계약 §3: 화면·코파일럿 글자 속 식별 코드를 .ref로 감싼다. 감싼 것·입력·요청서 본문은 건너뛴다.
// 코드만 든 괄호 '(D-011)'은 괄호째 감싸 숨겼을 때 빈 괄호가 남지 않게 한다.
const CODE = '(?:AR-D|PR|DP|DR|RB|CH|CS|TR|TD|D[A-D]?|T|G)-\\d{3,5}(?:-\\d+)?';
const CODE_RE = new RegExp(`\\(${CODE}\\)|(?<![A-Za-z0-9-])${CODE}(?!\\d)`, 'g');
function wrapRefs(root) {
  const skip = '.ref, script, style, textarea, option, select, pre, input';
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.parentElement?.closest(skip) ? NodeFilter.FILTER_REJECT : n.data.search(CODE_RE) >= 0 ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP) });
  const nodes = [];
  while (w.nextNode()) nodes.push(w.currentNode);
  for (const n of nodes) {
    const frag = document.createDocumentFragment();
    let last = 0;
    for (const m of n.data.matchAll(CODE_RE)) {
      const s = Object.assign(document.createElement('span'), { className: 'ref', textContent: m[0] });
      s.dataset.ref = 'code';
      frag.append(n.data.slice(last, m.index), s);
      last = m.index + m[0].length;
    }
    frag.append(n.data.slice(last));
    n.replaceWith(frag);
  }
}
// 거래처·지급 관리: 기존 두 화면(#/agencies, #/payout)을 탭 링크로 묶는다. 해시·코파일럿 링크는 그대로.
const mgmtTabs = (cur) => `<nav class="subtabs" aria-label="거래처·지급 관리">${[['agencies', '거래처·장려금 현황'], ['payout', '지급 요청·승인']].map(([p, l]) => `<a href="#/${p}"${p === cur ? ' aria-current="page"' : ''}>${l}</a>`).join('')}</nav>`;
let LAST_Q = ''; // 거래처 검색어: 상세·탭을 오가도 유지(새로고침하면 비움)

const AS_OF = '2026-07-01';
// 화면이 쓰는 값은 모두 서버가 rules.js로 확정한 상태(STATE)에서 온다. 브라우저는 그리기·입력만 한다(C2).
let D, AG, G, CHECKS, FLAGS, STATE;
const agency = (id) => AG.find((a) => a.agency_id === id);

// ---------- 서버 API ----------
const SID_KEY = 'w07.session';
const DEMO_KEY = 'w07.demo';
let SID = null, DEMO = null, workState = null, demoState = null, cpContext = null, routeNotice = '';
const cpMemory = new Map(); // 작업공간(세션)별 직전 코파일럿 대상: 시연·업무가 섞이지 않게 세션 ID로 나눈다
const askSeq = new Map();
try { const saved = JSON.parse(sessionStorage.getItem(DEMO_KEY)); if (saved?.sid && ['A', 'B', 'C'].includes(saved.scenario)) DEMO = saved; } catch {}
const isDemo = () => /^#\/demo(?:\/|$)/.test(location.hash);
const currentSid = () => isDemo() ? DEMO?.sid : SID;
const pagePath = () => location.hash.replace(/^#\/demo(?=\/|$)/, '#').replace(/^#\/?/, '');
const contextLink = (href, demo = isDemo()) => demo && /^#\/(?!demo(?:\/|$))/.test(href) ? href.replace('#/', '#/demo/').replace(/\/$/, '') : href;
function saveDemo() {
  try { if (DEMO) sessionStorage.setItem(DEMO_KEY, JSON.stringify(DEMO)); else sessionStorage.removeItem(DEMO_KEY); } catch {}
  $('#demo-link').hidden = !DEMO;
}
function leaveDemo(message = '') {
  if (DEMO) cpLogs.delete(DEMO.sid); // 끝난 시연 대화는 다시 열 수 없으니 버린다
  if (cpContext === DEMO?.sid) cpContext = null;
  DEMO = null; demoState = null; saveDemo();
  routeNotice = message;
  location.hash = '#/';
  route();
}
try { SID = localStorage.getItem(SID_KEY); } catch {}
class ApiError extends Error { constructor(status, code, reason, extra) { super(reason); Object.assign(this, { status, code, reason, extra }); } }
const newKey = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`);

async function api(method, path, body, { key, timeout = 20000, sid = currentSid(), demo = isDemo() } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (sid) headers['x-session-id'] = sid;
  if (key) headers['idempotency-key'] = key;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  let r;
  try {
    r = await fetch(path, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: ctrl.signal });
  } catch {
    throw Object.assign(new ApiError(0, 'NETWORK', method === 'GET' ? '자료를 불러오지 못했습니다.' : '서버 처리 결과를 확인하지 못했습니다. 최신 상태를 다시 불러와 처리 여부를 확인해 주세요.'), { demo, sid });
  } finally { clearTimeout(timer); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new ApiError(r.status, j.error || 'ERROR', j.reason || '요청을 처리하지 못했습니다.', j), { demo, sid });
  return j;
}

function applyState(st) {
  if (st.scenario) {
    if (st.session_id !== DEMO?.sid) return;
    demoState = st;
  } else {
    workState = st;
    SID = st.session_id;
    try { localStorage.setItem(SID_KEY, SID); } catch {}
  }
}
function selectState(st) {
  STATE = st;
  D = st.source;
  AG = st.agencies;
  const groupOf = new Map();
  for (const g of st.groups) for (const id of g.members) groupOf.set(id, g);
  G = { groups: st.groups, groupOf };
  CHECKS = st.checks;
  FLAGS = st.flags;
  renderChips();
  setConn('ok');
}

function setConn(kind) {
  const el = $('#conn');
  if (!el) return;
  const t = { ok: ['ok', `서버 연결됨 · ${new Date().toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })} 동기화 · ${isDemo() ? `시연 ${DEMO?.scenario} · 원자료 기준` : '업무 작업공간'}${STATE?.dataset === 'sample' ? ' · 합성 시험 데이터' : ''}`], wait: ['wait', '서버 연결 중…'], down: ['down', '서버 연결 안 됨 · 저장되지 않습니다'] }[kind];
  el.className = `conn ${t[0]}`;
  el.textContent = t[1];
}

function notify(msg, kind = 'bad', html = false) {
  const el = $('#notice');
  if (!msg) { el.hidden = true; el.innerHTML = ''; return; }
  el.hidden = false;
  el.className = `notice ${kind}`;
  el.innerHTML = `${html ? msg : esc(msg)} <button type="button" class="ghost" data-close-notice="1">닫기</button>`;
}

// 서버 오류를 사용자 문구로. 오래된 화면이면 최신 상태를 다시 불러온다.
async function handleError(e) {
  if (!(e instanceof ApiError)) { notify(`처리 중 오류가 발생했습니다: ${e.message}`); return; }
  if (e.demo && ['DEMO_ENDED', 'NO_SESSION', 'DEMO_NOT_RESTORABLE'].includes(e.code)) {
    if (e.sid === DEMO?.sid) { leaveDemo('종료된 시연입니다'); await refresh(); }
    return;
  }
  if (e.demo !== undefined && (e.demo !== isDemo() || e.sid !== currentSid())) return;
  if (e.code === 'NO_SESSION') { await startSession(true); notify('작업공간을 찾을 수 없어 새로 시작했습니다.', 'warn'); return; }
  if (e.code === 'BATCH_FAILED') {
    notify(`${esc(e.reason)}<ul>${(e.extra.failures || []).map((f) => `<li>${esc(f.request_id)}: ${esc(f.reason)}</li>`).join('')}</ul>`, 'warn', true);
    return;
  }
  if (e.code === 'STALE') { notify(e.reason, 'warn'); await refresh(); return; }
  if (e.code === 'NETWORK' || e.status === 503) { setConn('down'); notify(`${e.reason} 입력한 내용은 화면에 그대로 남겨 두었습니다.`); return; }
  notify(e.reason, e.code === 'RULE_BLOCKED' ? 'warn' : 'bad');
}

let busy = false;
// 쓰기 공통: 버튼 잠금 → 서버 처리 → 서버가 돌려준 확정 상태로 다시 그리기
async function run(btn, fn, okMsg) {
  if (busy) return null;
  busy = true;
  const sid = currentSid();
  const label = btn?.textContent;
  if (btn) { btn.disabled = true; btn.textContent = '저장 중…'; }
  try {
    const out = await fn();
    WROTE = ++SEQ;
    applyState(out.state);
    if (sid !== currentSid()) return out;
    keepPlace(route);
    notify(okMsg ? (typeof okMsg === 'function' ? okMsg(out.result) : okMsg) : '', 'ok');
    return out;
  } catch (e) {
    if (btn?.isConnected) { btn.disabled = false; btn.textContent = label; }
    await handleError(e);
    return null;
  } finally { busy = false; }
}
const post = (path, body) => api('POST', path, body, { key: newKey() });
let SEQ = 0, WROTE = 0; // 조회 순서: 쓰기 뒤에 시작된 조회만 화면에 반영
async function refresh() {
  const my = ++SEQ, sid = currentSid();
  try {
    const st = (await api('GET', '/api/state')).state;
    if (my < WROTE) return;
    applyState(st);
    if (sid === currentSid()) keepPlace(route);
  } catch (e) { await handleError(e); }
}

// 같은 화면을 다시 그릴 때 스크롤·포커스 위치를 되살린다(합의 T7).
// 펼침(<details>) 상태도 되살린다: 확인 필요 화면의 5초 갱신이 본문을 다시 그려 열어 둔 근거가 닫히던 결함.
function detailsState(root) {
  const seen = {};
  return [...root.querySelectorAll('details')].map((d) => {
    const s = d.dataset.key || d.querySelector('summary')?.textContent || '';
    seen[s] = (seen[s] || 0) + 1;
    return [`${s}#${seen[s]}`, d];
  });
}
function keepPlace(render) {
  const view = $('#view');
  const top = view.scrollTop, winTop = window.scrollY;
  const focusId = document.activeElement?.id;
  const before = detailsState(view);
  const opened = new Map(before.map(([k, d]) => [k, d.open]));
  const focusKey = document.activeElement?.tagName === 'SUMMARY' ? before.find(([, d]) => d.contains(document.activeElement))?.[0] : null;
  render(true);
  for (const [k, d] of detailsState(view)) {
    if (opened.has(k)) d.open = opened.get(k);
    if (k === focusKey) d.querySelector('summary').focus({ preventScroll: true });
  }
  view.scrollTop = top;
  window.scrollTo(0, winTop);
  if (focusId) document.getElementById(focusId)?.focus({ preventScroll: true });
}

const loadChanges = () => STATE.changes;
const loadCases = () => STATE.letters;
const loadReqs = () => STATE.requests;
const unitOf = (id) => G.groupOf.get(id)?.group_id || id;
const evidenceLeft = (r) => (r.evidence || []).filter((e) => e.status !== '받음').length;
const reqForRebate = (rid) => STATE.requests.find((r) => r.status !== '취소' && r.rebate_ids.includes(rid));
const ACTION_LABEL = {
  receive_reply: '증빙 확인 완료 → 보류 해제', request_more: '소명 보완 요청', team_approve: '팀 승인(전결)', team_reject: '반려', submit_exec: '임원에게 상신', exec_approve: '임원 승인 회신(모의)', exec_reject: '임원 반려 회신(모의)', handoff: '회계팀에 지급 준비 인계', mock_paid: '지급 처리 결과 기록(모의 회신)', mock_failed: '지급 실패 회신(모의)', acct_reject: '회계 반려(모의)', reprocess: '재처리 후 다시 승인 상태로', withdraw: '요청 취소(새 판정으로 다시 작성)',
};
// 시연 세션은 화면 위 안내 문구 한 번으로 대신하고 버튼마다 '(모의)'를 붙이지 않는다
const actionLabel = (action) => (STATE?.scenario ? ACTION_LABEL[action].replace(/\(모의( 회신)?\)/, '') : ACTION_LABEL[action]);
const DEMO_NOTICE = '원자료와 같은 거래처·금액으로 하는 시연이며 요청·승인·인계·변경 기록은 이 시연 세션에만 남습니다. 승인·회신·지급 처리 기록은 모의입니다. 업무 작업공간과 원자료는 바뀌지 않습니다.';
const STATUS_PILL = { '지급 처리 기록(모의)': 'ok', '지급 실패(모의)': 'bad', '재검토 필요': 'bad', 취소: '', '소명 대기': 'bad', '회신 확인': 'warn', '내부 검토 완료': 'warn', 작성됨: 'warn', '임원 승인 대기': 'warn', 승인: 'ok', 반려: 'bad', '회계 인계': 'ok' };

// ---------- 공통 계산 ----------
function agencyNames(ids) { return ids.map(agn).join(', '); }
// 관련자로 묶인 이유를 쉬운 말로(일치한 항목만 모은다)
function linkReason(u) {
  const g = G.groups.find((x) => x.group_id === u);
  return g ? `${[...new Set(g.links.flatMap((l) => l.matched))].join('·')} 정보가 겹쳐 한 그룹으로 합산합니다.` : '';
}
const groupMembers = (u) => G.groups.find((x) => x.group_id === u)?.members || [u];
function whyText(unit) {
  const g = G.groups.find((x) => x.group_id === unit);
  if (!g) return '';
  return g.links.map((l) => `${l.a}–${l.b}: ${l.matched.join('·')} 일치`).join(' / ');
}
function draftLetter(agencyId) {
  const a = agency(agencyId);
  const u = unitOf(agencyId);
  const g = G.groupOf.get(agencyId);
  const past = CHECKS.filter((c) => c.unit_id === u && c.mismatch);
  const flags = FLAGS.filter((f) => g ? g.members.includes(f.agency_id) : f.agency_id === agencyId);
  const lines = [
    `[소명 요청서 초안] 수신: ${a.agency_name}(${a.agency_id}) 대표 ${a.representative_name}`,
    '',
    '1. 요청 배경',
    g ? `- 등록 정보 비교 결과 ${g.members.join('·')}이(가) 동일 관련자 그룹으로 연결됩니다(${whyText(u)}).` : '- 등록 정보 확인이 필요합니다.',
    ...past.map((c) => `- ${c.period_ym} 그룹 합산 장려금 ${krw(c.total_krw)}: 규정상 ${c.required} 승인 대상이나 승인 기록은 ${c.approvers.join(', ')}입니다.`),
    ...flags.map((f) => `- ${f.deposit_date} 입금(${f.deposit_id}, ${krw(won(f.amount_krw))})이 등록계좌가 아닌 ${f.bank_account_no}(${f.account_owners.join('·') || '미등록'} 등록계좌)에서 확인됩니다.`),
    '',
    '2. 제출 요청 증빙(정황별 필수)',
    ...requiredEvidence({ group_links: g ? g.links : [], deposit_flags: flags, past_mismatch: past.map((c) => c.period_ym) }).map((e) => `- ${e.label}`),
    '- 승인 당시 거래처 정보의 변경 이력(변경일·변경 전후 값)',
    ...(past.length ? ['', '3. 확인 질문(영업지원팀 내부)', '- 당시 관련 거래처의 그룹 합산을 확인했는지, 어떤 자료(거래처별 지급표·마스터 등)로 승인했는지'] : []),
    '',
    '',
    '안내',
    '- 본 요청은 사실 확인 절차이며 부정 여부를 판단한 것이 아닙니다.',
    '- 회신 전까지 해당 그룹의 신규 장려금은 지급 보류(소명 대기) 상태로 둡니다.',
    '- 사유가 확인되어도 관련 거래처 장려금은 합산해 승인권한을 정합니다(회사 규정).',
  ];
  return lines.join('\n');
}

// ---------- 화면 ----------
function progressStats() {
  const reqs = STATE.requests.filter((r) => r.status !== '취소');
  const pendingRows = D.rebates.filter((r) => r.period_ym === THIS_MONTH && r.approval_status === '미지급');
  const notYet = pendingRows.filter((r) => !reqForRebate(r.rebate_id)).length;
  const count = (sts) => reqs.filter((r) => sts.includes(r.status)).length;
  const items = [
    ['요청 전(장려금 건)', `${notYet}건`],
    ['소명 대기·재검토(요청)', `${count(['소명 대기', '재검토 필요'])}개`],
    ['승인 대기(요청)', `${count(['작성됨', '회신 확인', '내부 검토 완료', '임원 승인 대기', '반려'])}개`],
    ['승인·인계 대기(요청)', `${count(['승인'])}개`],
    ['회계 인계 이후(요청·모의)', `${count(['회계 인계', '지급 처리 기록(모의)', '지급 실패(모의)'])}개`],
  ];
  return `<div class="stats">${items.map(([k, v]) => `<div class="stat"><span class="muted">${k}</span><b>${v}</b></div>`).join('')}</div>
    <p class="muted">장려금은 ‘건’, 지급 요청은 ‘개’로 셉니다(관련자 그룹은 여러 건이 요청 1개). 승인·인계는 실제 지급 완료가 아닙니다.</p>`;
}

function home() {
  const now = CHECKS.filter((c) => c.period_ym === THIS_MONTH && c.pending_count);
  const exec = now.filter((c) => c.required === EXEC);
  const team = now.filter((c) => c.required === TEAM);
  const past = CHECKS.filter((c) => c.mismatch);
  const pastUnits = [...new Set(past.map((c) => c.unit_id))];
  const flagAgencies = [...new Set(FLAGS.map((f) => f.agency_id))];
  const cases = loadCases();
  const month = `${Number(THIS_MONTH.slice(5, 7))}월`;
  // 카드 순서: 누구 → 무엇이 문제 → 왜 → 다음 할 일 → (펼치면) 식별 정보
  const card = (kind, title, body, actions, key, detail = '') => `<div class="todo ${kind}"><div class="body"><div class="title">${title}</div>${body}
      ${detail ? `<details data-key="${esc(key)}"><summary>식별 정보</summary><p class="muted">${detail}</p></details>` : ''}</div><div class="actions">${actions}</div></div>`;
  const todos = [
    ...exec.map((c) => {
      const grp = c.members.length > 1, eachUnder = c.rows.every((r) => won(r.rebate_amount_krw) <= LIMIT_KRW);
      const needEvidence = FLAGS.some((f) => c.members.includes(f.agency_id)) || CHECKS.some((x) => x.unit_id === c.unit_id && x.mismatch);
      return card('warn', `${who(c.members)}의 ${month} 장려금은 임원 승인이 필요합니다`,
        `${grp ? `<p class="names">${agencyNames(c.members)}</p>` : ''}
        <p>${grp ? '합산' : '월'} 장려금 <b>${krw(c.total_krw)}</b> · 기준 ${krw(LIMIT_KRW)} 초과 ${tag('derived')}</p>
        ${grp ? `<p class="muted">${linkReason(c.unit_id)}${eachUnder ? ' 한 곳씩 보면 각각 기준 이하입니다.' : ''}</p>` : ''}
        <p class="next">다음 할 일: ${needEvidence ? '소명·증빙을 확인한 뒤 ' : ''}임원에게 ${term('상신')}하세요.</p>`,
        `<a class="btn" href="#/payout/${esc(c.members[0])}">지급 요청에서 처리</a> <a class="btn ghost" href="#/issues">근거 보기</a>`,
        `home-exec-${c.unit_id}`, `${grp ? `그룹 ${esc(c.unit_id)} · ` : ''}거래처 코드 ${c.members.map(esc).join(', ')} · 장려금 ${c.rows.length}건`);
    }),
    ...pastUnits.map((u) => {
      const ms = past.filter((c) => c.unit_id === u), members = groupMembers(u);
      return card('bad', `${who(members)}의 과거 승인 기록이 규정과 다릅니다`,
        `${members.length > 1 ? `<p class="names">${agencyNames(members)}</p>` : ''}
        <p>${ms.length}개월(${ms.map((c) => esc(c.period_ym)).join(', ')}) · 필요한 승인 ${[...new Set(ms.map((c) => c.required))].join(', ')}, 실제 승인 ${[...new Set(ms.flatMap((c) => c.approvers))].join(', ')} ${tag('derived')}</p>
        <p class="muted">부정이 확정된 것은 아닙니다. 승인 당시 사유를 확인해야 합니다.</p>
        <p class="next">다음 할 일: 근거를 확인하고 소명을 요청하세요.</p>`,
        `<a class="btn" href="#/issues">근거 확인</a>`,
        `home-past-${u}`, `${members.length > 1 ? `그룹 ${esc(u)} · ` : ''}거래처 코드 ${members.map(esc).join(', ')} · 해당 월 합계 ${krw(ms.reduce((s, c) => s + c.total_krw, 0))}`);
    }),
    ...flagAgencies.map((id) => {
      const fs = FLAGS.filter((f) => f.agency_id === id);
      return card('warn', `${agn(id)} — 입금 계좌 확인이 필요합니다`,
        `<p>등록된 계좌와 다른 계좌에서 물건값이 입금된 기록이 ${fs.length}건 있습니다. ${tag('src')}</p>
        <p class="muted">장려금을 받은 계좌로 단정하지는 않습니다.</p>
        <p class="next">다음 할 일: 소명을 요청할 때 이 입금 기록을 포함하세요.</p>`,
        `<a class="btn ghost" href="#/agency/${esc(id)}">거래처 확인</a> <a class="btn ghost" href="#/issues">근거 보기</a>`,
        `home-flag-${id}`, `거래처 코드 ${esc(id)} · ${fs.map((f) => `${esc(f.deposit_id)} ${esc(f.deposit_date)} → ${esc(f.bank_account_no)}(${f.account_owners.map(agn).join('·')} 등록계좌)`).join(' / ')}`);
    }),
    card('', `나머지 ${team.reduce((s, c) => s + c.pending_count, 0)}건은 팀에서 승인할 수 있습니다. 아직 승인 전입니다.`,
      `<p class="muted">거래처(관련 거래처는 묶음)별 월 합계가 ${krw(LIMIT_KRW)} 이하입니다. ${tag('derived')}</p>
      <p class="next">다음 할 일: 지급 요청을 만든 뒤 한 건씩 승인하세요.</p>`,
      `<a class="btn ghost" href="#/payout">지급 요청하기</a>`, ''),
  ];
  const pending = D.rebates.filter((r) => r.period_ym === THIS_MONTH && r.approval_status === '미지급');
  return `<h1>이번 달 할 일</h1><p class="lead">2026년 6월분 장려금을 지급하기 전에 확인할 일입니다. 기준일은 ${AS_OF}로 가정합니다 ${tag('assume')}</p>
    <h2>6월 지급 대기</h2>
    <section class="summary" aria-label="6월 지급 대기 요약">
      <div class="summary-total"><span class="muted">지급 대기 장려금</span><b>총 ${pending.length}건</b><span class="muted">${krw(pending.reduce((s, r) => s + won(r.rebate_amount_krw), 0))} ${tag('src')} · 지급 요청으로는 ${now.length}개(관련 거래처는 묶어서 1개)</span></div>
      <div class="summary-split">
        <div><span class="muted">팀 승인 가능</span><b>${team.reduce((s, c) => s + c.pending_count, 0)}건</b><span class="muted">아직 승인 전 ${tag('derived')}</span></div>
        <div class="warn"><span class="muted">임원 승인 필요</span><b>${exec.reduce((s, c) => s + c.pending_count, 0)}건</b><span class="muted">${krw(exec.reduce((s, c) => s + c.total_krw, 0))} ${tag('derived')}${exec.length ? ' · 먼저 처리' : ''}</span></div>
      </div>
    </section>
    <h2>먼저 처리할 일</h2>
    ${todos.join('')}
    <section class="demo-area" aria-label="시연 작업 진행">
    <h2>작업 진행 현황 <span class="tag mock">시연 데이터</span></h2>
    ${progressStats()}
    <div class="stats">
      <div class="stat"><span class="muted">소명 대기(보류 요청)</span><b>${loadReqs().filter((r) => r.status === '소명 대기').length}개</b>저장한 요청서 ${cases.length}건 ${tag('mock')}</div>
    </div></section>`;
}

function agenciesView(q = '') {
  const june = new Map(D.rebates.filter((r) => r.period_ym === THIS_MONTH).map((r) => [r.agency_id, r]));
  const rows = AG.filter((a) => !q || [a.agency_id, a.agency_name, a.representative_name].some((v) => v.includes(q)));
  return `<h1>거래처·지급 관리</h1>${mgmtTabs('agencies')}<p class="muted">대리점 ${AG.length}곳 ${tag('src')} · 관련 거래처 묶음은 규칙으로 계산 ${tag('derived')}</p>
    <div class="filters"><label for="q">거래처 검색</label><input id="q" value="${esc(q)}" placeholder="상호·대표자·코드로 검색"></div>
    <div class="table-scroll" tabindex="0" role="region" aria-label="거래처·장려금 목록, 가로 스크롤"><table><thead><tr><th>거래처</th><th>대표자</th><th>관련 거래처</th><th class="num">6월 장려금</th><th>원본 지급 상태</th><th>지급 요청 ${tag('mock')}</th><th>코드</th></tr></thead><tbody>
    ${rows.map((a) => {
      const r = june.get(a.agency_id);
      const g = G.groupOf.get(a.agency_id);
      return `<tr class="${g ? 'related' : ''}"><td>${agn(a.agency_id)}</td><td>${esc(a.representative_name)}</td>
        <td>${g ? `<span class="pill neutral" title="그룹 ${esc(g.group_id)}">${g.members.length}곳 묶음</span>` : '-'}</td>
        <td class="num">${r ? krw(won(r.rebate_amount_krw)) : '-'}</td>
        <td>${a.rebate_eligible !== 'True' ? '<span class="pill warn">장려금 대상 아님</span>' : r ? esc(r.approval_status) : '-'}</td>
        <td>${(() => { const q = r && reqForRebate(r.rebate_id); return q ? `<a href="#/payout/${esc(a.agency_id)}">${esc(q.status)}</a>` : '-'; })()}</td>
        <td>${codeNote(a.agency_id)}</td></tr>`;
    }).join('') || '<tr><td colspan="7">검색 결과가 없습니다. 상호나 대표자 이름을 다시 확인하세요.</td></tr>'}
    </tbody></table></div>`;
}

function agencyView(id) {
  const a = agency(id);
  if (!a) return `<h1>거래처를 찾을 수 없습니다</h1><p><a href="#/agencies">목록으로</a></p>`;
  const g = G.groupOf.get(id);
  const rebates = D.rebates.filter((r) => r.agency_id === id);
  const deps = D.deposits.filter((d) => d.agency_id === id);
  const flagIds = new Set(FLAGS.map((f) => f.deposit_id));
  const u = unitOf(id);
  const due = CHECKS.find((c) => c.unit_id === u && c.period_ym === THIS_MONTH && c.pending_count);
  const req = loadReqs().find((r) => r.status !== '취소' && r.unit_id === u);
  return `<p><a href="#/agencies">← 거래처·지급 관리</a></p><h1>${esc(a.agency_name)}</h1>
    <div class="note pay-status"><b>6월 지급</b> ${req ? `지급 요청 ${esc(req.status)} · 필요 승인 ${esc(req.required)}` : due ? `아직 지급 요청 전 · ${g ? '묶음 ' : ''}합계 ${krw(due.total_krw)} · 필요 승인 ${esc(due.required)}` : '이번 달 지급 대기 없음'}
      ${req || due ? ` <a class="btn" href="#/payout/${esc(id)}">지급 요청에서 보기</a>` : ''}${g ? `<br><span class="muted">관련 거래처와 함께 처리됩니다.</span>` : ''}</div>
    <dl class="kv"><dt>대표자</dt><dd>${esc(a.representative_name)} ${tag('src')}</dd><dt>주소</dt><dd>${esc(a.address)}</dd>
      <dt>정산계좌</dt><dd>${esc(a.bank_account_no)}</dd><dt>사업자번호</dt><dd>${esc(a.business_reg_no)}</dd><dt>등록일</dt><dd>${esc(a.registered_date)}</dd>
      <dt>관련 거래처</dt><dd>${g ? `${agencyNames(g.members.filter((m) => m !== id))} ${tag('derived')}<br><span class="muted">${esc(linkReason(g.group_id))}</span>` : '없음'}</dd>
      <dt class="ref" data-ref="code">식별 코드</dt><dd>${codeNote(`거래처 ${id}`)}${g ? ` ${codeNote(`그룹 ${g.group_id}`)}` : ''}</dd></dl>
    <p><button id="mk-case" data-id="${esc(id)}">소명 요청 초안 만들기</button> <span class="muted">초안은 규칙 기반 템플릿 ${tag('mock')} · 담당자가 확인 후 저장</span></p>
    ${changesFor(id)}
    <h2>장려금 기록</h2>
    <div class="table-scroll" tabindex="0" role="region" aria-label="거래처 장려금 기록, 가로 스크롤"><table><thead><tr><th>ID</th><th>귀속월</th><th class="num">실적</th><th class="num">장려금</th><th>상태</th><th>승인 기록</th><th>필요 승인 ${tag('derived')}</th></tr></thead><tbody>
    ${rebates.map((r) => {
      const c = CHECKS.find((x) => x.unit_id === unitOf(id) && x.period_ym === r.period_ym);
      const bad = c && r.approval_status === '승인' && r.approver !== c.required;
      return `<tr class="${bad ? 'bad' : ''}"><td>${esc(r.rebate_id)}</td><td>${esc(r.period_ym)}</td><td class="num">${krw(won(r.sales_performance_krw))}</td><td class="num">${krw(won(r.rebate_amount_krw))}</td>
        <td>${esc(r.approval_status)}</td><td>${r.approver === 'NONE' ? '없음' : esc(r.approver)}</td>
        <td>${c ? `${c.required}${g ? ` <span class="muted">(그룹 합계 ${krw(c.total_krw)})</span>` : ''}${bad ? ' <span class="pill bad">불일치 의심</span>' : ''}` : '-'}</td></tr>`;
    }).join('')}</tbody></table></div>
    <h2>대금 입금 기록(회수)</h2>
    ${deps.length ? `<div class="table-scroll" tabindex="0" role="region" aria-label="거래처 대금 입금 기록, 가로 스크롤"><table><thead><tr><th>ID</th><th>입금일</th><th class="num">금액</th><th>입금 계좌</th><th>판단</th></tr></thead><tbody>
      ${deps.map((d) => `<tr class="${flagIds.has(d.deposit_id) ? 'bad' : ''}"><td>${esc(d.deposit_id)}</td><td>${esc(d.deposit_date)}</td><td class="num">${krw(won(d.amount_krw))}</td><td>${esc(d.bank_account_no)}</td>
        <td>${flagIds.has(d.deposit_id) ? `<span class="pill warn">등록계좌와 다름</span> ${FLAGS.find((f) => f.deposit_id === d.deposit_id).account_owners.map(agn).join('·')} 등록계좌` : '등록계좌 일치'}</td></tr>`).join('')}</tbody></table></div>`
      : '<p class="muted">입금 기록이 없습니다.</p>'}`;
}

function changesFor(id) {
  const list = loadChanges().filter((c) => c.agency_id === id);
  return `<h2>정보 변경 이력 ${tag('mock')}</h2>
    ${list.length ? `<div class="table-scroll" tabindex="0" role="region" aria-label="거래처 정보 변경 이력, 가로 스크롤"><table><thead><tr><th>변경</th><th>항목</th><th>변경 전 → 후</th><th>적용일</th><th>기록 시점</th><th>변경자·사유</th></tr></thead><tbody>
      ${list.map((c) => `<tr><td>${esc(c.change_id)}</td><td>${CHANGE_FIELDS[c.field]}</td><td>${esc(c.old_value)} → <b>${esc(c.new_value)}</b></td><td>${esc(c.effective_date)}${c.effective_date > AS_OF ? ' <span class="pill warn">적용 예정</span>' : ''}</td><td>${esc(c.recorded_at.slice(0, 16).replace('T', ' '))}</td><td>${esc(c.changed_by)} · ${esc(c.reason)}</td></tr>`).join('')}</tbody></table></div>`
      : `<p class="muted">변경 기록 없음 · 표시된 정보는 원본과 같습니다.</p>`}
    <p><a class="btn ghost" href="#/changes/${esc(id)}">거래처 정보 변경 기록하기</a></p>`;
}

function changesView(preset = '') {
  const list = loadChanges();
  const a = agency(preset) || AG[0];
  return `<h1>거래처 정보 변경 이력</h1>
    <p class="lead">거래처 정보를 바꾸면 승인 대상과 진행 중인 지급 요청을 다시 확인합니다. ${tag('derived')}</p>
    <details class="policy" data-key="chg-policy"><summary>무엇이 다시 계산되나요?</summary><ul>
      <li>대표자·주소·정산계좌가 바뀌면 관련 거래처 묶음과 필요한 승인자를 다시 계산합니다.</li>
      <li>판정이 달라진 지급 요청은 ‘재검토 필요’로 바뀝니다.</li>
      <li>이미 회계팀에 넘어간 요청은 상태를 그대로 두고 회계팀 확인 대상으로 표시합니다.</li>
      <li>적용일이 기준일(${AS_OF})보다 뒤면 기록만 하고 아직 반영하지 않습니다.</li>
      <li>변경 기록은 시연용 추가 자료이며 원본 자료는 바뀌지 않습니다. ${tag('mock')}</li></ul></details>
    <h2>변경 기록하기</h2>
    <form id="chg-form" class="form-grid" aria-describedby="chg-help">
      <p id="chg-help" class="muted span2">모든 항목을 입력해야 저장됩니다.</p>
      <div class="field"><label for="chg-agency">거래처</label><select id="chg-agency" required>${AG.map((x) => `<option value="${esc(x.agency_id)}" ${x.agency_id === a.agency_id ? 'selected' : ''}>${esc(x.agency_name)}</option>`).join('')}</select></div>
      <div class="field"><label for="chg-field">바꿀 항목</label><select id="chg-field" required>${Object.entries(CHANGE_FIELDS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></div>
      <div class="field"><span class="field-label" id="chg-current-label">현재 값</span><div id="chg-current" class="current-value" role="status" aria-labelledby="chg-current-label"></div></div>
      <div class="field"><label for="chg-new">새 값</label><input id="chg-new" required autocomplete="off"></div>
      <div class="field"><label for="chg-date">적용일</label><input id="chg-date" type="date" value="${AS_OF}" required></div>
      <div class="field"><label for="chg-by">변경자</label><input id="chg-by" value="영업지원팀 담당자" required></div>
      <div class="field span2"><label for="chg-reason">변경 사유·근거</label><textarea id="chg-reason" required rows="3" placeholder="예: 거래처 통보(계좌 변경 신청서 접수)"></textarea></div>
      <div class="form-actions span2"><button type="submit">변경 내용 저장</button><span class="muted">저장하면 승인 대상과 지급 요청을 다시 계산합니다.</span></div>
    </form>
    <h2>변경 내역 (${list.length}건)</h2>
    ${list.length ? list.slice().reverse().map((c) => changeCard(c)).join('') : '<p class="muted">아직 변경 기록이 없습니다.</p>'}
    ${STATE.scenario ? '' : `<p><button class="ghost" data-reset="1">시연 데이터 전체 초기화</button> <span class="muted">변경·지급 요청·소명 요청(모의)을 모두 지웁니다. 원본에는 영향 없음.</span></p>`}`;
}

function changeCard(c) {
  const im = c.impact;
  const lines = im ? [
    `변경 전 판정: ${im.before.map(esc).join(' / ')}`,
    `변경 후 판정: <b>${im.after.map(esc).join(' / ')}</b> ${tag('derived')}`,
    im.pending_effective && '<span class="pill warn">적용 예정</span> 적용일 이후 반영됩니다.',
    im.rechecked.length && `<span class="pill bad">재검토로 전환</span> ${im.rechecked.map(esc).join(', ')} → <a href="#/payout">지급 요청에서 확인</a>`,
    im.notify_accounting.length && `<span class="pill warn">회계팀 확인 필요</span> 이미 인계된 요청: ${im.notify_accounting.map(esc).join(', ')}`,
    im.post_review?.length && `<span class="pill warn">사후 검토</span> 적용일 이후 지급일이 기록된 건 ${im.post_review.length}건 판정 변경 → <a href="#/issues">확인 필요 화면</a>`,
    !im.rechecked.length && !im.notify_accounting.length && !im.post_review?.length && !im.pending_effective && '진행 중인 지급 요청·지급일 기록 건 중 판정이 바뀐 건은 없습니다.',
  ].filter(Boolean) : [];
  return `<div class="todo ${im && (im.rechecked.length || im.notify_accounting.length) ? 'warn' : 'ok'}"><div class="body">
    <div class="title">${agn(c.agency_id)} ${CHANGE_FIELDS[c.field]} 변경: ${esc(c.old_value)} → ${esc(c.new_value)} ${codeNote(c.change_id)}</div>
    <span class="muted">적용일 ${esc(c.effective_date)} · 기록 ${esc(c.recorded_at.slice(0, 16).replace('T', ' '))} · ${esc(c.changed_by)} · 사유: ${esc(c.reason)}</span><br>${lines.join('<br>')}</div></div>`;
}

function causeBlock() {
  const confirmed = loadReqs().filter((r) => r.cause).map((r) => `${esc(r.request_id)}: <b>${esc(r.cause.value)}</b> – ${esc(r.cause.note)}`);
  return `<h2>합산을 놓친 원인 ${confirmed.length ? '' : '<span class="pill warn">미확인</span>'}</h2>
    <p class="muted">원본 구조에서 확인되는 후보입니다. 소명 회신과 영업지원팀 내부 검토로 담당자가 확정합니다 ${tag('assume')}.</p>
    <ul>${causeHints(D.agencies, D.rebates).map((h) => `<li><b>${esc(h.cause)}</b>: ${esc(h.evidence)} ${tag('src')}</li>`).join('')}</ul>
    ${confirmed.length ? `<p>담당자 확정: ${confirmed.join('<br>')}</p>` : ''}`;
}
function postReviewBlock() {
  const rows = loadChanges().flatMap((c) => (c.impact?.post_review || []).map((x) => ({ ...x, change_id: c.change_id })));
  if (!rows.length) return '';
  return `<h2>사후 검토 목록 (정보 정정 소급분, 정정 당시 계산 기록) ${tag('derived')}</h2>
    <p class="muted">정정 적용일 이후 귀속월에서 원본에 지급일이 기록된 건 중 판정이 달라진 건입니다. 환수 여부는 시스템이 판단하지 않으며 담당자가 소명과 함께 검토합니다.</p>
    <div class="table-scroll" tabindex="0" role="region" aria-label="정보 정정에 따른 사후 검토, 가로 스크롤"><table><thead><tr><th>정정</th><th>장려금</th><th>귀속월</th><th>정정 전 판정</th><th>정정 후 판정</th><th>당시 승인 기록</th><th></th></tr></thead><tbody>
    ${rows.map((x) => `<tr class="${x.mismatch_now ? 'bad' : ''}"><td>${esc(x.change_id)}</td><td>${agn(x.agency_id)} ${codeNote(x.rebate_id)}</td><td>${esc(x.period_ym)}</td><td>${esc(x.before)}</td><td>${esc(x.after)}</td><td>${esc(x.approver)}</td><td>${x.mismatch_now ? '<span class="pill bad">권한 불일치</span>' : '<span class="pill ok">권한 일치</span>'}</td></tr>`).join('')}
    </tbody></table></div>`;
}

// 이상 징후 화면: 서버 계산값(CHECKS·FLAGS·그룹)만으로 그린다. 고정 거래처·그룹 ID 없음.
// ① 서버 규칙으로 확인된 불일치 ② 추가 확인이 필요한 의심 징후 ③ 원인·경위에 대한 미확인 가설 을 나눠 보여 준다.
const ymKo = (ym) => `${ym.slice(0, 4)}년 ${Number(ym.slice(5, 7))}월`;
const REBATE_FILE = '01_corevia/sales/sales_rebate_payment_cv.csv';
const AGENCY_FILE = '01_corevia/master/m_agency_cv.csv';
const DEPOSIT_FILE = '01_corevia/financials/fin_collection_history_cv.csv';
const POLICY_FILE = '00_common/approval_authority_policy.md';
function unitTable(u) {
  const g = G.groups.find((x) => x.group_id === u);
  const members = g ? g.members : [u];
  const cs = CHECKS.filter((c) => c.unit_id === u).sort((a, b) => a.period_ym.localeCompare(b.period_ym));
  return `<div class="table-scroll" tabindex="0" role="region" aria-label="월별 합산·승인 근거, 가로 스크롤"><table><thead><tr><th>귀속월</th>${members.map((m) => `<th class="num">${esc(nameOf(m))}</th>`).join('')}<th class="num">${g ? '그룹' : '월'} 합계(반려 제외) ${tag('derived')}</th><th class="num">기준 대비</th><th>필요 승인</th><th>승인 기록 ${tag('src')}</th><th>판단</th></tr></thead><tbody>
    ${cs.map((c) => `<tr class="${c.mismatch ? 'bad' : ''}"><td>${c.period_ym}</td>
      ${members.map((m) => { const r = c.rows.filter((x) => x.agency_id === m); return `<td class="num">${r.length ? krw(r.reduce((s, x) => s + won(x.rebate_amount_krw), 0)) : '-'}</td>`; }).join('')}
      <td class="num"><b>${krw(c.total_krw)}</b></td><td class="num">${c.total_krw > LIMIT_KRW ? `${krw(c.total_krw - LIMIT_KRW)} 초과` : `${krw(LIMIT_KRW - c.total_krw)} 남음`}</td>
      <td>${c.required}</td><td>${c.approvers.join(', ') || (c.pending_count ? '미지급(승인 전)' : '-')}</td>
      <td>${c.mismatch ? '<span class="pill bad">권한 불일치</span>' : c.pending_count && c.required === EXEC ? '<span class="pill warn">임원 승인 필요</span>' : '-'}</td></tr>`).join('')}
    </tbody></table></div>`;
}
// ---- 시연용 제어(비콘): 이 세션의 시연 표(demo_schedules·dept_requests)만 바꾼다. 원자료·실제 업무 데이터 아님 ----
const DEMO_STEPS = { // 상태별로 사람이 누를 수 있는 처리(서버가 다시 검사)
  '확인 대기': [['reply_dup', '회계팀: 중복 맞음 회신'], ['reply_split', '회계팀: 정상 분할 회신'], ['reply_lack', '회계팀: 증빙 부족 회신']],
  '증빙 부족': [['hold', '영업지원팀: 확인 보류'], ['request_more', '영업지원팀: 증빙 재요청']],
  '보류': [['request_more', '영업지원팀: 증빙 재요청']],
  '회신됨': [['correct', '영업지원팀: 중복분 정정(삭제)', '중복 맞음'], ['reject', '영업지원팀: 중복분 반려', '중복 맞음'], ['confirm_ok', '영업지원팀: 정상 확인 종결', '정상 분할 입금']],
};
const DEMO_DONE = ['정정 완료', '반려', '종결(정상 확인)', '취소(근거 해소)'];
// 회신 결과에 맞는 처리만, 근거 중복이 사라진 열린 요청은 취소만 보여 준다(서버도 같은 검사)
const demoSteps = (r) => (DEMO_DONE.includes(r.status) ? [] : !r.dup_open ? [['cancel', '영업지원팀: 요청 취소(근거 해소)']] : (DEMO_STEPS[r.status] || []).filter(([, , need]) => !need || need === r.result));
const STEP_NOTE = { cancel: '중복 근거 해소로 요청 취소', reply_dup: '동일 거래 식별자 이중 등록 확인(시연 입력)', reply_split: '별도 거래로 확인(시연 입력)', reply_lack: '송장·정산서 사본이 없어 판단 불가(시연 입력)', hold: '증빙 도착 전까지 보류', request_more: '송장·정산서 사본 재요청', correct: '이중 등록분 삭제', reject: '이중 등록분 반려', confirm_ok: '정상 분할 입금으로 종결' };
function demoCards() {
  if (STATE.scenario) return '';
  const dm = STATE.demo || { duplicates: [], requests: [] };
  return dm.duplicates.map((d) => {
    const open = dm.requests.find((r) => r.dup_key === d.key && !DEMO_DONE.includes(r.status));
    return `<div class="card demo-area"><h3>${esc(d.agency_id)} ${esc(d.agency_name)} 입금 예정 중복 의심 <span class="pill warn">추가 확인 필요</span></h3>
      <p><b>발견 기간</b> ${esc(d.period_ym)} 귀속, 예정일 ${d.due_dates.map(esc).join(', ')}<br>
      <b>실제 기록과 기준의 차이</b> ${esc(d.reason)} · 기록 ${d.schedule_ids.map(esc).join(', ')} · 금액 ${d.amounts.map(krw).join(', ')}<br>
      <b>탐지 근거</b> 같은 거래 식별자(또는 식별자 없이 거래처·귀속월·금액·예정일 동일)의 입금 예정이 여러 건. 식별자가 다르면 정상 분할로 보고 제외합니다. 중복 확정이 아닙니다.<br>
      <b>원자료 출처</b> 시연 전용 입금 예정 기록(demo_schedules, 원자료 회수 입금과 별개)</p>
      <p><b>담당자 확인 항목</b> 송장·정산서 사본, 이중 등록 여부(${esc(STATE.demo.dept)} 확인)</p>
      ${open ? `<p class="muted">확인 요청 ${esc(open.dept_request_id)} 진행 중(${esc(open.status)})</p>` : `<button data-demo-req="${esc(d.key)}">${esc(STATE.demo.dept)}에 확인 요청</button>`}</div>`;
  }).join('');
}
function demoPanel() {
  if (STATE.scenario) return '';
  const dm = STATE.demo || { schedules: [], duplicates: [], requests: [] };
  return `<section class="demo-area" aria-label="시연 제어와 타 부서 확인 요청"><h2>시연용 제어</h2>
    <div class="card"><p>이 영역은 가상 데이터로 시연을 시뮬레이션하는 공간입니다. 버튼은 이 작업공간의 시연 전용 기록만 만들거나 지우며, 원자료와 탐지 결과는 바뀌지 않습니다. 부서 회신도 시연 입력입니다.</p>
    <div class="demo-actions"><button data-demo="create" title="입금 예정 중복 등록(고의 오류) 데이터 생성">중복 등록 만들기</button><button class="ghost" data-demo="delete_dup">중복 기록 정정</button><button class="ghost" data-demo="reset">시연 초기화</button></div>
    <p><b>현재 시연 데이터</b> 입금 예정 ${dm.schedules.length}건 · 중복 의심 ${dm.duplicates.length}건 · 확인 요청 ${dm.requests.length}건${dm.schedules.length + dm.requests.length ? '' : ' (초기 상태)'}</p>
    ${dm.schedules.length ? `<div class="table-scroll" tabindex="0" role="region" aria-label="시연 입금 예정 기록, 가로 스크롤"><table><thead><tr><th>기록</th><th>거래처</th><th>귀속월</th><th>거래 식별자</th><th class="num">금액</th><th>입금 예정일</th><th>업무 근거</th><th>상태</th></tr></thead><tbody>
    ${dm.schedules.map((s) => `<tr><td>${esc(s.schedule_id)}</td><td>${esc(s.agency_id)}</td><td>${esc(s.period_ym)}</td><td>${esc(s.ref_no || '-')}</td><td class="num">${krw(s.amount_krw)}</td><td>${esc(s.due_date)}</td><td>${esc(s.basis)}</td><td>${s.status === '반려' ? '반려' : s.verified ? '정상 확인' : '-'}</td></tr>`).join('')}</tbody></table></div>` : ''}
    ${dm.requests.length ? `<h3>타 부서 확인 요청 (${esc(dm.dept)} 확인 대기 목록)</h3><div class="table-scroll" tabindex="0" role="region" aria-label="시연 타 부서 확인 요청, 가로 스크롤"><table><thead><tr><th>요청</th><th>거래처</th><th>사유</th><th>담당 부서</th><th>생성</th><th>상태</th><th>결과</th><th>처리</th></tr></thead><tbody>
    ${dm.requests.map((r) => `<tr><td>${esc(r.dept_request_id)}</td><td>${esc(r.agency_id)}</td><td>${esc(r.reason)}${r.dup_open ? '' : ' <span class="pill ok">근거 중복 해소됨</span>'}</td><td>${esc(r.dept)}</td><td>${esc(new Date(r.created_at).toLocaleString('ko-KR'))}</td><td>${esc(r.status)}</td><td>${esc(r.result || '-')}</td>
      <td>${demoSteps(r).map(([s, l]) => `<button class="ghost" data-demo-step="${s}" data-id="${esc(r.dept_request_id)}">${esc(l)}</button>`).join(' ') || '-'}</td></tr>`).join('')}</tbody></table></div>
    <p class="muted">이력: ${dm.requests.map((r) => `${esc(r.dept_request_id)} ${r.history.map((h) => `${esc(new Date(h.at).toLocaleTimeString('ko-KR'))} ${esc(h.by)}→${esc(h.to)}`).join(' / ')}`).join('<br>')}</p>` : ''}</div></section>`;
}

function issuesView() {
  const mm = CHECKS.filter((c) => c.mismatch);
  const mmUnits = [...new Set(mm.map((c) => c.unit_id))];
  const flagAgencies = [...new Set(FLAGS.map((f) => f.agency_id))];
  const execNow = [...new Set(CHECKS.filter((c) => c.period_ym === THIS_MONTH && c.pending_count && c.required === EXEC && !mmUnits.includes(c.unit_id)).map((c) => c.unit_id))];
  const Q = dataQuality(AG, D.rebates, D.deposits); // 규칙 밖 자료 품질 점검(판정을 믿기 어려운 입력)
  const none = !mmUnits.length && !flagAgencies.length && !Q.length && !STATE.demo?.duplicates.length;
  const confirmed = mmUnits.map((u) => {
    const g = G.groups.find((x) => x.group_id === u);
    const members = g ? g.members : [u];
    const ms = mm.filter((c) => c.unit_id === u).sort((a, b) => a.period_ym.localeCompare(b.period_ym));
    const ev = requiredEvidence({ group_links: g ? g.links : [], deposit_flags: FLAGS.filter((f) => members.includes(f.agency_id)), past_mismatch: ms.map((c) => c.period_ym) });
    const held = blockingFor(Q, [u]);
    return `<div class="card"><h3>${who(members)}의 과거 승인 기록이 규정과 다릅니다 <span class="pill bad">규칙상 불일치</span>${held.length ? ' <span class="pill warn">판정 보류(자료 품질)</span>' : ''}</h3>
      ${g ? `<p class="names">${agencyNames(members)}</p>` : `<p class="names">${agn(u)}</p>`}
      ${held.length ? `<p class="note">자료 품질 문제로 이 판정은 그대로 믿을 수 없습니다: ${held.map((x) => esc(x.text)).join(' ')}</p>` : ''}
      <p>${ms.length}개월(${ms.map((c) => esc(c.period_ym)).join(', ')}) 동안 ${[...new Set(ms.map((c) => c.required))].join(', ')} 승인이 필요했지만 ${[...new Set(ms.flatMap((c) => c.approvers))].map(esc).join(', ')} 승인으로 기록됐습니다. ${tag('derived')}</p>
      ${g ? `<p class="muted">${esc(linkReason(u))}</p>` : ''}
      <p class="next">다음 할 일: 아래 자료를 소명으로 요청하세요. 부정이 확정된 것은 아닙니다.</p><ul>${ev.map((e) => `<li>${esc(e.label)}</li>`).join('') || '<li>승인 당시 근거와 승인권자 확인</li>'}</ul>
      <details data-key="iss-mm-${esc(u)}"><summary>계산 근거·원자료 보기</summary>
      <p><b>월별 차이</b> ${ms.map((c) => `${esc(c.period_ym)}: 합계 ${krw(c.total_krw)} → 필요 ${esc(c.required)}, 기록 ${esc(c.approvers.join(', '))}`).join(' · ')}<br>
      <b>탐지 근거</b> ${g ? `관련자 묶음(${esc(whyText(u))}) 후 ` : ''}귀속월 합계가 ${krw(LIMIT_KRW)} 초과면 영업임원, 이하면 영업지원팀 승인이어야 하는데 승인 기록이 다릅니다.<br>
      <b>원자료 출처</b> ${REBATE_FILE} (${ms.flatMap((c) => c.rows.map((r) => esc(r.rebate_id))).join(', ')})${g ? `, ${AGENCY_FILE}` : ''}, ${POLICY_FILE}<br>
      <b>식별 코드</b> ${g ? `그룹 ${esc(u)} · ` : ''}거래처 ${members.map(esc).join(', ')}</p>
      ${unitTable(u)}</details></div>`;
  }).join('');
  const suspect = flagAgencies.map((id) => {
    const fs = FLAGS.filter((f) => f.agency_id === id);
    return `<div class="card"><h3>${agn(id)} — 입금 계좌 확인이 필요합니다 <span class="pill warn">추가 확인 필요</span></h3>
      <p>등록된 계좌와 다른 계좌에서 물건값이 입금된 기록이 ${fs.length}건 있습니다(${fs.map((f) => esc(f.deposit_date)).join(', ')}). ${tag('src')}</p>
      <p class="muted">물건값 입금 기록이므로 장려금을 받은 계좌로 단정하지는 않습니다.</p>
      <p class="next">다음 할 일: 아래 자료를 소명으로 요청하세요.</p><ul><li>입금 주체 확인 자료(누가 왜 다른 거래처 계좌로 보냈는지)</li><li>계좌 공유 사유 증빙</li></ul>
      <details data-key="iss-flag-${esc(id)}"><summary>계산 근거·원자료 보기</summary><p><b>탐지 근거</b> 물건값 회수 입금 계좌를 거래처의 등록 정산계좌(${esc(fs[0].registered_account || '미등록')})와 대조했습니다.<br>
      <b>원자료 출처</b> ${DEPOSIT_FILE} (${fs.map((f) => esc(f.deposit_id)).join(', ')}), ${AGENCY_FILE}<br>
      <b>식별 코드</b> 거래처 ${esc(id)}</p>
      <div class="table-scroll" tabindex="0" role="region" aria-label="입금 계좌 확인 근거, 가로 스크롤"><table><thead><tr><th>입금</th><th>입금일</th><th class="num">회수 금액</th><th>입금 계좌</th><th>그 계좌가 등록된 거래처</th></tr></thead><tbody>
      ${fs.map((f) => `<tr><td>${esc(f.deposit_id)}</td><td>${esc(f.deposit_date)}</td><td class="num">${krw(won(f.amount_krw))}</td><td>${esc(f.bank_account_no)}</td><td>${f.account_owners.map(agn).join('·') || '미등록 계좌'}</td></tr>`).join('')}
      </tbody></table></div></details></div>`;
  }).join('');
  return `<h1>확인 필요(이상 징후)</h1>
    <p class="lead">확인이 필요한 정황이며, 부정이나 고의를 판단한 것이 아닙니다. 거래처별 월 장려금이 ${krw(LIMIT_KRW)} 이하이면 영업지원팀이, 넘으면 영업임원이 승인하며 관련 거래처는 합산합니다. ${tag('src')}</p>
    ${STATE.scenario ? reviewSummary() : ''}
    ${none ? '<p class="note ok"><b>현재 탐지된 이상 징후가 없습니다.</b></p>' : ''}
    <h2>① 서버 규칙으로 확인된 불일치</h2>
    ${confirmed || '<p class="muted">없음</p>'}
    ${postReviewBlock()}
    <h2>② 추가 확인이 필요한 의심 징후</h2>
    ${suspect + demoCards() || '<p class="muted">없음</p>'}
    ${Q.length ? `<h3>자료 품질 확인 (규칙 밖 점검)</h3><ul>${Q.sort((a, b) => (a.level === b.level ? 0 : a.level === 'block' ? -1 : 1)).map((x) => `<li><span class="pill ${x.level === 'block' ? 'bad' : 'warn'}">${x.level === 'block' ? '판정 보류' : '표기 확인'}</span> <b>${esc(x.kind)}</b>: ${esc(x.text)}</li>`).join('')}</ul>` : ''}
    <h2>③ 원인·경위에 대한 미확인 가설</h2>
    ${mmUnits.length ? causeBlock() : '<p class="muted">규칙상 불일치가 없어 원인 가설이 없습니다.</p>'}
    <p class="muted">원본 자료에 없는 정보 ${tag('src')}: 승인 당시 거래처 정보와 변경 이력, 관련 거래처·계좌 공유 소명 증빙, 관련자 합산액이 반영된 승인 요청 기록, 실제 장려금 수취계좌와 은행 처리 결과</p>
    ${execNow.length ? `<h2>참고: 이번 달 임원 승인이 필요한 지급 대기 (이상 징후 아님)</h2>${execNow.map((u) => `<h3>${who(groupMembers(u))}</h3><p class="names">${agencyNames(groupMembers(u))}</p>${unitTable(u)}`).join('')}` : ''}
    <p><a class="btn" href="#/cases">소명 요청 관리로</a></p>
    ${demoPanel()}`;
}

function casesView() {
  const cases = loadCases();
  return `<h1>소명 요청·검토 내역</h1><p class="muted">시연용 처리 ${tag('mock')} · 이 작업공간(서버)에 저장되며 실제로 발송되지 않습니다.</p>
    <div class="note">회신과 증빙 접수는 <a href="#/payout">지급 요청</a>의 증빙 목록 한 곳에서 관리합니다. 여기에는 저장한 요청서와 연결된 요청의 진행 상황이 보입니다.</div>
    ${cases.length ? cases.map((c) => {
      const linked = loadReqs().filter((r) => r.unit_id === c.unit_id && r.evidence?.length);
      return `<div class="todo warn"><div class="body"><div class="title">${agn(c.agency_id)} 소명 요청 ${codeNote(`${c.case_id} · ${c.unit_id}`)}</div>
        <details><summary>요청서 보기</summary><pre>${esc(c.body)}</pre></details>
        ${linked.map((r) => `연결 요청 ${esc(r.request_id)} · <span class="pill ${STATUS_PILL[r.status]}">${esc(r.status)}</span> · 증빙 ${r.evidence.length - evidenceLeft(r)}/${r.evidence.length} 받음`).join('<br>') || '<span class="muted">연결된 지급 요청 없음</span>'}
        <br><span class="muted">${c.history.map((h) => `${esc(h.at.slice(0, 16).replace('T', ' '))} ${esc(h.note)}`).join('<br>')}</span></div></div>`;
    }).join('') : (() => { const id = FLAGS[0]?.agency_id || CHECKS.find((c) => c.mismatch)?.members[0]; return `<div class="note">아직 소명 요청이 없습니다. ${id ? `<a href="#/agency/${esc(id)}">${esc(id)} 거래처</a>에서 초안을 만들거나, 코파일럿에 "${esc(id)} 소명 요청서 작성해 줘"라고 입력해 보세요.` : '현재 소명이 필요한 이상 징후가 없습니다.'}</div>`; })()}`;
}

const REVIEW_ITEMS = ['관련자 연결 근거(대표자·주소·계좌) 확인', '회신 증빙이 주소·계좌 공유 사유를 설명함', '과거 불일치 월의 승인 경위 확인', '입금 계좌 정황 확인'];

function evidenceBox(r) {
  const left = evidenceLeft(r);
  const target = r.members.find((m) => r.snapshot.deposit_flags.some((f) => f.agency_id === m)) || r.members[0];
  return `<div class="note evidence-box"><b>소명 대기</b> — 필수 증빙을 모두 받아야 보류가 풀립니다(${r.evidence.length - left}/${r.evidence.length} 받음) ${tag('assume')}
    · <a href="#/draft/${esc(target)}">${esc(target)} 소명 요청서 만들기</a>
    <div class="table-scroll" tabindex="0" role="region" aria-label="소명 필수 증빙 접수 상태, 가로 스크롤"><table><thead><tr><th>정황</th><th>필수 증빙</th><th>상태</th></tr></thead><tbody>
    ${r.evidence.map((e) => `<tr><td>${{ address: '주소 공유', account: '계좌 공유', rep: '대표자 동일', deposit: '회수계좌 정황', past: '과거 승인 불일치' }[e.kind]}</td><td>${esc(e.label)}</td>
      <td><label class="sr" for="ev-${esc(r.request_id)}-${e.id}">상태</label><select id="ev-${esc(r.request_id)}-${e.id}" data-ev="${e.id}" data-ev-req="${esc(r.request_id)}">${EVIDENCE_STATUS.map((st) => `<option ${st === e.status ? 'selected' : ''}>${st}</option>`).join('')}</select></td></tr>`).join('')}
    </tbody></table></div>
    <span class="muted">사유가 인정되어도 관련자 합산과 ${esc(r.required)} 승인은 유지됩니다(원본 규정).</span></div>`;
}
function accountingBox(r) {
  const warns = payeeWarnings(r.payees, AG, D.deposits);
  return `<div class="note accounting-box"><b>회계팀 지급 준비</b> ${tag('mock')} — 수취계좌는 <b>요청 당시 등록된 정산계좌</b>로 지정했습니다. 실제 지급계좌·은행 처리 결과를 확인한 것이 아닙니다.
    <div class="table-scroll" tabindex="0" role="region" aria-label="회계팀 지급 준비 내역, 가로 스크롤"><table><thead><tr><th>장려금</th><th>거래처</th><th class="num">금액</th><th>지정 수취계좌</th></tr></thead><tbody>
    ${r.payees.map((p) => `<tr><td>${esc(p.rebate_id)}</td><td>${agn(p.agency_id)}</td><td class="num">${krw(p.amount_krw)}</td><td>${esc(p.account)}</td></tr>`).join('')}</tbody></table></div>
    ${warns.length ? `<p><span class="pill warn">대사 확인 필요</span><br>${warns.map(esc).join('<br>')}<br><span class="muted">회수(대금 입금) 계좌와 같다는 것은 관측 사실일 뿐, 장려금 수취계좌로 단정하지 않습니다.</span></p>` : '<p class="muted">수취계좌 경고 없음.</p>'}</div>`;
}

function payoutView() {
  const reqs = loadReqs();
  const blocked = blockedRebateIds(reqs);
  const units = CHECKS.filter((c) => c.period_ym === THIS_MONTH && c.pending_count);
  const open = units.filter((c) => !c.rows.some((r) => blocked.has(r.rebate_id)));
  const openTeam = open.filter((c) => c.required === TEAM);
  const waitTeam = reqs.filter((r) => r.required === TEAM && r.status === '작성됨');
  const approved = reqs.filter((r) => r.status === '승인');
  const handed = reqs.filter((r) => r.status === '회계 인계');
  const btns = (r) => r.allowed_actions.filter((a) => !a.form && ACTION_LABEL[a.action])
    .map((a) => `<button class="${/reject|withdraw/.test(a.action) ? 'ghost' : ''}" data-act="${a.action}" data-req="${esc(r.request_id)}" data-ver="${r.version}" data-need="${esc(a.note_required || '')}">${esc(actionLabel(a.action))}</button>`).join(' ')
    + (r.blocked_reasons.length ? `<p class="muted">${r.blocked_reasons.map(esc).join('<br>')}</p>` : '');
  return `<h1>거래처·지급 관리</h1>${mgmtTabs('payout')}
    <p class="lead">요청을 만들면 관련 거래처를 묶어 합산하고 필요한 승인자를 정합니다. 합계가 ${krw(LIMIT_KRW)}를 넘으면 임원에게 ${term('상신')}해야 합니다. ${tag('derived')}</p>
    <details class="policy" data-key="pay-policy"><summary>보류·승인 규칙 자세히</summary><ul><li>${krw(LIMIT_KRW)}를 넘는 묶음은 팀 승인 버튼 없이 임원 상신만 할 수 있습니다.</li><li>승인된 요청만 회계팀으로 넘어갑니다.</li><li>과거 승인 불일치나 입금 계좌 정황이 있으면 소명 회신 전까지 보류되고, 회신 후 영업지원팀 내부 검토를 권합니다. ${tag('assume')}</li><li>승인·회신은 시연용입니다. ${tag('mock')}</li></ul></details>
    <h2>요청할 수 있는 6월 지급 대기 (${open.length}개)</h2>
    ${open.length ? `<p>${openTeam.length ? `<button data-bulk="team">팀 자체 승인 대상 ${openTeam.length}개 단위 한 번에 요청 만들기</button>` : ''}</p>
    <div class="table-scroll" tabindex="0" role="region" aria-label="지급 요청 가능 목록, 가로 스크롤"><table><thead><tr><th>거래처</th><th class="num">합계 ${tag('derived')}</th><th>필요 승인</th><th>확인할 정황</th><th></th></tr></thead><tbody>
    ${open.map((c) => {
      const flags = FLAGS.filter((f) => c.members.includes(f.agency_id)).length;
      const past = CHECKS.filter((x) => x.unit_id === c.unit_id && x.mismatch).length;
      return `<tr class="${c.required === EXEC ? 'warn' : ''}" data-unit="${esc(c.unit_id)}"><td>${agencyNames(c.members)}${c.members.length > 1 ? ` <span class="muted">(${c.members.length}곳 묶음)</span>` : ''} ${codeNote(c.unit_id)}</td><td class="num">${krw(c.total_krw)}</td>
        <td>${c.required === EXEC ? '<span class="pill warn">영업임원</span>' : '영업지원팀'}</td>
        <td>${[past && `과거 불일치 ${past}개월`, flags && `입금 계좌 정황 ${flags}건`].filter(Boolean).join(', ') || '-'}</td>
        <td><button class="ghost" data-create="${esc(c.unit_id)}">요청 만들기</button></td></tr>`;
    }).join('')}</tbody></table></div>` : '<p class="muted">6월 지급 대기 건이 모두 요청에 담겼습니다.</p>'}
    <h2>요청 내역 (${reqs.length}개) ${tag('mock')}</h2>
    ${waitTeam.length > 1 ? `<p><button data-bulk-approve="1">팀 승인 대기 요청 ${waitTeam.length}개 한 번에 승인</button></p>` : ''}
    ${approved.length > 1 ? `<p><button data-bulk-handoff="1">승인된 요청 ${approved.length}개 회계팀에 인계</button></p>` : ''}
    ${handed.length > 1 ? `<p><button data-bulk-paid="1">회계 인계 요청 ${handed.length}개 처리 결과 일괄 기록(모의 회신)</button> <span class="muted">실제 은행 송금 확인이 아닙니다.</span></p>` : ''}
    ${reqs.length ? reqs.slice().reverse().map((r) => `<div class="todo request-card ${STATUS_PILL[r.status]}" data-unit="${esc(r.unit_id)}"><div class="body">
      <div class="request-state"><span class="pill ${STATUS_PILL[r.status]}">${esc(r.status)}</span><b>필요 승인 ${esc(r.required)}</b></div>
      <div class="title">${agencyNames(r.members)} · ${krw(r.total_krw)}</div>
      <span class="muted">장려금 ${r.rebate_ids.length}건</span> ${codeNote(`요청 ${r.request_id} · ${r.unit_id} · ${r.rebate_ids.join(', ')}`)}
      ${r.snapshot.deposit_flags.length || r.snapshot.past_mismatch.length ? `<br><span class="pill warn">참고</span> <span class="muted">${[r.snapshot.past_mismatch.length && `과거 승인 불일치 ${r.snapshot.past_mismatch.join(', ')}`, r.snapshot.deposit_flags.length && `입금 계좌 정황 ${r.snapshot.deposit_flags.map((f) => f.deposit_id).join(', ')}`].filter(Boolean).join(' / ')} → <a href="#/cases">소명 요청</a> 검토</span>` : ''}
      <details data-key="req-snap-${esc(r.request_id)}"><summary>요청 당시 판단 근거 · ${esc(r.snapshot.taken_at.slice(0, 16).replace('T', ' '))}</summary>
        <dl class="kv"><dt>적용 규칙</dt><dd>${esc(r.snapshot.rule)} ${tag('src')}</dd><dt>가정</dt><dd>${esc(r.snapshot.assumption)} ${tag('assume')}</dd>
        <dt>거래처 정보</dt><dd>${r.snapshot.agencies.map((a) => `${esc(a.agency_id)} ${esc(a.representative_name)} · ${esc(a.address)} · ${esc(a.bank_account_no)}`).join('<br>')}</dd>
        <dt>관련자 연결</dt><dd>${r.snapshot.group_links.map((l) => `${esc(l.a)}–${esc(l.b)}: ${esc(l.matched.join('·'))}`).join('<br>') || '없음(단독)'}</dd>
        <dt>금액</dt><dd>${r.snapshot.rows.map((x) => `${esc(x.rebate_id)} ${esc(x.agency_id)} ${krw(x.rebate_amount_krw)}`).join('<br>')}<br><b>합계 ${krw(r.snapshot.total_krw)} → ${esc(r.snapshot.required)}</b> ${tag('derived')}</dd>
        <dt>자료 출처</dt><dd>${esc(r.snapshot.data_source)}</dd></dl></details>
      ${r.status === '소명 대기' ? evidenceBox(r) : ''}
      ${r.status === '회신 확인' ? `<details open class="note" data-key="req-review-${esc(r.request_id)}"><summary><b>영업지원팀 내부 검토(권장)</b> — 상신 전에 확인하면 임원 판단이 빨라집니다</summary>
        ${REVIEW_ITEMS.map((x, i) => `<label style="display:block"><input type="checkbox" data-review-item="${esc(r.request_id)}" value="${i}"> ${esc(x)}</label>`).join('')}
        ${r.snapshot.past_mismatch.length ? `<p><label for="cause-${esc(r.request_id)}"><b>합산을 놓친 원인 판단</b></label> <select id="cause-${esc(r.request_id)}"><option value="">선택 안 함(미확인 유지)</option>${CAUSES.map((c) => `<option>${c}</option>`).join('')}</select>
          <span class="muted">후보 근거: ${causeHints(D.agencies, D.rebates).map((h) => esc(h.cause)).join(', ')} → <a href="#/issues">확인 필요 화면</a></span></p>` : ''}
        <label class="sr" for="rv-${esc(r.request_id)}">검토 의견</label><textarea id="rv-${esc(r.request_id)}" style="min-height:60px" placeholder="검토 의견 (예: 주소 공유는 임대차계약서로 확인, 계좌 공유 사유는 추가 확인 필요)"></textarea>
        <button data-review="${esc(r.request_id)}">내부 검토 완료 기록</button> <span class="muted">건너뛰고 상신하면 '내부 검토 생략'이 이력에 남습니다.</span></details>` : ''}
      ${r.payees ? accountingBox(r) : ''}
      <details data-key="req-hist-${esc(r.request_id)}"><summary>처리 이력 (${r.history.length})</summary><span class="muted">${r.history.map((h) => `${esc(h.at.slice(0, 16).replace('T', ' '))} ${esc(h.to)}${h.note ? ` – ${esc(h.note)}` : ''}`).join('<br>')}</span></details></div>
      <div class="request-actions"><b>요청 처리</b>${btns(r)}</div></div>`).join('') : '<p class="muted">아직 지급 요청이 없습니다. 위 목록에서 요청을 만드세요.</p>'}`;
}

function draftView(id) {
  return `<p><a href="#/agency/${esc(id)}">← ${esc(id)}</a></p><h1>소명 요청 초안 · ${esc(id)}</h1>
    <p class="muted">규칙 기반 자동 초안 ${tag('mock')} — 내용을 확인·수정한 뒤 저장하세요. 이 작업공간(서버)에 저장되며 실제로 발송되지 않습니다.</p>
    <label class="sr" for="draft">초안</label><textarea id="draft">${esc(draftLetter(id))}</textarea>
    <p><button id="save-case" data-id="${esc(id)}">소명 요청으로 저장</button> <a class="btn ghost" href="#/agency/${esc(id)}">취소</a></p>`;
}

// ---------- 라우터 ----------
const unitNames = (u) => (STATE.groups.find((g) => g.group_id === u)?.members || [u]).map(nameOf).join('·');
function reviewSummary() {
  const items = STATE.review_items || [];
  const section = (done) => items.filter((x) => x.done === done).map((x, i) => {
    const req = loadReqs().find((r) => r.request_id === x.request_id);
    return `<div class="card"><b>${esc(unitNames(x.unit_id))} ${codeNote(`(${x.unit_id})`)} · ${esc(x.label)}</b><p><span class="pill ${done ? 'ok' : 'warn'}">${esc(x.state)}</span></p>
      ${!done && x.kind === 'past' && req ? `<label for="past-${i}">사후 검토 근거</label><textarea id="past-${i}" class="short-note" required></textarea><button data-post-review="${esc(req.request_id)}" data-ver="${req.version}" data-note="past-${i}">사후 검토 기록</button>` : ''}
      <a href="#/payout">지급 요청에서 확인</a></div>`;
  }).join('');
  return `<h2>확인 필요 항목 · 미해결</h2>${section(false) || '<p class="note ok"><b>미해결 확인 항목 0건</b></p>'}<h2>처리 이력(검토 완료)</h2>${section(true) || '<p class="muted">아직 검토 완료 항목이 없습니다.</p>'}`;
}
// 코드는 기본 숨김이라 문장이 코드 없이도 읽히게 쓴다(코드는 괄호 보조)
const DISCLAIMER = {
  A: `정상 흐름을 보기 위해 박상현 대표의 관련 거래처 3곳${codeNote('(G-011)')}만 시연 계산에서 제외한 가정입니다. 원자료와 업무 작업공간에는 남아 있습니다.`,
  B: `금강상사41의 주소 변경과 적용일 2026-01-01은 시연용 가정입니다. 과거 승인권한 불일치는 이 가정에 따른 재판정이며 실제 위반 확정이 아닙니다.`,
  C: `B의 주소 변경 가정과 요청 이력을 같은 시연 세션에서 이어받습니다. 증빙 부족과 임원 반려는 서로 다른 처리입니다.`,
};
function demoHub() {
  const reqs = loadReqs(), history = reqs.flatMap((r) => r.history);
  const acted = (action) => history.some((h) => h.action === action);
  const reached = (status) => reqs.some((r) => r.status === status) || history.some((h) => h.to === status);
  const group = reqs.filter((r) => r.unit_id === 'G-034');
  const groupActed = (action) => group.some((r) => r.history.some((h) => h.action === action));
  const id = STATE.scenario.id;
  const steps = id === 'A' ? [
    ['요청 작성', reqs.length > 0, 'payout'], ['팀 승인', acted('team_approve'), 'payout'],
    ['회계팀 자동 인계', acted('handoff'), 'payout'], ['지급 처리 기록(모의)', acted('mock_paid'), 'payout'],
  ] : id === 'B' ? [
    ['두 거래처의 팀 전결 요청 작성', reqs.filter((r) => ['D-034', 'D-041'].includes(r.unit_id)).length === 2, 'payout'],
    ['주소 변경 기록(모의)', STATE.changes.length > 0, 'changes'],
    ['기존 요청 재검토·취소', reached('재검토 필요') && reached('취소'), 'payout'],
    ['관련자 그룹 요청 작성', group.some((r) => r.status === '소명 대기'), 'payout'],
  ] : [
    ['증빙 부족으로 회신 차단', group.some((r) => r.status === '소명 대기' && r.evidence?.some((e) => e.status !== '받음')), 'payout'],
    ['증빙 접수·회신 확인', groupActed('receive_reply'), 'payout'],
    ['임원 상신', groupActed('submit_exec'), 'payout'],
    ['임원 반려 사유 기록', groupActed('exec_reject'), 'payout'],
    ['보완 요청·재상신', groupActed('request_more') && group.some((r) => r.history.filter((h) => h.action === 'submit_exec').length > 1), 'payout'],
    ['임원 승인·회계 인계', groupActed('exec_approve') && groupActed('handoff'), 'payout'],
  ];
  const focus = STATE.scenario.focus_ids.map((agencyId) => {
    const r = D.rebates.find((x) => x.agency_id === agencyId && x.period_ym === THIS_MONTH);
    return `<li>${agn(agencyId)} · 6월 ${r ? krw(won(r.rebate_amount_krw)) : '자료 없음'} <a href="#/payout/${esc(agencyId)}">지급 요청에서 보기</a></li>`;
  }).join('');
  const currentGroup = CHECKS.find((x) => x.unit_id === 'G-034' && x.period_ym === THIS_MONTH);
  const acct = STATE.accounting || { blocked: [], ready: [], tasks: [] };
  const table = (title, rows, tasks = false) => `<h3>${title}</h3><div class="table-scroll" tabindex="0" role="region" aria-label="${title}, 가로 스크롤"><table><thead><tr><th>요청 · 단위</th><th>상태·사유</th><th>금액</th>${tasks ? '<th>수취계좌 지정 내역</th>' : ''}</tr></thead><tbody>${rows.map((r) => `<tr><td>${esc(unitNames(r.unit_id))} ${codeNote(`${r.request_id} · ${r.unit_id}`)}</td><td>${esc(r.reason || r.status || '인계 가능')}</td><td>${krw(r.total_krw)}</td>${tasks ? `<td>${r.payees.map((p) => `${esc(nameOf(p.agency_id))} ${codeNote(`${p.agency_id} · ${p.rebate_id}`)} · ${krw(p.amount_krw)} · ${esc(p.account)}`).join('<br>') || '없음'}</td>` : ''}</tr>`).join('') || `<tr><td colspan="${tasks ? 4 : 3}">없음</td></tr>`}</tbody></table></div>`;
  const tail = '회계팀 자동 인계 → 지급 처리 기록(모의)';
  return `<h1>${esc(STATE.scenario.title)}</h1><div class="demo-area"><p>${DEMO_NOTICE} 종료하면 다시 열 수 없습니다.</p><p><b>먼저 볼 거래처</b> <span class="tag src">원본</span></p><ul>${focus}</ul>${currentGroup && id !== 'A' ? `<p>주소 변경 후 관련자 합계 <b>${krw(currentGroup.total_krw)}</b> · 필요 승인 ${esc(currentGroup.required)} <span class="tag derived">도출</span></p>` : ''}<p><b>진행</b> ${{ A: `각 거래처 요청 작성 → 팀 승인 → ${tail}`, B: '각각 요청 작성 → 주소 변경 기록 → 기존 요청 취소 → 그룹 요청 작성 → C 이어가기', C: '증빙 부족 확인 → 증빙 접수 → 임원 상신·반려 → 보완·재상신' }[id]}</p></div>
    <nav class="filters" aria-label="시연 화면">${[['payout','지급 요청'],['issues','확인 필요'],['cases','소명 요청'],['changes','변경 이력'],['agencies','거래처']].map(([p,l]) => `<a class="btn ghost" href="#/${p}">${l}</a>`).join('')}</nav>
    <h2>진행 단계</h2><ol class="demo-steps">${steps.map(([label, done, page]) => `<li><span class="pill ${done ? 'ok' : 'warn'}">${done ? '기록 있음' : '미완료'}</span> <a href="#/${page}">${label}</a></li>`).join('')}</ol>
    ${STATE.scenario.evidence_change && !STATE.changes.length ? '<button data-scenario-change="1">관련자 증빙 접수 기록</button>' : ''}
    ${id === 'B' ? `<p><button type="button" data-start-demo="C" ${group.some((r) => r.status === '소명 대기') ? '' : 'disabled'}>C: 이 요청으로 증빙 부족·반려 시연 이어가기</button></p>` : ''}
    ${reviewSummary()}<h2>회계팀 영향</h2><p class="note">시연에서는 최종 승인(팀 전결 또는 임원 승인)과 같은 처리에서 회계팀 인계가 자동으로 생깁니다. 임원 승인 대기·소명 미비·반려 건은 인계되지 않습니다.</p>
    ${table('인계 차단 사유', acct.blocked)}${table('인계 가능', acct.ready)}${table('생성된 회계 업무', acct.tasks, true)}<p><button class="ghost" data-end-demo="1">시연 종료</button></p>`;
}
function rewriteLinks(root) {
  if (isDemo()) root.querySelectorAll('a[href^="#/"]').forEach((a) => a.setAttribute('href', contextLink(a.getAttribute('href'))));
}
const MENU_OF = { payout: 'agencies', agency: 'agencies' }; // 거래처·지급 관리 메뉴에 속한 화면
function route(samePage = false) {
  if (isDemo() && !DEMO) { leaveDemo('진행 중인 시연이 없습니다. 시연 시작 버튼으로 새로 시작하세요.'); return; }
  const demo = isDemo();
  const st = demo ? demoState : workState;
  document.body.classList.toggle('demo-mode', demo);
  $('#demo-banner').hidden = !demo;
  $('#demo-banner-text').textContent = demo ? `시연 ${DEMO.scenario} · 원자료 기준 · 처리 기록은 이 세션에만 저장` : '';
  saveDemo();
  const beacon = $('#demo-issues');
  beacon.hidden = !(demo && st?.scenario);
  if (!beacon.hidden) {
    const count = st.review_items.filter((x) => !x.done).length;
    $('#demo-issues-count').textContent = `${count}건`;
    beacon.setAttribute('aria-label', `현재 시연의 확인 필요 항목 ${count}건 보기`);
  }
  const continueC = document.querySelector('.demo-menu [data-start-demo="C"]');
  continueC.disabled = !(DEMO?.scenario === 'B' && demoState?.requests.some((r) => r.unit_id === 'G-034' && r.status === '소명 대기'));
  continueC.title = continueC.disabled ? 'B에서 주소 변경 후 그룹 요청을 작성하면 이어갈 수 있습니다.' : '';
  if (!st) { setConn('wait'); $('#view').innerHTML = '<p class="muted">자료를 불러오는 중…</p>'; return; }
  selectState(st);
  if (cpContext !== st.session_id || cpMode.textContent !== (demo ? `시연 ${st.scenario.id} · 원자료 기준` : '업무 작업공간')) switchChat(st, demo);
  const [page = '', arg = ''] = pagePath().split('/');
  const view = { '': demo ? demoHub : home, agencies: () => agenciesView(LAST_Q), agency: () => agencyView(arg), issues: issuesView, payout: payoutView, cases: casesView, changes: () => changesView(arg), draft: () => draftView(arg) }[page] || (demo ? demoHub : home);
  hideTip(); // 다시 그리면 아이콘이 바뀌므로 열린 용어 설명을 닫는다
  $('#view').innerHTML = (demo && DISCLAIMER[st.scenario.id] ? `<p class="note demo-disclaimer"><b>${DISCLAIMER[st.scenario.id]}</b></p>` : '') + view();
  rewriteLinks($('#view'));
  showCurrent();
  document.querySelectorAll('.side a').forEach((a) => {
    const active = a.getAttribute('href') === (demo ? '#/demo' : `#/${MENU_OF[page] || page}`);
    a.classList.toggle('on', active);
    if (active) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  if (routeNotice) notify(routeNotice, 'warn');
  else if (samePage !== true) notify('');
  // #/payout/거래처ID: 그 거래처가 속한 요청·대기 행을 표시하고 이동(요청을 만들지는 않는다)
  const target = page === 'payout' && arg && agency(arg) ? $(`#view [data-unit="${CSS.escape(unitOf(arg))}"]`) : null;
  target?.classList.add('is-target');
  if (samePage === true) return;
  $('#view').focus({ preventScroll: true });
  $('#view').scrollTop = 0;
  target?.scrollIntoView({ block: 'start' });
}

async function startDemo(scenario, btn) {
  if (busy || !SID) return;
  busy = true; btn.disabled = true;
  try {
    const out = await api('POST', '/api/demo-session', { scenario }, { sid: SID, demo: false, key: newKey() });
    DEMO = { sid: out.demo_session_id, scenario: out.scenario };
    demoState = null; saveDemo(); applyState(out.state);
    location.hash = '#/demo'; route();
  } catch (e) { if (scenario === 'C' && isDemo()) notify(e.reason || e.message, 'warn'); else await handleError(e); }
  finally { busy = false; btn.disabled = false; }
}
async function endDemo(btn) {
  if (busy || !DEMO) return;
  busy = true; btn.disabled = true;
  try {
    await api('POST', '/api/demo-session/end', {}, { sid: DEMO.sid, demo: true, key: newKey() });
    leaveDemo(); await refresh();
  } catch (e) { await handleError(e); }
  finally { busy = false; if (btn.isConnected) btn.disabled = false; }
}

document.addEventListener('click', (e) => {
  if (e.target.closest('a')) routeNotice = '';
  const t = e.target.closest('button');
  if (!t) return;
  routeNotice = '';
  if (t.dataset.startDemo) { startDemo(t.dataset.startDemo, t); return; }
  if (t.dataset.endDemo) { endDemo(t); return; }
  if (t.dataset.scenarioChange) {
    run(t, () => post('/api/changes', STATE.scenario.evidence_change), (r) => `관련자 증빙 접수를 기록했습니다. 재검토 필요로 바뀐 요청 ${r.impact.rechecked.length}건`); return;
  }
  if (t.dataset.postReview) {
    const input = document.getElementById(t.dataset.note), note = input.value.trim();
    if (!note) { notify('사후 검토 근거를 입력하세요.', 'warn'); input.focus(); return; }
    run(t, () => post(`/api/requests/${t.dataset.postReview}/post-review`, { note, expected_version: Number(t.dataset.ver) }), '사후 검토를 기록했습니다(모의).'); return;
  }
  if (t.dataset.closeNotice) { routeNotice = ''; return notify(''); }
  if (t.id === 'mk-case') location.hash = contextLink(`#/draft/${t.dataset.id}`);
  if (t.id === 'save-case') {
    const sid = currentSid(), destination = contextLink('#/cases');
    run(t, () => post('/api/letters', { agency_id: t.dataset.id, body: $('#draft').value }), (id) => `${id} 소명 요청서를 저장했습니다(서버 저장). 실제 발송은 되지 않습니다.`)
      .then((out) => { if (out && sid === currentSid()) location.hash = destination; });
  }
  if (t.dataset.ask) ask(t.dataset.ask);
  if (t.dataset.retry) startSession();
  if (t.dataset.create) run(t, () => post('/api/requests', { unit_ids: [t.dataset.create] }), (r) => (r.created.length ? `${r.created.join(', ')} 요청을 만들었습니다.` : r.skipped.map((x) => x.reason).join(' ')));
  if (t.dataset.bulk) run(t, () => post('/api/requests', { bulk: 'team' }), (r) => `팀 자체 승인 대상 지급 요청 ${r.created.length}개를 만들었습니다. 승인은 담당자가 직접 합니다.`);
  const batchOf = (action, sts, extra = () => true) => loadReqs().filter((r) => sts.includes(r.status) && extra(r)).map((r) => r.request_id);
  if (t.dataset.bulkApprove) run(t, () => post('/api/requests/batch', { action: 'team_approve', request_ids: batchOf('team_approve', ['작성됨'], (r) => r.required === TEAM), note: '일괄 승인' }), (n) => `요청 ${n}개 팀 승인 기록(모의)`);
  if (t.dataset.bulkHandoff) run(t, () => post('/api/requests/batch', { action: 'handoff', request_ids: batchOf('handoff', ['승인']) }), (n) => `요청 ${n}개 회계팀 인계(모의)`);
  if (t.dataset.bulkPaid) run(t, () => post('/api/requests/batch', { action: 'mock_paid', request_ids: batchOf('mock_paid', ['회계 인계']), note: '회계팀 모의 회신(일괄) · 실제 은행 송금 확인 아님' }), (n) => `요청 ${n}개 처리 결과 기록(모의 회신 · 실제 은행 확인 아님)`);
  if (t.dataset.review) {
    const id = t.dataset.review;
    const checked = [...document.querySelectorAll(`[data-review-item="${id}"]:checked`)].map((x) => REVIEW_ITEMS[x.value]);
    const opinion = document.getElementById(`rv-${id}`).value.trim();
    if (!opinion) { notify('검토 의견을 입력하세요.', 'warn'); document.getElementById(`rv-${id}`).focus(); return; }
    const cause = document.getElementById(`cause-${id}`)?.value || '';
    const r = loadReqs().find((x) => x.request_id === id);
    const note = `확인: ${checked.join(', ') || '없음'} / 미확인: ${REVIEW_ITEMS.filter((x) => !checked.includes(x)).join(', ') || '없음'}${cause ? ` / 원인 판단: ${cause}` : ''} / 의견: ${opinion}`;
    run(t, () => post(`/api/requests/${id}/actions`, { action: 'internal_review', note, expected_version: r.version, ...(cause ? { cause } : {}) }), '내부 검토를 기록했습니다.');
  }
  if (t.dataset.reset && confirm('이 작업공간의 시연 데이터(변경·지급 요청·소명 요청)를 모두 지울까요? 다른 사람의 작업공간과 원본 자료는 그대로입니다.')) {
    run(t, () => post('/api/reset', {}), '이 작업공간을 초기화했습니다.');
  }
  if (t.dataset.demo) run(t, () => post('/api/demo', { action: t.dataset.demo }), { create: '시연 데이터를 만들었습니다(시연 전용 표).', delete_dup: '중복 기록을 삭제했습니다(시연 데이터).', reset: '이 작업공간의 시연 데이터와 확인 요청을 초기화했습니다.' }[t.dataset.demo]);
  if (t.dataset.demoReq) run(t, () => post('/api/demo', { action: 'request', dup_key: t.dataset.demoReq, note: '입금 예정 중복 등록 여부 확인 요청' }), (r) => `${r.dept_request_id} 확인 요청을 ${r.existed ? '이미 만들어 두었습니다' : '만들었습니다'}.`);
  if (t.dataset.demoStep) run(t, () => post('/api/demo', { action: 'step', id: t.dataset.id, step: t.dataset.demoStep, note: STEP_NOTE[t.dataset.demoStep] }), (r) => `${r.dept_request_id} → ${r.status}`);
  if (t.dataset.act) {
    const a = t.dataset.act;
    let note = '';
    if (t.dataset.need) { note = prompt(`${t.dataset.need}을(를) 입력하세요`) || ''; if (!note.trim()) return; }
    run(t, () => post(`/api/requests/${t.dataset.req}/actions`, { action: a, note, expected_version: Number(t.dataset.ver) }), `${t.dataset.req} ${ACTION_LABEL[a]} 처리했습니다.`);
  }
});
document.addEventListener('submit', (e) => {
  if (e.target.id !== 'chg-form') return;
  e.preventDefault();
  const f = { agency_id: $('#chg-agency').value, field: $('#chg-field').value, new_value: $('#chg-new').value.trim(), effective_date: $('#chg-date').value, changed_by: $('#chg-by').value.trim(), reason: $('#chg-reason').value.trim() };
  if (!f.new_value || !f.reason || !f.changed_by || !f.effective_date) { notify('바꿀 값·적용일·변경자·사유를 모두 입력하세요.', 'warn'); return; }
  run(e.submitter || e.target.querySelector('button'), () => post('/api/changes', f), (c) => `${c.change_id} 변경을 기록하고 판정을 다시 계산했습니다(서버 확정). 변경 후: ${c.impact.after.join(' / ')}${c.impact.rechecked.length ? ` · 재검토로 돌린 요청: ${c.impact.rechecked.join(', ')}` : ''}`);
});
document.addEventListener('change', (e) => {
  if (['chg-agency', 'chg-field'].includes(e.target.id)) showCurrent();
  if (e.target.dataset.ev) {
    const { ev, evReq } = e.target.dataset;
    const r = loadReqs().find((x) => x.request_id === evReq);
    run(null, () => api('PATCH', `/api/requests/${evReq}/evidence/${ev}`, { status: e.target.value, expected_version: r.version }, { key: newKey() }), '증빙 접수 상태를 기록했습니다(모의).');
  }
});
function showCurrent() { const el = $('#chg-current'); if (el) el.textContent = agency($('#chg-agency').value)[$('#chg-field').value]; }
document.addEventListener('input', (e) => {
  if (e.target.id === 'q') { const v = e.target.value; LAST_Q = v; const disclaimer = $('#view .demo-disclaimer')?.outerHTML || ''; $('#view').innerHTML = disclaimer + agenciesView(v); rewriteLinks($('#view')); const q = $('#q'); q.focus(); q.setSelectionRange(v.length, v.length); }
});

// ---------- 코파일럿: 서버가 확정한 사실 + 설명(LLM 또는 규칙). 판정·처리는 하지 않는다 ----------
function renderAnswer(r, demo = isDemo()) {
  const kindTag = { src: tag('src'), derived: tag('derived'), assume: tag('assume'), mock: tag('mock'), verdict: '<span class="tag neutral">판정·서버 고정</span>' };
  const named = (t) => withNames(String(t), STATE); // 판정 사실·대상도 상호를 앞에(코드는 감싸서 기본 숨김)
  const head = `<section class="ans-head" aria-label="대상·답변 방식"><h3>대상·답변 방식</h3><span class="muted">대상: ${esc(named(r.target))}</span> ${r.source === 'llm' ? '<span class="tag derived">AI가 고른 서버 문장</span>' : '<span class="tag src">규칙 기반 답변</span>'}</section>`;
  const fallback = r.fallback_reason ? `<p class="muted">${esc(r.fallback_reason)}</p>` : '';
  const facts = r.facts.length ? `<div class="table-scroll" tabindex="0" role="region" aria-label="서버 판정 사실 표, 가로 스크롤"><table class="facts"><caption>서버 판정 사실 <span class="tag neutral">서버 확정</span></caption><tbody>${r.facts.map((f) => `<tr class="${f.kind === 'verdict' ? 'fact-verdict' : ''}"><th scope="row">${esc(named(f.label))}</th><td>${esc(named(f.value))} ${kindTag[f.kind] || ''}</td></tr>`).join('')}</tbody></table></div>` : '';
  // 서버 안내 문단과 정확히 같은 텍스트만 강조하고, 나머지는 기존 Markdown 표시를 유지한다.
  const explanation = r.answer.split(/\r?\n\s*\r?\n/).map((p) => Object.values(NOTICES).includes(p) ? `<p class="server-notice">${esc(p)}</p>` : renderMarkdown(p)).join('');
  const body = `<section class="ans-body" aria-label="설명"><h3 class="ans-label">설명 ${r.source === 'llm' ? '<span class="tag derived">AI 선택·서버 문장</span>' : '<span class="tag src">규칙</span>'}</h3>${explanation}</section>`;
  const draft = r.intent === 'draft' && r.links.length ? `<pre>${esc(draftLetter(r.target))}</pre>` : '';
  const warn = r.unknown_numbers?.length ? `<div class="note warn ans-warn"><b>확인 필요</b> 설명에 서버 사실로 확인되지 않는 값이 있습니다. 숫자는 위 판정 사실이 기준입니다.<ul>${r.unknown_numbers.map((w) => `<li>${esc(w.type)}: ${esc(w.text)}</li>`).join('')}</ul></div>` : '';
  const src = r.sources.length ? `<details class="ans-src ref" data-ref="source"><summary>근거·출처 (${r.sources.length})</summary><ul>${r.sources.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></details>` : '';
  const links = r.links.length ? `<div class="ans-links">${r.links.map((l) => `<a class="btn ghost" href="${esc(contextLink(l.href, demo))}">${esc(l.label)}</a>`).join('')}</div>` : '';
  return `${head}${fallback}${body}<section class="ans-facts" aria-label="서버 판정 사실">${facts}${warn}</section><section class="ans-evidence" aria-label="근거·출처·이동"><h3>근거·출처·이동</h3>${draft}${src}${links}</section>`;
}

// 업무 작업공간과 시연은 대화를 따로 둔다(UX High): 화면 세션이 바뀌면 지금 대화를 세션별로 보관하고, 바뀐 세션의 대화를 꺼낸다.
const GREETING = '안녕하세요. 정산 자료를 대신 비교해 드립니다. 금액 합산·승인권한은 서버 규칙으로 계산하고, 저는 근거 설명과 소명 초안을 돕습니다. 승인·지급은 담당자가 직접 결정합니다.';
const cpLogs = new Map();
const cpMode = Object.assign(document.createElement('span'), { id: 'cp-mode', className: 'tag neutral' });
$('#copilot .cp-head strong')?.after(cpMode);
function switchChat(st, demo) {
  const log = $('#cp-log');
  if (cpContext) cpLogs.set(cpContext, [...log.childNodes]);
  cpContext = st.session_id;
  const mode = demo ? `시연 ${st.scenario.id} · 원자료 기준` : '업무 작업공간';
  cpMode.textContent = mode;
  log.setAttribute('aria-label', `${mode} 대화`);
  if (cpLogs.has(cpContext)) log.replaceChildren(...cpLogs.get(cpContext));
  else { log.replaceChildren(); say('ai', esc(`${demo ? `시연 ${st.scenario.id}의 원자료와 이 세션 기록으로 답합니다. 업무 작업공간 대화와 섞이지 않습니다.` : '업무 작업공간 대화입니다.'} ${GREETING}`)); }
  document.dispatchEvent(new CustomEvent('w07:session', { detail: { sid: cpContext, demo, scenario: demo ? st.scenario.id : null } }));
}
// 가상 ERP 패널(public/erp.js)과의 연결 고리(계약 §2). 내부 변수는 이것으로만 내보낸다.
window.W07 = { sid: () => currentSid() || null, demo: () => (isDemo() && DEMO ? { sid: DEMO.sid, scenario: DEMO.scenario } : null) };
function say(who, html) {
  const div = document.createElement('div');
  div.className = `msg ${who}`;
  div.innerHTML = html;
  $('#cp-log').append(div);
  $('#cp-log').scrollTop = $('#cp-log').scrollHeight;
}
async function ask(q) {
  if (!STATE || STATE.session_id !== currentSid()) { notify('자료를 불러온 뒤 질문해 주세요.', 'warn'); return; }
  say('me', esc(q));
  const sid = currentSid(), demo = isDemo();
  const [page, arg] = pagePath().split('/');
  const ctxId = ['agency', 'draft'].includes(page) ? arg : undefined;
  const wait = document.createElement('div');
  wait.className = 'msg ai';
  wait.textContent = '근거 조회 중…';
  $('#cp-log').append(wait);
  const step = setTimeout(() => { wait.textContent = '설명 작성 중…'; }, 1200);
  try {
    // 후속 질문('그 3곳', '걔네')을 위해 직전 답의 대상을 작업공간별로 보낸다(서버가 다시 검증)
    const prevCtx = cpMemory.get(sid), mine = (askSeq.get(sid) || 0) + 1;
    askSeq.set(sid, mine);
    const r = await api('POST', '/api/copilot', { question: q, ...(ctxId ? { agency_id: ctxId } : {}), ...(prevCtx ? { context: prevCtx } : {}) }, { timeout: 30000 });
    // 늦게 온 이전 답이 최신 맥락을 덮지 않게(작업공간별 순서). 서버가 대상을 비우면 기억도 비운다.
    if (mine === askSeq.get(sid) && r.resolved) { if (r.resolved.targets?.length) cpMemory.set(sid, { targets: r.resolved.targets }); else cpMemory.delete(sid); }
    wait.innerHTML = renderAnswer(r, demo); // 질문한 세션의 대화에 붙어 있는 자리라 화면이 바뀌어도 그 대화에만 남는다
  } catch (e) {
    await handleError(e);
    wait.innerHTML = `<p>답변을 불러오지 못했습니다. ${esc(e.reason || e.message)}</p><p class="muted">판정과 업무 처리는 화면에서 그대로 사용할 수 있습니다.</p>`;
  } finally { clearTimeout(step); $('#cp-log').scrollTop = $('#cp-log').scrollHeight; }
}

// 추천 질문: 현재 자료에서 확인이 필요한 거래처를 골라 만든다(고정 ID·이름 없음)
function renderChips() {
  const unit = CHECKS.find((c) => c.period_ym === THIS_MONTH && c.pending_count && c.required === EXEC) || CHECKS.find((c) => c.mismatch);
  const focus = FLAGS[0]?.agency_id || unit?.members.find((m) => m !== unit.members[0]) || unit?.members[0];
  // 패널이 작아 자주 쓰는 3개만(나머지는 입력창 예시·직접 입력으로)
  const name = focus && nameOf(focus).replace(/\s*\(.*\)\s*$/, ''); // 코드 대신 상호로 묻는다(코드는 기본 숨김)
  const chips = ['이번 달 판매장려금 지급 대상 보여줘', name && `${name}는 왜 임원 승인이 필요해?`, '소명이 필요한 부분을 정리해 줘'].filter(Boolean);
  $('#cp-input').placeholder = name ? `예: ${name}는 왜 임원 승인이 필요해?` : '예: 이번 달 지급 대상 보여줘';
  $('#cp-chips').innerHTML = chips.map((c) => `<button type="button" data-ask="${esc(c)}">${esc(c)}</button>`).join('');
}
$('#cp-form').addEventListener('submit', (e) => { e.preventDefault(); const v = $('#cp-input').value.trim(); if (v) ask(v); $('#cp-input').value = ''; });

// ---------- 시작 ----------
async function startSession(forceNew = false) {
  setConn('wait');
  const slow = setTimeout(() => { $('#view').innerHTML = '<h1>첫 연결에 시간이 걸리고 있습니다</h1><p class="muted">작업 자료를 확인하는 중입니다. 잠시만 기다려 주세요.</p>'; }, 4000);
  try {
    const out = await api('POST', '/api/session', forceNew || !SID ? {} : { session_id: SID }, { timeout: 60000, sid: SID, demo: false });
    applyState(out.state);
    if (isDemo() && DEMO) await refresh(); else route();
  } catch (e) {
    setConn('down');
    $('#view').innerHTML = `<h1>작업 자료를 불러오지 못했습니다</h1><p>${esc(e.reason || e.message)}</p><p><button data-retry="1">다시 연결</button></p>`;
  } finally { clearTimeout(slow); }
}
for (const el of [$('#view'), $('#cp-log'), $('#notice')]) { // 계약 §3: 다시 그릴 때마다 새로 들어온 글자의 코드를 감싼다
  wrapRefs(el);
  new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1) wrapRefs(n); else if (n.nodeType === 3 && n.parentElement) wrapRefs(n.parentElement); }).observe(el, { childList: true, subtree: true });
}
// 이상 징후·할 일·지급 요청 화면으로 갈 때는 서버 상태를 다시 받아 그린다(자료가 바뀌었는데 예전 경고가 남지 않게)
setInterval(() => { if (STATE && document.visibilityState === 'visible' && pagePath().split('/')[0] === 'issues' && !busy && !document.querySelector('#view input:focus, #view textarea:focus, #view select:focus')) refresh(); }, 5000);
addEventListener('hashchange', () => { route(); if (workState) refresh(); });
const guide = $('#user-guide');
let guideOpener;
// 용어 설명 말풍선: 문서에 하나만 두고 위치를 계산한다(화면 경계 안, 레이아웃을 밀지 않음).
// PC는 마우스를 올리거나 키보드로 초점을 주면 보이고 벗어나면 닫힌다. 터치는 누르면 보이고 다른 곳을 누르거나 스크롤하면 닫힌다.
const tipPop = Object.assign(document.createElement('div'), { id: 'tip-pop', className: 'tip-pop', hidden: true });
tipPop.setAttribute('role', 'tooltip');
document.body.append(tipPop);
let tipFor = null, lastPointer = 'mouse', tipWasOpen = false;
function showTip(btn) {
  if (tipFor && tipFor !== btn) hideTip();
  tipFor = btn;
  tipPop.textContent = GLOSSARY[btn.dataset.term] || '';
  tipPop.hidden = false;
  btn.dataset.open = '1'; // 툴팁은 펼침 버튼이 아니므로 aria-expanded 대신(설명은 aria-describedby로 읽힘)
  btn.setAttribute('aria-describedby', 'tip-pop');
  placeTip();
}
// 스크롤·창 크기 변경 때는 따라 움직이고, 아이콘이 화면 밖으로 나가면 닫는다(초점 이동으로 생긴 작은 스크롤에 닫히지 않게)
function placeTip() {
  if (!tipFor) return;
  const r = tipFor.getBoundingClientRect();
  if (!tipFor.isConnected || r.bottom < 0 || r.top > window.innerHeight) { hideTip(); return; }
  const w = tipPop.offsetWidth, h = tipPop.offsetHeight, gap = 6, pad = 8;
  const left = Math.min(Math.max(pad, r.left + r.width / 2 - w / 2), window.innerWidth - w - pad);
  // 위쪽 우선: 이미 읽은 줄을 덮고, 다음에 누를 버튼·링크(아래쪽)는 가리지 않는다. 위에 자리가 없으면 아래.
  const top = r.top - gap - h >= pad ? r.top - gap - h : Math.min(r.bottom + gap, window.innerHeight - pad - h);
  tipPop.style.left = `${left}px`; tipPop.style.top = `${top}px`;
}
function hideTip() {
  if (!tipFor) return;
  delete tipFor.dataset.open;
  tipFor.removeAttribute('aria-describedby');
  tipFor = null; tipPop.hidden = true;
}
document.addEventListener('pointerdown', (e) => {
  const b = e.target.closest('.term-tip');
  lastPointer = e.pointerType || 'mouse';
  tipWasOpen = Boolean(b) && b === tipFor && !tipPop.hidden; // 누르기 전 상태(터치 시 초점이 먼저 열어도 토글이 꼬이지 않게)
  if (!b) hideTip();
});
document.addEventListener('pointerover', (e) => { const b = e.target.closest('.term-tip'); if (b && e.pointerType === 'mouse') showTip(b); });
document.addEventListener('pointerout', (e) => { const b = e.target.closest('.term-tip'); if (b && e.pointerType === 'mouse' && b === tipFor && !b.contains(e.relatedTarget) && !(document.activeElement === b && b.matches(':focus-visible'))) hideTip(); }); // 마우스로 눌러 생긴 초점은 유지 이유가 아님(키보드 초점일 때만 유지)
document.addEventListener('focusin', (e) => { const b = e.target.closest('.term-tip'); if (b) showTip(b); });
document.addEventListener('focusout', (e) => { if (e.target.closest('.term-tip') === tipFor) hideTip(); });
document.addEventListener('click', (e) => {
  const b = e.target.closest('.term-tip');
  if (!b) return;
  e.preventDefault(); e.stopPropagation();
  // 터치: 같은 아이콘을 다시 누르면 닫힘. 마우스·키보드는 이미 보이는 상태를 유지(누르면 사라지는 일 없음).
  if (lastPointer !== 'mouse' && tipWasOpen) { hideTip(); b.blur(); } else showTip(b);
  lastPointer = 'mouse'; tipWasOpen = false;
}, true);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && tipFor) { hideTip(); e.stopPropagation(); } }); // Esc 한 번은 툴팁만 닫는다(코파일럿 창까지 닫지 않게)
window.addEventListener('scroll', placeTip, true);
window.addEventListener('resize', placeTip);

$('#open-guide').addEventListener('click', (e) => { guideOpener = e.currentTarget; guide.showModal(); $('#guide-title').focus(); });
$('#close-guide').addEventListener('click', () => guide.close());
guide.addEventListener('close', () => guideOpener?.focus());
// 코파일럿: 화면 오른쪽 아래 버튼으로 여닫는 떠 있는 패널(기본 닫힘).
// 닫기는 패널만 숨긴다. 대화(#cp-log)·업무 작업공간·시연 세션은 그대로 남는다.
const narrow = matchMedia('(max-width: 899px)');
const cpOpen = () => !document.body.classList.contains('cp-closed');
function setCopilot(open, focus = false) {
  document.body.classList.toggle('cp-closed', !open);
  $('#cp-toggle').setAttribute('aria-expanded', String(open));
  $('#cp-toggle').textContent = open ? 'AI 코파일럿 닫기' : 'AI 코파일럿';
  // 좁은 화면은 패널이 화면을 덮으므로 뒤쪽 화면을 비활성(inert)으로 둔다
  for (const el of document.querySelectorAll('.top, #demo-banner, .side, .mainwrap')) el.inert = open && narrow.matches;
  if (open) $('#cp-log').scrollTop = $('#cp-log').scrollHeight;
  if (focus) (open ? $('#cp-input') : $('#cp-toggle')).focus();
}
$('#cp-toggle').addEventListener('click', () => setCopilot(!cpOpen(), true));
$('#cp-close').addEventListener('click', () => setCopilot(false, true));
narrow.addEventListener('change', () => setCopilot(cpOpen()));
addEventListener('keydown', (e) => { if (e.key === 'Escape' && cpOpen() && !guide.open) setCopilot(false, true); });
// 패널 안에서 Tab이 뒤쪽 화면으로 빠져나가지 않게 처음·끝에서 되돌린다
$('#copilot').addEventListener('keydown', (e) => {
  if (e.key !== 'Tab') return;
  const f = [...$('#copilot').querySelectorAll('a[href], button:not(:disabled), input, [tabindex="0"]')].filter((x) => x.offsetParent !== null);
  const first = f[0], last = f[f.length - 1];
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
});
// 좁은 화면에서 답변의 이동 버튼을 누르면 패널을 닫아 바뀐 본문이 보이게 한다
$('#cp-log').addEventListener('click', (e) => { if (narrow.matches && e.target.closest('a[href^="#/"]')) setCopilot(false); });
setCopilot(false);
saveDemo();
route();
startSession();
