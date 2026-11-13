# 다음 세션 인계 (2026-11-13 기준)

새 세션은 이 문서를 먼저 읽는다. 로컬 전용 기록(`SESSION_HANDOFF.md`, `backups/`)과 상위 폴더 문서(`AGENTS.md`, `PROJECT_GUIDE.md`)는 저장소에 없으므로 필요한 내용만 여기에 옮겼다.

## 1. 앱과 운영 상태
- 앱: AXHub `w07-sales-copilot` (Docker + PostgreSQL, 조직 lounge). 주소 https://w07-sales-copilot-ul87.axhub.app
- `main`에 push하면 운영 자동 배포(self-hosted git). 배포 이력·롤백은 `axhub deploy list --app w07-sales-copilot --all`.
- 이 문서 기준 운영 반영 커밋: `fd722bd`(P0·P1 UX) + 이 문서 커밋. 직전 배포: `e6bd811`(처음 상태로 되돌리기 버튼), `f43980f`(DB 연결 풀 고갈 장애 수정).

## 2. 지켜야 할 규칙 (사용자 확정)
- 판정·권한은 서버 규칙(`public/rules.js`, 정수 연산). AI는 설명·초안만, 승인·반려·지급 확정 안 함.
- 관련자: 대표자·주소·정산계좌 중 **2개 이상** 일치 시 같은 그룹. 그룹 월 합산 2,000,000원 이하 영업지원팀, 초과 영업임원.
- 승인 없음·반려·소명 대기 상태에서 회계 인계·지급 기록 금지. 같은 장려금 중복 요청·인계·수신 금지.
- 원자료(`src_*`, `server/data/w07.json`) 수정 금지. 가상 기준일 2026-07-01. 근거 표지: 원본/도출/가정/모의.
- 수정 금지 파일: `.gitignore`(사용자 미커밋 변경 있음), `.claude/`, `.codex/`, `.agents/`.
- 운영 DB 직접 접근·쓰기 금지. 시험은 로컬 격리 DB만. 커밋·push·배포는 사용자 승인 후.
- 운영 배포 직전 `node scripts/backup-rotate.mjs --execute`가 `BACKUP_OK <id>`(종료 0)일 때만 push(수동 백업 3칸 FIFO, 삭제 전 내려받아 검증).

## 3. 현재 기능 요약
- 사이드바: 이번 달 업무(이번 달 할 일 / 1. 지급 대상 검토 / 2. 확인 필요·소명 요청(해당 건만) / 3. 승인·회계 전달) + 기록 조회(소명 요청·검토 내역 / 거래처 정보 변경 이력 / 완료 조건·업무 절차).
- 관련자 그룹(박상현 대표: 금강상사11·성일상사24·대륙상사37, 6월 합 3,888,097원)은 상위 카드 1개, 홈 할 일은 요청 상태 반영.
- 지급 요청 상태 전이: 작성됨/소명 대기 → 회신 확인 → 내부 검토 완료 → 팀 승인 또는 임원 상신·승인 → (자동) 회계 인계 → ERP 수신(회계팀 수신함) → 지급 처리 기록(모의). 반려·보완·재상신, 인계 후 판정 변경 시 회계 반려 → 재검토 필요 → 취소 → 새 요청.
- 나만의 확장 = **조건부 자동 인계**: 승인 시 회계팀 자동 인계, 단 지급 예정 계좌 공유·다른 거래처 회수 입금 관측·기준일 전 30일 내 정산계좌 변경이면 '계좌 확인 대기'(영업지원팀이 근거를 건별 입력해야 인계, 인계 뒤 새 정황이면 ERP 수신 차단).
- 다른 부서 영향 = 회계팀 가상 ERP 수신함(`public/erp.js`).
- 상단 '처음 상태로 되돌리기' = 현재 작업공간 초기화(원본 판정으로 복귀). 브라우저별 작업공간(localStorage 세션) 격리.
- AI 코파일럿: 1200px 이상 기본 펼침·오른쪽 도킹·폭 조절. 답변 로직 `public/explain.js` + `server/llm.js`(가드레일·근거 검증).

## 4. 남은 일 (우선순위)
1. **P2 디자인 결정 필요**: 사용자가 목업 1(라이트 작업 영역 + 어두운 사이드바, `docs/mockups/m1-home-light.png`)에 찬성했으나 작업 지시서에는 "전문적인 다크 테마 중심"이라 되어 있음 → 착수 전 사용자 확인. 다른 시안: `docs/mockups/m2~m5`.
2. P3 모바일 반응형 보강(현재 375px 가로 넘침 없음 수준).
3. 코파일럿 답변의 그룹명 중복 표기("관련자 그룹 금강상사11·…: 금강상사11·…", `explain.js` 'why' 문장) — 기존 문제.
4. 매출채권(AR) 불일치 탐지: 사용자 설명상 성일상사24 판매 약 1,269만·회수 약 1,136만 → 잔액 약 134만이어야 하나 AR 파일은 약 483만(약 350만 차이), 전체 데이터에선 다른 대표에도 2건가량. 현재 앱 원자료에 AR 표가 없어 탐지 불가 → 범위 확장이라 사용자 결정 필요.
5. `test:server` 1회 원인 미상 실패 후 5회 연속 통과(관찰 필요). `scripts/test-copilot-ui.mjs`는 app.js 소스 문자열 절단 방식이라 리팩터링 시 깨질 수 있음.

## 5. 먼저 읽을 파일
1. 이 문서 `docs/NEXT_SESSION.md`
2. `docs/W07_DOMAIN_RULEBOOK.md` — 업무 규칙·가정
3. `docs/CONTRACT_ERP_SPLIT.md` — API·ERP 수신함 계약
4. `public/rules.js` — 판정·상태 전이(수정 금지 대상, 읽기만)
5. `server/workflow.js` — 요청 처리·자동 인계·ERP 수신 게이트
6. `public/app.js`(화면), `public/index.html`, `public/style.css`, `public/erp.js`
7. `package.json` — 시험 명령, `scripts/test-scenario.mjs` — 업무 흐름 회귀

## 6. 로컬 실행·시험
- 로컬 PostgreSQL: `127.0.0.1:55432`, 사용자 postgres, 비밀번호 `w07local`(시험 스크립트 기본값). 예: `docker run -d --name w07-pg -e POSTGRES_PASSWORD=w07local -p 127.0.0.1:55432:5432 postgres:16`
- `npm install` 후 시험 8종: `npm test`, `npm run test:sample`, `test:claims`, `test:anomaly`, `test:nlu`, `test:server`, `test:scenario`, `test:copilot-ui` (DB 시험은 이름에 test가 든 격리 DB를 자동 생성).
- 로컬 서버: `DATABASE_URL=postgres://postgres:w07local@127.0.0.1:55432/w07_local_test PORT=8196 W07_DATASET= LLM_API_KEY= node server/index.js` → http://127.0.0.1:8196
- 운영 배포: 시험 통과 → `node scripts/backup-rotate.mjs --execute`(BACKUP_OK 확인, axhub 로그인 필요) → `git push origin HEAD:main` → `axhub deploy list`로 새 배포 id 확인 → `axhub deploy verify <id> --app w07-sales-copilot --wait`.

## 7. 작업 방식 (지난 세션)
Claude 총괄(설계·검토·브라우저 검증·커밋·배포), Codex 구현(gpt-6.1-sol)과 독립 QA(gpt-6-luna)를 Herdr(`hc run --bg … codex.cmd exec …`)로 위임. 같은 파일을 동시에 수정하지 않음. Codex 샌드박스의 브라우저는 막혀 있어 화면 검증은 Claude가 수행.
