// Gemini API로 영상·음성 속 맛집 추출 (설정에 Gemini API 키를 넣은 경우에만 사용)
// - 유튜브 URL을 file_data.file_uri로 넘겨 Gemini가 영상(화면·자막)과 음성을 직접 살펴요.
// - 브라우저에서 https://generativelanguage.googleapis.com 로 직접 호출해요 (CORS 지원, 키는 x-goog-api-key 헤더로만 보내요).
// - API 키는 코드에 넣지 않고 localStorage(설정)에만 저장해요.
const BASE = "https://generativelanguage.googleapis.com/v1beta";

// 2026-12 기준 Gemini 현역 모델 (gemini-2.5-* · gemini-2.0-* 는 2026-12-01 폐기됨)
// 설정의 '사용 가능한 모델 목록 불러오기'(ListModels)로 gemini-helium · gemini-4-* 등도 고를 수 있어요.
export const GEMINI_MODELS = [
  { id: "gemini-3.5-flash-lite", label: "gemini-3.5-flash-lite · 기본 (빠르고 경제적)" },
  { id: "gemini-3.6-flash", label: "gemini-3.6-flash · 균형형" },
  { id: "gemini-3.8-flash", label: "gemini-3.8-flash · 고성능" },
];
export const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";
export const PREFERRED_GEMINI_MODELS = GEMINI_MODELS.map((m) => m.id);

// 폐기된 Gemini 1.x/2.x (gemini-2.5-flash, gemini-2.5-flash-lite, gemini-2.0-flash 등)
const DEPRECATED_MODEL_RE = /^gemini-[12](?:[.\-]|$)/i;
export const isDeprecatedGeminiModel = (id) => DEPRECATED_MODEL_RE.test(String(id ?? "").trim());
// 저장된 설정이 구형 모델이거나 예전 기본값(gemini-helium, 무료 검색 연동 제한)이면 새 기본 모델로 옮겨요.
export const shouldMigrateGeminiModel = (id) => {
  const s = String(id ?? "").trim();
  return isDeprecatedGeminiModel(s) || /^gemini-helium$/i.test(s);
};

// 오류 문구에 API 키가 섞여 나오지 않게 지워요 (AQ. 키 · AIza 키 모두)
const scrub = (text, key) => {
  let s = String(text || "");
  if (key) s = s.split(key).join("***");
  return s.replace(/AQ\.[A-Za-z0-9._\-]{8,}/g, "AQ.•••").replace(/AIza[0-9A-Za-z_\-]{8,}/g, "AIza•••");
};
/** 오류 본문에서 첫 줄만 120자까지 (키는 가림) */
const firstLine = (text, max = 120) => {
  const line = String(text || "").split(/\r?\n/).map((s) => s.trim()).find(Boolean) || "";
  return line.length > max ? line.slice(0, max - 1).trimEnd() + "…" : line;
};
const AQ_HINT = "새로 만든 AQ. 키는 1분 뒤 다시 시도하거나 AI Studio 상세 화면의 'Copy key'로 전체 키를 복사했는지 확인해 주세요.";

function apiError(status, data, key) {
  const raw = data?.error?.message || "";
  const msg = scrub(raw, key);
  const detail = firstLine(msg, 120);
  const e = new Error(msg || `HTTP ${status}`);
  e.status = status;
  if (/API key not valid|API_KEY_INVALID|API key expired/i.test(raw)) e.userMessage = `Gemini API 키가 올바르지 않아요. 설정 → AI 연결에서 키를 확인해 주세요. ${AQ_HINT}`;
  else if (status === 400) e.userMessage = `Gemini가 요청을 처리하지 못했어요${detail ? `: ${detail}` : ""}`;
  else if (status === 401) e.userMessage = `Gemini API 키에 권한이 없어요. ${AQ_HINT}`;
  else if (status === 403) e.userMessage = "Gemini API 키가 올바르지 않거나 이 모델을 쓸 권한이 없어요. 설정 → AI 연결에서 키와 모델을 확인해 주세요.";
  else if (status === 404) e.userMessage = `이 모델은 지금 이 키로 쓸 수 없어요.${detail ? ` (${detail})` : ""} 설정 → AI 연결에서 '사용 가능한 모델 목록 불러오기'를 눌러 보세요.`;
  else if (status === 429) e.userMessage = "Gemini 사용량 한도에 걸렸어요. 잠시 후 다시 시도하거나 다른 모델을 골라 보세요.";
  else if (status >= 500) e.userMessage = "Gemini 서버가 잠시 바빠요. 잠시 후 다시 시도해 주세요.";
  else e.userMessage = `Gemini API 오류(${status})${detail ? `: ${detail}` : ""}`;
  return e;
}

