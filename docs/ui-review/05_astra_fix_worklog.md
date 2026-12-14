# 신입 페르소나 검토 후 UI 수정 기록

## 1. 고친 것

원격 ui-refresh-b-c의 d12cced에서 시작했다.

### 1) 사후 검토로 가는 길

- public/app.js에서 홈 근거 확인 카드에 ‘ERP 수신 전 필수’를 표시했다. review_items에서 요청 번호가 일치하고 kind가 past이며 done이 false인 경우에만 요청 목록과 상세 카드에 ‘사후 검토 필요’와 기록 링크를 표시한다. 링크를 누르면 2번 화면에서 해당 요청의 입력 카드로 이동한다.
- public/erp.js에서 수신 불가 사유가 사후 검토 미기록이면 같은 카드로 연결하고 근거를 기록하라고 안내한다. 그 외 미해결 건은 2번 화면으로 연결한다. 폰에서는 영업지원 탭으로 전환한다.

### 2) 폰의 지급 요청 표

- public/style.css에서 599px 이하의 요청 전 표만 행별 카드로 바꿨다. 합계, 필요 승인, 확인할 정황에 이름을 붙이고 하단 버튼은 전체 폭 한 줄로 배치했다.
- public/app.js에서 표의 접근성 이름에 있던 가로 스크롤 안내를 뺐다. PC 표의 열과 배치는 유지했다.

### 3) 승인과 인계 문구

- public/app.js에서 팀 승인과 임원 승인 버튼은 승인 기록으로 표시한다. 승인 결과에 따라 계좌 확인 근거 입력 후 직접 인계할지, 이미 인계가 끝났는지 안내한다. 일괄 승인 배너와 계좌 확인 대기 안내도 수정했다.
- 계좌 확인이 필요 없는 건의 실제 자동 인계를 설명하는 조건부 안내는 유지했다. 판정 로직, 서버, 데이터, 테스트 기대값은 변경하지 않았다.

## 2. 실행한 검사와 결과

### npm test (종료 코드 0)

```text
> test
> node scripts/test-rules.mjs

rules OK
transitions OK
explanation flow OK
change history OK
decisions Q1-Q4 OK
copilot claim check OK
markdown safe OK
```

### node scripts/test-copilot-ui.mjs (종료 코드 0)

```text
copilot UI OK: defaults, persistence, drag, keyboard, bounds, ERP, mobile focus, blocked storage
```

### node scripts/test-search-ui.mjs (종료 코드 0)

```text
search UI OK: persistent input, composition, fast typing, deletion, reentry, name/representative/code/English filters
```

### npm run test:scenario (로컬 격리 PostgreSQL, 종료 코드 0)

출력에서 가운뎃점은 쉼표로 옮겼다.

```text
> test:scenario
> node scripts/test-scenario.mjs

test-scenario: P0 그룹 표시, 홈 상태, 40건/38개 정합성, 업무 A, B/C, ERP 수신 게이트, 인계 후 판정 변경 복구, 지급 차단, 재처리, 이력 보존, 초기화, 세션 격리, 조건부 자동 인계, 시연 작업공간 정리, 원자료 불변 OK
```

### Chrome 추가 검사

- 320px, 390px, 599px에서 38행 모두 버튼이 화면 안에 있고 줄바꿈과 가로 넘침이 없었다. 600px와 1440px에서는 표가 유지됐다.
- 390px에서 홈 표시, 요청 목록과 상세의 링크, 계좌 확인 대기 배너, ERP에서 해당 사후 검토로 이동하는 동작을 확인했다. 첫 검사에서는 숨은 ERP 영역까지 세어 기록 직후 링크가 1개 남았다. 요청 화면과 ERP 갱신 후를 나누어 재검사해 요청 화면 링크 0개, ERP 안내 링크 0개와 수신 버튼 표시를 확인했다.

## 3. 남은 문제

- 600px에서는 기존 표가 영역보다 16px 넓었다. 요청한 변경 범위가 599px 이하이므로 그대로 두었다.
- 사후 검토를 기록한 뒤 ERP 수신함이 갱신되기 전까지 이전 안내가 잠시 남을 수 있다.
