const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const panel = $('#erp-panel'), openButton = $('#erp-open'), salesTab = $('#sales-tab'), erpTab = $('#erp-tab');
const narrow = matchMedia('(max-width: 899px)');
let session = null, timer = null, stopped = false, busy = false;

function refsState() {
  let on = false;
  try { on = localStorage.getItem('w07.refs') === 'on'; } catch {}
  if (on) document.documentElement.dataset.refs = 'on';
  $('#refs-toggle').setAttribute('aria-pressed', String(on));
  $('#refs-toggle').textContent = on ? '근거와 코드 숨기기' : '근거와 코드 보기';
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
  $('#refs-toggle').textContent = on ? '근거와 코드 숨기기' : '근거와 코드 보기';
}
refsState();

panel.innerHTML = `<header class="erp-head"><h2>Corevia 회계 ERP</h2><p class="muted">영업지원팀이 넘긴 요청의 금액과 수취 내역을 확인한 뒤 수신을 기록하세요.</p></header>
  <nav class="erp-nav" aria-label="ERP 메뉴"><button type="button" data-menu="inbox" aria-current="page">수신함</button><span id="erp-count" class="erp-badge" aria-live="polite"></span>${['전표', '지급', '거래처', '보고서'].map((x) => `<button type="button" aria-disabled="true" title="현재 사용하지 않음">${x}<span class="sr"> 현재 사용하지 않음</span></button>`).join('')}</nav>
  <p class="note erp-note"><span class="tag mock">모의</span> 수신을 기록하면 <a href="#/payout" data-sales-return>승인과 회계 전달</a>에서 처리 결과를 기록할 수 있습니다.</p>
  <p id="erp-error" class="note warn" role="alert" hidden></p>
  <section id="erp-content" class="erp-content" aria-live="polite" aria-label="수신함 내용"><p class="muted">작업공간을 불러오는 중입니다.</p></section>`;

