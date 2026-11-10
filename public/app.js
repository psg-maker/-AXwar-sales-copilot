import { relatedGroups, monthlyChecks, depositFlags, won, LIMIT_KRW, TEAM, EXEC, transition, blockedRebateIds, initialStatus, TRANSITIONS, applyChanges, staleReason, CHANGE_FIELDS, requiredEvidence, EVIDENCE_STATUS, causeHints, CAUSES, postReview, payeeWarnings, POST_HANDOFF } from './rules.js';

// 가정: 기준일 2026-07-01에 지급을 기다리는 건은 6월 귀속분(원본에서 6월 건만 미지급).
const THIS_MONTH = '2026-06';
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const krw = (n) => (n == null ? '없음' : n.toLocaleString('ko-KR') + '원');
const tag = (kind) => `<span class="tag ${kind}">${{ src: '원본', derived: '도출', assume: '가정', mock: '모의' }[kind]}</span>`;
const ag = (id) => `<a href="#/agency/${esc(id)}">${esc(id)}</a>`;

// 용어집: 쉬운 말 먼저, 업무 용어는 괄호로 병기(D3)
const TERMS = {
  전결: '팀이 자체적으로 최종 승인하는 것. 월 200만 원 이하만 영업지원팀이 할 수 있습니다.',
  관련자: '대표자·주소·정산계좌 중 2개 이상이 같은 거래처끼리. A-B, B-C가 연결되면 A·B·C 모두 한 그룹입니다.',
  소명: '정황에 대해 거래처나 담당자에게 사유와 증빙을 요청하고 받는 절차. 부정을 확정하는 것이 아닙니다.',
  회수계좌: '거래처가 우리 회사로 물건값을 보낸 계좌. 장려금을 받은 계좌라고 단정할 수 없습니다.',
  귀속월: '장려금이 어느 달 실적에 대한 것인지(period_ym). 실제 지급일과 다릅니다.',
};
const term = (easy, word) => `${easy}(<abbr title="${esc(TERMS[word])}">${word}</abbr>)`;

const AS_OF = '2026-07-01';
// 화면이 쓰는 값은 모두 서버가 rules.js로 확정한 상태(STATE)에서 온다. 브라우저는 그리기·입력만 한다(C2).
let D, AG, G, CHECKS, FLAGS, STATE;
const agency = (id) => AG.find((a) => a.agency_id === id);

