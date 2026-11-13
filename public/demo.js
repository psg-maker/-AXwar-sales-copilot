// 원클릭 자동 시연 = 자동 테스트. 시연 전용 작업공간에서 실제 API를 호출하고 기대값과 비교해 단계마다 PASS/FAIL을 표시한다.
// 이 파일은 '입력'과 '기대값'만 갖는다. 관련자 판정·합산·승인권한·상태 전이는 서버(public/rules.js + server/workflow.js)가 한다.
// 사람 작업공간(localStorage의 세션 ID)은 건드리지 않는다. 시연 세션 ID는 이 모듈 메모리에만 둔다(window.W07.demoStart).
// shortcut: 시연을 끝까지 돌리면 마지막 단계의 초기화로 그 작업공간이 비워지지만, 중단·실패한 회차의 기록은 남는다.
// 심사 기간에 시연을 수십 번 돌려 DB가 커지면 오래된 시연 세션을 지우는 정리 작업을 둔다.
const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const W = () => window.W07;
const call = (m, p, b) => W().api(m, p, b);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const krw = (n) => Number(n).toLocaleString('ko-KR') + '원';

const PAUSE_MS = 1600; // 영상 촬영용: 단계 사이 멈춤
const HOLD_MS = 4500; // 초기화 직전처럼 화면을 더 보여 줘야 하는 단계
const TAG_LABEL = { src: '원본', derived: '도출', assume: '가정', mock: '모의' };
// 초기화 비교에서 뺀 표: ai_logs는 AI 질의 감사 기록이라 보존하고(reset 대상 아님), sessions는 작업공간 행 자체다.
const EXCLUDED = 'ai_logs(AI 질의 기록) · sessions(작업공간 행)';

let running = false, paused = false, aborted = false, resumeStep = null, hud = null;
const stepMode = () => Boolean($('#demo-stepmode')?.checked);

// ---------- 서버 호출 도우미(모두 실제 API) ----------
const getState = async () => (await call('GET', '/api/state')).state;
const show = (st) => { W().applyState(st); W().route(); };
const reqOf = (st, id) => st.requests.find((r) => r.request_id === id) || {};
const unitCheck = (st, unitId) => st.checks.find((c) => c.unit_id === unitId && c.period_ym === st.this_month) || {};
const pendingCount = (st) => st.checks.filter((c) => c.period_ym === st.this_month).flatMap((c) => c.rows).filter((r) => r.approval_status === '미지급').length;

async function doAct(id, action, note) {
  const r = await call('POST', `/api/requests/${id}/actions`, { action, ...(note ? { note } : {}) });
  show(r.state);
  return r.state;
}
// 규칙이 막아야 하는 호출. 막히면 사유를, 통과하면 빈 문자열을 돌려준다.
async function blockedBy(fn) {
  try { await fn(); return ''; } catch (e) { return e.reason || e.message || '차단됨'; }
}
async function acceptAllEvidence(id) {
  let st = await getState();
  for (const e of reqOf(st, id).evidence || []) st = (await call('PATCH', `/api/requests/${id}/evidence/${e.id}`, { status: '받음' })).state;
  show(st);
  return st;
}
async function approveToHandoff(id, st) { // 승인 → (확장) 계좌 확인 대기 → 근거 입력 후 인계 → 사후 검토 → ERP 수신
  const holds = reqOf(st, id).handoff_hold || [];
  if (holds.length) st = await doAct(id, 'handoff', '통장 사본·계좌 사용 동의서로 공유 계좌 사유 확인(영업지원팀)');
  if (!reqOf(st, id).post_review) await call('POST', `/api/requests/${id}/post-review`, { note: '과거 승인 당시 합산·승인권한 경위 확인(영업지원팀)' });
  const inbox = await call('GET', '/api/accounting/inbox');
  const item = inbox.items.find((x) => x.request_id === id) || {};
  if (item.can_receive) st = (await call('POST', `/api/accounting/inbox/${id}/receive`, {})).state;
  else st = await getState();
  show(st);
  return { st, holds, item };
}

