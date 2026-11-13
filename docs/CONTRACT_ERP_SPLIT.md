# 계약: 시연 좌우 분할 · 가상 ERP 수신함 · 근거·코드 토글 (2026-11-13)

Claude(총괄·병합)와 Codex(UI)가 병렬로 작업할 때 지키는 약속이다. 이 문서를 바꿔야 하면 각자 고치지 말고 Claude에게 보고한다.

## 1. 수신함 조회 API (Claude 구현)

`GET /api/accounting/inbox`

- 머리글: `x-session-id: <현재 화면의 세션 ID>`(시연 세션 ID). 응답은 항상 `cache-control: no-store`.
- 읽기 전용. 아무것도 쓰지 않는다. 기존 인계 기록(지급 요청의 상태와 이력)을 그대로 읽는다. 새 표는 없다.
- 범위: 그 세션의 요청만. 시연 세션에서만 허용한다.

### 200 응답

```json
{
  "ok": true,
  "session_id": "8f0c…",
  "scenario": "C",
  "server_time": "2026-11-13T01:23:45.000Z",
  "count": 1,
  "items": [
    {
      "request_id": "PR-001",
      "unit_id": "G-034",
      "unit_name": "한라인상사34·금강상사41",
      "members": [{ "agency_id": "D-034", "name": "한라인상사34" }, { "agency_id": "D-041", "name": "금강상사41" }],
      "total_krw": 2255709,
      "required": "영업임원",
      "status": "회계 인계",
      "handed_off_at": "2026-11-13T01:23:40.123Z",
      "approved_action": "exec_approve",
      "payees": [
        { "agency_id": "D-034", "name": "한라인상사34", "rebate_id": "RB-00168", "amount_krw": 1353657, "account": "신한 971-13-131178" }
      ]
    }
  ]
}
```

- `items`: 회계 인계 이후 상태인 요청만 담는다. `status`는 `회계 인계` · `지급 처리 기록(모의)` · `지급 실패(모의)` 중 하나다. 최근 인계가 먼저 온다(`handed_off_at` 내림차순).
- `unit_name`: 구성 거래처의 원본 상호를 `·`로 이은 것. 화면에는 이 값을 먼저 보여 준다.
- `handed_off_at`: 이력의 마지막 `handoff` 시각.
- `approved_action`: 인계 직전 승인 처리. 자동 인계면 `team_approve` 또는 `exec_approve`, 수동 인계면 `null`.
- 금액은 정수(원)다. 화면에서 계산하지 않는다.

### 오류

모두 기존 API와 같은 `{ "error": "<code>", "reason": "..." }` 형태다(2026-11-13 Claude 정정: 처음 적은 `{ ok:false, code }`는 기존 오류 형태와 달라 바꿈. 화면은 HTTP 상태 코드로 판단하면 된다).

| 상태 | code | 뜻 | 화면 처리 |
|---|---|---|---|
| 401 | NO_SESSION | 세션 없음 | 조회 중단, 안내 |
| 410 | DEMO_ENDED | 종료된 시연 | 조회 중단, "종료된 시연" 안내 |
| 409 | DEMO_ONLY | 업무 작업공간 | 패널을 열지 않음 |

## 2. 화면 연결 고리 (Claude가 `public/app.js`에 제공)

```js
window.W07 = {
  sid: () => '<현재 화면 세션 ID>' | null,
  demo: () => ({ sid, scenario }) | null, // 시연 화면이 아니면 null
};
document.addEventListener('w07:session', (e) => { /* e.detail = { sid, demo: boolean, scenario } */ });
```

- `w07:session`은 화면의 세션이 바뀔 때마다 발생한다(첫 표시, 업무↔시연 전환, 시연 종료).
- ERP 패널(`public/erp.js`)은 이 두 가지만 쓴다. `app.js` 내부 변수는 직접 건드리지 않는다.

## 3. 근거·코드 표시 DOM 규약

- 식별 코드(거래처 `D-…`, 그룹 `G-…`, 요청 `PR-…`, 장려금 `RB-…`/`DC-…`, 변경·소명 번호): `<span class="ref" data-ref="code">G-011</span>`
- 출처(자료 파일명·규칙 문서명·근거 목록): `<span class="ref" data-ref="source">…</span>`. 블록이면 `<div class="ref" data-ref="source">` 또는 `<details class="ref" data-ref="source">`.
- 상호는 감싸지 않는다. 상호가 먼저 오고 코드는 뒤에 보조로 붙는다.
- **기본 상태는 숨김이다.** 토글은 `<html>`의 `data-refs` 속성만 바꾼다.
  - `data-refs="on"`이면 표시, 없거나 `off`면 숨김.
  - CSS(Codex): `html:not([data-refs="on"]) .ref { display: none !important; }`
  - 기억: `localStorage` 키 `w07.refs`(값 `on`/`off`). 읽기·쓰기는 try/catch로 감싼다. 실패하면 기본 숨김.
- 토글 버튼(Codex): `<button type="button" id="refs-toggle" aria-pressed="false">근거·코드 보기</button>`. 누르면 `aria-pressed`와 문구('근거·코드 숨기기')를 함께 바꾼다.
- 감싸는 쪽은 Claude가 맡는다(`app.js`의 코드 표시 함수, 코파일럿 답변, 판정 사실 표, 출처 목록). 숨기고 보이는 쪽은 Codex가 맡는다(CSS와 버튼).

