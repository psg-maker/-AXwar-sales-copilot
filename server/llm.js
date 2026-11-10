// LLM 호출(설명 문장만). OpenAI 호환 Chat Completions 형식, SDK 없이 fetch 한 번.
// 키·모델·주소는 환경변수(LLM_API_KEY 비밀값, LLM_MODEL, LLM_BASE_URL). 없으면 호출하지 않는다.
export const LLM_LIMITS = { perSessionPerDay: 20, totalPerDay: 300, timeoutMs: 15000, maxTokens: 600 }; // 사용자 승인 초기값

export const llmConfigured = () => Boolean(process.env.LLM_API_KEY && process.env.LLM_MODEL && process.env.LLM_BASE_URL);

const SYSTEM = [
  '당신은 Corevia Cosmetics 영업지원팀 담당자를 돕는 설명 보조자다.',
  '규칙: 아래 "사실" JSON에 있는 내용과 숫자만 사용한다. 새로운 금액·건수·판정을 만들지 않는다.',
  '승인·반려·지급·인계를 결정하거나 실행했다고 말하지 않는다. 결정은 담당자가 화면에서 한다.',
  '정황을 부정·횡령으로 단정하지 않는다. 시연용 모의 처리를 실제 은행 지급처럼 표현하지 않는다.',
  '회계 비전문가가 이해하도록 쉬운 한국어 3~5문장으로 답한다. 업무 용어는 괄호로 덧붙인다.',
].join('\n');

export async function explainWithLlm(question, facts) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), LLM_LIMITS.timeoutMs);
  const started = Date.now();
  try {
    const r = await fetch(`${process.env.LLM_BASE_URL.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.LLM_API_KEY}` },
      body: JSON.stringify({
        model: process.env.LLM_MODEL,
        max_tokens: LLM_LIMITS.maxTokens,
        temperature: 0.2,
        messages: [
          { role: 'system', content: SYSTEM },
          { role: 'user', content: `질문: ${question.slice(0, 500)}\n\n사실(JSON, 서버 규칙 계산값):\n${JSON.stringify({ target: facts.target, facts: facts.facts, sources: facts.sources })}` },
        ],
      }),
    });
    if (!r.ok) throw new Error(`LLM HTTP ${r.status}`);
    const j = await r.json();
    const text = j.choices?.[0]?.message?.content?.trim();
    if (!text) throw new Error('LLM 빈 응답');
    return { text, latency: Date.now() - started };
  } finally { clearTimeout(timer); }
}
