const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const panel = $('#erp-panel'), openButton = $('#erp-open'), salesTab = $('#sales-tab'), erpTab = $('#erp-tab');
const narrow = matchMedia('(max-width: 899px)');
let session = null, timer = null, seen = new Set(), stopped = false, busy = false;

function refsState() {
  let on = false;
  try { on = localStorage.getItem('w07.refs') === 'on'; } catch {}
  if (on) document.documentElement.dataset.refs = 'on';
  $('#refs-toggle').setAttribute('aria-pressed', String(on));
  $('#refs-toggle').textContent = on ? '근거·코드 숨기기' : '근거·코드 보기';
}
$('#refs-toggle').addEventListener('click', () => {
  const on = document.documentElement.dataset.refs !== 'on';
  if (on) document.documentElement.dataset.refs = 'on'; else delete document.documentElement.dataset.refs;
  try { localStorage.setItem('w07.refs', on ? 'on' : 'off'); } catch {}
  refsStateFromDom();
});
function refsStateFromDom() {
  const on = document.documentElement.dataset.refs === 'on';
  $('#refs-toggle').setAttribute('aria-pressed', String(on));
  $('#refs-toggle').textContent = on ? '근거·코드 숨기기' : '근거·코드 보기';
}
refsState();

panel.innerHTML = `<header class="erp-head"><h2>Corevia 회계 ERP</h2><p class="muted">회계팀 · 가상 회사</p></header>
  <nav class="erp-nav" aria-label="ERP 메뉴"><button type="button" data-menu="inbox" aria-current="page">수신함</button><span id="erp-count" class="erp-badge" aria-live="polite"></span>${['전표', '지급', '거래처', '보고서'].map((x) => `<button type="button" aria-disabled="true" title="시연에서 사용하지 않음">${x}<span class="sr"> 시연에서 사용하지 않음</span></button>`).join('')}</nav>
  <p class="note erp-note">역할 분리는 시연용입니다(로그인·권한 없음). 인계는 지급 완료가 아닙니다.</p>
  <section id="erp-content" class="erp-content" aria-live="polite" aria-label="수신함 내용"><p class="muted">시연 세션을 기다리는 중입니다.</p></section>`;

function setTab(erp, focus = false) {
  document.body.classList.toggle('erp-tab', erp);
  salesTab.setAttribute('aria-selected', String(!erp)); salesTab.tabIndex = erp ? -1 : 0;
  erpTab.setAttribute('aria-selected', String(erp)); erpTab.tabIndex = erp ? 0 : -1;
  if (focus) (erp ? erpTab : salesTab).focus();
}
salesTab.addEventListener('click', () => setTab(false));
erpTab.addEventListener('click', () => setTab(true));
for (const [tab, erp] of [[salesTab, false], [erpTab, true]]) tab.addEventListener('keydown', (e) => {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
  e.preventDefault(); setTab(e.key === 'Home' ? false : e.key === 'End' ? true : !erp, true);
});

