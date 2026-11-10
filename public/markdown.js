// AI 답변용 최소 Markdown 렌더러. 먼저 전체를 HTML 이스케이프한 뒤 허용한 표기만 태그로 바꾼다(XSS 방지).
// 지원: 문단(빈 줄), 목록(- * 1.), **굵게**, *기울임*, `코드`. 링크·이미지·HTML은 지원하지 않는다(그대로 글자로 보임).
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function inline(s) {
  return s
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
}

// 빈 줄 없이 길게 이어진 문단은 2문장씩 끊어 읽기 쉽게 한다.
function splitLong(p) {
  const parts = p.split(/(?<=[다요까]\.|[.?!])\s+(?=\S)/);
  if (parts.length <= 2) return [p];
  const out = [];
  for (let i = 0; i < parts.length; i += 2) out.push(parts.slice(i, i + 2).join(' '));
  return out;
}

export function renderMarkdown(text) {
  const blocks = esc(text).replace(/\r\n/g, '\n').split(/\n\s*\n/);
  const html = [];
  for (const b of blocks) {
    const lines = b.split('\n').map((l) => l.trim()).filter(Boolean);
    if (!lines.length) continue;
    if (lines.every((l) => /^[-*]\s+/.test(l))) html.push(`<ul>${lines.map((l) => `<li>${inline(l.replace(/^[-*]\s+/, ''))}</li>`).join('')}</ul>`);
    else if (lines.every((l) => /^\d+\.\s+/.test(l))) html.push(`<ol>${lines.map((l) => `<li>${inline(l.replace(/^\d+\.\s+/, ''))}</li>`).join('')}</ol>`);
    else for (const p of splitLong(lines.join(' '))) html.push(`<p>${inline(p)}</p>`);
  }
  return html.join('');
}
