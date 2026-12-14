# 신입 담당자를 위한 6월 지급 화면 정리

## 1. 화면별로 바꾼 것과 이유

원격 ui-refresh-b-c의 996ed9e에서 시작했다. 04_sonnet_persona.md와 05_astra_fix_worklog.md에서 확인한 막힘을 기준으로 화면 표시와 이동을 바꿨다.

- **홈** (public/app.js, public/style.css)
  장려금 40건과 지급 요청 38개를 섞어 세지 않도록 남은 일의 단위를 체크리스트 항목으로 정했다. 지급 대상 확인과 요청, 증빙과 사후 검토, 승인과 회계팀 전달, ERP 수신, 지급 결과 기록까지 다섯 항목이다. 각 항목에서 해당 화면을 열 수 있다. 거래처별 근거와 집계는 접었다. 모든 대상의 요청이 만들어지고 미해결 검토와 보류가 없으며 모든 요청에 ERP 수신과 모의 지급 처리 기록이 있어야 ‘6월분 지급 처리 완료’가 나온다. 실제 송금 여부는 확인할 수 없다.
- **지급 대상 검토와 거래처 상세** (public/app.js)
  검색과 금액 확인을 먼저 보여 주고, 중복된 화면 이동 메뉴를 없앴다. 묶음 판정 근거, 등록 정보, 변경 내역은 필요할 때 펼친다.
- **확인과 소명 요청, 요청서와 검토 내역** (public/app.js)
  미해결 항목부터 보여 준다. 지급 요청이 없으면 먼저 만들도록 안내한다. 사후 검토는 해당 입력란으로 연결한다. 요청서는 저장해도 발송되지 않으므로 직접 보내야 한다고 명시했다.
- **승인과 회계 전달** (public/app.js, public/index.html, public/style.css)
  요청 상태에 따라 주 버튼 하나를 강조하고 나머지 동작은 보조로 표시한다. 승인 요청, 계좌 확인, 전달, ERP 수신을 구분했다. 증빙은 실제 받은 자료만 표시하도록 안내한다. 브라우저 기본 입력 팝업 대신 항목명과 처리 버튼을 함께 보여 주는 입력창을 사용한다. 저장 후 다음 작업으로 연결하고 증빙을 연달아 확인할 때는 입력 위치를 유지한다.
- **회계팀 ERP** (public/erp.js, public/style.css)
  수신 대기 건부터 보여 주고 완료 건과 전달 시각을 접었다. 계좌와 금액을 먼저 확인한 다음 수신을 기록한다. 수신이 막히면 해당 검토나 요청으로 돌아가고, 수신 후에는 지급 결과 기록으로 이동할 수 있다.
- **모바일 공통 화면** (public/index.html, public/layout.js, public/style.css)
  헤더를 56px 한 줄로 줄였다. 회사 정보, 기준일, 서버 상태, 근거 표시와 시연 도구는 업무 메뉴에 넣고 자동 시연은 접어 뒀다. AI 코파일럿은 하단에 두고 본문에 여백을 확보했다. 터치 영역은 44px 이상을 기준으로 맞췄다. 표 머리글로 각 값의 이름을 붙여 검색 결과, 중첩 표와 ERP 수취 내역도 폰에서 카드로 읽도록 했다.

판정은 기존 규칙을 따르고 승인과 기록은 사람이 실행한다. AI의 설명과 초안 역할, 근거 태그, public/rules.js, server/, 데이터 파일, 검사와 기대값은 변경하지 않았다.

## 2. 쉬워진 점을 신입 입장에서 세 줄

1. 홈에서 몇 단계가 남았는지 보고 지금 할 일을 바로 열 수 있다.
2. 증빙이나 계좌 확인 때문에 멈추면 무엇을 확인하고 어디에 기록할지 알 수 있다.
3. 회계팀이 요청을 받은 시점과 지급 결과까지 기록한 시점을 구별할 수 있다.

## 3. 실행한 검사와 결과

### npm test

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

### node scripts/test-copilot-ui.mjs

```text
copilot UI OK: defaults, persistence, drag, keyboard, bounds, ERP, mobile focus, blocked storage
```

### node scripts/test-search-ui.mjs

```text
search UI OK: persistent input, composition, fast typing, deletion, reentry, name/representative/code/English filters
```

### npm run test:scenario

로컬 격리 PostgreSQL에서 통과했다. 출력의 가운뎃점은 쉼표로 표기했다.

```text
> test:scenario
> node scripts/test-scenario.mjs

test-scenario: P0 그룹 표시, 홈 상태, 40건/38개 정합성, 업무 A, B/C, ERP 수신 게이트, 인계 후 판정 변경 복구, 지급 차단, 재처리, 이력 보존, 초기화, 세션 격리, 조건부 자동 인계, 시연 작업공간 정리, 원자료 불변 OK
```

### 추가 확인

- node --check로 public/app.js, public/erp.js, public/layout.js 구문을 확인했다. git diff --check도 통과했다.
- Playwright로 Chrome을 실행해 1440x1000, 390x844, 360x844에서 홈과 주요 업무 화면을 확인했다. 두 모바일 너비 모두 헤더 높이는 56px였다. 360px에서는 상세 표까지 펼쳤고 가로 넘침이 없었다.
- 390px에서 그룹 요청을 만들고 시험용 증빙 상태 8건, 회신, 내부 검토, 사후 검토, 임원 승인, 계좌 확인과 전달을 기록했다. 나머지 37개 요청은 일괄 생성하고 팀 승인했다. ERP 수신 버튼은 38회 눌렀다. 수신만 마쳤을 때는 완료 표시가 없었고 지급 결과를 일괄 기록한 뒤 완료 표시를 확인했다.

```text
ERP receipt clicks OK: 38
6월분 지급 처리 완료
```

## 4. 남은 문제

- 증빙과 계좌 자료는 화면 밖에서 확인해야 한다. 파일 첨부, 실제 발송, 송금 검증은 제공하지 않는다.
- ERP 수신은 기존대로 요청별로 기록한다. 다른 화면에서 처리한 결과는 수신함이 갱신될 때 반영된다.
- 모바일 검사는 Chrome 화면 크기를 바꿔 진행했다. 실물 폰의 가상 키보드와 실제 신입 사용자의 업무 수행은 검증하지 않았다.