async function callApi(path, { apiKey, method = "GET", body }) {
  let res;
  try {
    res = await fetch(`${BASE}/${path}`, {
      method,
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    const e = new Error("network");
    e.userMessage = "Gemini에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.";
    throw e;
  }
  let data = null;
  try { data = await res.json(); } catch {}
  if (!res.ok) throw apiError(res.status, data, apiKey);
  return data;
}

/* ---------- 모델 목록 (ListModels) ---------- */
/** 모델 id에서 버전(주.부)을 뽑아요. 숫자 없는 이름(gemini-helium 등)은 가장 최신 세대로 봐요. */
function modelRank(id) {
  const m = /^gemini-(\d+)(?:\.(\d+))?/i.exec(id);
  if (!m) return { major: 99, minor: 0 };
  return { major: Number(m[1]), minor: m[2] ? Number(m[2]) : 0 };
}
/** 최신순 정렬: 버전 높은 순 → 정식 버전 먼저(preview 뒤로) → 이름순 */
export function sortGeminiModelsNewestFirst(ids) {
  return (Array.isArray(ids) ? ids : []).slice().sort((a, b) => {
    const ra = modelRank(a), rb = modelRank(b);
    if (ra.major !== rb.major) return rb.major - ra.major;
    if (ra.minor !== rb.minor) return rb.minor - ra.minor;
    const pa = /preview/i.test(a) ? 1 : 0, pb = /preview/i.test(b) ? 1 : 0;
    if (pa !== pb) return pa - pb;
    return a.localeCompare(b);
  });
}
/** 내 키의 목록에서 쓸 가장 적합한 모델: 3.5-flash-lite > 3.6-flash > 3.8-flash > 첫 번째 flash */
export function pickBestGeminiModel(ids) {
  const list = Array.isArray(ids) ? ids : [];
  if (!list.length) return "";
  for (const p of PREFERRED_GEMINI_MODELS) if (list.includes(p)) return p;
  return list.find((id) => /flash/i.test(id)) || list[0];
}
/** 이 키로 generateContent를 쓸 수 있는 모델 목록을 불러와요 (최신순) */
export async function listGeminiModels({ apiKey }) {
  const data = await callApi("models?pageSize=1000", { apiKey });
  const models = Array.isArray(data?.models) ? data.models : [];
  const ids = [], seen = new Set();
  for (const m of models) {
    if (!m || !Array.isArray(m.supportedGenerationMethods) || !m.supportedGenerationMethods.includes("generateContent")) continue;
    const id = String(m.name || "").replace(/^models\//, "").trim();
    if (!/^gemini-/i.test(id)) continue; // gemma 등 비-Gemini 계열 제외
    if (/tts|image|embedding|embed|live|transcribe|audio|robotics|computer-use|computer_use|veo|imagen|aqa/i.test(id)) continue;
    if (isDeprecatedGeminiModel(id)) continue; // 2026-12 폐기된 1.x/2.x 제외
    if (seen.has(id)) continue;
    seen.add(id); ids.push(id);
  }
  return { models: sortGeminiModelsNewestFirst(ids) };
}

/** 키와 모델이 실제로 쓸 수 있는지 확인해요 (토큰을 쓰지 않는 모델 정보 조회) */
export async function testGemini({ apiKey, model = DEFAULT_GEMINI_MODEL }) {
  const t0 = Date.now();
  const data = await callApi(`models/${encodeURIComponent(model)}`, { apiKey });
  const id = String(data?.name || "").replace(/^models\//, "") || model;
  const methods = Array.isArray(data?.supportedGenerationMethods) ? data.supportedGenerationMethods : [];
  if (methods.length && !methods.includes("generateContent")) {
    const e = new Error("no generateContent");
    e.userMessage = `${id} 모델은 이 앱에서 쓸 수 없어요. 다른 모델을 골라 주세요.`;
    throw e;
  }
  return { model: id, displayName: data?.displayName || "", ms: Date.now() - t0 };
}

const RESPONSE_SCHEMA = {
  type: "object",
  properties: {
    restaurants: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string", description: "식당 이름(상호). 지점명이 있으면 함께" },
          area: { type: "string", description: "카카오맵 검색용 지역. 예: 경북 경산시, 서울 강남구" },
          address: { type: "string", description: "영상에서 확인된 도로명 주소. 모르면 빈 문자열" },
          menus: { type: "array", items: { type: "string" }, description: "메뉴와 가격 (예: \"한우국밥 12,000원\") 최대 4개" },
          hours: { type: "string", description: "영업시간·휴무 안내. 모르면 빈 문자열" },
          phone: { type: "string", description: "전화번호. 모르면 빈 문자열" },
          summary: { type: "string", description: "영상에서 소개한 내용 한두 문장" },
          t: { type: "number", description: "영상에서 이 식당이 소개되는 시각(초). 모르면 0" },
        },
        required: ["name"],
      },
    },
  },
  required: ["restaurants"],
};

function parseLoose(text) {
  const a = text.indexOf("{"), b = text.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(text.slice(a, b + 1)); } catch { return null; }
}

