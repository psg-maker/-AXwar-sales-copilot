검토 방식: 코드 추론 (서버는 8080에서 시작했으나 PostgreSQL 미연결, 브라우저 화면 확인 불가)

- [중간] 회계팀 ERP 탭 / 360·390px / AI 코파일럿 버튼은 보이지만 패널이 숨겨진 영업지원 레이아웃 안에 있어 열리지 않습니다. / 근거: [index.html:43](/C:/Users/lntin/Documents/axwar-ui-work/repo/public/index.html:43), [index.html:61](/C:/Users/lntin/Documents/axwar-ui-work/repo/public/index.html:61), [style.css:167](/C:/Users/lntin/Documents/axwar-ui-work/repo/public/style.css:167) / ERP 탭에서도 코파일럿 패널을 표시할 수 있도록 패널 위치나 탭 전환 동작을 조정하세요.
- [중간] 3. 승인·회계 전달 / 360·390px / 요청 목록 전체가 선택한 요청의 상세 내용보다 먼저 표시되어, 상세 작업까지 긴 목록을 지나 스크롤해야 할 수 있습니다. / 근거: [app.js:708](/C:/Users/lntin/Documents/axwar-ui-work/repo/public/app.js:708), [style.css:389](/C:/Users/lntin/Documents/axwar-ui-work/repo/public/style.css:389), [style.css:415](/C:/Users/lntin/Documents/axwar-ui-work/repo/public/style.css:415) / 모바일에서는 목록을 접거나 높이를 제한하고, 선택한 요청 상세로 쉽게 이동할 수 있게 하세요.
- [중간] 공통 상단·업무 동작 / 360·390px / 근거 버튼과 시연 메뉴는 높이가 36px이며, 기본 버튼도 44px보다 작게 렌더링될 수 있습니다. / 근거: [style.css:20](/C:/Users/lntin/Documents/axwar-ui-work/repo/public/style.css:20), [style.css:88](/C:/Users/lntin/Documents/axwar-ui-work/repo/public/style.css:88), [style.css:421](/C:/Users/lntin/Documents/axwar-ui-work/repo/public/style.css:421) / 모바일에서 주요 조작 요소의 최소 높이를 44px로 맞추세요.
- [중간] 이번 달 할 일 / 360·390px / 안내, 요약, 6단계 진행 표시 뒤에 할 일 목록이 이어집니다. 모바일에서는 첫 실행 항목이 첫 화면 아래로 밀릴 수 있습니다. 이는 CSS와 마크업에 따른 추정입니다. / 근거: [app.js:357](/C:/Users/lntin/Documents/axwar-ui-work/repo/public/app.js:357), [app.js:363](/C:/Users/lntin/Documents/axwar-ui-work/repo/public/app.js:363), [app.js:369](/C:/Users/lntin/Documents/axwar-ui-work/repo/public/app.js:369), [app.js:371](/C:/Users/lntin/Documents/axwar-ui-work/repo/public/app.js:371) / 첫 할 일을 요약 바로 아래에 배치하거나 진행 단계의 세부 표시를 접을 수 있게 하세요.
- [낮음] 홈과 승인 화면 / 1280·1440px 및 모바일 / 화면 제목은 “승인·회계 전달”이지만 홈의 이동 버튼은 “승인과 회계 전달”로 표기됩니다. / 근거: [app.js:367](/C:/Users/lntin/Documents/axwar-ui-work/repo/public/app.js:367), [app.js:729](/C:/Users/lntin/Documents/axwar-ui-work/repo/public/app.js:729) / 메뉴와 제목에서 같은 용어를 사용하세요.

**astra가 먼저 할 일 5개**

1. ERP 탭에서도 AI 코파일럿을 열 수 있게 패널 표시 구조를 수정합니다.
2. 모바일 승인 화면에서 선택 요청 상세에 바로 접근할 수 있게 합니다.
3. 상단과 주요 업무 버튼의 터치 높이를 44px 이상으로 맞춥니다.
4. 홈에서 첫 할 일을 더 빠르게 찾도록 안내와 진행 요약을 압축합니다.
5. 승인 화면 명칭을 홈 이동 버튼과 통일합니다.