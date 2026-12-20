// Claude API로 영상 속 맛집 추출 (설정에 API 키를 넣은 경우에만 불러옴)
import Anthropic from "https://cdn.jsdelivr.net/npm/@anthropic-ai/sdk@1.15.0/+esm";

const MODEL = "claude-opus-5-5";

function parseLoose(text) {
  const a = text.indexOf("{"), b = text.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(text.slice(a, b + 1)); } catch { return null; }
}

function friendly(err) {
  const e = new Error(err?.message || String(err));
  if (err instanceof Anthropic.AuthenticationError) e.userMessage = "Claude API 키가 올바르지 않아요. 설정에서 키를 확인해 주세요.";
  else if (err instanceof Anthropic.PermissionDeniedError) e.userMessage = "이 API 키로는 요청할 권한이 없어요.";
  else if (err instanceof Anthropic.RateLimitError) e.userMessage = "요청이 많아요. 잠시 후 다시 시도해 주세요.";
  else if (err instanceof Anthropic.APIConnectionError) e.userMessage = "Claude에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.";
  else if (err instanceof Anthropic.APIError) e.userMessage = `Claude API 오류(${err.status ?? "?"})가 났어요: ${err.message}`;
  return e;
}

export async function extractWithClaude({ apiKey, url, title = "", description = "" }) {
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });
  const hasDesc = description.trim().length > 30;
  const prompt = `아래 유튜브 영상에서 소개된 식당을 모두 찾아 줘.
영상 링크: ${url}
제목: ${title || "(모름)"}
설명란:
"""${description.slice(0, 6000) || "(없음)"}"""

${hasDesc ? "설명란과 제목을 근거로 찾되, 필요하면 웹 검색으로 확인해." : "설명란이 없으니 웹 검색으로 영상 제목·채널·관련 블로그를 찾아 확인해."}
- 영상에 실제로 나온 식당만. 확인이 안 되면 restaurants를 빈 배열로.
- area는 카카오맵 검색용 "시/구/동" 지역, address는 알면 도로명 주소.
- summary는 영상에서 소개한 내용 한두 문장, menus는 "메뉴 가격" 형식 최대 4개.
- 아래 JSON 하나만 답해:
{"restaurants":[{"name":"","area":"","address":"","summary":"","menus":[]}]}`;
  const messages = [{ role: "user", content: prompt }];

  try {
    for (let i = 0; i < 5; i++) {
      const res = await client.beta.messages.create({
        model: MODEL,
        max_tokens: 16000,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        output_config: { effort: "medium" },
        tools: [{ type: "web_search_20260318", name: "web_search", max_uses: hasDesc ? 3 : 8 }],
        messages,
      });
      if (res.stop_reason === "pause_turn") { messages.push({ role: "assistant", content: res.content }); continue; }
      if (res.stop_reason === "refusal") {
        const e = new Error("refusal"); e.userMessage = "Claude가 이 요청을 처리하지 않았어요."; throw e;
      }
      const text = res.content.filter((b) => b.type === "text").map((b) => b.text).join("\n");
      const json = parseLoose(text);
      if (!json || !Array.isArray(json.restaurants)) {
        const e = new Error("bad json"); e.userMessage = "Claude 답변을 읽지 못했어요. 한 번 더 시도해 주세요."; throw e;
      }
      return json;
    }
    const e = new Error("too many pauses"); e.userMessage = "검색이 오래 걸려 멈췄어요. 한 번 더 시도해 주세요."; throw e;
  } catch (err) {
    if (err.userMessage) throw err;
    throw friendly(err);
  }
}