/** 유튜브 URL(file_data.file_uri)로 영상·음성을 분석해 식당 목록을 돌려줘요 */
export async function extractWithGemini({ apiKey, model = DEFAULT_GEMINI_MODEL, url, title = "", description = "" }) {
  const prompt = `아래 유튜브 영상을 처음부터 끝까지 보고 들으면서(화면의 자막·간판·설명 문구와 음성/대사 모두), 영상에서 소개된 식당·카페를 모두 찾아 줘.
영상 URL: ${url}
제목: ${title || "(모름)"}
설명란:
"""${String(description || "").slice(0, 4000) || "(없음)"}"""

규칙:
- 영상에 실제로 나오거나 말로 소개된 식당만 넣어. 추측은 넣지 말고, 없으면 restaurants를 빈 배열로 해.
- name은 화면·자막에 나온 상호명 그대로.
- area는 카카오맵에서 검색하기 좋은 지역("시/군/구/동"), address는 영상에서 확인된 도로명 주소만(모르면 빈 문자열).
- menus는 "메뉴 가격" 형식으로 최대 4개, hours는 영업시간·휴무, phone은 전화번호(있을 때만, 없으면 빈 문자열).
- summary는 영상에서 이 식당을 소개한 내용 한두 문장.
- t는 영상에서 이 식당이 나오는 시각(초, 숫자). 모르면 0.
- 아래 JSON 하나만 답해: {"restaurants":[{"name":"","area":"","address":"","menus":[],"hours":"","phone":"","summary":"","t":0}]}`;

  const data = await callApi(`models/${encodeURIComponent(model)}:generateContent`, {
    apiKey,
    method: "POST",
    body: {
      contents: [{ role: "user", parts: [{ file_data: { file_uri: url } }, { text: prompt }] }],
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: RESPONSE_SCHEMA,
        thinkingConfig: { thinkingLevel: "low" },
        maxOutputTokens: 16384,
      },
    },
  });

  const cand = data?.candidates?.[0];
  if (!cand) {
    const reason = data?.promptFeedback?.blockReason || "";
    const e = new Error("no candidate");
    e.userMessage = reason
      ? `Gemini가 이 영상을 분석하지 못했어요(${reason}). 공개 영상만 분석할 수 있어요.`
      : "Gemini가 답을 만들지 못했어요. 한 번 더 시도해 주세요.";
    throw e;
  }
  const parts = cand.content?.parts || [];
  const text = parts.filter((p) => !p.thought && typeof p.text === "string").map((p) => p.text).join("\n");
  const json = parseLoose(text);
  if (!json || !Array.isArray(json.restaurants)) {
    const fr = cand.finishReason || "";
    const e = new Error("bad json");
    if (fr === "SAFETY" || fr === "PROHIBITED_CONTENT" || fr === "RECITATION" || fr === "BLOCKLIST") e.userMessage = `Gemini가 이 영상 내용을 답으로 만들지 못했어요(${fr}).`;
    else if (fr === "MAX_TOKENS") e.userMessage = "Gemini 답이 길어져 잘렸어요. 한 번 더 시도해 주세요.";
    else e.userMessage = "Gemini 답변을 읽지 못했어요. 한 번 더 시도해 주세요.";
    throw e;
  }
  const restaurants = json.restaurants
    .filter((r) => r && typeof r.name === "string" && r.name.trim())
    .map((r) => ({
      name: r.name.trim(),
      area: typeof r.area === "string" ? r.area.trim() : "",
      address: typeof r.address === "string" ? r.address.trim() : "",
      menus: Array.isArray(r.menus) ? r.menus.map(String).map((m) => m.trim()).filter(Boolean).slice(0, 4) : [],
      hours: typeof r.hours === "string" ? r.hours.trim() : "",
      phone: typeof r.phone === "string" ? r.phone.trim() : "",
      summary: typeof r.summary === "string" ? r.summary.trim() : "",
      t: Math.max(0, Math.round(Number(r.t) || 0)),
    }));
  return { restaurants };
}

