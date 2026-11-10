// 규칙 자체 점검: node scripts/test-rules.mjs (먼저 node scripts/build-data.mjs)
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { requiredApprover, relatedGroups, monthlyChecks, depositFlags, TEAM, EXEC } from '../public/rules.js';

const d = JSON.parse(readFileSync(new URL('../server/data/w07.json', import.meta.url), 'utf8'));

// 경계: 2,000,000 이하 팀 전결 / 2,000,001 초과 임원
assert.equal(requiredApprover(2_000_000), TEAM);
assert.equal(requiredApprover(2_000_001), EXEC);

// 전이 연결: D-011–D-024(대표자+주소), D-011–D-037(대표자+계좌) → 한 그룹
const { groupOf } = relatedGroups(d.agencies);
const g = groupOf.get('D-024');
assert.deepEqual(g.members, ['D-011', 'D-024', 'D-037']);

// 1~5월 15건 22,238,349원, 매월 임원 승인 대상인데 팀 승인 기록
const checks = monthlyChecks(d.agencies, d.rebates).filter((c) => c.unit_id === g.group_id);
const janToMay = checks.filter((c) => c.period_ym <= '2026-05');
assert.equal(janToMay.reduce((s, c) => s + c.rows.length, 0), 15);
assert.equal(janToMay.reduce((s, c) => s + c.total_krw, 0), 22_238_349);
assert.ok(janToMay.every((c) => c.required === EXEC && c.mismatch));

// 6월 3건 3,888,097원 미지급
const june = checks.find((c) => c.period_ym === '2026-06');
assert.equal(june.total_krw, 3_888_097);
assert.equal(june.pending_count, 3);

// D-024 회수 DP-00013·00014는 D-011·D-037 등록계좌
const flags = depositFlags(d.agencies, d.deposits).filter((f) => f.agency_id === 'D-024');
assert.deepEqual(flags.map((f) => f.deposit_id), ['DP-00013', 'DP-00014']);
assert.deepEqual(flags[0].account_owners, ['D-011', 'D-037']);

console.log('rules OK');

// 지급 요청 상태 전이
const { transition, blockedRebateIds } = await import('../public/rules.js');
const base = { status: '작성됨', required: EXEC, rebate_ids: ['RB-00054'], history: [] };
assert.throws(() => transition(base, 'team_approve'), /영업임원 승인 대상/); // 임원 대상은 팀 승인 불가
assert.throws(() => transition(base, 'handoff'), /작성됨 상태/); // 승인 전 회계 인계 불가
const sent = transition(base, 'submit_exec', { at: 't1' });
assert.throws(() => transition(sent, 'exec_reject', { at: 't2' }), /반려 사유/);
const rej = transition(sent, 'exec_reject', { at: 't2', note: '소명 필요' });
assert.throws(() => transition(rej, 'handoff'), /반려 상태/); // 반려 건 회계 인계 불가
assert.equal(blockedRebateIds([rej]).size, 1); // 반려 건도 새 요청에 다시 담을 수 없음(같은 요청 재상신)
const ok = transition(transition(rej, 'submit_exec', { at: 't3' }), 'exec_approve', { at: 't4' });
const done = transition(ok, 'handoff', { at: 't5' });
assert.throws(() => transition(done, 'handoff'), /회계 인계 상태/); // 중복 인계 불가
assert.equal(done.history.length, 5);
const team = { status: '작성됨', required: TEAM, rebate_ids: ['RB-00006'], history: [] };
assert.throws(() => transition(team, 'submit_exec'), /영업지원팀 승인 대상/);
assert.equal(transition(team, 'team_approve', { at: 't' }).status, '승인');
assert.ok(blockedRebateIds([team]).has('RB-00006'));
console.log('transitions OK');

// 소명 대기·내부 검토 (사용자 결정: 회신 전 상신 금지, 내부 검토 권장)
const { initialStatus } = await import('../public/rules.js');
assert.equal(initialStatus({ past_mismatch: ['2026-01'], deposit_flags: [] }), '소명 대기');
assert.equal(initialStatus({ past_mismatch: [], deposit_flags: [] }), '작성됨');
const hold = { status: '소명 대기', required: EXEC, rebate_ids: [], history: [] };
assert.throws(() => transition(hold, 'submit_exec'), /소명 대기 상태/); // 회신 전 상신 금지
assert.throws(() => transition(hold, 'receive_reply'), /회신 내용 요약/);
const replied = transition(hold, 'receive_reply', { at: 'a', note: '주소 공유: 동일 건물 임차' });
const skip = transition(replied, 'submit_exec', { at: 'b' });
assert.match(skip.history.at(-1).note, /내부 검토 생략/); // 생략은 허용하되 기록
const reviewed = transition(replied, 'internal_review', { at: 'c', note: '증빙 확인' });
assert.doesNotMatch(transition(reviewed, 'submit_exec', { at: 'd' }).history.at(-1).note, /생략/);
const back = transition(transition(skip, 'exec_reject', { at: 'e', note: '계좌 증빙 부족' }), 'request_more', { at: 'f', note: '계좌 사용 동의서' });
assert.equal(back.status, '소명 대기');
console.log('explanation flow OK');