// ---------- 시나리오: 입력과 기대값만 ----------
function buildSteps(ctx) {
  return [
    // ===== 상황 1 · 정상 처리 =====
    { scene: '상황 1/3 · 정상 처리', title: '시연 전용 작업공간 확인', actor: '시스템 규칙', tag: 'src', hash: '#/',
      note: '시연은 사람 작업공간을 건드리지 않고 매번 새 작업공간에서 시작합니다.',
      run: async () => {
        const st = await getState();
        ctx.baseline = st; // '깨끗한 초기 상태' = 초기화 검증의 기준값
        return [['지급 요청', 0, st.requests.length], ['거래처 정보 변경', 0, st.changes.length],
          ['소명 요청서', 0, st.letters.length], ['6월 지급 대기 건수', 40, pendingCount(st)],
          ['지난 시연 기록 정리(사람 작업공간 제외)', '0개 이상', `${ctx.cleaned}개`, true]];
      } },
    { scene: '상황 1/3 · 정상 처리', title: '지급 요청 작성 · 대성상사1(단독, 정황 없음)', actor: '사람(담당자)', tag: 'derived', hash: '#/payout',
      run: async () => {
        const r = await call('POST', '/api/requests', { unit_ids: ['D-001'] });
        show(r.state);
        ctx.pr1 = r.result.created[0];
        const q = reqOf(r.state, ctx.pr1);
        return [['만들어진 요청', 1, r.result.created.length], ['월 합계', krw(988932), krw(q.total_krw)],
          ['필요 승인자(서버 판정)', '영업지원팀', q.required], ['상태', '작성됨', q.status]];
      } },
    { scene: '상황 1/3 · 정상 처리', title: '팀 승인 → 회계팀 자동 인계(나만의 확장)', actor: '사람(담당자)', tag: 'derived', hash: '#/payout',
      run: async () => {
        const st = await doAct(ctx.pr1, 'team_approve');
        const q = reqOf(st, ctx.pr1);
        return [['상태', '회계 인계', q.status], ['계좌 확인 대기 정황', '없음', q.handoff_hold?.length ? '있음' : '없음'],
          ['지급 예정 수취처', 1, (q.payees || []).length], ['처리 이력 마지막', 'handoff', q.history.at(-1).action]];
      } },
    { scene: '상황 1/3 · 정상 처리', title: '회계팀 ERP 수신 → 지급 처리 기록(모의)', actor: '모의 회신(회계팀)', tag: 'mock', hash: '#/payout',
      run: async () => {
        const inbox = await call('GET', '/api/accounting/inbox');
        const before = inbox.items.find((x) => x.request_id === ctx.pr1) || {};
        let st = (await call('POST', `/api/accounting/inbox/${ctx.pr1}/receive`, {})).state;
        show(st);
        st = await doAct(ctx.pr1, 'mock_paid');
        const q = reqOf(st, ctx.pr1);
        return [['수신 전 수신 가능', 'true', String(before.can_receive)], ['ERP 수신', '수신 완료', q.erp_receipt?.status],
          ['상태', '지급 처리 기록(모의)', q.status]];
      } },

    // ===== 상황 2 · 조건 변경 =====
    { scene: '상황 2/3 · 조건 변경', title: '변경 전 판단 · 한라인상사34와 금강상사41은 서로 남', actor: '시스템 규칙', tag: 'src', hash: '#/agencies',
      run: async () => {
        const r = await call('POST', '/api/requests', { unit_ids: ['D-034', 'D-041'] });
        show(r.state);
        ctx.old2 = r.result.created;
        const st = r.state;
        return [['만들어진 요청', 2, r.result.created.length],
          ['필요 승인자(2건 모두)', '영업지원팀·영업지원팀', ctx.old2.map((id) => reqOf(st, id).required).join('·')],
          ['관련자 그룹 포함 여부', '없음', st.groups.some((g) => g.members.includes('D-041')) ? '있음' : '없음']];
      } },
    { scene: '상황 2/3 · 조건 변경', title: '조건 변경 · 금강상사41 정산계좌를 한라인상사34와 같은 계좌로 신고(가정)', actor: '사람(담당자)', tag: 'assume', hash: '#/changes',
      note: '원본 CSV는 바꾸지 않습니다. 앱의 거래처 정보 변경 이력(master_changes)으로만 기록되는 가정 데이터입니다.',
      run: async () => {
        const r = await call('POST', '/api/changes', { agency_id: 'D-041', field: 'bank_account_no', new_value: '신한 971-13-131178',
          effective_date: '2026-06-15', changed_by: '영업지원팀', reason: '시연 가정: 정산계좌 변경 신고 접수' });
        show(r.state);
        const st = r.state, g = st.groups.find((x) => x.group_id === 'G-034');
        return [['관련자 그룹 생성', 'D-034·D-041', (g?.members || []).join('·')],
          ['묶인 근거', '대표자·정산계좌', [...new Set((g?.links || []).flatMap((l) => l.matched))].join('·')],
          ['그룹 6월 합계', krw(2255709), krw(unitCheck(st, 'G-034').total_krw)],
          ['진행 중 요청 재검토 전환', 2, r.result.impact.rechecked.length]];
      } },
    { scene: '상황 2/3 · 조건 변경', title: '재검토 요청 취소 → 새 판정으로 재작성(팀 → 임원)', actor: '사람(담당자)', tag: 'derived', hash: '#/payout',
      run: async () => {
        for (const id of ctx.old2) await doAct(id, 'withdraw', '정보 변경으로 판정이 달라져 취소');
        const r = await call('POST', '/api/requests', { unit_ids: ['G-034'] });
        show(r.state);
        ctx.pr2 = r.result.created[0];
        const q = reqOf(r.state, ctx.pr2);
        ctx.required2 = q.required;
        return [['필요 승인자(변경 전 → 후)', '영업지원팀 → 영업임원', `영업지원팀 → ${q.required}`],
          ['상태(정황 있어 소명 먼저)', '소명 대기', q.status], ['요청 합계', krw(2255709), krw(q.total_krw)],
          ['필요 증빙 생성', '1건 이상', `${(q.evidence || []).length}건`, (q.evidence || []).length >= 1]];
      } },
    { scene: '상황 2/3 · 조건 변경', title: 'AI 코파일럿 설명(판정은 서버, 설명만 AI)', actor: 'AI', tag: 'derived', hash: '#/payout',
      run: async () => {
        const r = await call('POST', '/api/copilot', { question: '금강상사41은 왜 임원 승인이 필요해?' });
        ctx.llmSource = r.source === 'llm' ? 'AI 응답' : '규칙 답변(폴백)';
        ctx.llmNote = r.fallback_reason || '';
        // PASS 판정은 AI 글 내용이 아니라 '설명 단계가 끝났는지'만 본다.
        return [['설명 단계 완료', '완료', r.ok && r.answer ? '완료' : '실패'],
          ['응답 경로', 'AI 응답 또는 규칙 답변(폴백)', ctx.llmSource, ['AI 응답', '규칙 답변(폴백)'].includes(ctx.llmSource)]];
      } },
    { scene: '상황 2/3 · 조건 변경', title: '증빙 접수 → 회신 확인 → 내부 검토', actor: '사람(담당자)', tag: 'mock', hash: '#/issues',
      run: async () => {
        let st = await acceptAllEvidence(ctx.pr2);
        st = await doAct(ctx.pr2, 'receive_reply', '계좌 공유 사유와 각 사업자 독립 운영 자료 접수(모의)');
        st = await doAct(ctx.pr2, 'internal_review', '확인: 통장 사본, 사업자 자료 / 의견: 합산·승인권한은 유지');
        const q = reqOf(st, ctx.pr2);
        return [['미접수 증빙', 0, (q.evidence || []).filter((e) => e.status !== '받음').length], ['상태', '내부 검토 완료', q.status]];
      } },
    { scene: '상황 2/3 · 조건 변경', title: '임원 상신 → 승인 → 계좌 정황으로 자동 인계 보류(나만의 확장)', actor: '사람(영업임원)', tag: 'derived', hash: '#/payout',
      run: async () => {
        let st = await doAct(ctx.pr2, 'submit_exec');
        st = await doAct(ctx.pr2, 'exec_approve');
        const q = reqOf(st, ctx.pr2);
        ctx.holds2 = q.handoff_hold || [];
        return [['상태(승인돼도 인계 전 멈춤)', '승인', q.status], ['계좌 확인 대기 정황', '있음', ctx.holds2.length ? '있음' : '없음'],
          ['상황 1과 달라진 점', '자동 인계 안 됨', q.status === '회계 인계' ? '자동 인계됨' : '자동 인계 안 됨']];
      } },
    { scene: '상황 2/3 · 조건 변경', title: '계좌 확인 근거 입력 → 회계 인계 → ERP 수신(다른 부서 영향)', actor: '모의 회신(회계팀)', tag: 'mock', hash: '#/payout',
      run: async () => {
        const { st, item } = await approveToHandoff(ctx.pr2, await getState());
        const q = reqOf(st, ctx.pr2);
        return [['상태', '회계 인계', q.status], ['ERP 수신', '수신 완료', q.erp_receipt?.status],
          ['회계팀이 보는 확인 근거', '있음', item.account_check_note || q.account_check?.note ? '있음' : '없음']];
      } },

    // ===== 상황 3 · 정보 부족·승인 거절 =====
    { scene: '상황 3/3 · 정보 부족·승인 거절', title: '박상현 대표 관련 3곳 지급 요청(원본 정황 있음)', actor: '시스템 규칙', tag: 'src', hash: '#/payout',
      run: async () => {
        const r = await call('POST', '/api/requests', { unit_ids: ['G-011'] });
        show(r.state);
        ctx.pr3 = r.result.created[0];
        const q = reqOf(r.state, ctx.pr3);
        return [['관련 거래처', 3, q.members.length], ['월 합계', krw(3888097), krw(q.total_krw)],
          ['필요 승인자', '영업임원', q.required], ['상태', '소명 대기', q.status]];
      } },
    { scene: '상황 3/3 · 정보 부족·승인 거절', title: '정보 부족 상태로 상신 시도 → 규칙이 막음', actor: '시스템 규칙', tag: 'derived', hash: '#/issues',
      run: async () => {
        const why = await blockedBy(() => call('POST', `/api/requests/${ctx.pr3}/actions`, { action: 'submit_exec' }));
        const why2 = await blockedBy(() => call('POST', `/api/accounting/inbox/${ctx.pr3}/receive`, {}));
        ctx.blockWhy = why;
        return [['임원 상신', '막힘', why ? '막힘' : '통과함'], ['회계 ERP 수신', '막힘', why2 ? '막힘' : '통과함']];
      } },
    { scene: '상황 3/3 · 정보 부족·승인 거절', title: '증빙 접수 → 내부 검토 → 임원 상신', actor: '사람(담당자)', tag: 'mock', hash: '#/issues',
      run: async () => {
        let st = await acceptAllEvidence(ctx.pr3);
        st = await doAct(ctx.pr3, 'receive_reply', '주소·계좌 공유 사유와 과거 승인 경위 자료 접수(모의)');
        st = await doAct(ctx.pr3, 'internal_review', '확인: 임대차계약서, 통장 사본 / 의견: 추가 확인 필요');
        st = await doAct(ctx.pr3, 'submit_exec');
        return [['미접수 증빙', 0, (reqOf(st, ctx.pr3).evidence || []).filter((e) => e.status !== '받음').length],
          ['상태', '임원 승인 대기', reqOf(st, ctx.pr3).status]];
      } },
    { scene: '상황 3/3 · 정보 부족·승인 거절', title: '임원 반려 → 반려 이력 저장 → 다음 확인 작업 생성', actor: '사람(영업임원)', tag: 'derived', hash: '#/issues',
      run: async () => {
        const st = await doAct(ctx.pr3, 'exec_reject', '대륙상사37 사업장 독립 운영 근거가 부족함');
        const q = reqOf(st, ctx.pr3);
        const item = st.review_items.find((x) => x.request_id === ctx.pr3 && x.kind === 'rejection');
        return [['상태', '반려', q.status], ['반려 이력 저장', '있음', q.history.some((h) => h.action === 'exec_reject') ? '있음' : '없음'],
          ['다음 확인 작업', '승인 반려', item?.label || '생성 안 됨'], ['회계 인계 가능', '불가', q.allowed_actions.some((a) => a.action === 'handoff') ? '가능' : '불가']];
      } },
    { scene: '상황 3/3 · 정보 부족·승인 거절', title: '보완 요청 → 재상신(반려 이력이 그대로 남아 판단 근거가 됨)', actor: '사람(담당자)', tag: 'derived', hash: '#/payout',
      run: async () => {
        let st = await doAct(ctx.pr3, 'request_more', '대륙상사37 독립 운영 증빙 보완 요청');
        st = await acceptAllEvidence(ctx.pr3);
        st = await doAct(ctx.pr3, 'receive_reply', '보완 자료 접수(모의)');
        st = await doAct(ctx.pr3, 'submit_exec');
        const q = reqOf(st, ctx.pr3);
        const rej = q.history.filter((h) => h.action === 'exec_reject');
        return [['상태', '임원 승인 대기', q.status], ['이전 반려 이력 유지', 1, rej.length],
          ['반려 사유 보존', '대륙상사37 사업장 독립 운영 근거가 부족함', rej[0]?.note || '없음']];
      } },
    { scene: '상황 3/3 · 정보 부족·승인 거절', title: '임원 승인 → 계좌 확인 → 회계 인계 → ERP 수신', actor: '모의 회신(회계팀)', tag: 'mock', hash: '#/payout',
      run: async () => {
        let st = await doAct(ctx.pr3, 'exec_approve');
        const out = await approveToHandoff(ctx.pr3, st);
        st = out.st;
        const q = reqOf(st, ctx.pr3);
        return [['계좌 확인 대기 정황', '있음', out.holds.length ? '있음' : '없음'], ['상태', '회계 인계', q.status],
          ['ERP 수신', '수신 완료', q.erp_receipt?.status]];
      } },

    // ===== 마무리 · 초기화 =====
    { scene: '마무리 · 초기화', title: '초기화 직전 최종 상태(영상 확인용 멈춤)', actor: '시스템 규칙', tag: 'derived', hash: '#/payout', hold: true,
      run: async () => {
        const st = await getState();
        ctx.before = st;
        return [['지급 요청(취소 2개 포함)', 5, st.requests.length], ['거래처 정보 변경', 1, st.changes.length],
          ['회계 인계 이후 요청', 3, st.accounting.tasks.length]];
      } },
    { scene: '마무리 · 초기화', title: '초기화 → 원본 자료 상태로 복원됐는지 검증', actor: '사람(담당자)', tag: 'src', hash: '#/',
      note: `비교에서 제외: ${EXCLUDED}. 시연 흐름에서는 확인 창을 자동 통과하고, 수동 버튼은 확인 창을 그대로 씁니다.`,
      run: async () => {
        const r = await call('POST', '/api/reset', {});
        show(r.state);
        const st = await getState();
        show(st);
        const b = ctx.baseline;
        return [['지급 요청', 0, st.requests.length], ['거래처 정보 변경', 0, st.changes.length], ['소명 요청서', 0, st.letters.length],
          ['6월 지급 대기 건수', pendingCount(b), pendingCount(st)],
          ['관련자 그룹', b.groups.map((g) => g.group_id).join('·'), st.groups.map((g) => g.group_id).join('·')],
          ['확인 필요 항목', b.review_items.length, st.review_items.length],
          ['회계 인계 이후 건', b.accounting.tasks.length, st.accounting.tasks.length]];
      } },
  ];
}