/* ---------- 사진에서 가게 정보 읽기 (직접 방문 등록) ---------- */
const PHOTO_SCHEMA = {
  type: "object",
  properties: {
    name: { type: "string", description: "사진(간판·메뉴판·영수증)에서 읽은 상호명. 없으면 빈 문자열" },
    category: { type: "string", description: "업종 단서 (예: 한식, 국밥, 카페·디저트, 고기·구이). 없으면 빈 문자열" },
    addressHint: { type: "string", description: "간판·영수증 등에서 읽은 주소·지역 단서. 없으면 빈 문자열" },
    phone: { type: "string", description: "사진에서 읽은 전화번호. 없으면 빈 문자열" },
    menus: { type: "array", items: { type: "string" }, description: "메뉴판에서 읽히는 '메뉴 가격' 문자열, 최대 10개" },
    note: { type: "string", description: "사진에서 느껴지는 특징·분위기 한 줄. 없으면 빈 문자열" },
  },
  required: ["name", "category", "addressHint", "phone", "menus", "note"],
};

/**
 * 직접 방문 등록: 매장 사진(간판·메뉴판·음식 등, 최대 5장)을 inline_data(base64)로 보내
 * 사진에서 "분명히 보이는" 것만 구조화 JSON으로 읽어요.
 * 반환: { name, category, addressHint, phone, menus[], note }
 */
export async function extractSpotFromPhotos({ apiKey, model = DEFAULT_GEMINI_MODEL, photos = [], hint = "" }) {
  const imgs = (Array.isArray(photos) ? photos : []).filter((p) => p && p.mime && p.data).slice(0, 5);
  if (!imgs.length) { const e = new Error("no photos"); e.userMessage = "사진을 먼저 올려 주세요."; throw e; }
  const prompt = `첨부한 사진 ${imgs.length}장은 식당·카페의 간판, 메뉴판, 음식, 매장 안쪽 사진이야.
사진에서 "분명히 보이거나" 강하게 확인되는 것만 골라 아래 JSON 하나로만 답해.${hint ? `\n사용자가 적은 힌트: ${hint}` : ""}

규칙:
- name: 간판·메뉴판·영수증·벽 등에 보이는 상호명(지점명 포함 그대로). 보이지 않으면 "".
- category: 업종 단서(예: "한식", "국밥", "카페·디저트", "고기·구이", "일식"). 없으면 "".
- addressHint: 간판·영수증·메뉴판 아래쪽 등에서 읽히는 도로명·지역 단서. 없으면 "".
- phone: 전화번호. 없으면 "".
- menus: 메뉴판에서 읽히는 메뉴를 "메뉴 가격" 형식으로 최대 10개(가격이 없으면 메뉴 이름만). 없으면 [].
- note: 사진에서 느껴지는 특징·분위기 한 줄(예: "숯불구이 전문, 점심특선 있음"). 없으면 "".
- 확실하지 않은 글자는 절대 지어내지 마. 사진에 없으면 빈 문자열 또는 빈 배열로 둬.
- 아래 JSON 하나만 답해: {"name":"","category":"","addressHint":"","phone":"","menus":[],"note":""}`;

  const parts = [
    ...imgs.map((p) => ({ inline_data: { mime_type: p.mime, data: p.data } })),
    { text: prompt },
  ];
  const data = await callApi(`models/${encodeURIComponent(model)}:generateContent`, {
    apiKey,
    method: "POST",
    body: {
      contents: [{ role: "user", parts }],
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: PHOTO_SCHEMA,
        thinkingConfig: { thinkingLevel: "low" },
        maxOutputTokens: 4096,
      },
    },
  });

  const cand = data?.candidates?.[0];
  if (!cand) {
    const reason = data?.promptFeedback?.blockReason || "";
    const e = new Error("no candidate");
    e.userMessage = reason
      ? `Gemini가 이 사진을 읽지 못했어요(${reason}). 다른 사진으로 다시 시도하거나 직접 적어 주세요.`
      : "Gemini가 답을 만들지 못했어요. 한 번 더 시도하거나 직접 적어 주세요.";
    throw e;
  }
  const outParts = cand.content?.parts || [];
  const text = outParts.filter((p) => !p.thought && typeof p.text === "string").map((p) => p.text).join("\n");
  const json = parseLoose(text);
  if (!json || typeof json !== "object") {
    const fr = cand.finishReason || "";
    const e = new Error("bad json");
    if (fr === "SAFETY" || fr === "PROHIBITED_CONTENT" || fr === "RECITATION" || fr === "BLOCKLIST") e.userMessage = `Gemini가 이 사진 내용을 답으로 만들지 못했어요(${fr}). 직접 적어 주세요.`;
    else e.userMessage = "Gemini 답변을 읽지 못했어요. 한 번 더 시도하거나 직접 적어 주세요.";
    throw e;
  }
  const str = (v) => (typeof v === "string" ? v.trim() : "");
  const menus = Array.isArray(json.menus)
    ? json.menus.map(String).map((m) => m.trim()).filter(Boolean).slice(0, 10)
    : [];
  return {
    name: str(json.name),
    category: str(json.category),
    addressHint: str(json.addressHint),
    phone: str(json.phone),
    menus,
    note: str(json.note),
  };
}