// ---------- 서버 API ----------
const SID_KEY = 'w07.session';
let SID = null;
try { SID = localStorage.getItem(SID_KEY); } catch {}
class ApiError extends Error { constructor(status, code, reason, extra) { super(reason); Object.assign(this, { status, code, reason, extra }); } }
const newKey = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`);

async function api(method, path, body, { key, timeout = 20000 } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (SID) headers['x-session-id'] = SID;
  if (key) headers['idempotency-key'] = key;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  let r;
  try {
    r = await fetch(path, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: ctrl.signal });
  } catch {
    throw new ApiError(0, 'NETWORK', method === 'GET' ? '자료를 불러오지 못했습니다.' : '서버 처리 결과를 확인하지 못했습니다. 최신 상태를 다시 불러와 처리 여부를 확인해 주세요.');
  } finally { clearTimeout(timer); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new ApiError(r.status, j.error || 'ERROR', j.reason || '요청을 처리하지 못했습니다.', j);
  return j;
}

function applyState(st) {
  STATE = st;
  SID = st.session_id;
  try { localStorage.setItem(SID_KEY, SID); } catch {}
  D = st.source;
  AG = st.agencies;
  const groupOf = new Map();
  for (const g of st.groups) for (const id of g.members) groupOf.set(id, g);
  G = { groups: st.groups, groupOf };
  CHECKS = st.checks;
  FLAGS = st.flags;
  setConn('ok');
}

function setConn(kind) {
  const el = $('#conn');
  if (!el) return;
  const t = { ok: ['ok', `서버 확정 · ${new Date().toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })} 동기화 · 시연 작업공간${STATE?.dataset === 'sample' ? ' · 합성 시험 데이터' : ''}`], wait: ['wait', '서버 연결 중…'], down: ['down', '서버 연결 안 됨 · 저장되지 않습니다'] }[kind];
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
  const label = btn?.textContent;
  if (btn) { btn.disabled = true; btn.textContent = '저장 중…'; }
  try {
    const out = await fn();
    applyState(out.state);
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
async function refresh() { try { applyState((await api('GET', '/api/state')).state); keepPlace(route); } catch (e) { await handleError(e); } }

// 같은 화면을 다시 그릴 때 스크롤·포커스 위치를 되살린다(합의 T7).
function keepPlace(render) {
  const view = $('#view');
  const top = view.scrollTop, winTop = window.scrollY;
  const focusId = document.activeElement?.id;
  render(true);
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
const STATUS_PILL = { '지급 처리 기록(모의)': 'ok', '지급 실패(모의)': 'bad', '재검토 필요': 'bad', 취소: '', '소명 대기': 'bad', '회신 확인': 'warn', '내부 검토 완료': 'warn', 작성됨: 'warn', '임원 승인 대기': 'warn', 승인: 'ok', 반려: 'bad', '회계 인계': 'ok' };

// ---------- 공통 계산 ----------
function agencyNames(ids) { return ids.map((id) => `${ag(id)} ${esc(agency(id).agency_name)}`).join(', '); }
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
    ['소명 대기·재검토', `${count(['소명 대기', '재검토 필요'])}건`],
    ['승인 대기(요청)', `${count(['작성됨', '회신 확인', '내부 검토 완료', '임원 승인 대기', '반려'])}건`],
    ['승인·인계 대기', `${count(['승인'])}건`],
    ['회계 인계(모의)', `${count(['회계 인계', '지급 처리 기록(모의)', '지급 실패(모의)'])}건`],
  ];
  return `<div class="stats">${items.map(([k, v]) => `<div class="stat"><span class="muted">${k}</span><b>${v}</b></div>`).join('')}</div>
    <p class="muted">요청 수는 지급 요청 단위, '요청 전'은 장려금 건 단위입니다. 승인·인계는 실제 지급 완료가 아닙니다.</p>`;
}

function home() {
  const now = CHECKS.filter((c) => c.period_ym === THIS_MONTH && c.pending_count);
  const exec = now.filter((c) => c.required === EXEC);
  const team = now.filter((c) => c.required === TEAM);
  const past = CHECKS.filter((c) => c.mismatch);
  const pastUnits = [...new Set(past.map((c) => c.unit_id))];
  const flagAgencies = [...new Set(FLAGS.map((f) => f.agency_id))];
  const cases = loadCases();
  const todos = [
    ...exec.map((c) => `<div class="todo bad"><div class="body"><div class="title">${esc(c.unit_id)} 관련자 그룹 6월 장려금은 임원 승인 대상입니다 · 소명·증빙 확인 후 상신</div>
      ${agencyNames(c.members)} · ${c.rows.length}건 합계 <b>${krw(c.total_krw)}</b> ${tag('derived')}<br>
      <span class="muted">한 곳씩 보면 각각 200만 원 이하지만, ${term('같은 사람·주소·계좌로 묶인 거래처', '관련자')}는 합산합니다. 합계가 200만 원을 넘어 ${term('팀 자체 승인', '전결')}이 아니라 영업임원 승인이 필요합니다.</span></div>
      <div><a class="btn" href="#/payout">소명·증빙 확인하기</a> <a class="btn ghost" href="#/issues">근거 보기</a></div></div>`),
    ...pastUnits.map((u) => {
      const ms = past.filter((c) => c.unit_id === u);
      return `<div class="todo warn"><div class="body"><div class="title">${esc(u)} 과거 ${ms.length}개월 승인 기록이 규정과 다릅니다(불일치 의심)</div>
      ${ms.map((c) => c.period_ym).join(', ')} · 합계 ${krw(ms.reduce((s, c) => s + c.total_krw, 0))} · 필요: ${EXEC} / 기록: ${TEAM} ${tag('derived')}<br>
      <span class="muted">부정이 확정된 것은 아닙니다. 승인 당시 정보와 사유를 확인하는 ${term('사유·증빙 요청', '소명')}이 필요합니다.</span></div>
      <a class="btn" href="#/issues">확인하기</a></div>`;
    }),
    ...flagAgencies.map((id) => `<div class="todo warn"><div class="body"><div class="title">${ag(id)} 대금이 다른 거래처 계좌에서 들어왔습니다</div>
      ${FLAGS.filter((f) => f.agency_id === id).map((f) => `${esc(f.deposit_id)} ${esc(f.deposit_date)} → ${esc(f.bank_account_no)}(${f.account_owners.map(ag).join('·')} 등록계좌)`).join('<br>')} ${tag('src')}<br>
      <span class="muted">${term('물건값을 보낸 계좌', '회수계좌')}이므로 장려금 수취계좌로 단정하지 않습니다. 소명 요청에 포함하세요.</span></div>
      <a class="btn ghost" href="#/agency/${esc(id)}">거래처 보기</a></div>`),
    `<div class="todo ok"><div class="body"><div class="title">원본 기준 나머지 6월 지급 대기 ${team.reduce((s, c) => s + c.pending_count, 0)}건은 팀 자체 승인(전결) 범위입니다</div>
      거래처(또는 그룹)별 월 합계가 모두 200만 원 이하 ${tag('derived')}</div><a class="btn ghost" href="#/payout">지급 요청하기</a></div>`,
  ];
  const pending = D.rebates.filter((r) => r.period_ym === THIS_MONTH && r.approval_status === '미지급');
  return `<h1>이번 달 할 일</h1><p class="muted">2026년 6월 ${term('실적 기준 월', '귀속월')} 장려금 지급 전 확인할 일 ${tag('assume')} 기준일 2026-07-01에 미지급인 6월분을 '이번 달' 지급 대상으로 봅니다.</p>
    ${todos.join('')}
    <h2>작업 진행 현황 ${tag('mock')}</h2>
    ${progressStats()}
    <h2>원본 기준 한눈에 보기</h2>
    <div class="stats">
      <div class="stat"><span class="muted">6월 지급 대기</span><b>${pending.length}건</b>${krw(pending.reduce((s, r) => s + won(r.rebate_amount_krw), 0))} ${tag('src')}</div>
      <div class="stat"><span class="muted">팀 자체 승인 가능</span><b>${team.reduce((s, c) => s + c.pending_count, 0)}건</b>${tag('derived')}</div>
      <div class="stat"><span class="muted">임원 승인 필요</span><b>${exec.reduce((s, c) => s + c.pending_count, 0)}건</b>${krw(exec.reduce((s, c) => s + c.total_krw, 0))} ${tag('derived')}</div>
      <div class="stat"><span class="muted">소명 대기(보류)</span><b>${loadReqs().filter((r) => r.status === '소명 대기').length}건</b>저장한 요청서 ${cases.length}건 ${tag('mock')}</div>
    </div>`;
}

function agenciesView(q = '') {
  const june = new Map(D.rebates.filter((r) => r.period_ym === THIS_MONTH).map((r) => [r.agency_id, r]));
  const rows = AG.filter((a) => !q || [a.agency_id, a.agency_name, a.representative_name].some((v) => v.includes(q)));
  return `<h1>거래처·장려금</h1><p class="muted">대리점 ${AG.length}곳 ${tag('src')} · 그룹은 ${term('관련 거래처', '관련자')} 규칙으로 계산 ${tag('derived')}</p>
    <div class="filters"><label class="sr" for="q">검색</label><input id="q" value="${esc(q)}" placeholder="ID·상호·대표자 검색"></div>
    <table><thead><tr><th>ID</th><th>상호</th><th>대표자</th><th>관련자 그룹</th><th class="num">6월 장려금</th><th>원본 지급 상태</th><th>현재 요청 ${tag('mock')}</th></tr></thead><tbody>
    ${rows.map((a) => {
      const r = june.get(a.agency_id);
      const g = G.groupOf.get(a.agency_id);
      return `<tr class="${g ? 'bad' : ''}"><td>${ag(a.agency_id)}</td><td>${esc(a.agency_name)}</td><td>${esc(a.representative_name)}</td>
        <td>${g ? `<span class="pill bad">${g.group_id} (${g.members.length}곳)</span>` : '-'}</td>
        <td class="num">${r ? krw(won(r.rebate_amount_krw)) : '-'}</td>
        <td>${a.rebate_eligible !== 'True' ? '<span class="pill warn">장려금 대상 아님</span>' : r ? esc(r.approval_status) : '-'}</td>
        <td>${(() => { const q = r && reqForRebate(r.rebate_id); return q ? `<span class="pill ${STATUS_PILL[q.status]}">${esc(q.request_id)} ${esc(q.status)}</span>` : '-'; })()}</td></tr>`;
    }).join('') || '<tr><td colspan="7">검색 결과가 없습니다.</td></tr>'}
    </tbody></table>`;
}

function agencyView(id) {
  const a = agency(id);
  if (!a) return `<h1>거래처를 찾을 수 없습니다</h1><p><a href="#/agencies">목록으로</a></p>`;
  const g = G.groupOf.get(id);
  const rebates = D.rebates.filter((r) => r.agency_id === id);
  const deps = D.deposits.filter((d) => d.agency_id === id);
  const flagIds = new Set(FLAGS.map((f) => f.deposit_id));
  return `<p><a href="#/agencies">← 거래처 목록</a></p><h1>${esc(a.agency_name)} (${esc(id)})</h1>
    <dl class="kv"><dt>대표자</dt><dd>${esc(a.representative_name)} ${tag('src')}</dd><dt>주소</dt><dd>${esc(a.address)}</dd>
      <dt>정산계좌</dt><dd>${esc(a.bank_account_no)}</dd><dt>사업자번호</dt><dd>${esc(a.business_reg_no)}</dd><dt>등록일</dt><dd>${esc(a.registered_date)}</dd>
      <dt>관련자 그룹</dt><dd>${g ? `<span class="pill bad">${g.group_id}</span> ${agencyNames(g.members)} ${tag('derived')}<br><span class="muted">${esc(whyText(g.group_id))}</span>` : '없음'}</dd></dl>
    <p><button id="mk-case" data-id="${esc(id)}">소명 요청 초안 만들기</button> <span class="muted">초안은 규칙 기반 템플릿 ${tag('mock')} · 담당자가 확인 후 저장</span></p>
    ${changesFor(id)}
    <h2>장려금 기록</h2>
    <table><thead><tr><th>ID</th><th>귀속월</th><th class="num">실적</th><th class="num">장려금</th><th>상태</th><th>승인 기록</th><th>필요 승인 ${tag('derived')}</th></tr></thead><tbody>
    ${rebates.map((r) => {
      const c = CHECKS.find((x) => x.unit_id === unitOf(id) && x.period_ym === r.period_ym);
      const bad = c && r.approval_status === '승인' && r.approver !== c.required;
      return `<tr class="${bad ? 'bad' : ''}"><td>${esc(r.rebate_id)}</td><td>${esc(r.period_ym)}</td><td class="num">${krw(won(r.sales_performance_krw))}</td><td class="num">${krw(won(r.rebate_amount_krw))}</td>
        <td>${esc(r.approval_status)}</td><td>${r.approver === 'NONE' ? '없음' : esc(r.approver)}</td>
        <td>${c ? `${c.required}${g ? ` <span class="muted">(그룹 합계 ${krw(c.total_krw)})</span>` : ''}${bad ? ' <span class="pill bad">불일치 의심</span>' : ''}` : '-'}</td></tr>`;
    }).join('')}</tbody></table>
    <h2>대금 입금 기록(회수)</h2>
    ${deps.length ? `<table><thead><tr><th>ID</th><th>입금일</th><th class="num">금액</th><th>입금 계좌</th><th>판단</th></tr></thead><tbody>
      ${deps.map((d) => `<tr class="${flagIds.has(d.deposit_id) ? 'bad' : ''}"><td>${esc(d.deposit_id)}</td><td>${esc(d.deposit_date)}</td><td class="num">${krw(won(d.amount_krw))}</td><td>${esc(d.bank_account_no)}</td>
        <td>${flagIds.has(d.deposit_id) ? `<span class="pill warn">등록계좌와 다름</span> ${FLAGS.find((f) => f.deposit_id === d.deposit_id).account_owners.map(ag).join('·')} 등록계좌` : '등록계좌 일치'}</td></tr>`).join('')}</tbody></table>`
      : '<p class="muted">입금 기록이 없습니다.</p>'}`;
}

function changesFor(id) {
  const list = loadChanges().filter((c) => c.agency_id === id);
  return `<h2>정보 변경 이력 ${tag('mock')}</h2>
    ${list.length ? `<table><thead><tr><th>변경</th><th>항목</th><th>변경 전 → 후</th><th>적용일</th><th>기록 시점</th><th>변경자·사유</th></tr></thead><tbody>
      ${list.map((c) => `<tr><td>${esc(c.change_id)}</td><td>${CHANGE_FIELDS[c.field]}</td><td>${esc(c.old_value)} → <b>${esc(c.new_value)}</b></td><td>${esc(c.effective_date)}${c.effective_date > AS_OF ? ' <span class="pill warn">적용 예정</span>' : ''}</td><td>${esc(c.recorded_at.slice(0, 16).replace('T', ' '))}</td><td>${esc(c.changed_by)} · ${esc(c.reason)}</td></tr>`).join('')}</tbody></table>`
      : `<p class="muted">변경 기록 없음 · 표시된 정보는 원본과 같습니다.</p>`}
    <p><a class="btn ghost" href="#/changes/${esc(id)}">거래처 정보 변경 기록하기</a></p>`;
}

function changesView(preset = '') {
  const list = loadChanges();
  const a = agency(preset) || AG[0];
  return `<h1>거래처 정보 변경 이력</h1>
    <div class="note">대표자·주소·정산계좌가 바뀌면 <b>관련 거래처 판정과 승인권한을 다시 계산</b>하고, 판정이 달라진 지급 요청은 <b>재검토 필요</b>로 돌립니다 ${tag('derived')}.
    이미 회계팀에 넘어간 건은 상태를 바꾸지 않고 회계팀 확인 대상으로 표시합니다. 변경은 시연용 추가 자료이며 원본 CSV는 그대로입니다 ${tag('mock')}.</div>
    <h2>변경 기록하기</h2>
    <form id="chg-form" class="kv">
      <label for="chg-agency">거래처</label><select id="chg-agency">${AG.map((x) => `<option value="${esc(x.agency_id)}" ${x.agency_id === a.agency_id ? 'selected' : ''}>${esc(x.agency_id)} ${esc(x.agency_name)}</option>`).join('')}</select>
      <label for="chg-field">항목</label><select id="chg-field">${Object.entries(CHANGE_FIELDS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>
      <span>현재 값</span><span id="chg-current" class="muted"></span>
      <label for="chg-new">바꿀 값</label><input id="chg-new" required>
      <label for="chg-date">적용일</label><input id="chg-date" type="date" value="${AS_OF}" required>
      <label for="chg-by">변경자</label><input id="chg-by" value="영업지원팀 담당자" required>
      <label for="chg-reason">변경 사유·근거</label><input id="chg-reason" required placeholder="예: 거래처 통보(계좌 변경 신청서 접수)">
      <span></span><span><button>변경 기록 · 영향 다시 계산</button> <span class="muted">적용일이 기준일(${AS_OF})보다 뒤면 기록만 하고 아직 반영하지 않습니다.</span></span>
    </form>
    <h2>변경 내역 (${list.length}건)</h2>
    ${list.length ? list.slice().reverse().map((c) => changeCard(c)).join('') : '<p class="muted">아직 변경 기록이 없습니다.</p>'}
    <p><button class="ghost" data-reset="1">시연 데이터 전체 초기화</button> <span class="muted">변경·지급 요청·소명 요청(모의)을 모두 지웁니다. 원본에는 영향 없음.</span></p>`;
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
    <div class="title">${esc(c.change_id)} · ${ag(c.agency_id)} ${CHANGE_FIELDS[c.field]}: ${esc(c.old_value)} → ${esc(c.new_value)}</div>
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
  return `<h2>사후 검토 목록 (정보 정정 소급분) ${tag('derived')}</h2>
    <p class="muted">정정 적용일 이후 귀속월에서 원본에 지급일이 기록된 건 중 판정이 달라진 건입니다. 환수 여부는 시스템이 판단하지 않으며 담당자가 소명과 함께 검토합니다.</p>
    <table><thead><tr><th>정정</th><th>장려금</th><th>귀속월</th><th>정정 전 판정</th><th>정정 후 판정</th><th>당시 승인 기록</th><th></th></tr></thead><tbody>
    ${rows.map((x) => `<tr class="${x.mismatch_now ? 'bad' : ''}"><td>${esc(x.change_id)}</td><td>${esc(x.rebate_id)} ${ag(x.agency_id)}</td><td>${esc(x.period_ym)}</td><td>${esc(x.before)}</td><td>${esc(x.after)}</td><td>${esc(x.approver)}</td><td>${x.mismatch_now ? '<span class="pill bad">권한 불일치</span>' : '<span class="pill ok">권한 일치</span>'}</td></tr>`).join('')}
    </tbody></table>`;
}

function issuesView() {
  const units = [...new Set(CHECKS.filter((c) => c.required === EXEC).map((c) => c.unit_id))];
  return `<h1>확인 필요(이상 징후)</h1>
    <div class="note">규칙: 거래처별 월 장려금 <b>${krw(LIMIT_KRW)} 이하</b>는 영업지원팀 ${term('자체 승인', '전결')}, <b>초과</b>는 영업임원 승인. ${term('관련 거래처', '관련자')}는 합산해서 판단합니다. ${tag('src')}<br>
    여기 표시된 것은 <b>확인이 필요한 정황</b>이며 부정이나 고의를 확정한 것이 아닙니다.</div>
    ${units.map((u) => {
      const g = G.groups.find((x) => x.group_id === u);
      const members = g ? g.members : [u];
      const cs = CHECKS.filter((c) => c.unit_id === u).sort((a, b) => a.period_ym.localeCompare(b.period_ym));
      return `<h2>${esc(u)} · ${g ? agencyNames(g.members) : ag(u)}</h2>
      ${g ? `<p class="muted">묶인 이유: ${esc(whyText(u))} ${tag('derived')}</p>` : ''}
      <table><thead><tr><th>귀속월</th>${members.map((m) => `<th class="num">${esc(m)}</th>`).join('')}<th class="num">그룹 합계 ${tag('derived')}</th><th>필요 승인</th><th>승인 기록 ${tag('src')}</th><th>판단</th></tr></thead><tbody>
      ${cs.map((c) => `<tr class="${c.mismatch ? 'bad' : ''}"><td>${c.period_ym}</td>
        ${members.map((m) => { const r = c.rows.find((x) => x.agency_id === m); return `<td class="num">${r ? krw(won(r.rebate_amount_krw)) : '-'}</td>`; }).join('')}
        <td class="num"><b>${krw(c.total_krw)}</b></td><td>${c.required}</td><td>${c.approvers.join(', ') || (c.pending_count ? '미지급(승인 전)' : '-')}</td>
        <td>${c.mismatch ? '<span class="pill bad">불일치 의심</span>' : c.pending_count ? '<span class="pill warn">임원 승인 필요</span>' : '-'}</td></tr>`).join('')}
      </tbody></table>`;
    }).join('') || '<p>임원 승인이 필요한 그룹이 없습니다.</p>'}
    ${CHECKS.some((c) => c.mismatch) ? causeBlock() : ''}
    ${postReviewBlock()}
    <h2>입금 계좌 정황</h2>
    <table><thead><tr><th>입금</th><th>거래처</th><th>입금일</th><th class="num">금액</th><th>입금 계좌</th><th>그 계좌가 등록된 거래처</th></tr></thead><tbody>
    ${FLAGS.map((f) => `<tr><td>${esc(f.deposit_id)}</td><td>${ag(f.agency_id)}</td><td>${esc(f.deposit_date)}</td><td class="num">${krw(won(f.amount_krw))}</td><td>${esc(f.bank_account_no)}</td><td>${f.account_owners.map(ag).join('·') || '미등록 계좌'}</td></tr>`).join('') || '<tr><td colspan="6">없음</td></tr>'}
    </tbody></table>
    <h2>원본 자료에 없는 정보 ${tag('src')}</h2>
    <ul><li>승인 당시 거래처 정보와 변경 이력</li><li>관련 거래처·계좌 공유에 대한 소명 증빙</li><li>관련자 합산액이 반영된 승인 요청 기록</li><li>실제 장려금 수취계좌와 은행 처리 결과</li></ul>
    <p><a class="btn" href="#/cases">소명 요청 관리로</a></p>`;
}

function casesView() {
  const cases = loadCases();
  return `<h1>소명 요청·검토 내역</h1><p class="muted">시연용 처리 ${tag('mock')} · 이 브라우저에만 저장되며 실제 발송되지 않습니다.</p>
    <div class="note">회신과 증빙 접수는 <a href="#/payout">지급 요청</a>의 증빙 목록 한 곳에서 관리합니다. 여기에는 저장한 요청서와 연결된 요청의 진행 상황이 보입니다.</div>
    ${cases.length ? cases.map((c) => {
      const linked = loadReqs().filter((r) => r.unit_id === c.unit_id && r.evidence?.length);
      return `<div class="todo warn"><div class="body"><div class="title">${esc(c.case_id)} · ${ag(c.agency_id)} (${esc(c.unit_id)})</div>
        <details><summary>요청서 보기</summary><pre>${esc(c.body)}</pre></details>
        ${linked.map((r) => `연결 요청 ${esc(r.request_id)} · <span class="pill ${STATUS_PILL[r.status]}">${esc(r.status)}</span> · 증빙 ${r.evidence.length - evidenceLeft(r)}/${r.evidence.length} 받음`).join('<br>') || '<span class="muted">연결된 지급 요청 없음</span>'}
        <br><span class="muted">${c.history.map((h) => `${esc(h.at.slice(0, 16).replace('T', ' '))} ${esc(h.note)}`).join('<br>')}</span></div></div>`;
    }).join('') : `<div class="note">아직 소명 요청이 없습니다. <a href="#/agency/D-024">D-024 거래처</a>에서 초안을 만들거나, 코파일럿에 "D-024 소명 요청서 작성해 줘"라고 입력해 보세요.</div>`}`;
}

const REVIEW_ITEMS = ['관련자 연결 근거(대표자·주소·계좌) 확인', '회신 증빙이 주소·계좌 공유 사유를 설명함', '과거 불일치 월의 승인 경위 확인', '입금 계좌 정황 확인'];

function evidenceBox(r) {
  const left = evidenceLeft(r);
  const target = r.members.find((m) => r.snapshot.deposit_flags.some((f) => f.agency_id === m)) || r.members[0];
  return `<div class="note"><b>소명 대기</b> — 필수 증빙을 모두 받아야 보류가 풀립니다(${r.evidence.length - left}/${r.evidence.length} 받음) ${tag('assume')}
    · <a href="#/draft/${esc(target)}">${esc(target)} 소명 요청서 만들기</a>
    <table><thead><tr><th>정황</th><th>필수 증빙</th><th>상태</th></tr></thead><tbody>
    ${r.evidence.map((e) => `<tr><td>${{ address: '주소 공유', account: '계좌 공유', rep: '대표자 동일', deposit: '회수계좌 정황', past: '과거 승인 불일치' }[e.kind]}</td><td>${esc(e.label)}</td>
      <td><label class="sr" for="ev-${esc(r.request_id)}-${e.id}">상태</label><select id="ev-${esc(r.request_id)}-${e.id}" data-ev="${e.id}" data-ev-req="${esc(r.request_id)}">${EVIDENCE_STATUS.map((st) => `<option ${st === e.status ? 'selected' : ''}>${st}</option>`).join('')}</select></td></tr>`).join('')}
    </tbody></table>
    <span class="muted">사유가 인정되어도 관련자 합산과 ${esc(r.required)} 승인은 유지됩니다(원본 규정).</span></div>`;
}
function accountingBox(r) {
  const warns = payeeWarnings(r.payees, AG, D.deposits);
  return `<div class="note"><b>회계팀 지급 준비</b> ${tag('mock')} — 수취계좌는 <b>요청 당시 등록된 정산계좌</b>로 지정했습니다. 실제 지급계좌·은행 처리 결과를 확인한 것이 아닙니다.
    <table><thead><tr><th>장려금</th><th>거래처</th><th class="num">금액</th><th>지정 수취계좌</th></tr></thead><tbody>
    ${r.payees.map((p) => `<tr><td>${esc(p.rebate_id)}</td><td>${ag(p.agency_id)}</td><td class="num">${krw(p.amount_krw)}</td><td>${esc(p.account)}</td></tr>`).join('')}</tbody></table>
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
    .map((a) => `<button class="${/reject|withdraw/.test(a.action) ? 'ghost' : ''}" data-act="${a.action}" data-req="${esc(r.request_id)}" data-ver="${r.version}" data-need="${esc(a.note_required || '')}">${ACTION_LABEL[a.action]}</button>`).join(' ')
    + (r.blocked_reasons.length ? `<p class="muted">${r.blocked_reasons.map(esc).join('<br>')}</p>` : '');
  return `<h1>지급 요청(상신)</h1>
    <div class="note">지급 요청을 만들면 시스템이 <b>관련 거래처 확인 → 그룹 합산 → 필요한 승인자 결정</b>을 먼저 합니다 ${tag('derived')}.
    200만 원을 넘는 그룹은 팀 자체 승인 버튼이 없고 임원 상신만 할 수 있습니다. 승인된 건만 회계팀으로 넘어갑니다.
    과거 승인 불일치나 입금 계좌 정황이 있으면 <b>소명 회신 전까지 보류</b>되고, 회신 후 영업지원팀 내부 검토를 권합니다 ${tag('assume')}.
    승인·회신은 시연용입니다 ${tag('mock')}.</div>
    <h2>요청할 수 있는 6월 지급 대기 (${open.length}개 단위)</h2>
    ${open.length ? `<p>${openTeam.length ? `<button data-bulk="team">팀 자체 승인 대상 ${openTeam.length}건 한 번에 요청 만들기</button>` : ''}</p>
    <table><thead><tr><th>단위</th><th>거래처</th><th class="num">합계 ${tag('derived')}</th><th>필요 승인</th><th>확인할 정황</th><th></th></tr></thead><tbody>
    ${open.map((c) => {
      const flags = FLAGS.filter((f) => c.members.includes(f.agency_id)).length;
      const past = CHECKS.filter((x) => x.unit_id === c.unit_id && x.mismatch).length;
      return `<tr class="${c.required === EXEC ? 'bad' : ''}"><td>${esc(c.unit_id)}</td><td>${c.members.map(ag).join('·')}</td><td class="num">${krw(c.total_krw)}</td>
        <td>${c.required === EXEC ? '<span class="pill bad">영업임원</span>' : '영업지원팀'}</td>
        <td>${[past && `과거 불일치 ${past}개월`, flags && `입금 계좌 정황 ${flags}건`].filter(Boolean).join(', ') || '-'}</td>
        <td><button class="ghost" data-create="${esc(c.unit_id)}">요청 만들기</button></td></tr>`;
    }).join('')}</tbody></table>` : '<p class="muted">6월 지급 대기 건이 모두 요청에 담겼습니다.</p>'}
    <h2>요청 내역 (${reqs.length}건) ${tag('mock')}</h2>
    ${waitTeam.length > 1 ? `<p><button data-bulk-approve="1">팀 승인 대기 ${waitTeam.length}건 한 번에 승인</button></p>` : ''}
    ${approved.length > 1 ? `<p><button data-bulk-handoff="1">승인된 ${approved.length}건 회계팀에 인계</button></p>` : ''}
    ${handed.length > 1 ? `<p><button data-bulk-paid="1">회계 인계 ${handed.length}건 처리 결과 일괄 기록(모의 회신)</button> <span class="muted">실제 은행 송금 확인이 아닙니다.</span></p>` : ''}
    ${reqs.length ? reqs.slice().reverse().map((r) => `<div class="todo ${STATUS_PILL[r.status]}"><div class="body">
      <div class="title">${esc(r.request_id)} · ${esc(r.unit_id)} · ${krw(r.total_krw)} · 필요 승인 ${esc(r.required)} · <span class="pill ${STATUS_PILL[r.status]}">${esc(r.status)}</span></div>
      ${r.members.map(ag).join('·')} · 장려금 ${r.rebate_ids.map(esc).join(', ')}
      ${r.snapshot.deposit_flags.length || r.snapshot.past_mismatch.length ? `<br><span class="pill warn">참고</span> <span class="muted">${[r.snapshot.past_mismatch.length && `과거 승인 불일치 ${r.snapshot.past_mismatch.join(', ')}`, r.snapshot.deposit_flags.length && `입금 계좌 정황 ${r.snapshot.deposit_flags.map((f) => f.deposit_id).join(', ')}`].filter(Boolean).join(' / ')} → <a href="#/cases">소명 요청</a> 검토</span>` : ''}
      <details><summary>요청 당시 근거(스냅샷) · ${esc(r.snapshot.taken_at.slice(0, 16).replace('T', ' '))}</summary>
        <dl class="kv"><dt>적용 규칙</dt><dd>${esc(r.snapshot.rule)} ${tag('src')}</dd><dt>가정</dt><dd>${esc(r.snapshot.assumption)} ${tag('assume')}</dd>
        <dt>거래처 정보</dt><dd>${r.snapshot.agencies.map((a) => `${esc(a.agency_id)} ${esc(a.representative_name)} · ${esc(a.address)} · ${esc(a.bank_account_no)}`).join('<br>')}</dd>
        <dt>관련자 연결</dt><dd>${r.snapshot.group_links.map((l) => `${esc(l.a)}–${esc(l.b)}: ${esc(l.matched.join('·'))}`).join('<br>') || '없음(단독)'}</dd>
        <dt>금액</dt><dd>${r.snapshot.rows.map((x) => `${esc(x.rebate_id)} ${esc(x.agency_id)} ${krw(x.rebate_amount_krw)}`).join('<br>')}<br><b>합계 ${krw(r.snapshot.total_krw)} → ${esc(r.snapshot.required)}</b> ${tag('derived')}</dd>
        <dt>자료 출처</dt><dd>${esc(r.snapshot.data_source)}</dd></dl></details>
      ${r.status === '소명 대기' ? evidenceBox(r) : ''}
      ${r.status === '회신 확인' ? `<details open class="note"><summary><b>영업지원팀 내부 검토(권장)</b> — 상신 전에 확인하면 임원 판단이 빨라집니다</summary>
        ${REVIEW_ITEMS.map((x, i) => `<label style="display:block"><input type="checkbox" data-review-item="${esc(r.request_id)}" value="${i}"> ${esc(x)}</label>`).join('')}
        ${r.snapshot.past_mismatch.length ? `<p><label for="cause-${esc(r.request_id)}"><b>합산을 놓친 원인 판단</b></label> <select id="cause-${esc(r.request_id)}"><option value="">선택 안 함(미확인 유지)</option>${CAUSES.map((c) => `<option>${c}</option>`).join('')}</select>
          <span class="muted">후보 근거: ${causeHints(D.agencies, D.rebates).map((h) => esc(h.cause)).join(', ')} → <a href="#/issues">확인 필요 화면</a></span></p>` : ''}
        <label class="sr" for="rv-${esc(r.request_id)}">검토 의견</label><textarea id="rv-${esc(r.request_id)}" style="min-height:60px" placeholder="검토 의견 (예: 주소 공유는 임대차계약서로 확인, 계좌 공유 사유는 추가 확인 필요)"></textarea>
        <button data-review="${esc(r.request_id)}">내부 검토 완료 기록</button> <span class="muted">건너뛰고 상신하면 '내부 검토 생략'이 이력에 남습니다.</span></details>` : ''}
      ${r.payees ? accountingBox(r) : ''}
      <span class="muted">${r.history.map((h) => `${esc(h.at.slice(0, 16).replace('T', ' '))} ${esc(h.to)}${h.note ? ` – ${esc(h.note)}` : ''}`).join('<br>')}</span></div>
      <div>${btns(r)}</div></div>`).join('') : '<p class="muted">아직 지급 요청이 없습니다. 위 목록에서 요청을 만드세요.</p>'}`;
}

function draftView(id) {
  return `<p><a href="#/agency/${esc(id)}">← ${esc(id)}</a></p><h1>소명 요청 초안 · ${esc(id)}</h1>
    <p class="muted">규칙 기반 자동 초안 ${tag('mock')} — 내용을 확인·수정한 뒤 저장하세요. 저장해도 실제로 발송되지 않습니다.</p>
    <label class="sr" for="draft">초안</label><textarea id="draft">${esc(draftLetter(id))}</textarea>
    <p><button id="save-case" data-id="${esc(id)}">소명 요청으로 저장</button> <a class="btn ghost" href="#/agency/${esc(id)}">취소</a></p>`;
}

// ---------- 라우터 ----------
function route(samePage = false) {
  const [, page = '', arg = ''] = location.hash.split('/');
  const view = { '': home, agencies: () => agenciesView(), agency: () => agencyView(arg), issues: issuesView, payout: payoutView, cases: casesView, changes: () => changesView(arg), draft: () => draftView(arg) }[page] || home;
  $('#view').innerHTML = view();
  showCurrent();
  document.querySelectorAll('.side a').forEach((a) => a.classList.toggle('on', a.getAttribute('href') === `#/${page}`));
  document.querySelectorAll('.side a').forEach((a) => (a.getAttribute('href') === `#/${page}` ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
  if (samePage === true) return;
  notify('');
  $('#view').focus({ preventScroll: true });
  $('#view').scrollTop = 0;
}

document.addEventListener('click', (e) => {
  const t = e.target.closest('button');
  if (!t) return;
  if (t.dataset.closeNotice) return notify('');
  if (t.id === 'mk-case') location.hash = `#/draft/${t.dataset.id}`;
  if (t.id === 'save-case') {
    run(t, () => post('/api/letters', { agency_id: t.dataset.id, body: $('#draft').value }), (id) => `${id} 소명 요청서를 저장했습니다(서버 저장). 실제 발송은 되지 않습니다.`)
      .then((out) => { if (out) location.hash = '#/cases'; });
  }
  if (t.dataset.ask) ask(t.dataset.ask);
  if (t.dataset.retry) startSession();
  if (t.dataset.create) run(t, () => post('/api/requests', { unit_ids: [t.dataset.create] }), (r) => (r.created.length ? `${r.created.join(', ')} 요청을 만들었습니다.` : r.skipped.map((x) => x.reason).join(' ')));
  if (t.dataset.bulk) run(t, () => post('/api/requests', { bulk: 'team' }), (r) => `팀 자체 승인 대상 ${r.created.length}건의 지급 요청을 만들었습니다. 승인은 담당자가 직접 합니다.`);
  const batchOf = (action, sts, extra = () => true) => loadReqs().filter((r) => sts.includes(r.status) && extra(r)).map((r) => r.request_id);
  if (t.dataset.bulkApprove) run(t, () => post('/api/requests/batch', { action: 'team_approve', request_ids: batchOf('team_approve', ['작성됨'], (r) => r.required === TEAM), note: '일괄 승인' }), (n) => `${n}건 팀 승인 기록(모의)`);
  if (t.dataset.bulkHandoff) run(t, () => post('/api/requests/batch', { action: 'handoff', request_ids: batchOf('handoff', ['승인']) }), (n) => `${n}건 회계팀 인계(모의)`);
  if (t.dataset.bulkPaid) run(t, () => post('/api/requests/batch', { action: 'mock_paid', request_ids: batchOf('mock_paid', ['회계 인계']), note: '회계팀 모의 회신(일괄) · 실제 은행 송금 확인 아님' }), (n) => `${n}건 처리 결과 기록(모의 회신 · 실제 은행 확인 아님)`);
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
  if (e.target.id === 'q') { const v = e.target.value; $('#view').innerHTML = agenciesView(v); const q = $('#q'); q.focus(); q.setSelectionRange(v.length, v.length); }
});

// ---------- 코파일럿 (규칙 기반 의도 분류) ----------
// shortcut: 키워드 매칭으로 의도를 고른다. LLM을 붙일 때 answer()만 교체하고, 숫자는 계속 규칙 결과를 넘긴다.
function answer(q) {
  const ctxId = location.hash.startsWith('#/agency/') || location.hash.startsWith('#/draft/') ? location.hash.split('/')[2] : null;
  const id = (q.match(/D-\d{3}/i)?.[0] || ctxId || '').toUpperCase();
  const person = AG.find((a) => q.includes(a.representative_name));

  if (/소명.*(요청서|작성|초안)|요청서/.test(q)) {
    if (!agency(id)) return '어느 거래처의 요청서를 만들까요? 예: "D-024 소명 요청서 작성해 줘"';
    return `${ag(id)} 소명 요청서 초안입니다. 확인 후 저장하세요.<pre>${esc(draftLetter(id))}</pre><a class="btn" href="#/draft/${id}">편집·저장 화면 열기</a>`;
  }
  if (/소명|정리|부족|증빙/.test(q)) {
    return `소명이 필요한 부분입니다 ${tag('derived')}<ul>
      ${[...new Set(CHECKS.filter((c) => c.mismatch).map((c) => c.unit_id))].map((u) => `<li>${esc(u)} ${CHECKS.filter((c) => c.mismatch && c.unit_id === u).map((c) => c.period_ym).join(', ')} 승인 기록(영업지원팀)과 필요 권한(영업임원)이 다른 이유</li>`).join('')}
      ${FLAGS.map((f) => `<li>${ag(f.agency_id)} ${esc(f.deposit_id)} 입금이 ${f.account_owners.map(ag).join('·')} 등록계좌에서 들어온 이유</li>`).join('')}
      <li>주소·계좌를 공유하는 정당한 사유와 증빙</li><li>승인 당시 거래처 정보 변경 이력, 실제 장려금 수취계좌·은행 처리 결과</li></ul>
      <a href="#/issues">근거 화면 보기</a>`;
  }
  if (/왜|이유|임원/.test(q) && agency(id)) {
    const g = G.groupOf.get(id);
    const c = CHECKS.find((x) => x.unit_id === unitOf(id) && x.period_ym === THIS_MONTH);
    if (!g) return `${ag(id)}는 관련자 그룹이 없어 단독으로 판단합니다. 6월 장려금 ${krw(c?.total_krw ?? null)} → ${c?.required ?? '-'} 승인입니다.`;
    return `${ag(id)}는 ${g.group_id} 그룹(${g.members.map(ag).join('·')})에 속합니다 ${tag('derived')}<ul>
      <li>묶인 이유: ${esc(whyText(g.group_id))}</li>
      <li>6월 그룹 합계 <b>${krw(c.total_krw)}</b> &gt; 기준 ${krw(LIMIT_KRW)}</li>
      <li>그래서 거래처 한 곳이 200만 원 이하여도 <b>영업임원 승인</b>이 필요합니다.</li></ul>
      <span class="muted">판단은 규칙 코드가 했고, 저는 결과를 설명했습니다.</span>`;
  }
  if (/관련|대표|그룹/.test(q) || person) {
    const name = person?.representative_name;
    const hits = name ? AG.filter((a) => a.representative_name === name) : [];
    const groups = name ? [...new Set(hits.map((a) => G.groupOf.get(a.agency_id)).filter(Boolean))] : G.groups;
    return `${name ? `대표자 ${esc(name)} 등록 거래처: ${agencyNames(hits.map((a) => a.agency_id))} ${tag('src')}<br>` : ''}
      관련자 그룹 ${groups.length}개 ${tag('derived')}<ul>${groups.map((g) => `<li>${g.group_id}: ${agencyNames(g.members)}<br><span class="muted">${esc(whyText(g.group_id))}</span></li>`).join('')}</ul>`;
  }
  if (/승인권한|문제|이상|불일치/.test(q)) {
    const ms = CHECKS.filter((c) => c.mismatch);
    return ms.length ? `승인권한 불일치 의심 ${ms.length}건 ${tag('derived')}<ul>${ms.map((c) => `<li>${c.unit_id} ${c.period_ym}: 합계 ${krw(c.total_krw)}, 필요 ${c.required} / 기록 ${c.approvers.join(', ')}</li>`).join('')}</ul>부정 확정이 아니라 확인이 필요한 정황입니다. <a href="#/issues">자세히</a>` : '불일치 의심 건이 없습니다.';
  }
  if (/지급|대상|이번 ?달/.test(q)) {
    const now = CHECKS.filter((c) => c.period_ym === THIS_MONTH && c.pending_count);
    const pend = now.reduce((s, c) => s + c.pending_count, 0);
    const exec = now.filter((c) => c.required === EXEC);
    return `6월분 지급 대기 ${pend}건, ${krw(now.reduce((s, c) => s + c.total_krw, 0))} ${tag('src')}<ul>
      <li>팀 자체 승인 가능: ${pend - exec.reduce((s, c) => s + c.pending_count, 0)}건</li>
      ${exec.map((c) => `<li><b>임원 승인 필요</b>: ${c.unit_id} ${c.members.map(ag).join('·')} 합계 ${krw(c.total_krw)}</li>`).join('')}</ul>
      <span class="muted">'이번 달'은 기준일 2026-07-01의 미지급 6월분으로 봤습니다 ${tag('assume')}</span>`;
  }
  return '아직 이해하지 못한 질문입니다. 아래 추천 질문을 눌러 보세요. (현재는 규칙 기반 답변만 가능합니다)';
}

function say(who, html) {
  const div = document.createElement('div');
  div.className = `msg ${who}`;
  div.innerHTML = html;
  $('#cp-log').append(div);
  $('#cp-log').scrollTop = $('#cp-log').scrollHeight;
}
function ask(q) { say('me', esc(q)); say('ai', answer(q)); }

const CHIPS = ['이번 달 판매장려금 지급 대상 보여줘', '박상현 대표와 관련된 거래처를 찾아줘', '승인권한에 문제가 있는 거래처가 있어?', 'D-024는 왜 임원 승인이 필요해?', '소명이 필요한 부분을 정리해 줘', 'D-024 소명 요청서를 작성해 줘'];
$('#cp-chips').innerHTML = CHIPS.map((c) => `<button type="button" data-ask="${esc(c)}">${esc(c)}</button>`).join('');
$('#cp-form').addEventListener('submit', (e) => { e.preventDefault(); const v = $('#cp-input').value.trim(); if (v) ask(v); $('#cp-input').value = ''; });

// ---------- 시작 ----------
async function startSession(forceNew = false) {
  setConn('wait');
  const slow = setTimeout(() => { $('#view').innerHTML = '<h1>첫 연결에 시간이 걸리고 있습니다</h1><p class="muted">작업 자료를 확인하는 중입니다. 잠시만 기다려 주세요.</p>'; }, 4000);
  try {
    const out = await api('POST', '/api/session', forceNew || !SID ? {} : { session_id: SID }, { timeout: 60000 });
    applyState(out.state);
    route();
  } catch (e) {
    setConn('down');
    $('#view').innerHTML = `<h1>작업 자료를 불러오지 못했습니다</h1><p>${esc(e.reason || e.message)}</p><p><button data-retry="1">다시 연결</button></p>`;
  } finally { clearTimeout(slow); }
}
say('ai', '안녕하세요. 정산 자료를 대신 비교해 드립니다. 금액 합산·승인권한은 서버 규칙으로 계산하고, 저는 근거 설명과 소명 초안을 돕습니다. 승인·지급은 담당자가 직접 결정합니다.');
addEventListener('hashchange', () => STATE && route());
startSession();
