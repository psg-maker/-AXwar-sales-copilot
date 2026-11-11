// 시연 전용: 입금 예정 기록(원자료 회수 입금 src_deposits와 다른 모델)과 타 부서 확인 요청. 세션별로만 저장·삭제한다.
// 원자료 표(src_*)와 rules.js는 건드리지 않는다. 부서·권한: 확인 부서는 '회계팀(가정)' — W07 교육용 가정 '승인 후 회계가 지급·대사'에 근거.
import { HttpError } from './http.js';

export const DEPT = '회계팀(가정)';
const DEMO_AGENCY = { agency_id: 'D-951', agency_name: '시연가상상회(가상)' };
// 비콘이 만드는 기록: SC-01 원 기록, SC-02 같은 거래 식별자로 한 번 더 등록(중복 의심), SC-03 같은 달 다른 송장(정상 분할 입금)
const SEED = [
  { schedule_id: 'SC-01', ref_no: 'INV-2606-001', amount_krw: 1200000, due_date: '2026-07-10', basis: '2026년 6월 판매 정산서 1차' },
  { schedule_id: 'SC-02', ref_no: 'INV-2606-001', amount_krw: 1200000, due_date: '2026-07-10', basis: '2026년 6월 판매 정산서 1차(재등록)' },
  { schedule_id: 'SC-03', ref_no: 'INV-2606-002', amount_krw: 800000, due_date: '2026-07-10', basis: '2026년 6월 판매 정산서 2차(분할)' },
].map((x) => ({ ...x, ...DEMO_AGENCY, period_ym: '2026-06', demo: true }));

// 중복 의심: 같은 거래처의 같은 거래 식별자가 2건 이상(업무 근거 동일), 또는 식별자 없이 거래처·귀속월·금액·예정일이 모두 같은 2건 이상.
// 식별자가 서로 다르면(정상 분할 입금) 금액·날짜가 같아도 중복으로 보지 않는다. 확정이 아니라 '중복 의심'이다.
export function duplicates(schedules) {
  const live = schedules.filter((s) => s.status !== '반려' && !s.verified);
  const groups = new Map();
  for (const s of live) {
    const ref = String(s.ref_no ?? '').trim().toUpperCase(); // 앞뒤 공백·대소문자만 다른 식별자는 같은 식별자
    const k = ref ? `${s.agency_id}|ref|${ref}` : `${s.agency_id}|noref|${s.period_ym}|${s.amount_krw}|${s.due_date}`;
    groups.set(k, [...(groups.get(k) || []), s]);
  }
  return [...groups.entries()].filter(([, xs]) => xs.length > 1).map(([key, xs]) => ({
    key, agency_id: xs[0].agency_id, agency_name: xs[0].agency_name, period_ym: xs[0].period_ym, schedule_ids: xs.map((x) => x.schedule_id),
    ref_no: xs[0].ref_no || null, amounts: xs.map((x) => x.amount_krw), due_dates: xs.map((x) => x.due_date),
    reason: xs[0].ref_no ? `같은 거래 식별자(${xs[0].ref_no})의 입금 예정이 ${xs.length}건 등록됨` : `거래 식별자 없이 거래처·귀속월·금액·예정일이 같은 기록 ${xs.length}건`,
  }));
}

export async function load(c, sid) {
  const schedules = (await c.query('SELECT doc FROM demo_schedules WHERE session_id = $1 ORDER BY schedule_id', [sid])).rows.map((x) => x.doc);
  const requests = (await c.query('SELECT doc FROM dept_requests WHERE session_id = $1 ORDER BY dept_request_id', [sid])).rows.map((x) => x.doc);
  const dups = duplicates(schedules);
  // 요청의 근거 중복이 아직 남아 있는지(오류를 지웠는데 열린 요청이 남는 경우를 화면·코파일럿에 알림)
  for (const r of requests) r.dup_open = dups.some((d) => d.key === r.dup_key);
  return { schedules, duplicates: dups, requests };
}

// 확인 요청 상태 전이(사람이 입력). AI는 이 전이를 실행하지 않는다.
const FLOW = {
  reply_dup: { from: ['확인 대기'], to: '회신됨', by: DEPT, result: '중복 맞음' },
  reply_split: { from: ['확인 대기'], to: '회신됨', by: DEPT, result: '정상 분할 입금' },
  reply_lack: { from: ['확인 대기'], to: '증빙 부족', by: DEPT, result: '증빙 부족(판단 불가)' },
  hold: { from: ['증빙 부족'], to: '보류', by: '영업지원팀' },
  request_more: { from: ['증빙 부족', '보류'], to: '확인 대기', by: '영업지원팀' },
  correct: { from: ['회신됨'], to: '정정 완료', by: '영업지원팀', needResult: '중복 맞음' },
  reject: { from: ['회신됨'], to: '반려', by: '영업지원팀', needResult: '중복 맞음' },
  confirm_ok: { from: ['회신됨'], to: '종결(정상 확인)', by: '영업지원팀', needResult: '정상 분할 입금' },
  cancel: { from: ['확인 대기', '회신됨', '증빙 부족', '보류'], to: '취소(근거 해소)', by: '영업지원팀', needClosed: true }, // 근거 중복이 사라진 요청만
};
export const DONE = ['정정 완료', '반려', '종결(정상 확인)', '취소(근거 해소)'];

