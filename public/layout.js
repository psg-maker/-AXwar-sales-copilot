// 메뉴와 도구는 화면 너비가 달라져도 같은 요소와 이벤트를 유지한다.
const compact = matchMedia('(max-width: 899px)');
const menu = document.querySelector('#mobile-menu');
const toggle = document.querySelector('#menu-toggle');
const parts = ['#sales-menu', '.top > .muted', '#conn', '#refs-toggle', '.demo-menu'].map((selector) => {
  const node = document.querySelector(selector);
  const slot = document.createComment(selector);
  node.before(slot);
  return { node, slot };
});
function closeMenu() {
  toggle.setAttribute('aria-expanded', 'false');
  document.querySelector('.demo-menu').open = false;
}
function placeMenu() {
  closeMenu();
  for (const { node, slot } of parts) {
    if (compact.matches) menu.append(node);
    else slot.after(node);
  }
}
placeMenu();
compact.addEventListener('change', placeMenu);
document.addEventListener('click', (event) => {
  if (!compact.matches || toggle.contains(event.target)) return;
  if (event.target.closest('#sales-menu a') && document.body.classList.contains('erp-tab')) document.querySelector('#sales-tab').click();
  if (!menu.contains(event.target) || event.target.closest('a, #demo-run, [data-reset]')) closeMenu();
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && toggle.getAttribute('aria-expanded') === 'true') {
    closeMenu();
    toggle.focus();
  }
});
const input = document.querySelector('#action-field');
input.closest('dialog').addEventListener('close', () => input.setCustomValidity(''));
input.addEventListener('input', () => input.setCustomValidity(input.value.trim() ? '' : '내용을 입력하세요.'));

// 검색 결과, ERP 새로고침, 코파일럿 답변에도 같은 표 머리글을 붙인다.
function labelRows(table) {
  const headings = table.tHead?.rows[0]?.cells;
  if (!headings) return;
  for (const body of table.tBodies) {
    for (const row of body.rows) {
      for (const cell of row.cells) {
        if (cell.colSpan === 1) cell.dataset.heading = headings[cell.cellIndex]?.textContent.trim() || '';
      }
    }
  }
}
new MutationObserver((changes) => {
  for (const change of changes) {
    for (const node of change.addedNodes) {
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      if (node.matches('table')) labelRows(node);
      node.querySelectorAll('table').forEach(labelRows);
    }
  }
}).observe(document.querySelector('.workspace'), { childList: true, subtree: true });