// ---------- 화면(배너·단계·PASS/FAIL) ----------
function buildHud() {
  if (hud) return hud;
  hud = document.createElement('section');
  hud.id = 'demo-hud';
  hud.className = 'demo-hud';
  hud.hidden = true;
  hud.innerHTML = `<header class="demo-top">
      <strong id="demo-scene">시연 준비</strong>
      <span id="demo-progress" class="muted"></span>
      <span class="tag mock">시연 전용 작업공간</span>
    </header>
    <div class="demo-controls">
      <button type="button" id="demo-pause">일시정지</button>
      <button type="button" id="demo-next" disabled>다음 단계</button>
      <button type="button" id="demo-stop" class="ghost">중단</button>
      <button type="button" id="demo-close" class="ghost" hidden>닫기</button>
    </div>
    <ol id="demo-log" class="demo-log" aria-live="polite"></ol>
    <p id="demo-foot" class="demo-foot muted"></p>`;
  document.body.append(hud);
  $('#demo-pause').addEventListener('click', () => {
    paused = !paused;
    $('#demo-pause').textContent = paused ? '계속' : '일시정지';
    if (!paused) release();
  });
  $('#demo-next').addEventListener('click', release);
  $('#demo-stop').addEventListener('click', () => { aborted = true; release(); });
  $('#demo-close').addEventListener('click', () => { hud.hidden = true; });
  return hud;
}
function release() { const r = resumeStep; resumeStep = null; if (r) r(); }

