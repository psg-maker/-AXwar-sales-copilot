// 패널의 실제 이벤트 코드를 실행한다. DOM/CSS의 시각 검증은 별도 브라우저 확인이 필요하다.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const controller = source.slice(source.indexOf('// 코파일럿: 화면 크기')).split('\nroute();')[0];
function panel(width, saved = {}, blocked = false) {
  const nodes = new Map();
  const element = (id) => {
    if (!nodes.has(id)) nodes.set(id, { attrs: {}, handlers: {}, style: { setProperty(k, v) { this[k] = v; } },
      getAttribute(k) { return this.attrs[k]; }, setAttribute(k, v) { this.attrs[k] = String(v); }, addEventListener(k, f) { this.handlers[k] = f; },
      focus() { doc.activeElement = this; }, setPointerCapture() {}, getBoundingClientRect() { return { right: width, width: 380 }; },
      querySelectorAll() { return [element('#cp-close'), element('#cp-input')]; }, offsetParent: {}, scrollHeight: 100 });
    return nodes.get(id);
  };
  const classes = new Set(), globals = {}, media = [];
  const body = { classList: { contains: (c) => classes.has(c), toggle(c, on) { if (on) classes.add(c); else classes.delete(c); } } };
  const doc = { body, documentElement: element('html'), activeElement: null, querySelectorAll: () => [element('.mainwrap')] };
  const context = vm.createContext({ document: doc, $: element, innerWidth: width, Number, Math,
    localStorage: { getItem(k) { if (blocked) throw Error('denied'); return saved[k] ?? null; }, setItem(k, v) { if (blocked) throw Error('denied'); saved[k] = v; } },
    matchMedia(q) { const m = { matches: q.includes('max-width') ? width <= 899 : width >= 1200, addEventListener(k, f) { this.change = f; } }; media.push(m); return m; },
    addEventListener(k, f) { globals[k] = f; }, MutationObserver: class { constructor(f) { globals.mutation = f; } observe() {} } });
  vm.runInContext(controller, context);
  const event = (id, type, extra = {}) => { const e = { preventDefault() { this.prevented = true; }, ...extra }; element(id).handlers[type]?.(e); return e; };
  return { element, classes, saved, globals, event, doc, media };
}
for (const width of [1440, 1280, 1000, 375]) {
  const p = panel(width);
  assert.equal(p.classes.has('cp-closed'), width < 1200, `${width}: breakpoint default`);
  p.event('#cp-toggle', 'click'); p.event('#cp-close', 'click');
  assert.equal(p.saved['w07.cp.open'], 'off');
  assert.ok(panel(width, p.saved).classes.has('cp-closed'), 'collapsed preference survives reload');
}
const p = panel(1440);
assert.equal(p.element('#cp-resize').attrs['aria-valuenow'], '380');
p.event('#cp-resize', 'keydown', { key: 'ArrowLeft' });
assert.equal(p.element('#cp-resize').attrs['aria-valuenow'], '404');
p.event('#cp-resize', 'keydown', { key: 'ArrowRight' });
assert.equal(p.element('#cp-resize').attrs['aria-valuenow'], '380');
p.event('#cp-resize', 'pointerdown', { button: 0, pointerId: 1, clientX: 1060 });
p.event('#cp-resize', 'pointermove', { pointerId: 1, clientX: 800 });
p.event('#cp-resize', 'pointerup', { pointerId: 1 });
assert.equal(p.element('#cp-resize').attrs['aria-valuenow'], '640');
assert.equal(panel(1440, p.saved).element('#cp-resize').attrs['aria-valuenow'], '640');
for (const [value, expected] of [['9999', '720'], ['10', '320'], ['bad', '380']]) assert.equal(panel(1440, { 'w07.cp.width': value }).element('#cp-resize').attrs['aria-valuenow'], expected);
p.classes.add('erp-split'); p.globals.mutation();
assert.equal(p.classes.has('cp-closed'), true, 'opening ERP automatically collapses copilot');
p.globals.mutation();
assert.equal(p.classes.has('cp-closed'), true, 'unrelated class changes do not restore copilot');
p.classes.delete('erp-split'); p.globals.mutation();
assert.equal(p.classes.has('cp-closed'), false, 'closing ERP restores previous open state');
assert.equal(p.element('#cp-resize').attrs['aria-valuenow'], '640');
for (const width of [1440, 1280, 1000, 375]) {
  const erp = panel(width);
  const wasClosed = erp.classes.has('cp-closed');
  erp.classes.add('erp-split'); erp.globals.mutation();
  assert.equal(erp.classes.has('cp-closed'), true);
  erp.classes.delete('erp-split'); erp.globals.mutation();
  assert.equal(erp.classes.has('cp-closed'), wasClosed, `${width}: ERP restores previous state`);
  erp.classes.add('erp-split'); erp.globals.mutation();
  erp.event('#cp-toggle', 'click'); erp.globals.mutation();
  assert.equal(erp.classes.has('cp-closed'), false, 'user can reopen copilot while ERP remains open');
  erp.classes.delete('erp-split'); erp.globals.mutation();
  assert.equal(erp.classes.has('cp-closed'), false, 'manual choice during ERP persists');
}
assert.equal(p.event('#copilot', 'keydown', { key: 'Tab' }).prevented, undefined, 'desktop has no focus trap');
const mobile = panel(375);
mobile.event('#cp-toggle', 'click'); mobile.doc.activeElement = mobile.element('#cp-input');
assert.equal(mobile.event('#copilot', 'keydown', { key: 'Tab' }).prevented, true, 'mobile wraps focus');
assert.equal(mobile.element('.mainwrap').inert, true);
assert.doesNotThrow(() => { const denied = panel(1440, {}, true); denied.event('#cp-close', 'click'); denied.event('#cp-resize', 'keydown', { key: 'ArrowLeft' }); }, 'storage unavailable');
const responsive = panel(1000);
responsive.media[1].matches = true; responsive.media[1].change();
assert.equal(responsive.classes.has('cp-closed'), false, 'first desktop visit opens the panel');
responsive.event('#cp-close', 'click'); responsive.media[1].change();
assert.equal(responsive.classes.has('cp-closed'), true, 'breakpoint changes respect a saved choice');
assert.match(readFileSync(new URL('../public/index.html', import.meta.url), 'utf8'), /role="separator"[^>]*aria-orientation="vertical"/);

