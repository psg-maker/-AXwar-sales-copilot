// 요청별 가능한 처리 목록. 판정은 rules.js의 transition()만 쓴다(조건을 복제하지 않음). 서버·브라우저 공용.
import { transition, TRANSITIONS } from './rules.js';

// 사람이 누르는 버튼 대상만(자동 전이 flag_recheck, 별도 양식 internal_review 제외)
const BUTTON_ACTIONS = Object.keys(TRANSITIONS).filter((a) => !['flag_recheck', 'internal_review'].includes(a));

export function allowedActions(req) {
  const out = [];
  for (const action of [...BUTTON_ACTIONS, 'internal_review']) {
    const t = TRANSITIONS[action];
    try {
      transition(req, action, { at: '', note: 'x' }); // 사유 입력 여부와 무관하게 상태·권한 조건만 확인
      out.push({ action, note_required: t.noteRequired || null, form: action === 'internal_review' });
    } catch { /* 지금 상태에서 불가 */ }
  }
  return out;
}

// 버튼이 사라지는 대신 이유를 보여 주기 위한 대표 차단 사유(소명 대기 → 보류 해제)
export function blockedReasons(req) {
  if (req.status !== '소명 대기') return [];
  try { transition(req, 'receive_reply', { at: '', note: 'x' }); return []; } catch (e) { return [e.message]; }
}
