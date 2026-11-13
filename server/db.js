// PostgreSQL 연결·트랜잭션·시작 시 스키마 적용과 원본 적재.
import pg from 'pg';
import { readFileSync, existsSync } from 'node:fs';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 5, connectionTimeoutMillis: 5000 });
pool.on('error', (e) => console.error('pg pool error:', e.message)); // 유휴 연결 오류로 프로세스가 죽지 않게

export const query = (text, params) => pool.query(text, params);

// fn(client)를 한 트랜잭션으로 실행. 예외가 나면 되돌린다.
export async function tx(fn) {
  const client = await pool.connect();
  const onError = (e) => console.error('pg client error:', e.message); // 사용 중 연결이 끊겨도 프로세스가 죽지 않게(pool.on('error')는 유휴 연결만 받음)
  client.on('error', onError);
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.off('error', onError);
    client.release();
  }
}

// 원본 데이터 파일: 공개 범위 확인 전에는 server/data/w07.json(로컬 전용, Git 제외)이 있을 때만 쓰고, 없으면 합성 시험 데이터.
export function dataFile() {
  const real = new URL('./data/w07.json', import.meta.url);
  const sample = new URL('./data/sample.json', import.meta.url);
  if (process.env.W07_DATASET === 'sample') return sample; // 배포 환경과 같은 조건으로 시험할 때
  return existsSync(real) ? real : sample;
}

export async function migrateAndSeed() {
  await query(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
  const d = JSON.parse(readFileSync(dataFile(), 'utf8'));
  await tx(async (c) => {
    await c.query('TRUNCATE src_agencies, src_rebates, src_deposits');
    for (const [table, key, rows] of [['src_agencies', 'agency_id', d.agencies], ['src_rebates', 'rebate_id', d.rebates], ['src_deposits', 'deposit_id', d.deposits]]) {
      if (rows.length) await c.query(`INSERT INTO ${table} (${key}, row) SELECT x->>'${key}', x FROM jsonb_array_elements($1::jsonb) x`, [JSON.stringify(rows)]);
    }
    await c.query(`INSERT INTO app_meta (key, value) VALUES ('dataset', $1), ('source_dir', $2), ('as_of', $3)
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [d.dataset || 'original', d.source_dir || '', d.as_of]);
    // DB 지속성 확인용: 첫 기동 시각은 한 번만 기록, 기동 횟수는 매번 증가(재배포 후에도 남아 있어야 함)
    await c.query(`INSERT INTO app_meta (key, value) VALUES ('first_boot_at', now()::text) ON CONFLICT (key) DO NOTHING`);
    await c.query(`INSERT INTO app_meta (key, value) VALUES ('boot_count', '1') ON CONFLICT (key) DO UPDATE SET value = (app_meta.value::int + 1)::text`);
  });
  return { dataset: d.dataset || 'original', agencies: d.agencies.length, rebates: d.rebates.length, deposits: d.deposits.length };
}

// c: 트랜잭션 연결. 주면 그 연결로 읽는다 — 트랜잭션이 연결을 쥔 채 풀에서 또 빌리면 동시 요청 때 풀(5개)이 서로를 기다리며 고갈된다.
export async function loadSource(c) {
  const q = c ? (text) => c.query(text) : (text) => query(text);
  const [a, r, dp, m] = await Promise.all([
    q('SELECT row FROM src_agencies ORDER BY agency_id'),
    q('SELECT row FROM src_rebates ORDER BY rebate_id'),
    q('SELECT row FROM src_deposits ORDER BY deposit_id'),
    q('SELECT key, value FROM app_meta'),
  ]);
  const meta = Object.fromEntries(m.rows.map((x) => [x.key, x.value]));
  return { agencies: a.rows.map((x) => x.row), rebates: r.rows.map((x) => x.row), deposits: dp.rows.map((x) => x.row), ...meta };
}

export const close = () => pool.end();
