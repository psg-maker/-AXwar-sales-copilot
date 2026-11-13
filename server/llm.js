// LLM 호출(설명 문장만). OpenAI 호환 Chat Completions 형식, SDK 없이 fetch 한 번.
// 키·모델·주소는 환경변수(LLM_API_KEY 비밀값, LLM_MODEL, LLM_BASE_URL). 없으면 호출하지 않는다.
// maxTokens: 출력 상한(추론형 모델은 내부 추론 토큰도 이 안에서 쓴다)
export const LLM_LIMITS = { perSessionPerDay: 20, totalPerDay: 300, timeoutMs: 15000, maxTokens: 1200 }; // 횟수는 사용자 승인 초기값

const hasEnv = () => Boolean(process.env.LLM_API_KEY && process.env.LLM_MODEL && process.env.LLM_BASE_URL);
const base = () => process.env.LLM_BASE_URL.replace(/\/$/, '');

// 기동 시 모델 조회(GET /models/{id}, 문장 생성 없음)로 사용 가능 여부만 확인한다. 없는 모델이면 유료 호출을 하지 않는다.
export const modelCheck = { status: 'not_configured', http: null, checked_at: null };
export async function checkModel() {
  if (!hasEnv()) return;
  try {
    const r = await fetch(`${base()}/models/${encodeURIComponent(process.env.LLM_MODEL)}`, {
      headers: { authorization: `Bearer ${process.env.LLM_API_KEY}` }, signal: AbortSignal.timeout(10000),
    });
    Object.assign(modelCheck, { status: r.ok ? 'available' : r.status === 404 ? 'not_found' : 'error', http: r.status, checked_at: new Date().toISOString() });
  } catch (e) {
    Object.assign(modelCheck, { status: 'unreachable', http: null, checked_at: new Date().toISOString() });
  }
}

export const llmConfigured = () => hasEnv() && modelCheck.status === 'available';

// 서버 주도 문장 생성: AI는 문장 번호·순서·다음 행동만 고른다(자유 문장 금지). 문장은 서버가 조립한다.
const SYSTEM = [
  '당신은 Corevia Cosmetics 영업지원팀 코파일럿의 답변 설계자다. 문장을 직접 쓰지 않는다.',
  '"문장" 목록은 서버가 원자료와 업무 규칙으로 계산·확정한 완성 문장이다. 질문의 의도를 파악해 답에 필요한 문장 번호를 설명 순서대로 고른다.',
  '"다음 행동" 목록에서 사용자에게 권할 화면을 0~2개 고른다.',
  '출력은 JSON 하나만: {"sentences":["S3","S7"],"actions":["A1"]}. 다른 글은 쓰지 않는다.',
  '규칙 1: 질문한 거래처·그룹·기간과 맞는 문장만 고른다. 질문이 묻는 값(차액, 비율, 만 원·억 원 환산, 월평균 등)이 있으면 그 문장을 고른다.',
  '규칙 2: 승인권자·기준 초과 여부를 설명할 때는 종류가 verdict인 판정 문장을 함께 고른다.',
  '규칙 3: 질문 내용이 목록에 없으면(지난달 비교, 예측 등) N1을 고른다. 불일치·입금 정황을 설명하면 N2를 고른다. 승인·지급 처리를 요청하면 N3를 고른다.',
  '규칙 4: 문장은 3~8개. 같은 내용을 반복하지 않는다.',
  '규칙 5: 지난달·특정 월·월별 비교 질문은 주제 history 문장(산정·신청 실적)을 고른다. 각 문장의 대상·기간 칸이 질문과 맞는지 본다. 판정·기간 해석·지급 확정 안내는 서버가 덧붙인다.',
].join('\n');

// 시연에서 같은 질문에 같은 답이 나오도록 temperature를 0으로 고정한다.
// 추론 계열 모델은 이 값을 거부(400)하므로, 거부되면 한 번만 빼고 다시 보내고 이후 호출은 처음부터 뺀다(프로세스 메모리).
export const llmRuntime = { temperature: 'unknown' }; // unknown | applied | unsupported

export async function explainWithLlm(question, cat) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), LLM_LIMITS.timeoutMs);
  const started = Date.now();
  const call = (withTemp) => fetch(`${base()}/chat/completions`, {
    method: 'POST',
    signal: ctrl.signal,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.LLM_API_KEY}` },
    body: JSON.stringify({
      model: process.env.LLM_MODEL,
      max_completion_tokens: LLM_LIMITS.maxTokens, // 최신 모델은 max_tokens 대신 이 이름만 받는다
      ...(withTemp ? { temperature: 0 } : {}),
      response_format: { type: 'json_object' }, // 문장 번호 선택(JSON)만 받는다
      messages: [
        { role: 'system', content: SYSTEM },
        { role: 'user', content: `질문: ${question.slice(0, 500)}\n\n${JSON.stringify({ 서버해석: { 대상: [...cat.named, ...(cat.persons || [])].join('·') || '지정 없음', 기간: cat.months.join(', ') || '지정 없음', 기간확정불가: cat.relative }, 문장: cat.sentences.map((x) => ({ 번호: x.id, 주제: x.topic, 종류: x.kind, 대상: x.fact?.meta?.scope === 'all' ? '전체' : x.fact?.meta?.subject?.join('·') || '', 기간: x.fact?.meta?.period || '', 문장: x.text })), 다음행동: cat.actions.map((x) => ({ 번호: x.id, 화면: x.label })) })}` },
      ],
    }),
  });
  try {
    const withTemp = llmRuntime.temperature !== 'unsupported';
    let r = await call(withTemp);
    let j = await r.json().catch(() => ({}));
    // 모델이 temperature를 받지 않으면(400, param/message에 temperature) 그 사실을 기억하고 한 번만 빼고 재시도한다.
    if (!r.ok && withTemp && r.status === 400 && /temperature/i.test(`${j.error?.param || ''} ${j.error?.message || ''}`)) {
      llmRuntime.temperature = 'unsupported';
      console.log('llm: 이 모델은 temperature를 지원하지 않습니다 → 이후 호출에서 제외합니다.');
      r = await call(false);
      j = await r.json().catch(() => ({}));
    } else if (r.ok && withTemp) llmRuntime.temperature = 'applied';
    const usage = j.usage ? { input_tokens: j.usage.prompt_tokens ?? null, output_tokens: j.usage.completion_tokens ?? null, reasoning_tokens: j.usage.completion_tokens_details?.reasoning_tokens ?? null } : null;
    if (!r.ok) throw Object.assign(new Error(`LLM HTTP ${r.status}${j.error?.code ? ` ${j.error.code}` : ''}`), { usage });
    const text = j.choices?.[0]?.message?.content?.trim();
    if (!text) throw Object.assign(new Error(`LLM 빈 응답(finish_reason=${j.choices?.[0]?.finish_reason ?? '없음'})`), { usage });
    return { text, latency: Date.now() - started, usage, model: j.model || process.env.LLM_MODEL };
  } finally { clearTimeout(timer); }
}
