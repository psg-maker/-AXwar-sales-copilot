// 이상 징후 동적 탐지 시험(격리된 로컬 DB 전용). 원자료 파일·운영 DB는 건드리지 않는다.
// 합성 거래처(D-9xx, 가상 이름)를 테스트 DB의 src_* 표에 넣고 → API 결과가 자동으로 바뀌는지 확인 → 해소 → 제거 후 원래 상태로 돌아오는지 확인한다.
// 실행: node scripts/test-anomaly.mjs                 (서버를 띄워 A~D 전체 자동 시험)
//       node scripts/test-anomaly.mjs --fixture <insert|fix|clean>  (화면 확인용으로 테스트 DB만 바꿈)
// 테스트 DB: TEST_DATABASE_URL(기본 postgres://postgres:w07local@127.0.0.1:55432/w07_dyntest). 이름에 'test'가 없으면 실행하지 않는다.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import pg from 'pg';

const URL_ = process.env.TEST_DATABASE_URL || 'postgres://postgres:w07local@127.0.0.1:55432/w07_dyntest';
if (!/test/i.test(new URL(URL_).pathname)) { console.error('테스트 DB 이름에 test가 없어 중단합니다(운영 DB 보호).'); process.exit(1); }

// ---- 합성 자료: 기존 거래처·그룹 ID·이름을 복사하지 않는다 ----
const A = (id, name, rep, addr, acct) => ({ agency_id: id, agency_name: name, representative_name: rep, business_reg_no: `999-${id.slice(2)}-00000`, address: addr, bank_account_no: acct, rebate_eligible: 'True', registered_date: '2025-01-02' });
const R = (id, ag, ym, amt, status, approver) => ({ rebate_id: id, agency_id: ag, period_ym: ym, sales_performance_krw: String(amt * 20), rebate_amount_krw: String(amt), approval_status: status, approver: status === '미지급' ? 'NONE' : approver, payment_date: status === '승인' ? `${ym}-28` : 'NONE' });
export const FIX = {
  agencies: [
    // A 정상 그룹: 대표자+주소 일치 → G-901, 월 합계 기준 이하, 승인 기록 정상
    A('D-901', '시험정상상회A', '가상대표갑', '가상시 시험로 1', '000-11-000001'),
    A('D-902', '시험정상상회B', '가상대표갑', '가상시 시험로 1', '000-11-000002'),
    // B 불일치 그룹: D-911–D-912 대표자+정산계좌, D-912–D-913 주소+정산계좌(전이) → G-911
    A('D-911', '시험묶음상회A', '가상대표을', '가상시 묶음로 7', '000-22-000001'),
    A('D-912', '시험묶음상회B', '가상대표을', '가상시 묶음로 9', '000-22-000001'),
    A('D-913', '시험묶음상회C', '가상대표병', '가상시 묶음로 9', '000-22-000001'),
    // C 단독 거래처: 혼자 월 기준 초과 + 다른 거래처(D-911) 계좌로 회수 입금
    A('D-921', '시험단독상회', '가상대표정', '가상시 단독로 3', '000-33-000001'),
    // 오연결 방지: 대표자만 같고 주소·계좌가 다름 → 묶이면 안 됨
    A('D-931', '시험별개상회A', '가상대표무', '가상시 별개로 1', '000-44-000001'),
    A('D-932', '시험별개상회B', '가상대표무', '가상시 별개로 2', '000-44-000002'),
    // 표기 차이: 대표자·주소가 공백만 다름 → 규칙상 묶이지 않지만 화면 '자료 품질 확인'에 표기 확인 경고(규칙 밖)
    A('D-941', '시험표기상회A', '가상대표기', '가상시 표기로 5', '000-55-000001'),
    A('D-942', '시험표기상회B', '가상대표기 ', '가상시  표기로 5', '000-55-000002'),
  ],
  rebates: [
    R('RB-90001', 'D-901', '2026-05', 700000, '승인', '영업지원팀'), R('RB-90002', 'D-902', '2026-05', 800000, '승인', '영업지원팀'),
    R('RB-90003', 'D-901', '2026-06', 600000, '미지급'), R('RB-90004', 'D-902', '2026-06', 500000, '미지급'),
    R('RB-90011', 'D-911', '2026-04', 900000, '승인', '영업지원팀'), R('RB-90012', 'D-912', '2026-04', 900000, '승인', '영업지원팀'), R('RB-90013', 'D-913', '2026-04', 900000, '승인', '영업지원팀'),
    R('RB-90021', 'D-921', '2026-03', 2300000, '승인', '영업지원팀'),
    R('RB-90031', 'D-931', '2026-05', 1500000, '승인', '영업지원팀'), R('RB-90032', 'D-932', '2026-05', 1500000, '승인', '영업지원팀'),
    R('RB-90041', 'D-941', '2026-05', 1100000, '승인', '영업지원팀'), R('RB-90042', 'D-942', '2026-05', 1100000, '승인', '영업지원팀'),
  ],
  deposits: [{ deposit_id: 'DP-90001', agency_id: 'D-921', deposit_date: '2026-03-20', amount_krw: '5000000', bank_account_no: '000-22-000001' }],
};
const FIXED = ['RB-90011', 'RB-90012', 'RB-90013', 'RB-90021']; // D(해소): 올바른 승인권자(영업임원)로 정정

