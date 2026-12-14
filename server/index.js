// Node 내장 http 서버: public/ 정적 파일 + /api. 프레임워크 없음.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrateAndSeed, query } from './db.js';
import { handleApi } from './api.js';
import { send } from './http.js';
import { checkModel, modelCheck, llmRuntime } from './llm.js';

const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
let ready = false; // DB 준비 여부(/healthz는 이것과 무관하게 응답)
let markReady;
const readyPromise = new Promise((r) => { markReady = r; });
// 막 기동한 직후의 요청은 바로 503을 주지 않고 DB 준비를 기다린다(최대 25초)
const waitReady = () => ready || Promise.race([readyPromise.then(() => true), new Promise((r) => setTimeout(() => r(false), 25000))]);

async function serveStatic(req, res) {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const file = normalize(PUBLIC_DIR + (path === '/' ? 'index.html' : path.slice(1)));
  if (!file.startsWith(PUBLIC_DIR) || !TYPES[extname(file)] || file.split(sep).includes('data')) return send(res, 404, 'not found');
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': TYPES[extname(file)], 'cache-control': 'no-cache' });
    res.end(body);
  } catch {
    send(res, 404, 'not found');
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const { pathname } = new URL(req.url, 'http://x');
    if (pathname === '/healthz') return send(res, 200, 'ok'); // 플랫폼 생존 확인: DB와 무관
    if (pathname === '/api/health') {
      let db = false;
      try { await query('SELECT 1'); db = true; } catch {}
      const meta = db && ready ? Object.fromEntries((await query('SELECT key, value FROM app_meta')).rows.map((x) => [x.key, x.value])) : {};
      return send(res, db && ready ? 200 : 503, { ok: db && ready, db, ready, dataset: meta.dataset || null, first_boot_at: meta.first_boot_at || null, boot_count: Number(meta.boot_count) || null, llm_configured: Boolean(process.env.LLM_API_KEY && process.env.LLM_MODEL && process.env.LLM_BASE_URL), llm_model: process.env.LLM_MODEL || null, llm_model_check: modelCheck, llm_temperature: llmRuntime.temperature });
    }
    if (pathname.startsWith('/api/')) {
      if (!(await waitReady())) return send(res, 503, { error: 'NOT_READY', reason: '서버가 준비 중입니다. 잠시 후 다시 시도해 주세요.' });
      return await handleApi(req, res, pathname);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'method not allowed');
    return await serveStatic(req, res);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) send(res, 500, { error: 'INTERNAL', reason: '서버 오류가 발생했습니다.' });
  }
});

const port = Number(process.env.PORT) || 8080;
server.listen(port, '0.0.0.0', () => console.log(`listening on ${port}`));
checkModel().then(() => console.log('llm model check:', modelCheck.status, modelCheck.http));

// 시작을 막지 않도록 DB 준비는 비동기로, 실패하면 5초 뒤 재시도.
(async function prepare() {
  try {
    const r = await migrateAndSeed();
    ready = true;
    markReady(true);
    console.log('db ready', r);
  } catch (e) {
    console.error('db not ready:', e.message);
    setTimeout(prepare, 5000);
  }
})();