## 4. 좌우 분할 · 가상 ERP 패널 (Codex 구현)

- 분할은 시연 세션에서만 연다. 업무 작업공간에서는 ERP 버튼과 패널이 없다.
  - 여는 버튼: 시연 배너의 `<button type="button" id="erp-open" aria-controls="erp-panel" aria-expanded="false">회계팀 ERP 열기</button>`
  - 분할 상태는 `document.body.classList`의 `erp-split`로 표시한다.
- 패널: `<aside id="erp-panel" class="erp" aria-label="가상 ERP · 회계팀" hidden>`, 스크립트 `public/erp.js`(module, `app.js` 다음에 불러옴).
- 데스크톱(≥1100px): 왼쪽 = 기존 화면 전체(`.layout`), 오른쪽 = ERP. ERP 너비는 40%, 최소 380px.
- 모바일(<900px): 위쪽 탭 `[영업지원] [회계팀 ERP]` 중 하나만 보인다. 키보드로 탭을 오갈 수 있게 `role="tablist"`를 쓴다.
- ERP 틀은 하드코딩한다(가상 회사 ERP 머리글, 왼쪽 메뉴: 수신함 · 전표 · 지급 · 거래처 · 보고서). **동작하는 메뉴는 수신함 하나**다. 나머지는 비활성(`aria-disabled="true"`)이고 "시연에서 사용하지 않음"을 표시한다.
- 수신함:
  - 계약 API를 **3초마다** 조회한다. 패널이 보이고 `document.visibilityState === 'visible'`일 때만 조회한다.
  - `fetch(url, { headers: { 'x-session-id': W07.sid() }, cache: 'no-store' })`. `localStorage`·`sessionStorage`·`postMessage`로 데이터를 넘기지 않는다(세션 ID는 `W07.sid()`로만 얻음).
  - 표시: 상호(`unit_name`) · 합산액 · 필요 승인 · 상태 · 인계 시각 · 수취 내역. 코드는 §3 규약으로 보조 표시.
  - 0건이면 "아직 인계된 건이 없습니다"를 표시한다(자동 인계 시연의 시작 화면).
  - **신규 건수 배지**: 이 화면에서 아직 보지 않은 `request_id` 수. 수신함 목록이 화면에 보이면 본 것으로 친다. 세션이 바뀌면 다시 센다.
  - 안내 문구: "역할 분리는 시연용입니다(로그인·권한 없음). 인계는 지급 완료가 아닙니다."
- 오류 응답은 §1 표대로 처리하고 조회를 멈춘다.

### 병합 때 Claude가 정정한 것 (2026-11-13)
- 조회: 패널이 닫혀 있어도 시연 세션이면 3초마다 조회한다(닫힌 동안 들어온 건을 'ERP 열기' 배지로 알림). 탭이 보이지 않으면(`visibilityState !== 'visible'`) 쉰다.
- 신규 배지: 목록이 보인다고 바로 지우지 않는다. '수신함' 메뉴나 그 건을 누르면(Enter 포함) 확인한 것으로 친다. 확인 전 건에는 '신규' 표시.
- 토글 버튼 위치: 머리글(`.top`) 연결 상태 옆. 분할 중에도 코파일럿 버튼은 보인다.
- 모바일 탭 막대는 `hidden` 속성 없이 CSS로만 숨긴다(전역 `[hidden] { display:none !important }` 때문).
- 추천 질문 44px·줄바꿈은 모바일(<900px)에만, 데스크톱은 32px로 답변 영역을 지킨다. 추천 질문·입력 예시는 코드 대신 상호로 쓴다.

## 5. 파일 소유권

| 파일 | 쓰기 | 다른 쪽 |
|---|---|---|
| `public/erp.js` (신규) | Codex | Claude 읽기 |
| `public/style.css` | Codex | Claude 읽기(필요한 규칙은 Claude가 Codex에게 요청) |
| `public/index.html` | Codex | Claude 읽기 |
| `public/app.js` | Claude | Codex 읽기 |
| `public/understand.js`, `public/explain.js`, `public/markdown.js` | Claude | Codex 읽기 |
| `public/rules.js`, `public/actions.js` | 아무도 쓰지 않음 | — |
| `server/*`, `scripts/*` | Claude | Codex 읽기 |
| `docs/CONTRACT_ERP_SPLIT.md` | Claude | 변경이 필요하면 Codex가 보고 |

## 6. 완료 기준 (Phase 3에서 확인)

1. B에서 이어받은 C 시연에서 ERP 수신함 0건 → 임원 승인 → **3초 안에** 1건, 신규 배지 1
2. 기본 상태에서 화면과 코파일럿 답에 거래처 식별 코드가 보이지 않고, 토글을 켜면 보임
3. 업무↔시연 전환 시 코파일럿 대화가 섞이지 않음
4. 시연 흐름 문구가 '임원 승인 → 회계팀 자동 인계 → 지급 처리 기록(모의)' 세 단계로 나뉨
5. 모바일 375px: 탭 전환, 가로 넘침 없음, 추천 질문 줄바꿈
6. 원자료 표 무변경, 기존 자동 시험 전체 통과