async function ensureDb() {
  const admin = new pg.Client({ connectionString: URL_.replace(/\/[^/]+$/, '/postgres') });
  await admin.connect();
  const db = new URL(URL_).pathname.slice(1);
  if (!(await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [db])).rowCount) await admin.query(`CREATE DATABASE "${db}"`);
  await admin.end();
}
export async function fixture(mode) {
  const c = new pg.Client({ connectionString: URL_ });
  await c.connect();
  const ids = { a: FIX.agencies.map((x) => x.agency_id), r: FIX.rebates.map((x) => x.rebate_id), d: FIX.deposits.map((x) => x.deposit_id) };
  if (mode === 'insert') {
    for (const [t, k, rows] of [['src_agencies', 'agency_id', FIX.agencies], ['src_rebates', 'rebate_id', FIX.rebates], ['src_deposits', 'deposit_id', FIX.deposits]])
      await c.query(`INSERT INTO ${t} (${k}, row) SELECT x->>'${k}', x FROM jsonb_array_elements($1::jsonb) x ON CONFLICT (${k}) DO UPDATE SET row = EXCLUDED.row`, [JSON.stringify(rows)]);
  } else if (mode === 'fix') {
    await c.query(`UPDATE src_rebates SET row = jsonb_set(row, '{approver}', '"영업임원"') WHERE rebate_id = ANY($1)`, [FIXED]);
  } else if (mode === 'clean') {
    await c.query('DELETE FROM src_rebates WHERE rebate_id = ANY($1)', [ids.r]);
    await c.query('DELETE FROM src_deposits WHERE deposit_id = ANY($1)', [ids.d]);
    await c.query('DELETE FROM src_agencies WHERE agency_id = ANY($1)', [ids.a]);
  } else throw new Error(`모드 ${mode}`);
  await c.end();
}

if (process.argv[2] === '--fixture') { await fixture(process.argv[3]); console.log(`fixture ${process.argv[3]} 완료(${new URL(URL_).pathname.slice(1)})`); process.exit(0); }