function updateBadge(n) {
  const badge = n ? `<span class="erp-badge">${n}</span>` : '';
  $('#erp-count').textContent = n ? String(n) : '';
  $('#erp-open').innerHTML = `회계팀 ERP ${panel.hidden ? '열기' : '닫기'} <span id="erp-badge" class="erp-badge" aria-live="polite">${n ? `<span class="sr">신규 </span>${n}<span class="sr">건</span>` : ''}</span>`;
  $('#erp-tab-badge').innerHTML = badge;
}
// 시연 세션이면 패널을 닫아 두어도 조회한다(닫힌 동안 들어온 건을 'ERP 열기' 배지로 알림). 계약 §4 2026-11-13 Claude 정정.
function visible() { return document.visibilityState === 'visible'; }
let last = [];
function stop(message) { stopped = true; clearInterval(timer); timer = null; $('#erp-content').innerHTML = `<p class="note">${esc(message)}</p>`; }
function money(n) { return `${Number(n).toLocaleString('ko-KR')}원`; }
// 신규 = 회계 담당자가 아직 확인하지 않은 건. '수신함' 메뉴나 그 건을 누르면 확인한 것으로 친다(목록이 보인다고 바로 지우지 않음).
function render(items) {
  last = items;
  updateBadge(items.filter((x) => !seen.has(x.request_id)).length);
  $('#erp-content').innerHTML = items.length ? items.map((x) => `<article class="erp-item" data-id="${esc(x.request_id)}" tabindex="0"><h3>${seen.has(x.request_id) ? '' : '<span class="erp-new">신규</span> '}${esc(x.unit_name)} <span class="ref" data-ref="code">${esc(x.unit_id)}</span></h3>
    <p><b>합산액</b> ${money(x.total_krw)} · <b>필요 승인</b> ${esc(x.required)}</p><p><b>상태</b> ${esc(x.status)} · <b>인계 시각</b> ${esc(String(x.handed_off_at).replace('T', ' ').slice(0, 16))}</p>
    <p>수취 내역</p><div class="erp-table-wrap"><table><thead><tr><th>상호</th><th class="ref" data-ref="code">장려금</th><th class="num">금액</th><th>계좌</th></tr></thead><tbody>${x.payees.map((p) => `<tr><td>${esc(p.name)} <span class="ref" data-ref="code">${esc(p.agency_id)}</span></td><td class="ref" data-ref="code">${esc(p.rebate_id)}</td><td class="num">${money(p.amount_krw)}</td><td>${esc(p.account)}</td></tr>`).join('')}</tbody></table></div></article>`).join('') : '<p>아직 인계된 건이 없습니다</p>';
}
async function poll() {
  if (busy || stopped || !visible() || !session || !window.W07) return;
  const sid = window.W07.sid();
  if (!sid || sid !== session.sid) return;
  busy = true;
  try {
    const r = await fetch('/api/accounting/inbox', { headers: { 'x-session-id': sid }, cache: 'no-store' });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      if (r.status === 404) { $('#erp-content').innerHTML = '<p class="note">수신함을 불러올 수 없습니다(서버 준비 중)</p>'; return; }
      if (r.status === 401 || data.code === 'NO_SESSION') return stop('세션을 확인할 수 없습니다. 시연을 다시 시작해 주세요.');
      if (r.status === 410 || data.code === 'DEMO_ENDED') return stop('종료된 시연입니다.');
      if (r.status === 409 || data.code === 'DEMO_ONLY') { panel.hidden = true; document.body.classList.remove('erp-split'); openButton.hidden = true; return; }
      $('#erp-content').innerHTML = `<p class="note">수신함 조회 실패: ${esc(data.reason || r.status)}</p>`; return;
    }
    if (sid !== session?.sid) return;
    render(data.items || []);
  } catch { $('#erp-content').innerHTML = '<p class="note">수신함 연결을 확인할 수 없습니다. 다시 시도합니다.</p>'; }
  finally { busy = false; }
}
function resetSession(detail = {}) {
  clearInterval(timer); timer = null; stopped = false; busy = false; seen = new Set();
  const w = window.W07;
  const demo = detail.demo === true ? { sid: detail.sid, scenario: detail.scenario } : detail.demo === false ? null : w?.demo?.();
  const sid = demo?.sid || (demo ? w?.sid?.() : null);
  session = demo && sid ? { sid, scenario: demo.scenario } : null;
  const enabled = Boolean(session);
  openButton.hidden = !enabled; panel.hidden = true; document.body.classList.remove('erp-split');
  openButton.setAttribute('aria-expanded', 'false'); updateBadge(0); setTab(false);
  $('#erp-content').innerHTML = enabled ? '<p class="muted">수신함을 여세요.</p>' : '<p class="muted">시연 세션을 기다리는 중입니다.</p>';
  if (enabled) { timer = setInterval(poll, 3000); if (visible()) poll(); }
}
openButton.addEventListener('click', () => {
  const open = panel.hidden;
  panel.hidden = !open; document.body.classList.toggle('erp-split', open);
  openButton.setAttribute('aria-expanded', String(open));
  $('#erp-open').setAttribute('aria-expanded', String(open));
  if (open) { setTab(true); poll(); } else setTab(false);
  updateBadge(last.filter((x) => !seen.has(x.request_id)).length); // 열기/닫기 문구
});
document.querySelector('[data-menu="inbox"]').addEventListener('click', () => { for (const x of last) seen.add(x.request_id); render(last); poll(); });
$('#erp-content').addEventListener('click', (e) => { const id = e.target.closest('.erp-item')?.dataset.id; if (id && !seen.has(id)) { seen.add(id); render(last); } });
$('#erp-content').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.closest('.erp-item')?.click(); });
document.addEventListener('w07:session', (e) => resetSession(e.detail || {}));
document.addEventListener('visibilitychange', () => { if (visible()) poll(); });
narrow.addEventListener('change', () => { if (narrow.matches && document.body.classList.contains('erp-split')) setTab(false); });
if (window.W07) resetSession();
