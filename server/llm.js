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

const SYSTEM = [
  '당신은 Corevia Cosmetics 영업지원팀 담당자를 돕는 설명 보조자다.',
  '규칙: 아래 "사실" JSON에 있는 내용과 숫자만 사용한다. 새로운 금액·건수·판정을 만들지 않는다.',
  '승인·반려·지급·인계를 결정하거나 실행했다고 말하지 않는다. 결정은 담당자가 화면에서 한다.',
  '정황을 부정·횡령으로 단정하지 않는다. 시연용 모의 처리를 실제 은행 지급처럼 표현하지 않는다.',
  '회계 비전문가가 이해하도록 쉬운 한국어 3~5문장으로 답한다. 업무 용어는 괄호로 덧붙인다.',
  '2문장마다 빈 줄로 문단을 나눈다. 핵심 금액·판정만 **굵게** 표시할 수 있고, 표·링크·제목은 쓰지 않는다.',
].join('\n');

export async function explainWithLlm(question, facts) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), LLM_LIMITS.timeoutMs);
  const started = Date.now();
  try {
    const r = await fetch(`${base()}/chat/completions`, {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.LLM_API_KEY}` },
      body: JSON.stringify({
        model: process.env.LLM_MODEL,
        max_completion_tokens: LLM_LIMITS.maxTokens, // 최신 모델은 max_tokens 대신 이 이름만 받는다
        messages: [
          { role: 'system', content: SYSTEM },
          { role: 'user', content: `질문: ${question.slice(0, 500)}\n\n사실(JSON, 서버 규칙 계산값):\n${JSON.stringify({ target: facts.target, facts: facts.facts, sources: facts.sources })}` },
        ],
      }),
    });
    const j = await r.json().catch(() => ({}));
    const usage = j.usage ? { input_tokens: j.usage.prompt_tokens ?? null, output_tokens: j.usage.completion_tokens ?? null, reasoning_tokens: j.usage.completion_tokens_details?.reasoning_tokens ?? null } : null;
    if (!r.ok) throw Object.assign(new Error(`LLM HTTP ${r.status}${j.error?.code ? ` ${j.error.code}` : ''}`), { usage });
    const text = j.choices?.[0]?.message?.content?.trim();
    if (!text) throw Object.assign(new Error(`LLM 빈 응답(finish_reason=${j.choices?.[0]?.finish_reason ?? '없음'})`), { usage });
    return { text, latency: Date.now() - started, usage, model: j.model || process.env.LLM_MODEL };
  } finally { clearTimeout(timer); }
}