export async function act(c, sid, body) {
  const now = new Date().toISOString();
  const { schedules, duplicates: dups, requests } = await load(c, sid);
  const put = (s) => c.query('INSERT INTO demo_schedules (session_id, schedule_id, doc) VALUES ($1,$2,$3) ON CONFLICT (session_id, schedule_id) DO UPDATE SET doc = EXCLUDED.doc', [sid, s.schedule_id, s]);
  const putReq = (r) => c.query('INSERT INTO dept_requests (session_id, dept_request_id, status, doc) VALUES ($1,$2,$3,$4) ON CONFLICT (session_id, dept_request_id) DO UPDATE SET status = EXCLUDED.status, doc = EXCLUDED.doc', [sid, r.dept_request_id, r.status, r]);
  switch (body.action) {
    case 'create': // 반복 클릭해도 같은 3건(ON CONFLICT DO NOTHING)
      for (const s of SEED) await c.query('INSERT INTO demo_schedules (session_id, schedule_id, doc) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [sid, s.schedule_id, { ...s, created_at: now }]);
      return { created: SEED.length };
    case 'delete_dup': { // 중복 의심 묶음마다 첫 기록만 남기고 지운다
      const ids = dups.flatMap((d) => d.schedule_ids.slice(1));
      if (ids.length) await c.query('DELETE FROM demo_schedules WHERE session_id = $1 AND schedule_id = ANY($2)', [sid, ids]);
      // 근거가 사라진 열린 확인 요청은 함께 취소(예전 요청으로 다시 만든 기록을 처리하지 못하게)
      for (const r of requests.filter((x) => !DONE.includes(x.status) && dups.some((d) => d.key === x.dup_key))) {
        r.history.push({ at: now, by: '영업지원팀', to: '취소(근거 해소)', note: '중복 기록 삭제로 확인 근거 해소' }); r.status = '취소(근거 해소)'; await putReq(r);
      }
      return { deleted: ids };
    }
    case 'reset': // 이 세션의 시연 기록과 확인 요청만 지운다(원자료·다른 업무 상태 무관)
      await c.query('DELETE FROM dept_requests WHERE session_id = $1', [sid]);
      await c.query('DELETE FROM demo_schedules WHERE session_id = $1', [sid]);
      return { reset: true };
    case 'request': { // 중복 의심 하나에 열린 요청은 하나만
      const d = dups.find((x) => x.key === body.dup_key);
      if (!d) throw new HttpError(409, 'RULE_BLOCKED', '현재 중복 의심으로 탐지된 기록이 아닙니다.');
      const open = requests.find((r) => r.dup_key === d.key && !DONE.includes(r.status));
      if (open) return { dept_request_id: open.dept_request_id, existed: true };
      const id = `DR-${String(requests.length + 1).padStart(3, '0')}`;
      await putReq({ dept_request_id: id, dup_key: d.key, agency_id: d.agency_id, schedule_ids: d.schedule_ids, reason: d.reason, dept: DEPT, status: '확인 대기', result: null, created_at: now, history: [{ at: now, by: '영업지원팀', to: '확인 대기', note: typeof body.note === 'string' ? body.note.slice(0, 500) : '중복 의심 확인 요청' }] });
      return { dept_request_id: id };
    }
    case 'step': {
      const r = requests.find((x) => x.dept_request_id === body.id);
      const f = FLOW[body.step];
      if (!r || !f) throw new HttpError(404, 'NOT_FOUND', '확인 요청 또는 처리 단계를 찾을 수 없습니다.');
      if (f.needClosed ? r.dup_open : !r.dup_open) throw new HttpError(409, 'RULE_BLOCKED', f.needClosed ? '근거 중복이 아직 남아 있어 취소할 수 없습니다.' : '근거 중복이 해소된 요청입니다. 취소만 할 수 있습니다.');
      if (!f.from.includes(r.status) || (f.needResult && r.result !== f.needResult)) throw new HttpError(409, 'RULE_BLOCKED', `현재 상태(${r.status}${r.result ? `, 결과 ${r.result}` : ''})에서는 할 수 없는 처리입니다.`);
      const note = typeof body.note === 'string' ? body.note.slice(0, 500) : '';
      if (f.result) r.result = f.result;
      if (body.step === 'correct') { const ids = r.schedule_ids.slice(1); await c.query('DELETE FROM demo_schedules WHERE session_id = $1 AND schedule_id = ANY($2)', [sid, ids]); }
      if (body.step === 'reject') for (const s of schedules.filter((x) => r.schedule_ids.slice(1).includes(x.schedule_id))) await put({ ...s, status: '반려' });
      if (body.step === 'confirm_ok') for (const s of schedules.filter((x) => r.schedule_ids.includes(x.schedule_id))) await put({ ...s, verified: true });
      r.history.push({ at: now, by: f.by, to: f.to, note });
      r.status = f.to;
      await putReq(r);
      return { dept_request_id: r.dept_request_id, status: r.status };
    }
    default: throw new HttpError(400, 'BAD_INPUT', '알 수 없는 시연 동작입니다.');
  }
}
