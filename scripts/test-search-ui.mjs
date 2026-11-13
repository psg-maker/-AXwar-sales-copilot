// Synthetic composition checks node lifetime and filtering; real OS IME needs browser QA.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const handlers = {};
let replacements = 0;
const input = { id: 'q', dataset: {}, value: '', selectionStart: 0, selectionEnd: 0, focus() {}, setSelectionRange() {} };
const results = { innerHTML: '' };
const view = { set innerHTML(value) { replacements++; }, get innerHTML() { return ''; } };
const agencies = [
  { agency_id: 'D-001', agency_name: '금강상사', representative_name: '박상현' },
  { agency_id: 'D-024', agency_name: '성일상사24', representative_name: 'Kim' },
];
const context = vm.createContext({
  document: { activeElement: input, addEventListener(type, fn) { (handlers[type] ||= []).push(fn); } },
  $: (s) => s === '#q' ? input : s === '#view' ? view : results,
  AG: agencies, D: { rebates: [] }, THIS_MONTH: '2026-06', CHECKS: [], G: { groupOf: new Map() },
  unitOf: (id) => id, groupMembers: (id) => [id], agency: (id) => agencies.find((a) => a.agency_id === id),
  agencyNames: (ids) => ids.join('·'), linkReason: () => '같은 대표자·주소',
  esc: String, agn: (id) => id, tag: () => '', codeNote: String, mgmtTabs: () => '', EXEC: '영업임원',
});
vm.runInContext("let LAST_Q = '';\n" + source.slice(source.indexOf('function agenciesView('), source.indexOf('\nfunction agencyView(')) + '\n' +
  source.slice(source.indexOf("document.addEventListener('compositionstart'" ) >= 0 ? source.indexOf("document.addEventListener('compositionstart'") : source.indexOf("document.addEventListener('input'"), source.indexOf('// ---------- 코파일럿: 서버')), context);
function fire(type, value, extra = {}) {
  input.value = value;
  input.selectionStart = input.selectionEnd = value.length;
  for (const fn of handlers[type] || []) fn({ target: input, ...extra });
  assert.equal(replacements, 0, 'search must keep the actual focused input node connected');
  assert.equal(input.selectionStart, value.length, 'search must not move the caret');
}
for (const query of ['박상현', '금강상사', '성일상사24']) {
  fire('compositionstart', '');
  const before = results.innerHTML;
  for (let i = 1; i <= query.length; i++) {
    fire('input', query.slice(0, i), { isComposing: true });
    assert.equal(results.innerHTML, before, 'do not redraw during composition');
  }
  fire('compositionend', query);
  fire('input', query, { isComposing: false });
  assert.ok(results.innerHTML.includes(query === '성일상사24' ? 'D-024' : 'D-001'));
  for (let i = query.length - 1; i >= 0; i--) fire('input', query.slice(0, i));
  fire('input', query);
}
for (const query of ['Kim', 'D-024', 'not-found', '']) {
  fire('input', query);
  assert.equal(results.innerHTML.includes('D-024'), query !== 'not-found');
}
assert.equal(vm.runInContext('LAST_Q', context), '', 'clearing search updates saved filter');
assert.ok(results.innerHTML.includes('D-001'));
// A match inside a related group must still show the complete group, as before.
context.unitOf = () => 'G-001';
context.groupMembers = () => agencies.map((a) => a.agency_id);
fire('input', '박상현');
assert.ok(results.innerHTML.includes('D-001') && results.innerHTML.includes('D-024'));
input.selectionStart = input.selectionEnd = 1;
for (const fn of handlers.input) fn({ target: input });
assert.equal(input.selectionStart, 1, 'editing in the middle must keep the caret');
assert.equal(replacements, 0);
console.log('search UI OK: persistent input, composition, fast typing, deletion, reentry, name/representative/code/English filters');
