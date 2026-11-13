# W07 UX 수정 및 P2 디자인 — 2026-11-13

## 구현 (GPT-6.1 Sol)

- `public/app.js`: 검색 시 전체 화면을 교체하던 경로를 검색 결과 영역 갱신으로 축소. 입력 DOM·포커스·커서를 유지하고 IME 조합 중 갱신을 미룬다. 검색·관련 거래처 묶음 규칙은 유지한다.
- `public/app.js`: ERP를 열면 코파일럿을 접고 종료하면 이전 열림 상태·폭을 복구한다. ERP 사용 중 수동 열기·닫기 선택은 유지한다. 대화 DOM은 제거하지 않는다.
- `public/style.css`: ERP 사용 중 다시 연 코파일럿은 겹침 패널로 표시하여 본문을 세 칸으로 축소하지 않는다. 기존 모바일 탭과 크기 조절을 유지한다.
- `public/style.css`: 확정된 첨부 레퍼런스에 맞춰 차콜 사이드바, 화이트·라이트 그레이 본문, 카드·표·폼·코파일럿·ERP의 색상·간격·정보 위계를 정돈했다. 새 지표·그래프·기능은 추가하지 않았다.
- `scripts/test-search-ui.mjs`: 실제 검색 컨트롤러를 실행해 입력 노드 유지, 합성 조합 이벤트, 삭제·재입력·영문·대표자·코드 필터, 관련 그룹·중간 커서 보존을 검사한다.
- `scripts/test-copilot-ui.mjs`: 네 화면 폭에서 ERP 자동 접기·상태/폭 복원·수동 선택 보존 검사를 추가했다.

검색 입력 노드 교체와 ERP 자동 접기 회귀는 수정 전 실패, 수정 후 통과를 확인했다. 합성 조합 이벤트는 실제 Windows 한글 IME 검증을 대신하지 않는다.

## 자동 검증 (Codex 재실행)

최종 수정본, `C:\삼일PwC\w07-app`에서 다음 PowerShell 명령을 실행했다. DB 검사는 스크립트가 제한하는 localhost:55432의 별도 테스트 DB만 사용했다. 운영 DB·유료 AI 호출은 사용하지 않았다.

```powershell
$checks = @('test','test:sample','test:claims','test:anomaly','test:scenario','test:nlu','test:copilot-ui','test:server')
foreach ($check in $checks) {
  npm run $check
  if ($LASTEXITCODE -ne 0) { throw "Failed: $check" }
}
node scripts/test-search-ui.mjs
node --check public/app.js
git diff --check
```

결과: 기존 8종, 추가 검색 회귀, JS 문법, diff 검사 모두 통과. `test:scenario`에서 업무 A·B/C, ERP 수신 게이트, 판정 변경 후 지급 차단·재처리, 이력·초기화·세션 격리·조건부 인계·원자료 불변을 확인했다. LF/CRLF 변환 안내 외 검사 오류 없음.

최초 비승격 실행의 DB 연결 `EACCES`는 실행 환경 제약이었다. 동일 검사를 로컬 접근이 가능한 실행 권한으로 재실행해 위 결과를 확인했다.

## 보호 범위

`rules.js`, 원자료, `server/data/w07.json`, 서버 업무 로직은 변경하지 않았다. 다음 파일의 작업 전후 SHA-256이 일치한다.

| 파일 | SHA-256 |
|---|---|
| `public/rules.js` | `24B765C883A674A8F46450E276B9E1CFC1CB80C55B9121B9F7F204815173BA2A` |
| `server/data/w07.json` | `B6BB1A50A8A850E2FE649B6C0BA0A817EBF81DC22606250E4AAA49031ABE9456` |

기존 `.gitignore` 수정 2줄은 작업 시작 전부터 있었으며 이 작업에서는 수정하지 않았다. `.claude`·`.codex`·`.agents` 수정, 커밋·push·운영 배포 없음.

## 독립 검증

GPT-6 Luna의 브라우저·최종 코드 검토 결과는 `qa-w07-ux-20261113.md`를 참조한다. 자동 검사 통과만으로 실 IME나 전체 화면 가독성을 통과 처리하지 않는다.

별도 GPT-6 Luna 최종 코드 리뷰: 지정 diff에서 구체적인 Critical/High/Medium/Low 결함을 발견하지 못했다. 검색 입력 보존·조합 보호, ERP 이전 상태와 수동 선택 보존, 세 칸 압축 방지 구조를 검토했다. 검색·코파일럿 UI 회귀, JS 문법, 지정 파일 diff 검사도 독립 재실행해 통과했다. 실제 OS별 IME는 이 코드 리뷰의 검증 범위가 아니다.

브라우저 최종 결과: 1440/1280/1000/375px 확인, Critical 0 / High 0 / Medium 0 / Low 1. 1000px에서 사용자가 수동으로 연 코파일럿이 표 일부를 덮으며 닫으면 복구된다. 1280px에서 실제 규칙 답변과 입력 중 초안·380px 폭이 화면 이동 및 ERP 열기·닫기 후 유지됐다. 실제 Windows IME·포인터 드래그·물리 스와이프 및 브라우저의 승인→인계→ERP 수신 전체 여정은 미확인이다(전체 업무 흐름은 자동 회귀 검사로 검증).

배포 판단: 확인한 범위에서 차단 결함은 발견되지 않았다. 실제 Windows 한글 IME를 수동 확인한 뒤 배포 승인을 받는 것을 권장한다. 이번 작업에서는 커밋·push·운영 배포를 하지 않았다. 로컬 검토 서버는 `http://127.0.0.1:8188/`이다.
