// 운영 DB 백업 FIFO 순환(배포 직전 게이트). 기본은 dry-run, 실제 실행은 --execute.
// 사용: node scripts/backup-rotate.mjs [--execute]   → 종료 코드 0이면 배포 진행, 그 외에는 배포 금지.
// 순서: 목록 조회 → (보관 수가 상한이면) 가장 오래된 완료 백업을 내려받아 크기·crc32c·덤프 구조 검증 → 삭제 → 새 백업 생성 → 성공 확인 → 기록.
// 지키는 것: 가장 최근 정상 백업과 scripts/backup-keep.json의 ID는 삭제하지 않는다. 운영 DB 데이터 자체는 건드리지 않는다(백업 메타만).
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, openSync, readFileSync } from 'node:fs';

const APP = 'w07-sales-copilot';
const EXECUTE = process.argv.includes('--execute');
const DIR = 'backups/db', LOG = 'backups/backup-rotation.log';
const WAIT_MS = 5 * 60_000, POLL_MS = 10_000;

// crc32c(Castagnoli) — AXHub download가 돌려주는 digest와 같은 알고리즘
const TABLE = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0x82f63b78 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32c = (buf) => { let c = 0xffffffff; for (const b of buf) c = TABLE[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const b64 = (n) => Buffer.from([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]).toString('base64');
assert.equal(crc32c(Buffer.from('123456789')), 0xe3069283); // 표준 검사 벡터

const ax = (...args) => {
  const out = execFileSync('axhub', ['apps', 'db-backup', ...args, '--app', APP, '--json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const j = JSON.parse(out);
  if (j.status !== 'ok') throw new Error(`axhub ${args[0]} 실패: ${out.slice(0, 300)}`);
  return j.data;
};
const list = () => ax('list', '--kind', 'manual').items;
const TERMINAL = ['succeeded', 'failed'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => new Date().toISOString();
const record = (entry) => { mkdirSync('backups', { recursive: true }); appendFileSync(LOG, JSON.stringify({ at: now(), execute: EXECUTE, ...entry }) + '\n'); };
const stop = (code, reason, extra = {}) => { record({ result: 'stopped', reason, ...extra }); console.error(`BACKUP_STOP ${reason}`); process.exit(code); };

async function waitFor(id) {
  for (const end = Date.now() + WAIT_MS; Date.now() < end; await sleep(POLL_MS)) {
    const b = list().find((x) => x.id === id);
    if (b && TERMINAL.includes(b.status)) return b;
  }
  return null;
}

// 내려받은 파일을 서버 값과 대조: 크기, crc32c, PostgreSQL 덤프 머리글, (가능하면) pg_restore 목차 읽기
function verify(file, item, dl) {
  const buf = readFileSync(file);
  const checks = {
    size: buf.length === item.size_bytes && buf.length === dl.size_bytes,
    crc32c: dl.digest?.algorithm === 'crc32c' && b64(crc32c(buf)) === dl.digest.value,
    magic: buf.subarray(0, 5).toString('latin1') === 'PGDMP',
  };
  const pr = spawnSync('docker', ['exec', '-i', 'w07-pg', 'pg_restore', '--list'], { stdio: [openSync(file, 'r'), 'pipe', 'pipe'], encoding: 'utf8' });
  checks.pg_restore = pr.status === 0 ? (pr.stdout.includes('TABLE') ? 'ok' : 'no-tables') : 'unavailable';
  const ok = checks.size && checks.crc32c && checks.magic && checks.pg_restore !== 'no-tables';
  return { ok, checks, sha256: createHash('sha256').update(buf).digest('hex') };
}

const limit = ax('settings').manual_limit;
const keep = new Set(existsSync('scripts/backup-keep.json') ? JSON.parse(readFileSync('scripts/backup-keep.json', 'utf8')) : []);
let items = list();
const running = items.find((x) => !TERMINAL.includes(x.status));
if (running) {
  console.log(`진행 중인 백업 ${running.id}의 완료를 기다립니다.`);
  if (!EXECUTE) stop(4, 'dry-run: 진행 중인 백업이 있음', { running: running.id });
  const done = await waitFor(running.id);
  if (!done) stop(3, '진행 중인 백업이 제한 시간 안에 끝나지 않음', { running: running.id });
  items = list();
}
const plan = { limit, count: items.length, delete: null, download: null, verify: null };

if (items.length >= limit) {
  const latestOk = items.filter((x) => x.status === 'succeeded').sort((a, b) => b.created_at.localeCompare(a.created_at))[0]?.id;
  const target = items.filter((x) => x.id !== latestOk && !keep.has(x.id)).sort((a, b) => a.created_at.localeCompare(b.created_at))[0];
  if (!target) stop(2, '삭제할 수 있는 백업이 없음(최근 정상·보호 백업만 남음)', plan);
  plan.delete = { id: target.id, created_at: target.created_at, status: target.status, size_bytes: target.size_bytes };
  if (target.status === 'succeeded') {
    mkdirSync(DIR, { recursive: true });
    plan.download = `${DIR}/${target.id}-${now().replace(/[:.]/g, '')}.dump`;
    if (EXECUTE) {
      const dl = ax('download', '--output', plan.download, target.id);
      plan.verify = verify(plan.download, target, dl);
      if (!plan.verify.ok) stop(5, '내려받은 백업 검증 실패 — 삭제하지 않음', plan);
    }
  }
}

console.log(JSON.stringify(plan, null, 2));
if (!EXECUTE) { record({ result: 'dry-run', ...plan }); console.log('dry-run입니다. 실제 실행은 --execute.'); process.exit(0); }

if (plan.delete) {
  ax('delete', plan.delete.id, '--execute');
  if (list().some((x) => x.id === plan.delete.id)) stop(6, '삭제 후에도 목록에 남아 있음', plan);
}
let sha = 'unknown';
try { sha = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim(); } catch {}
const before = new Set(list().map((x) => x.id));
const created = ax('create', '--note', `pre-deploy ${sha} ${now().slice(0, 16)}`, '--execute');
// 응답 필드 이름이 달라도 새로 생긴 목록 항목으로 ID를 찾는다
const newId = created.id || created.backup_id || created.backup?.id || list().find((x) => !before.has(x.id))?.id;
if (!newId) stop(3, '새 백업 ID를 받지 못함', { ...plan, created });
const done = await waitFor(newId);
if (done?.status !== 'succeeded') stop(3, `새 백업이 성공하지 않음(${done?.status || '시간 초과'})`, { ...plan, new_backup: newId });
record({ result: 'ok', ...plan, new_backup: { id: newId, status: done.status, size_bytes: done.size_bytes, created_at: done.created_at }, commit: sha });
console.log(`BACKUP_OK ${newId}`);
