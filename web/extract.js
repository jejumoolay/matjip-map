// 영상 설명란에서 가게 후보(이름·주소·메뉴·영업시간·내용)를 뽑아내요. 위치 확인은 app.js가 카카오로 해요.

const REGION = "(?:서울|부산|대구|인천|광주|대전|울산|세종|경기|강원|충청북도|충청남도|충북|충남|전라북도|전라남도|전북|전남|경상북도|경상남도|경북|경남|제주)";
// "울산 동구 진성5길 12", "서울 강남구 도산대로17길 13", "대전 서구 둔산로218번길 15", "경기 수원시 팔달구 ..." 등
const ADDR = new RegExp(REGION + "[^\\n,|]{0,12}?\\s[^\\n|]{0,40}(?:로|길|동|읍|면|리|가)\\s?\\d+(?:-\\d+)?(?:번?길\\s?\\d+(?:-\\d+)?)?(?=$|[\\s,()\\[\\]|/·])", "g");
const LABEL = /^(?:주소|위치|지번|도로명|시간|영업|운영|브레이크|라스트|휴무|정기|주차|전화|연락|예약|가격|메뉴|편의|이용|인스타|instagram|e-?mail|이메일|문의|협찬|광고|구독|blog|블로그|http|www|\[|※|-{3,}|━)/i;
const NAME_LABEL = /(?:상호명?|가게(?:명|이름)?|식당(?:명|이름)?|업체명?|매장명?|장소)\s*[:：]\s*(.+)/;
const TIME_LINE = /^\s*(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\s+(.{2,40})$/;

const clean = (s) => String(s || "")
  .replace(/^\s*(?:TOP\s*)?\d+\s*위[.)]?\s*/i, "")
  .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{200D}]/gu, " ")
  .replace(/^[\s\-–—•·▪︎▫️✔️✓☑️*#>|:：\d.)]+/u, "")
  .replace(/[\[\]【】「」『』"'“”‘’<>]/g, " ")
  .replace(/\s+/g, " ").trim();

function nameFromLine(line) {
  const m = line.match(NAME_LABEL);
  let s = clean(m ? m[1] : line);
  s = s.replace(/(?:매장\s*정보|정보|위치|주소)$/,"").replace(/\s*(?:[-|/]|\bI\b)\s*$/,"").trim();
  s = s.replace(/\s*\d{1,2}:\d{2}(?::\d{2})?\s*$/, "").trim();
  if (!s || s.length > 28 || LABEL.test(s) || /https?:|\d[\d,]*\s*원|\d{2,4}-\d{3,4}|\d{1,2}:\d{2}|화장실|안내|추천메뉴|휴무|출구|@|by\s/i.test(s)) return "";
  if (/^[가-힣]+(?:동|가|리|로|길)\d*(?:가)?\s?\d+(?:-\d+)?$/.test(s)) return ""; // 지번 주소
  if (/[.!?~]$|합니다|입니다|해요|어요|네요|세요|니다|했|요$/.test(s)) return ""; // 문장은 이름이 아님
  return s;
}

const uniqNames = (a) => [...new Set(a.filter(Boolean).map((n) => n.replace(/\s*\((?:본점|[^)]*점)\)$/, (m) => m).trim()))];

/** 설명란 텍스트 → [{name, names[], address, menus[], hours, phone, summary, t}] */
export function extractCandidates({ title = "", description = "" }) {
  const lines = String(description).replace(/\r/g, "").split("\n");
  const hashtags = [...String(description + " " + title).matchAll(/#([0-9A-Za-z가-힣]{2,20})/g)].map((m) => m[1]);
  const quoted = [...String(title).matchAll(/['‘"“「『]([^'’"”」』]{2,20})['’"”」』]/g)].map((m) => m[1].trim());
  const out = [];

  // 1) 주소가 적힌 곳 — 가장 믿을 만한 단서
  lines.forEach((line, i) => {
    const found = line.match(ADDR);
    if (!found) return;
    for (const raw of found) {
      const address = raw.replace(/\s+/g, " ").trim();
      if (out.some((c) => c.address === address)) continue;
      const names = [];
      // 같은 줄에 "주소 | 이름" 처럼 같이 적힌 경우
      line.split(/\s(?:I|\||\/)\s/).forEach((part) => { if (!part.includes(raw)) { const n = nameFromLine(part); if (n) names.push(n); } });
      // 바로 위 몇 줄에서 이름 찾기 ("상호 : ○○" 우선)
      for (let j = i - 1; j >= Math.max(0, i - 6); j--) {
        const l = lines[j].trim();
        if (!l) continue;
        if (ADDR.test(l)) { ADDR.lastIndex = 0; break; }
        const n = nameFromLine(l);
        if (n) { if (NAME_LABEL.test(l)) names.unshift(n); else names.push(n); }
      }
      // 아래 두 줄에 "상호"가 있는 경우
      for (let j = i + 1; j <= Math.min(lines.length - 1, i + 3); j++) { const m = lines[j].match(NAME_LABEL); if (m) names.unshift(nameFromLine(lines[j])); }
      out.push({ line: i, address, names: uniqNames(names) });
    }
  });

  // 2) 주소는 없지만 "상호: ○○" 만 있는 경우
  lines.forEach((line, i) => {
    const m = line.match(NAME_LABEL);
    if (!m) return;
    const n = nameFromLine(line);
    const hint = (n.match(/\(([^)]*)\)/) || [])[1] || "";
    const nn = n.replace(/\s*\([^)]*\)/g, "").trim();
    if (nn && !out.some((c) => c.names.includes(nn))) out.push({ line: i, address: "", names: [nn], hint: /서울|부산|대구|인천|광주|대전|울산|경기|강원|충|전|경|제주|구$|시$|동$/.test(hint) ? hint : "" });
  });

  // 3) 타임스탬프 목차 "03:12 ○○식당"
  const chapters = [];
  lines.forEach((line, i) => {
    const m = line.match(TIME_LINE);
    if (!m) return;
    const t = (+(m[1] || 0)) * 3600 + (+m[2]) * 60 + (+m[3]);
    const n = nameFromLine(m[4]);
    if (n && !/인트로|intro|오프닝|엔딩|outro|마무리|시작|끝/i.test(n)) chapters.push({ line: i, t, name: n });
  });
  for (const ch of chapters) {
    const hit = out.find((c) => c.names.some((n) => n.includes(ch.name) || ch.name.includes(n)));
    if (hit) hit.t = ch.t;
    else if (!out.length || chapters.length > 1) out.push({ line: ch.line, address: "", names: [ch.name], t: ch.t, weak: true });
  }

  // 4) 확실한 단서가 없으면 제목의 따옴표 속 이름과 해시태그를 후보로 (카카오에서 이름이 맞을 때만 저장)
  if (!out.some((c) => !c.weak)) {
    quoted.forEach((q) => out.push({ line: -1, address: "", names: [q], weak: true, strict: true }));
    hashtags.filter((h) => !/맛집|먹방|술집|카페|핫플|추천|여행|브이로그|vlog|shorts|쇼츠|food|mukbang|korean|eat|맛있|음식|요리|레시피|리뷰|데이트|가성비|노포|한식|중식|일식|양식|분식|고기|국밥|냉면|짜장|짬뽕|치킨|피자|햄버거|초밥|회|술|소주|맥주|와인|구이|탕|찌개|[시구군동역]$/i.test(h))
      .slice(0, 6).forEach((h) => { if (!out.some((c) => c.names.includes(h))) out.push({ line: -1, address: "", names: [h], weak: true, strict: true }); });
  }

  // 각 후보의 내용(메뉴·시간·전화·요약)은 자기 구간에서 모아요
  out.sort((a, b) => a.line - b.line);
  const starts = out.map((c, k) => (k === 0 ? 0 : Math.max(out[k - 1].line + 1, c.line - 6)));
  out.forEach((c, k) => {
    const from = out.length === 1 ? 0 : starts[k];
    const to = out.length === 1 ? lines.length : (k + 1 < out.length ? starts[k + 1] : lines.length);
    const seg = lines.slice(from, to).map((l) => l.trim()).filter(Boolean);
    c.menus = seg.filter((l) => /\d[\d,]*\s*원|₩\s?\d/.test(l) && l.length < 60).map(clean).slice(0, 5);
    c.hours = clean((seg.find((l) => /영업\s*시간|운영\s*시간|^시간\s*[:：]|\d{1,2}:\d{2}\s*[-~]\s*\d{1,2}:\d{2}/.test(l)) || "").replace(/^(?:영업|운영)?\s*시간\s*[:：]?/, "")).slice(0, 60);
    c.phone = ((seg.join(" ").match(/0\d{1,3}[-\s.]?\d{3,4}[-\s.]?\d{4}/) || [""])[0]).replace(/[\s.]/g, "-");
    c.summary = summarize(out.length === 1 ? lines : seg);
    c.name = c.names[0] || "";
    c.hashtags = hashtags; c.title = title;
  });
  return out.slice(0, 20);
}

// 설명란에서 가게 소개 문장 한두 개
function summarize(lines) {
  const sents = [];
  for (const raw of lines) {
    const l = raw.trim();
    if (!l || l.length < 12 || LABEL.test(l) || /https?:|#|@|구독|좋아요|알림|협찬|광고|문의|저작권|e-?mail/i.test(l) || ADDR.test(l)) { ADDR.lastIndex = 0; continue; }
    ADDR.lastIndex = 0;
    if (/\d[\d,]*\s*원/.test(l) && l.length < 40) continue;
    sents.push(clean(l));
    if (sents.join(" ").length > 110) break;
  }
  const s = sents.join(" ");
  return s.length > 140 ? s.slice(0, 138) + "…" : s;
}

/** 지역 힌트: 해시태그·제목에서 "울산동구", "영등포" 같은 말 */
export function regionHints(title, hashtags) {
  const words = [...(hashtags || []), ...String(title || "").split(/[\s,·|()[\]]+/)];
  const hints = [];
  for (const w of words) {
    const m = w.match(/^([가-힣]{2,6}?)(?:맛집|술집|핫플|카페|먹방|노포)/);
    if (m && !/인생|가성비|숨은|동네|진짜|최고|전국|한국|국내|현지/.test(m[1])) hints.push(m[1]);
    else if (/^[가-힣]{1,4}(?:시|구|군|동|역)$/.test(w)) hints.push(w);
  }
  return [...new Set(hints)].slice(0, 4);
}

/** 카카오 분류 "음식점 > 한식 > 육류,고기 > 갈비" → 앱 분류 */
export function categorize(kakaoCat = "", fallback = "") {
  // 카카오 분류를 먼저 믿고, 그걸로 모르면 영상 제목·내용으로
  const k = String(kakaoCat).replace(/^음식점\s*>\s*/, "");
  if (k && k !== "음식점") { const c = pick(k); if (c !== "기타") return c; }
  const c = pick(String(fallback));
  return c !== "기타" ? c : /음식점/.test(kakaoCat) ? "한식" : "기타";
}
function pick(s) {
  const rules = [
    [/카페|디저트|제과|베이커리|빵|아이스크림|떡집|떡카페|도넛|커피/, "카페·디저트"],
    [/술집|호프|요리주점|이자카야|와인|포장마차|바\b|칵테일|맥주|막걸리|오뎅바/, "술집"],
    [/치킨|햄버거|패스트푸드|피자/, "치킨·버거·피자"],
    [/일식|초밥|스시|회전초밥|라멘|우동|돈까스|돈가스|오마카세|일본/, "일식"],
    [/중식|중국|중화|짜장|짬뽕|마라|훠궈|양꼬치|딤섬/, "중식"],
    [/양식|이탈리|파스타|스테이크|레스토랑|프랑스|멕시|브런치|샌드위치|아시아|베트남|태국|인도/, "양식·아시안"],
    [/분식|떡볶이|김밥|만두/, "분식"],
    [/해물|생선|회\b|횟집|조개|게\b|대게|랍스터|장어|복어|아구|굴|해산물|매운탕|초밥/, "해산물·회"],
    [/국수|냉면|칼국수|막국수|면\b|소바|국밥|설렁탕|곰탕|해장국|순대국|감자탕/, "국밥·면"],
    [/육류|고기|갈비|삼겹|곱창|막창|대창|족발|보쌈|소고기|돼지|닭갈비|오리|양고기|구이|식육/, "고기·구이"],
    [/한식|백반|한정식|찌개|비빔밥|두부|쌈밥|죽/, "한식"],
  ];
  for (const [re, c] of rules) if (re.test(s)) return c;
  return "기타";
}

export const CATEGORY_ORDER = ["한식", "고기·구이", "국밥·면", "해산물·회", "중식", "일식", "양식·아시안", "분식", "치킨·버거·피자", "술집", "카페·디저트", "기타"];

/** 주소 → {sido, sigungu} */
const SIDO = { 서울특별시: "서울", 부산광역시: "부산", 대구광역시: "대구", 인천광역시: "인천", 광주광역시: "광주", 대전광역시: "대전", 울산광역시: "울산", 세종특별자치시: "세종", 경기도: "경기", 강원도: "강원", 강원특별자치도: "강원", 충청북도: "충북", 충청남도: "충남", 전라북도: "전북", 전북특별자치도: "전북", 전라남도: "전남", 경상북도: "경북", 경상남도: "경남", 제주특별자치도: "제주" };
export function regionOf(address = "") {
  const t = String(address).trim().split(/\s+/);
  if (!t[0]) return { sido: "기타", sigungu: "" };
  const sido = SIDO[t[0]] || t[0].replace(/(특별자치시|특별자치도|특별시|광역시|도)$/, "") || "기타";
  let sigungu = t[1] || "";
  if (/시$/.test(sigungu) && /구$/.test(t[2] || "")) sigungu += " " + t[2]; // 수원시 팔달구
  if (sido === "세종") sigungu = "";
  return { sido, sigungu };
}