// ---- 전체 자동 시험 ----
await ensureDb();
const PORT = 8250 + Math.floor(Math.random() * 40);
const BASE = `http://127.0.0.1:${PORT}`;
const srv = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, DATABASE_URL: URL_, PORT: String(PORT), W07_DATASET: '', LLM_API_KEY: '', LLM_MODEL: '', LLM_BASE_URL: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
let log = ''; srv.stdout.on('data', (b) => (log += b)); srv.stderr.on('data', (b) => (log += b));
const call = async (m, p, { sid, body } = {}) => { const r = await fetch(BASE + p, { method: m, headers: { 'content-type': 'application/json', ...(sid ? { 'x-session-id': sid } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, json: await r.json().catch(() => null) }; };
try {
  for (let i = 0; i < 120 && !/db ready/.test(log); i++) await new Promise((r) => setTimeout(r, 250)); // 원본 적재가 끝난 뒤 시작
  const sid = (await call('POST', '/api/session', { body: {} })).json.state.session_id;
  const state = async () => (await call('GET', '/api/state', { sid })).json.state;
  const summary = (st) => ({
    mismatch: st.checks.filter((c) => c.mismatch).map((c) => `${c.unit_id}|${c.period_ym}`).sort(),
    flags: st.flags.map((f) => f.deposit_id).sort(),
    groups: st.groups.map((g) => `${g.group_id}:${g.members.join('·')}`).sort(),
  });
  await fixture('clean'); // 이전 실행 잔여물 제거
  const base = summary(await state());
  console.log('기준선(원자료):', JSON.stringify(base));

  // A~C: 합성 자료 추가 → 재기동 없이 다음 요청에서 바로 반영
  await fixture('insert');
  const s1 = await state(), x1 = summary(s1);
  const added = (arr, b) => arr.filter((v) => !b.includes(v));
  // A 정상 그룹: 묶이지만 불일치 없음, 이번 달은 팀 전결
  assert.ok(x1.groups.includes('G-901:D-901·D-902'), 'A 그룹 생성');
  assert.ok(!x1.mismatch.some((m) => m.startsWith('G-901')), 'A 정상 그룹에 경고 없음');
  assert.equal(s1.checks.find((c) => c.unit_id === 'G-901' && c.period_ym === '2026-06').required, '영업지원팀');
  // B 불일치 그룹: 단독은 각각 90만 원(기준 이하), 그룹 합계 270만 원 > 200만 원, 기록 영업지원팀 → 탐지
  assert.ok(x1.groups.includes('G-911:D-911·D-912·D-913'), 'B 전이 연결 그룹');
  const b = s1.checks.find((c) => c.unit_id === 'G-911' && c.period_ym === '2026-04');
  assert.ok(b.mismatch && b.total_krw === 2700000 && b.required === '영업임원', 'B 불일치 탐지');
  // C 단독 거래처 불일치 + 다른 거래처 계좌로 회수 입금(의심 징후)
  assert.ok(x1.mismatch.includes('D-921|2026-03'), 'C 단독 거래처 불일치');
  assert.ok(x1.flags.includes('DP-90001') && s1.flags.find((f) => f.deposit_id === 'DP-90001').account_owners.join() === 'D-911,D-912,D-913', 'C 입금 계좌 정황');
  // 오연결 방지: 대표자만 같은 D-931·D-932는 묶이지 않음 → 각자 150만 원, 불일치 없음
  assert.ok(!x1.groups.some((g) => g.includes('D-931')), '대표자만 같으면 묶지 않음');
  assert.ok(!x1.mismatch.some((m) => /D-93/.test(m)), '오연결 거래처에 경고 없음');
  // 표기 차이 쌍: 규칙(rules.js)은 그대로라 묶이지 않음 → 규칙 밖 품질 점검이 '표기 확인'으로 알림
  assert.ok(!x1.groups.some((g) => g.includes('D-941')), '공백만 다른 쌍은 규칙상 묶이지 않음');
  const { dataQuality } = await import('../public/quality.js');
  const q = dataQuality(s1.agencies, s1.source.rebates, s1.source.deposits);
  assert.ok(q.some((x) => x.kind === '표기 차이' && x.subject.includes('D-941') && x.level === 'warn'), '표기 차이 경고');
  assert.ok(!q.some((x) => x.level === 'block'), '정상 합성 자료에 판정 보류 없음');
  // 새로 생긴 것은 B·C 뿐(기존 G-011 결과는 그대로)
  assert.deepEqual(added(x1.mismatch, base.mismatch), ['D-921|2026-03', 'G-911|2026-04']);
  assert.deepEqual(added(x1.flags, base.flags), ['DP-90001']);
  for (const m of base.mismatch) assert.ok(x1.mismatch.includes(m), `기존 ${m} 유지`);
  // 코파일럿 규칙 답변도 같은 계산을 쓴다(LLM 없음)
  const cp = (await call('POST', '/api/copilot', { sid, body: { question: '승인권한에 문제가 있는 거래처가 있어?' } })).json;
  assert.ok(cp.facts.some((f) => f.label.startsWith('G-911')) && cp.facts.some((f) => f.label.startsWith('D-921')), '코파일럿 사실에도 새 불일치');

  // D 해소: 승인 기록을 영업임원으로 정정 → 불일치 사라짐(입금 정황은 승인 기록과 별개라 남음)
  await fixture('fix');
  const x2 = summary(await state());
  assert.ok(!x2.mismatch.includes('G-911|2026-04') && !x2.mismatch.includes('D-921|2026-03'), 'D 해소 후 경고 제거');
  assert.deepEqual(x2.mismatch, base.mismatch, 'D 해소 후 불일치는 기준선과 같음');
  assert.ok(x2.flags.includes('DP-90001'), '입금 정황은 별개로 남음');

  // 제거: 합성 자료 삭제 → 원래 상태
  await fixture('clean');
  assert.deepEqual(summary(await state()), base, '제거 후 기준선 복귀');
  console.log('anomaly dynamic OK');
} catch (e) { console.error(log.slice(-2000)); throw e; } finally { srv.kill(); await fixture('clean').catch(() => {}); }
