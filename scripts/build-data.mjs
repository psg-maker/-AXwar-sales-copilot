// 원본 CSV(파이프 구분, UTF-8)를 읽어 server/data/w07.json으로 그대로 옮긴다. 원본은 수정하지 않는다.
// 결과 파일은 공개 범위 확인 전까지 Git에 넣지 않는다(.gitignore). 웹 경로(public/)로도 제공하지 않는다.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const ROOT = new URL('../', import.meta.url);
// 원본은 상위 프로젝트 폴더에 있다(이 저장소에는 포함하지 않음).
const SRC_DIR = new URL('../01_참가자_배포용/04_원본데이터/01_corevia/', ROOT);
const SRC_LABEL = '01_참가자_배포용/04_원본데이터/01_corevia/';
const FILES = {
  agencies: 'master/m_agency_cv.csv',
  rebates: 'sales/sales_rebate_payment_cv.csv',
  deposits: 'financials/fin_collection_history_cv.csv',
};

function parse(path) {
  const [head, ...lines] = readFileSync(new URL(path, SRC_DIR), 'utf8').replace(/^﻿/, '').trim().split(/\r?\n/);
  const cols = head.split('|');
  return lines.map((line) => {
    const v = line.split('|');
    if (v.length !== cols.length) throw new Error(`${path}: 컬럼 수 불일치 → ${line}`);
    return Object.fromEntries(cols.map((c, i) => [c, v[i]]));
  });
}

const out = { dataset: 'original', source_dir: SRC_LABEL, files: FILES, as_of: '2026-07-01' };
for (const [key, path] of Object.entries(FILES)) out[key] = parse(path);

mkdirSync(new URL('server/data/', ROOT), { recursive: true });
writeFileSync(new URL('server/data/w07.json', ROOT), JSON.stringify(out));
console.log(Object.entries(FILES).map(([k]) => `${k}: ${out[k].length}행`).join(', '));