// 거래처 정보 변경 → 관련자 재계산 → 요청 재검토
const { applyChanges, staleReason } = await import('../public/rules.js');
const chg = [{ agency_id: 'D-037', field: 'bank_account_no', new_value: '신한 000-00-000001', effective_date: '2026-07-01', recorded_at: '2026-07-01T09:00' }];
const future = [{ ...chg[0], effective_date: '2026-08-01' }];
assert.equal(applyChanges(d.agencies, future, '2026-07-01').find((a) => a.agency_id === 'D-037').bank_account_no, '국민 412-27-556310'); // 미래 적용분은 아직 반영 안 함
const eff = applyChanges(d.agencies, chg, '2026-07-01');
assert.equal(d.agencies.find((a) => a.agency_id === 'D-037').bank_account_no, '국민 412-27-556310'); // 원본 불변
const g2 = relatedGroups(eff).groupOf.get('D-011');
assert.deepEqual(g2.members, ['D-011', 'D-024']); // D-037은 대표자 1개만 일치 → 그룹 이탈
const c2 = monthlyChecks(eff, d.rebates);
const juneG = c2.find((c) => c.unit_id === g2.group_id && c.period_ym === '2026-06');
assert.equal(juneG.total_krw, 1_373_515 + 1_189_046); // 2,562,561 → 여전히 임원 승인(결론 유지)
assert.equal(juneG.required, EXEC);
assert.equal(c2.find((c) => c.unit_id === 'D-037' && c.period_ym === '2026-06').required, TEAM);
const oldReq = { rebate_ids: ['RB-00054', 'RB-00120', 'RB-00180'], members: ['D-011', 'D-024', 'D-037'], total_krw: 3_888_097, required: EXEC };
assert.match(staleReason(oldReq, c2), /2개 단위/);
assert.equal(staleReason(oldReq, monthlyChecks(d.agencies, d.rebates)), '');
const recheck = transition({ status: '임원 승인 대기', required: EXEC, history: [] }, 'flag_recheck', { at: 'x', note: '정보 변경' });
assert.throws(() => transition(recheck, 'exec_approve'), /재검토 필요 상태/); // 재검토 중 승인 불가
assert.throws(() => transition({ status: '회계 인계', history: [] }, 'flag_recheck', { note: 'x' }), /회계 인계 상태/);
const cancelled = transition(recheck, 'withdraw', { at: 'y', note: '새 판정으로 재작성' });
assert.equal(blockedRebateIds([{ ...cancelled, rebate_ids: ['RB-00054'] }]).size, 0); // 취소되면 다시 요청 가능
console.log('change history OK');

// Q1~Q4 (W07_DECISIONS.md)
const R = await import('../public/rules.js');
// Q1 원인 후보는 원본 구조에서 둘 다 근거가 있음
assert.deepEqual(R.causeHints(d.agencies, d.rebates).map((h) => h.cause), ['자료 분산', '승인 단위']);
// Q2 G-011 정황별 증빙: 주소·계좌·대표자·회수계좌·과거 불일치
const snapG = { group_links: relatedGroups(d.agencies).groupOf.get('D-011').links, deposit_flags: [{}], past_mismatch: ['2026-01'] };
const ev = R.requiredEvidence(snapG);
assert.deepEqual([...new Set(ev.map((e) => e.kind))], ['address', 'account', 'rep', 'deposit', 'past']);
const holdEv = { status: '소명 대기', required: EXEC, history: [], evidence: ev };
assert.throws(() => transition(holdEv, 'receive_reply', { note: '회신' }), /필수 증빙 8건/);
const allIn = { ...holdEv, evidence: ev.map((e) => ({ ...e, status: '받음' })) };
assert.equal(transition(allIn, 'receive_reply', { note: '회신' }).status, '회신 확인');
assert.throws(() => transition({ ...holdEv, evidence: ev.map((e, i) => ({ ...e, status: i ? '받음' : '불충분' })) }, 'receive_reply', { note: 'x' }), /1건/);
// Q3 D-037 계좌 변경을 2026-03-01부터 소급 → 3~5월 지급분 구성 변경 건 사후 검토, 1~2월은 제외
const before = monthlyChecks(d.agencies, d.rebates);
const after = monthlyChecks(applyChanges(d.agencies, [{ ...chg[0], effective_date: '2026-03-01' }], '2026-07-01'), d.rebates);
const pr = R.postReview(before, after, '2026-03');
assert.deepEqual([...new Set(pr.map((x) => x.period_ym))], ['2026-03', '2026-04', '2026-05']);
assert.equal(pr.length, 9); // 3개월 × 3개 거래처(구성 변경)
assert.ok(pr.filter((x) => x.agency_id === 'D-037').every((x) => !x.mismatch_now)); // D-037 단독이면 팀 승인 기록이 규정과 맞음
assert.ok(pr.filter((x) => x.agency_id !== 'D-037').every((x) => x.mismatch_now)); // D-011·D-024는 여전히 임원 대상
// Q4 수취계좌 경고: D-011·D-037 같은 계좌, D-024 회수 기록에서 관측
const pw = R.payeeWarnings([{ agency_id: 'D-011', account: '국민 412-27-556310' }, { agency_id: 'D-024', account: '하나 233-91-004417' }, { agency_id: 'D-037', account: '국민 412-27-556310' }], d.agencies, d.deposits);
assert.ok(pw.some((x) => /D-011: 수취계좌가 D-037의 등록계좌와 같음/.test(x)));
assert.ok(pw.some((x) => /회수\) 기록에서 관측됨 DP-00013/.test(x)));
assert.ok(pw.some((x) => /같은 요청 안에서/.test(x)));
assert.ok(!pw.some((x) => x.startsWith("D-024:"))); // D-024 자기 계좌는 경고 없음
// Q4 모의 결과: 처리 기록은 한 번, 실패는 재처리 후 재인계
const hand = { status: '회계 인계', required: TEAM, history: [] };
const paid = transition(hand, 'mock_paid', { at: 'p' });
assert.throws(() => transition(paid, 'mock_paid'), /지급 처리 기록\(모의\) 상태/);
const failed = transition(hand, 'mock_failed', { at: 'f', note: '계좌 오류' });
assert.equal(transition(transition(failed, 'reprocess', { at: 'r', note: '계좌 재확인' }), 'handoff', { at: 'h' }).status, '회계 인계');
assert.throws(() => transition(paid, 'flag_recheck', { note: 'x' }), /상태에서는/);
console.log('decisions Q1-Q4 OK');

