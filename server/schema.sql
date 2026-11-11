-- W07 영업지원 코파일럿 스키마. 서버 시작 시 실행(이미 있으면 건너뜀). 금액은 원 단위 정수.
-- 원본(src_*)은 시작할 때마다 데이터 파일에서 다시 적재하는 읽기 전용 사본이다.
CREATE TABLE IF NOT EXISTS app_meta (key text PRIMARY KEY, value text NOT NULL);

CREATE TABLE IF NOT EXISTS src_agencies (agency_id text PRIMARY KEY, row jsonb NOT NULL);
CREATE TABLE IF NOT EXISTS src_rebates (rebate_id text PRIMARY KEY, row jsonb NOT NULL);
CREATE TABLE IF NOT EXISTS src_deposits (deposit_id text PRIMARY KEY, row jsonb NOT NULL);

-- 시연 작업공간. 같은 세션의 모든 쓰기는 이 행을 먼저 잠근다(정정·승인 동시성 직렬화).
CREATE TABLE IF NOT EXISTS sessions (
  session_id uuid PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen timestamptz NOT NULL DEFAULT now(),
  llm_day date,
  llm_count integer NOT NULL DEFAULT 0
);

-- 지급 요청: 스냅샷·증빙·이력은 통째로 읽고 쓰는 문서(doc). 상태·버전은 조회·충돌 검사용 칼럼.
CREATE TABLE IF NOT EXISTS payout_requests (
  session_id uuid NOT NULL REFERENCES sessions ON DELETE CASCADE,
  request_id text NOT NULL,
  status text NOT NULL,
  version integer NOT NULL DEFAULT 1,
  doc jsonb NOT NULL,
  PRIMARY KEY (session_id, request_id)
);

-- 같은 장려금은 취소되지 않은 요청 하나에만 담긴다(DB가 중복을 막는다).
CREATE TABLE IF NOT EXISTS request_rebates (
  session_id uuid NOT NULL,
  request_id text NOT NULL,
  rebate_id text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  FOREIGN KEY (session_id, request_id) REFERENCES payout_requests ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS request_rebates_active_uq ON request_rebates (session_id, rebate_id) WHERE active;

-- 상태 전이·증빙 변경 감사 이력(추가만).
CREATE TABLE IF NOT EXISTS request_events (
  id bigserial PRIMARY KEY,
  session_id uuid NOT NULL REFERENCES sessions ON DELETE CASCADE,
  request_id text NOT NULL,
  at timestamptz NOT NULL DEFAULT now(),
  action text NOT NULL,
  from_status text,
  to_status text,
  note text NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS master_changes (
  session_id uuid NOT NULL REFERENCES sessions ON DELETE CASCADE,
  change_id text NOT NULL,
  doc jsonb NOT NULL,
  PRIMARY KEY (session_id, change_id)
);

CREATE TABLE IF NOT EXISTS letters (
  session_id uuid NOT NULL REFERENCES sessions ON DELETE CASCADE,
  case_id text NOT NULL,
  doc jsonb NOT NULL,
  PRIMARY KEY (session_id, case_id)
);

-- 멱등 키: 같은 세션·같은 키·같은 요청 본문이면 처음 응답을 그대로 돌려준다.
CREATE TABLE IF NOT EXISTS idempotency_keys (
  session_id uuid NOT NULL REFERENCES sessions ON DELETE CASCADE,
  key text NOT NULL,
  request_hash text NOT NULL,
  response jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (session_id, key)
);

CREATE TABLE IF NOT EXISTS llm_usage (day date PRIMARY KEY, count integer NOT NULL DEFAULT 0);

CREATE TABLE IF NOT EXISTS ai_logs (
  id bigserial PRIMARY KEY,
  session_id uuid,
  at timestamptz NOT NULL DEFAULT now(),
  question text NOT NULL,
  source text NOT NULL,
  model text,
  latency_ms integer,
  error text,
  answer text
);
ALTER TABLE ai_logs ADD COLUMN IF NOT EXISTS input_tokens integer;
ALTER TABLE ai_logs ADD COLUMN IF NOT EXISTS output_tokens integer;

-- 시연 전용(세션별 격리): 입금 예정 기록(원자료 회수 입금과 다른 모델)과 타 부서 확인 요청. 원자료 표와 무관하게 이 세션 행만 만들고 지운다.
CREATE TABLE IF NOT EXISTS demo_schedules (
  session_id uuid NOT NULL REFERENCES sessions ON DELETE CASCADE,
  schedule_id text NOT NULL,
  doc jsonb NOT NULL,
  PRIMARY KEY (session_id, schedule_id)
);
CREATE TABLE IF NOT EXISTS dept_requests (
  session_id uuid NOT NULL REFERENCES sessions ON DELETE CASCADE,
  dept_request_id text NOT NULL,
  status text NOT NULL,
  doc jsonb NOT NULL,
  PRIMARY KEY (session_id, dept_request_id)
);

-- A/B 시연 하위 세션(업무 작업공간에 종속). scenario가 있으면 원자료 대신 server/scenarios.js 가상 데이터로 판정한다.
-- 종료해도 행·처리 이력은 지우지 않고 ended_at만 기록한다(접근은 lockSession에서 410으로 차단).
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS scenario text;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS parent_id uuid;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS ended_at timestamptz;