function setScene(text, i, total) {
  $('#demo-scene').textContent = text;
  $('#demo-progress').textContent = `단계 ${i}/${total}`;
}
function addStep(s) {
  const li = document.createElement('li');
  li.className = 'demo-step';
  li.innerHTML = `<div class="demo-step-head"><span class="demo-badge wait">진행 중</span> <b>${esc(s.title)}</b></div>
    <p class="demo-meta">처리 주체: <b>${esc(s.actor)}</b> · 근거 <span class="tag ${s.tag}">${TAG_LABEL[s.tag]}</span>${s.note ? ` · ${esc(s.note)}` : ''}</p>
    <ul class="demo-checks"></ul>`;
  $('#demo-log').append(li);
  li.scrollIntoView({ block: 'nearest' });
  return li;
}
// 검사 한 줄: [이름, 기대값, 실제값] 또는 [이름, 기대 설명, 실제값, 판정]. 판정을 적은 줄만 '1건 이상' 같은 범위를 쓴다.
const same = (a, b) => String(a) === String(b);
const passed = (c) => (c.length > 3 ? Boolean(c[3]) : same(c[1], c[2]));
function renderChecks(li, checks, okAll) {
  li.querySelector('.demo-checks').innerHTML = checks.map((c) => {
    const [label, exp, act] = c, ok = passed(c);
    return `<li class="${ok ? 'ok' : 'bad'}"><span class="demo-badge ${ok ? 'pass' : 'fail'}">${ok ? 'PASS' : 'FAIL'}</span> ${esc(label)}
      · 기대 <b>${esc(exp)}</b> / 실제 <b>${esc(act)}</b></li>`;
  }).join('');
  const badge = li.querySelector('.demo-badge');
  badge.className = `demo-badge ${okAll ? 'pass' : 'fail'}`;
  badge.textContent = okAll ? 'PASS' : 'FAIL';
  li.scrollIntoView({ block: 'nearest' });
}