// Google 검색 연동(google_search) 전용: 고른 모델의 검색 연동이 막힐 때(429/404) 한 번 다시 시도하는 대체 모델
export const SEARCH_FALLBACK_MODEL = "gemini-3.5-flash-lite";

const SEARCH_LIMITED_MESSAGE = "무료 API 키에서는 Google 검색 연동이 제한돼 있어요. AI Studio에서 결제 계정을 연결(월 5,000건 무료)하시거나, 아래 네이버·카카오맵·구글 검색 버튼을 이용해 주세요.";

/** Google 오류 원문에 무료 등급·검색 연동 제한 단서가 있으면 짧은 원인 한 줄을 뽑아요 (키는 이미 scrub 됨) */
function searchQuotaHint(err) {
  const raw = String(err?.message || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean).join(" ");
  if (!/quota|billing|limit\s*[:=]?\s*0|per\s*day|RPD|search/i.test(raw)) return "";
  return raw.length > 160 ? raw.slice(0, 157) + "…" : raw;
}

function searchQuotaError(err, primaryErr) {
  const hint = searchQuotaHint(err) || searchQuotaHint(primaryErr);
  const e = new Error(err?.message || "search quota");
  e.status = err?.status || 429;
  e.userMessage = `${SEARCH_LIMITED_MESSAGE}${hint ? ` (원인: ${hint})` : ""}`;
  return e;
}

/** google_search 요청 본문. 폴백(2.5-flash-lite)은 thinkingConfig 를 지원하지 않을 수 있어 빼고 호출해요 */
function searchRequestBody(prompt, withThinking) {
  const generationConfig = { maxOutputTokens: 4096 };
  if (withThinking) generationConfig.thinkingConfig = { thinkingLevel: "low" };
  return {
    contents: [{ role: "user", parts: [{ text: prompt }] }],
    tools: [{ google_search: {} }], // 구글 검색으로 최신 정보 확인
    generationConfig,
  };
}

/**
 * 가게 하나의 최신 정보를 구글 검색(Google Search grounding)으로 찾아요.
 * 반환: { hours, closed, menus[], parking, summary, phone, sources:[{title, uri}], usedModel }
 * 일부 모델은 google_search 와 responseSchema 를 같이 못 써서, JSON 블록을 글로 요청하고 parseLoose 로 읽어요.
 * 선택한 모델이 무료 등급에서 검색 연동을 거부(429)하거나 없으면(404) gemini-2.5-flash-lite 로 1회 자동 재시도해요.
 */
