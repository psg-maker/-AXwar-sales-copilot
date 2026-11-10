// JSON/텍스트 응답 헬퍼와 요청 본문 읽기(크기 제한 포함).
export function send(res, status, body, headers = {}) {
  const json = typeof body !== 'string';
  res.writeHead(status, { 'content-type': json ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8', ...headers });
  res.end(json ? JSON.stringify(body) : body);
}

export class HttpError extends Error {
  constructor(status, code, reason, extra = {}) { super(reason); Object.assign(this, { status, code, reason, extra }); }
}

const MAX_BODY = 64 * 1024;
export async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > MAX_BODY) throw new HttpError(413, 'TOO_LARGE', '요청이 너무 큽니다.');
    chunks.push(c);
  }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new HttpError(400, 'BAD_JSON', '요청 형식이 올바르지 않습니다.'); }
}