// 코파일럿 문장 검증: 날짜·ID·금액·건수를 종류별로 서버 사실과 대조(실제 응답 2건은 경고 없음)
const { checkClaims } = await import('../public/explain.js');
const factsT = { target: '2026-06 귀속분', as_of: '2026-07-01', sources: ['가정: 기준일 2026-07-01'], facts: [
  { label: '지급 대기 건수', value: '40건' }, { label: '지급 대기 합계', value: '37,159,812원' }, { label: '팀 자체 승인 가능', value: '37건' },
  { label: '승인 기준', value: '2,000,000원 이하 영업지원팀 / 초과 영업임원' }, { label: '임원 승인 필요 G-011', value: 'D-011·D-024·D-037 3건 합계 3,888,097원' }] };
assert.deepEqual(checkClaims('이번 달 지급 대상은 **2026년 6월 귀속분**이며, 기준일 2026년 7월 1일 현재 미지급 건입니다. 지급 대기 40건, 합계 37,159,812원, 37건은 팀 자체 승인, D-011·D-024·D-037 3건은 합계 3,888,097원으로 200만 원을 넘어 임원 승인 필요.', factsT), []);
assert.deepEqual(checkClaims('3곳이 묶여 있습니다.', factsT), []);
assert.deepEqual(checkClaims('합계 9,999,999원', factsT), [{ type: '금액', text: '9,999,999원' }]);
assert.deepEqual(checkClaims('2026년 8월분', factsT), [{ type: '날짜', text: '2026년 8월' }]);
assert.deepEqual(checkClaims('기준일 2026년 7월 2일', factsT), [{ type: '날짜', text: '2026년 7월 2일' }]);
assert.deepEqual(checkClaims('D-099 포함', factsT), [{ type: '거래처·그룹 ID', text: 'D-099' }]);
assert.deepEqual(checkClaims('PR-007 요청', factsT), [{ type: '문서 ID', text: 'PR-007' }]);
assert.deepEqual(checkClaims('41건 대기', factsT), [{ type: '건수', text: '41건' }]);
console.log('copilot claim check OK');

// AI 답변 Markdown: 허용 표기만 태그로, HTML·스크립트는 글자로(XSS 방지)
const { renderMarkdown } = await import('../public/markdown.js');
assert.equal(renderMarkdown('지급 대기는 **40건**입니다.'), '<p>지급 대기는 <strong>40건</strong>입니다.</p>');
assert.equal(renderMarkdown('<img src=x onerror=alert(1)> **<script>alert(1)</script>**'), '<p>&lt;img src=x onerror=alert(1)&gt; <strong>&lt;script&gt;alert(1)&lt;/script&gt;</strong></p>');
assert.equal(renderMarkdown('[링크](javascript:alert(1))'), '<p>[링크](javascript:alert(1))</p>');
assert.equal(renderMarkdown('- 하나\n- **둘**'), '<ul><li>하나</li><li><strong>둘</strong></li></ul>');
assert.equal(renderMarkdown('첫째입니다. 둘째입니다. 셋째입니다.').split('<p>').length - 1, 2);
assert.ok(!/<(?!\/?(p|ul|ol|li|strong|em|code)>)/.test(renderMarkdown('" onmouseover="x" *a* `b` <b>c</b>')));
console.log('markdown safe OK');