export async function enrichSpotWithGemini({ apiKey, model = DEFAULT_GEMINI_MODEL, spot }) {
  const name = String(spot?.name || "").trim();
  if (!name) { const e = new Error("no name"); e.userMessage = "가게 이름이 없어서 찾을 수 없어요."; throw e; }
  const addr = String(spot?.addr || "").trim(), phone = String(spot?.phone || "").trim();
  const prompt = `아래 식당의 최신 정보를 구글 검색으로 찾아서 정리해 줘.
식당 이름: ${name}
주소: ${addr || "(모름)"}
전화번호: ${phone || "(모름)"}

규칙:
- 구글 검색 결과에서 확인된 사실만 적어. 확인되지 않았거나 불확실하면 빈 문자열("") 또는 빈 배열([])로 둬. 추측하지 마.
- 같은 이름의 다른 지점과 헷갈리지 않게 주소·전화번호를 꼭 대조해. 주소가 다르면 다른 가게 정보는 넣지 마.
- hours: 영업시간 (예: "화-일 11:30-21:00 (브레이크타임 15:00-17:00)")
- closed: 정기 휴무일 (예: "매주 월요일", 모르면 "")
- menus: 대표 메뉴와 가격, 최대 6개 (예: "한우국밥 12,000원")
- parking: 주차 안내 (예: "가게 앞 주차 3대 가능", "주차 불가", 모르면 "")
- summary: 특징·소개 한두 문장 (예: "40년 전통 국밥집, 재료가 일찍 떨어져요.")
- phone: 검색에서 확인된 전화번호 (확인 못 하면 "")
아래 형식의 JSON 하나만 답해:
{"hours":"","closed":"","menus":[],"parking":"","summary":"","phone":""}`;

  let data, usedModel = model;
  try {
    data = await callApi(`models/${encodeURIComponent(model)}:generateContent`, {
      apiKey,
      method: "POST",
      body: searchRequestBody(prompt, true),
    });
  } catch (err) {
    if (err?.status !== 429 && err?.status !== 404) throw err;
    // 고른 모델의 Google 검색 연동이 무료 등급에서 막혔거나(429) 모델이 없으면(404), 기본 모델로 1회만 재시도
    if (model === SEARCH_FALLBACK_MODEL) throw searchQuotaError(err);
    try {
      data = await callApi(`models/${encodeURIComponent(SEARCH_FALLBACK_MODEL)}:generateContent`, {
        apiKey,
        method: "POST",
        body: searchRequestBody(prompt, false),
      });
      usedModel = SEARCH_FALLBACK_MODEL;
    } catch (err2) {
      if (err2?.status === 429 || err2?.status === 404) throw searchQuotaError(err2, err);
      throw err2;
    }
  }

  const cand = data?.candidates?.[0];
  if (!cand) {
    const reason = data?.promptFeedback?.blockReason || "";
    const e = new Error("no candidate");
    e.userMessage = reason ? `Gemini가 정보를 찾지 못했어요(${reason}).` : "Gemini가 답을 만들지 못했어요. 한 번 더 시도해 주세요.";
    throw e;
  }
  const parts = cand.content?.parts || [];
  const text = parts.filter((p) => !p.thought && typeof p.text === "string").map((p) => p.text).join("\n");
  const json = parseLoose(text) || {};
  const str = (v) => (typeof v === "string" ? v.trim() : "");
  const list = (v) => (Array.isArray(v) ? v.map(String).map((x) => x.trim()).filter(Boolean).slice(0, 6) : []);
  // 출처(groundingChunks) 링크
  const sources = [];
  for (const c of cand.groundingMetadata?.groundingChunks || []) {
    const w = c?.web; if (!w) continue;
    const uri = str(w.uri), title = str(w.title);
    if ((!uri && !title) || sources.some((x) => x.uri === uri)) continue;
    sources.push({ title, uri });
  }
  const info = { hours: str(json.hours), closed: str(json.closed), menus: list(json.menus), parking: str(json.parking), summary: str(json.summary), phone: str(json.phone), sources, usedModel };
  if (!info.hours && !info.closed && !info.menus.length && !info.parking && !info.summary) {
    const e = new Error("no info");
    e.userMessage = "인터넷에서 이 가게의 정보를 찾지 못했어요. 아래 검색 링크에서 직접 확인해 보세요.";
    throw e;
  }
  return info;
}
