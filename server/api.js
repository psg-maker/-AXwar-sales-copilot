// /api 라우터. 단계 2에서는 읽기 전용 상태 조회만 둔다(업무 API는 단계 4에서 추가).
import { send } from './http.js';
import { loadSource } from './db.js';

export async function handleApi(req, res, pathname) {
  if (req.method === 'GET' && pathname === '/api/source-summary') {
    const s = await loadSource();
    return send(res, 200, { dataset: s.dataset, as_of: s.as_of, agencies: s.agencies.length, rebates: s.rebates.length, deposits: s.deposits.length });
  }
  return send(res, 404, { error: 'NOT_FOUND', reason: '없는 API입니다.' });
}