// 실제 DOM 대신 텍스트 노드만 제공해 공통 코드 숨김 함수의 결과를 검증한다.
const texts = [
  { tag: 'p', data: '이미 인계된 요청: PR-001(구성 D-034 → G-011), DP-00013 RB-00001 CH-001 CS-001' },
  { tag: 'pre', data: '저장된 요청서 성일상사24(D-024)' },
  { tag: 'textarea', data: '사용자 입력 D-024' },
];
for (const n of texts) {
  n.parentElement = { closest: (skip) => skip.split(', ').includes(n.tag) };
  n.replaceWith = (frag) => { n.result = frag.parts; };
}
const refs = vm.createContext({ NodeFilter: { SHOW_TEXT: 4, FILTER_REJECT: 2, FILTER_ACCEPT: 1, FILTER_SKIP: 3 }, document: {
  createTreeWalker(root, type, filter) { const accepted = texts.filter((n) => filter.acceptNode(n) === 1); let i = 0; return { nextNode() { this.currentNode = accepted[i++]; return this.currentNode; } }; },
  createDocumentFragment: () => ({ parts: [], append(...parts) { this.parts.push(...parts); } }),
  createElement: () => ({ dataset: {} }),
} });
vm.runInContext(source.slice(source.indexOf('const CODE ='), source.indexOf('// 거래처·지급 관리:')) + '\nwrapRefs({});', refs);
for (const n of texts.slice(0, 2)) {
  assert.doesNotMatch(n.result.filter((s) => typeof s === 'string').join(''), /\b(D|G|PR|DP|RB|CH|CS)-\d+/, '근거 표시가 꺼지면 일반 문장·요청서의 코드 노출 0');
  assert.equal(n.result.map((s) => typeof s === 'string' ? s : s.textContent).join(''), n.data, '근거 표시를 켜면 전체 원문 복원');
}
assert.equal(texts[2].result, undefined, '편집 중인 사용자 입력은 변경하지 않음');
console.log('copilot UI OK: defaults, persistence, drag, keyboard, bounds, ERP, mobile focus, blocked storage');