// 단계 사이 멈춤. 일시정지·단계 진행이면 사람이 '다음 단계'를 누를 때까지 기다린다.
async function gate(ms = PAUSE_MS) {
  if (aborted) throw Object.assign(new Error('시연을 중단했습니다.'), { stop: true });
  if (paused || stepMode()) {
    $('#demo-next').disabled = false;
    await new Promise((r) => { resumeStep = r; });
    $('#demo-next').disabled = true;
  } else await sleep(ms);
  if (aborted) throw Object.assign(new Error('시연을 중단했습니다.'), { stop: true });
}

// ---------- 실행 ----------
function lockButtons(on) {
  for (const b of document.querySelectorAll('#demo-run, [data-reset]')) b.disabled = on;
}
async function runDemo() {
  if (running || !W()?.demoStart) return;
  running = true; paused = false; aborted = false;
  buildHud();
  hud.hidden = false;
  $('#demo-close').hidden = true;
  $('#demo-pause').textContent = '일시정지';
  $('#demo-log').innerHTML = '';
  $('#demo-foot').textContent = `초기화 비교 제외: ${EXCLUDED}`;
  setScene('시연 준비', 0, 0);
  lockButtons(true);
  let prev = null, passCount = 0;
  const ctx = {};
  try {
    const started = await W().demoStart(); // 전용 작업공간(메모리에만 보관)
    prev = started.prev;
    ctx.cleaned = started.cleaned || 0; // 중간에 멈춘 지난 시연 기록 정리 건수
    const steps = buildSteps(ctx);
    for (let i = 0; i < steps.length; i++) {
      const s = steps[i];
      setScene(s.scene, i + 1, steps.length);
      if (s.hash && location.hash !== s.hash) location.hash = s.hash;
      await sleep(250); // 화면이 바뀐 뒤 실행(촬영용)
      const li = addStep(s);
      const checks = await s.run();
      const okAll = checks.every(passed);
      renderChecks(li, checks, okAll);
      if (!okAll) throw Object.assign(new Error(`${s.title} 단계에서 기대값과 달랐습니다.`), { fail: true });
      passCount++;
      if (i < steps.length - 1) await gate(steps[i + 1].hold ? HOLD_MS : PAUSE_MS);
    }
    finish(`시연 완료 · ${passCount}/${steps.length} 단계 PASS`, 'pass',
      `AI 설명 단계 응답 경로: ${ctx.llmSource || '실행 안 됨'}${ctx.llmNote ? ` (${ctx.llmNote})` : ''} · 초기화 비교 제외: ${EXCLUDED}`);
  } catch (e) {
    const kind = e.stop ? '중단' : 'FAIL';
    finish(`시연 ${kind} · ${passCount}단계까지 PASS`, e.stop ? 'wait' : 'fail',
      `${e.reason || e.message}${e.fail ? ' 이 단계에서 멈췄습니다(이후 단계는 실행하지 않음).' : ''}`);
  } finally {
    await W().demoEnd(prev).catch(() => {}); // PASS든 중단이든 원래 작업공간 화면으로 복귀
    lockButtons(false);
    $('#demo-next').disabled = true;
    $('#demo-close').hidden = false;
    running = false;
  }
}
function finish(title, kind, detail) {
  setScene(title, 0, 0);
  $('#demo-scene').className = `demo-result ${kind}`;
  $('#demo-progress').textContent = '';
  $('#demo-foot').textContent = detail;
}

$('#demo-run')?.addEventListener('click', runDemo);