function setTab(erp, focus = false) {
  document.body.classList.toggle('erp-tab', erp);
  salesTab.setAttribute('aria-selected', String(!erp)); salesTab.tabIndex = erp ? -1 : 0;
  erpTab.setAttribute('aria-selected', String(erp)); erpTab.tabIndex = erp ? 0 : -1;
  if (focus) (erp ? erpTab : salesTab).focus();
}
panel.addEventListener('click', (event) => {
  if (event.target.closest('[data-sales-return], [data-review-return]')) {
    setTab(false);
    $('#view').focus();
  }
});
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
function visible() { return document.visibilityState === 'visible'; }
let last = [];
function stop(message) { stopped = true; clearInterval(timer); timer = null; $('#erp-content').innerHTML = `<p class="note">${esc(message)}</p>`; }
function money(n) { return `${Number(n).toLocaleString('ko-KR')}원`; }
function render(items) {
  last = items;
  updateBadge(items.filter((x) => !x.received_at).length);
  $('#erp-content').innerHTML = items.length ? items.map((x) => `<article class="erp-item" data-id="${esc(x.request_id)}"><h3>${x.received_at ? '' : '<span class="erp-new">수신 대기</span> '}${esc(x.unit_name)} <span class="ref" data-ref="code">${esc(x.unit_id)}</span></h3>
    <p><b>합산액</b> ${money(x.total_krw)}, <b>필요 승인</b> ${esc(x.required)}</p><p><b>상태</b> ${esc(x.status)}, <b>ERP ${esc(x.receipt_status)}</b> ${x.received_at ? `<b>수신 시각</b> ${esc(String(x.received_at).replace('T', ' ').slice(0, 16))}` : ''}, <b>인계 시각</b> ${esc(String(x.handed_off_at).replace('T', ' ').slice(0, 16))}</p>
    ${x.stale_reason ? '<p class="note warn">판정 변경으로 수신 불가, 영업지원팀 재요청 필요</p>' : ''}
    ${x.account_recheck ? '<p class="note warn">인계 뒤 정산계좌 정황 발생으로 수신 불가, 회계 반려 후 재확인 필요</p>' : ''}
    ${x.review_open ? (window.W07.needsPostReview(x.request_id)
      ? `<p class="note warn">ERP 수신 불가 — <a href="#/issues/${esc(x.request_id)}" data-review-return>2. 확인과 소명 요청</a>에서 ‘과거 승인권한 불일치’ 항목에 사후 검토 근거를 기록하세요.</p>`
      : '<p class="note warn">ERP 수신 불가 — <a href="#/issues" data-review-return>2. 확인과 소명 요청</a>에서 미해결 항목을 확인하세요.</p>') : ''}
    ${x.account_check_note ? `<p><b>인계 전 계좌 확인</b> ${esc(x.account_check_note)}</p>` : ''}
    ${x.can_receive ? `<p><button type="button" data-receive="${esc(x.request_id)}">ERP 수신 완료 기록</button></p>` : ''}
    <p>수취 내역</p><div class="erp-table-wrap"><table><thead><tr><th>상호</th><th class="ref" data-ref="code">장려금</th><th class="num">금액</th><th>지급 예정 계좌(요청 당시 등록 정산계좌)</th></tr></thead><tbody>${x.payees.map((p) => `<tr><td>${esc(p.name)} <span class="ref" data-ref="code">${esc(p.agency_id)}</span></td><td class="ref" data-ref="code">${esc(p.rebate_id)}</td><td class="num">${money(p.amount_krw)}</td><td>${esc(p.account)}</td></tr>`).join('')}</tbody></table></div></article>`).join('') : '<p>아직 인계된 요청이 없습니다. 영업지원에서 승인과 계좌 확인을 마치면 여기에 표시됩니다.</p>';
}
async function poll() {
  if (busy || stopped || (!visible() && panel.hidden) || !session || !window.W07) return;
  const sid = window.W07.sid();
  if (!sid || sid !== session.sid) return;
  busy = true;
  try {
    const r = await fetch('/api/accounting/inbox', { headers: { 'x-session-id': sid }, cache: 'no-store' });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      if (r.status === 404) { $('#erp-content').innerHTML = '<p class="note">수신함을 불러올 수 없습니다(서버 준비 중)</p>'; return; }
      if (r.status === 401 || data.code === 'NO_SESSION') return stop('작업공간을 확인할 수 없습니다. 다시 연결해 주세요.');
      $('#erp-content').innerHTML = `<p class="note">수신함 조회 실패: ${esc(data.reason || r.status)}. 수신함을 눌러 다시 조회하세요.</p>`; return;
    }
    if (sid !== session?.sid) return;
    render(data.items || []);
  } catch { $('#erp-content').innerHTML = '<p class="note">수신함 연결을 확인할 수 없습니다. 다시 시도합니다.</p>'; }
  finally { busy = false; }
}
function resetSession(detail = {}) {
  clearInterval(timer); timer = null; stopped = false; busy = false;
  const w = window.W07;
  const sid = detail.sid || w?.sid?.();
  session = sid ? { sid } : null;
  const enabled = Boolean(session);
  openButton.hidden = !enabled; panel.hidden = true; document.body.classList.remove('erp-split');
  openButton.setAttribute('aria-expanded', 'false'); updateBadge(0); setTab(false);
  $('#erp-error').hidden = true;
  $('#erp-content').innerHTML = enabled ? '<p class="muted">수신함을 여세요.</p>' : '<p class="muted">작업공간을 불러오는 중입니다.</p>';
  if (enabled) { timer = setInterval(poll, 3000); if (visible()) poll(); }
}
openButton.addEventListener('click', () => {
  const open = panel.hidden;
  panel.hidden = !open; document.body.classList.toggle('erp-split', open);
  openButton.setAttribute('aria-expanded', String(open));
  $('#erp-open').setAttribute('aria-expanded', String(open));
  if (open) { setTab(true); poll(); } else setTab(false);
  updateBadge(last.filter((x) => !x.received_at).length);
});
document.querySelector('[data-menu="inbox"]').addEventListener('click', poll);
$('#erp-content').addEventListener('click', async (e) => {
  const id = e.target.closest('[data-receive]')?.dataset.receive;
  if (!id || busy || !session) return;
  const sid = session.sid; busy = true;
  try {
    const r = await fetch(`/api/accounting/inbox/${id}/receive`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-session-id': sid }, body: '{}' });
    const data = await r.json();
    if (!r.ok) { $('#erp-error').textContent = data.reason || '수신을 완료하지 못했습니다.'; $('#erp-error').hidden = false; return; }
    $('#erp-error').hidden = true;
    document.dispatchEvent(new CustomEvent('w07:erp-received'));
  } catch { $('#erp-error').textContent = '수신 결과를 확인할 수 없습니다. 다시 조회하세요.'; $('#erp-error').hidden = false; }
  finally { busy = false; poll(); }
});
document.addEventListener('w07:session', (e) => resetSession(e.detail || {}));
document.addEventListener('visibilitychange', () => { if (visible()) poll(); });
narrow.addEventListener('change', () => { if (narrow.matches && document.body.classList.contains('erp-split')) setTab(false); });
if (window.W07) resetSession();
