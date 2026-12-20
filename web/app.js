// 맛집 지도 — 영상 속 맛집을 카카오맵에 모아 보는 앱
const CFG = Object.assign({ kakaoKey: "", repo: "", webVersion: "dev" }, window.MATJIP_CONFIG || {});
const NATIVE = window.MatjipApp || null; // 안드로이드 앱 안에서만 존재

const CATS = [
  ["한식", "#ff5a3c"], ["고기", "#c2410c"], ["해산물", "#38bdf8"], ["면·국수", "#f59e0b"],
  ["중식", "#f43f5e"], ["일식", "#818cf8"], ["양식", "#34d399"], ["분식", "#f472b6"],
  ["카페·디저트", "#d6a77a"], ["술집", "#a78bfa"], ["기타", "#9ca3af"],
];
const COL = Object.fromEntries(CATS);
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const httpsOnly = (u) => (/^https:\/\//i.test(u || "") ? u : "");
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const platform = (u) => /youtu/.test(u) ? "유튜브" : /instagram/.test(u) ? "인스타그램" : /tiktok/.test(u) ? "틱톡" : /naver/.test(u) ? "네이버" : "영상";
const findUrl = (t) => (String(t || "").match(/https?:\/\/[^\s<>"']+/) || [""])[0];

/* ---------------- 저장소 ---------------- */
const KEY = { spots: "matjip.spots.v1", queue: "matjip.queue.v1", set: "matjip.settings.v1" };
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
let spots = load(KEY.spots, []);
let queue = load(KEY.queue, []);
let settings = load(KEY.set, {});
const kakaoKey = () => settings.kakaoKey || CFG.kakaoKey;
const persist = () => { save(KEY.spots, spots); save(KEY.queue, queue); };

let filter = "all", selId = null, shots = []; // shots: [{name,type,b64,url}]

/* ---------------- 상태 표시 ---------------- */
function say(text, kind) {
  const s = $("status");
  if (!text) { s.hidden = true; return; }
  s.hidden = false; s.className = kind === "err" ? "err" : "";
  s.innerHTML = (kind === "busy" ? '<span class="spin"></span>' : "") + esc(text);
}

/* ---------------- 카카오맵 ---------------- */
let map = null, places = null, overlays = new Map(), kakaoReady = null;
function loadKakao() {
  if (kakaoReady) return kakaoReady;
  const key = kakaoKey();
  if (!key) { mapEmpty("카카오맵 키가 필요해요", "설정(오른쪽 위 톱니바퀴)에서 카카오 JavaScript 키를 넣어 주세요."); return (kakaoReady = Promise.resolve(false)); }
  kakaoReady = new Promise((res) => {
    const s = document.createElement("script");
    s.src = `https://dapi.kakao.com/v2/maps/sdk.js?appkey=${encodeURIComponent(key)}&libraries=services&autoload=false`;
    s.onload = () => window.kakao.maps.load(() => {
      $("mapEmpty").remove();
      map = new kakao.maps.Map($("map"), { center: new kakao.maps.LatLng(36.4, 127.8), level: 13 });
      map.addControl(new kakao.maps.ZoomControl(), kakao.maps.ControlPosition.RIGHT);
      places = new kakao.maps.services.Places();
      res(true); drawPins(); fitAll();
    });
    s.onerror = () => { mapEmpty("카카오맵을 불러오지 못했어요", "키가 맞는지, 카카오 개발자 콘솔에 이 사이트 주소가 등록됐는지 확인해 주세요."); res(false); };
    document.head.appendChild(s);
  });
  return kakaoReady;
}
function mapEmpty(title, body) { const e = $("mapEmpty"); if (e) e.innerHTML = `<div><b>${esc(title)}</b>${esc(body)}</div>`; }

function drawPins() {
  if (!map) return;
  overlays.forEach((o) => o.setMap(null)); overlays.clear();
  for (const s of visible()) {
    if (!Number.isFinite(s.lat)) continue;
    const el = document.createElement("div");
    el.className = "pin" + (s.id === selId ? " sel" : "") + (s.status === "visited" ? " visited" : "");
    el.style.setProperty("--c", COL[s.cat] || COL["기타"]);
    const span = document.createElement("span"); span.textContent = s.name;
    el.append(span, document.createElement("i"));
    el.addEventListener("click", () => select(s.id, false));
    const o = new kakao.maps.CustomOverlay({ position: new kakao.maps.LatLng(s.lat, s.lng), content: el, yAnchor: 1, zIndex: s.id === selId ? 10 : 1 });
    o.setMap(map); overlays.set(s.id, o);
  }
}
function fitAll() {
  if (!map) return;
  const pts = visible().filter((s) => Number.isFinite(s.lat));
  if (!pts.length) return;
  if (pts.length === 1) { map.setLevel(4); map.setCenter(new kakao.maps.LatLng(pts[0].lat, pts[0].lng)); return; }
  const b = new kakao.maps.LatLngBounds();
  pts.forEach((s) => b.extend(new kakao.maps.LatLng(s.lat, s.lng)));
  map.setBounds(b, 40, 40, 40, 40);
}
// 카카오 장소 검색으로 실제 가게 위치 찾기
function searchPlace(q) {
  return new Promise((res) => {
    if (!places) return res(null);
    places.keywordSearch(q, (data, status) => {
      if (status !== kakao.maps.services.Status.OK || !data.length) return res(null);
      const f = data.find((d) => /음식점|카페/.test(d.category_group_name || d.category_name || "")) || data[0];
      res({ name: f.place_name, addr: f.road_address_name || f.address_name, lat: +f.y, lng: +f.x, placeUrl: f.place_url, phone: f.phone, kcat: f.category_name });
    }, { size: 5 });
  });
}
async function geocode(r) {
  await loadKakao();
  const tries = [[r.area, r.name].filter(Boolean).join(" "), r.name, r.address].filter(Boolean);
  for (const q of tries) { const p = await searchPlace(q); if (p) return p; }
  return null;
}

/* ---------------- 목록 ---------------- */
function visible() {
  return spots.filter((s) => filter === "all" || (filter === "want" ? s.status !== "visited" : filter === "visited" ? s.status === "visited" : s.cat === filter));
}
function drawChips() {
  const n = {}; spots.forEach((s) => (n[s.cat] = (n[s.cat] || 0) + 1));
  const visited = spots.filter((s) => s.status === "visited").length;
  const chips = [["all", "전체", spots.length], ["want", "가보고 싶음", spots.length - visited], ["visited", "다녀옴", visited],
    ...CATS.filter(([c]) => n[c]).map(([c]) => [c, c, n[c], COL[c]])];
  $("chips").innerHTML = chips.map(([k, l, c, col]) => `<button class="chip" data-f="${esc(k)}" aria-pressed="${filter === k}">${col ? `<i style="background:${col}"></i>` : ""}${esc(l)} <small>${c}</small></button>`).join("");
}
function links(s) {
  const q = encodeURIComponent([s.name, s.addr].filter(Boolean).join(" "));
  const kakao = httpsOnly(s.placeUrl) || `https://map.kakao.com/?q=${q}`;
  return `<a class="kakao" href="${esc(kakao)}" target="_blank" rel="noopener">카카오맵</a>` +
    (Number.isFinite(s.lat) ? `<a href="https://map.kakao.com/link/to/${encodeURIComponent(s.name)},${s.lat},${s.lng}" target="_blank" rel="noopener">길찾기</a>` : "") +
    `<a href="https://map.naver.com/p/search/${q}" target="_blank" rel="noopener">네이버</a>`;
}
function itemHTML(s) {
  const v = httpsOnly(s.vurl);
  return `<article class="item${s.id === selId ? " sel" : ""}" id="i_${esc(s.id)}" data-id="${esc(s.id)}">
    <h3 data-a="sel"><i style="background:${COL[s.cat] || COL["기타"]}"></i>${esc(s.name)} <small>${esc(s.cat)}${s.menu ? " · " + esc(s.menu) : ""}</small>
      ${s.status === "visited" ? '<span class="tag ok">다녀옴</span>' : ""}${!Number.isFinite(s.lat) ? '<span class="tag">위치 미확인</span>' : ""}</h3>
    <div class="meta">${esc(s.addr || "주소 없음")}${s.phone ? " · " + esc(s.phone) : ""}</div>
    ${s.note ? `<div class="note">${esc(s.note)}</div>` : ""}
    ${s.memo ? `<div class="memo">${esc(s.memo)}</div>` : ""}
    ${v ? `<div class="meta">${esc(platform(v))} · <a href="${esc(v)}" target="_blank" rel="noopener" style="color:var(--ink)">${esc(s.vtitle || "영상 보기")}</a></div>` : ""}
    <div class="acts"><button type="button" data-a="visit" class="${s.status === "visited" ? "on" : ""}">${s.status === "visited" ? "다녀옴 ✓" : "다녀왔어요"}</button>${links(s)}${!Number.isFinite(s.lat) ? '<button type="button" data-a="locate">위치 찾기</button>' : ""}<button type="button" data-a="edit">편집</button></div>
  </article>`;
}
function drawList() {
  const v = visible();
  if (!spots.length) {
    $("list").innerHTML = `<div class="empty"><b>아직 저장한 맛집이 없어요</b><ol>
      <li>유튜브·인스타 앱에서 <b style="display:inline;font-size:inherit">공유 → 맛집 지도</b>를 누르거나, 링크를 위 칸에 붙여 넣으세요.</li>
      <li><b style="display:inline;font-size:inherit">자동 정리</b>를 누르면 영상 속 가게를 찾아 카카오맵에서 위치를 확인해요.</li>
      <li>저장한 곳은 지도에 핀으로 모이고, 다녀온 곳은 따로 표시돼요.</li></ol></div>`;
  } else $("list").innerHTML = v.length ? v.map(itemHTML).join("") : `<div class="empty">조건에 맞는 맛집이 없어요.</div>`;
}
function drawQueue() {
  $("queueCard").hidden = !queue.length;
  $("queue").innerHTML = queue.map((q) => `<div class="qitem" data-id="${esc(q.id)}">
    <a href="${esc(httpsOnly(q.url) || "#")}" target="_blank" rel="noopener">${esc(q.title || q.url)}</a>
    ${q.note ? `<div class="meta">${esc(q.note)}</div>` : ""}
    <div class="acts"><button type="button" data-a="run">정리하기</button><button type="button" data-a="del">삭제</button></div></div>`).join("");
}
function drawSel() {
  const s = spots.find((x) => x.id === selId);
  $("selName").textContent = s ? s.name : "식당을 선택하세요";
  $("selInfo").hidden = !s;
  if (s) $("selInfo").innerHTML = `${esc(s.cat)}${s.menu ? " · " + esc(s.menu) : ""} · ${esc(s.addr || "주소 없음")}<div class="acts">${links(s)}</div>`;
}
function render() {
  $("nAll").textContent = spots.length;
  $("nVisited").textContent = spots.filter((s) => s.status === "visited").length;
  $("nQueue").textContent = queue.length;
  document.querySelectorAll(".stats .q").forEach((e) => (e.hidden = !queue.length));
  drawChips(); drawList(); drawQueue(); drawSel(); drawPins();
}
function select(id, fromList) {
  selId = id; render();
  const s = spots.find((x) => x.id === id);
  if (fromList && s && map && Number.isFinite(s.lat)) {
    map.setLevel(Math.min(map.getLevel(), 4)); map.panTo(new kakao.maps.LatLng(s.lat, s.lng));
    $("map").scrollIntoView({ block: "center", behavior: "smooth" });
  } else if (!fromList) $("i_" + id)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

$("chips").addEventListener("click", (e) => { const b = e.target.closest(".chip"); if (!b) return; filter = b.dataset.f; render(); fitAll(); });
$("fitAll").onclick = fitAll;
$("list").addEventListener("click", async (e) => {
  const el = e.target.closest(".item"), a = e.target.closest("[data-a]")?.dataset.a;
  if (!el || !a) return;
  const s = spots.find((x) => x.id === el.dataset.id); if (!s) return;
  if (a === "sel") select(s.id, true);
  if (a === "visit") { s.status = s.status === "visited" ? "want" : "visited"; persist(); render(); }
  if (a === "edit") openEdit(s);
  if (a === "locate") {
    const btn = e.target.closest("button"); btn.disabled = true; btn.textContent = "찾는 중…";
    const p = await geocode({ name: s.name, address: s.addr });
    if (p) { Object.assign(s, { lat: p.lat, lng: p.lng, addr: s.addr || p.addr, placeUrl: p.placeUrl, phone: p.phone }); persist(); select(s.id, true); }
    else { say(`'${s.name}'을(를) 카카오맵에서 찾지 못했어요. 편집에서 이름이나 주소를 고쳐 보세요.`, "err"); btn.disabled = false; btn.textContent = "위치 찾기"; }
  }
});
$("queue").addEventListener("click", (e) => {
  const el = e.target.closest(".qitem"), a = e.target.closest("[data-a]")?.dataset.a;
  if (!el || !a) return;
  const q = queue.find((x) => x.id === el.dataset.id); if (!q) return;
  if (a === "del") { queue = queue.filter((x) => x !== q); persist(); render(); }
  if (a === "run") { $("link").value = q.url; runAuto(q.id); }
});

/* ---------------- 시트(다이얼로그) ---------------- */
const sheet = $("sheet");
function openSheet(html) { $("sheetBody").innerHTML = html; if (!sheet.open) sheet.showModal(); }
const closeSheet = () => sheet.close();
sheet.addEventListener("click", (e) => { if (e.target === sheet) closeSheet(); });

function openEdit(s) {
  const f = s || { name: "", cat: "한식", menu: "", addr: "", note: "", memo: "", vurl: $("link").value.trim() };
  openSheet(`<form id="editF"><h2>${s ? "맛집 편집" : "맛집 직접 추가"}</h2><p class="sub2">이름과 지역만 적어도 카카오맵에서 위치를 찾아요.</p>
    <label class="fl">가게 이름<input id="e_name" required value="${esc(f.name)}"></label>
    <div class="two"><label class="fl">종류<select id="e_cat">${CATS.map(([c]) => `<option${c === f.cat ? " selected" : ""}>${c}</option>`).join("")}</select></label>
    <label class="fl">대표 메뉴<input id="e_menu" value="${esc(f.menu)}"></label></div>
    <label class="fl">주소 또는 지역<input id="e_addr" value="${esc(f.addr)}" placeholder="예: 서울 성수동"></label>
    <label class="fl">영상 속 포인트<input id="e_note" value="${esc(f.note)}"></label>
    <label class="fl">영상 링크<input id="e_vurl" value="${esc(f.vurl)}" inputmode="url"></label>
    <label class="fl">내 메모<textarea id="e_memo">${esc(f.memo)}</textarea></label>
    <p class="warn" id="e_err"></p>
    <div class="row">${s ? '<button class="btn" type="button" id="e_del">삭제</button>' : ""}<button class="btn" type="button" id="e_x">취소</button><button class="btn primary" type="submit">저장</button></div></form>`);
  $("e_x").onclick = closeSheet;
  if (s) $("e_del").onclick = (ev) => {
    if (ev.target.dataset.sure) { spots = spots.filter((x) => x.id !== s.id); if (selId === s.id) selId = null; persist(); render(); closeSheet(); }
    else { ev.target.dataset.sure = 1; ev.target.textContent = "한 번 더 누르면 삭제"; }
  };
  $("editF").onsubmit = async (ev) => {
    ev.preventDefault();
    const g = (k) => $("e_" + k).value.trim();
    const changedPlace = !s || s.name !== g("name") || s.addr !== g("addr");
    const t = s || { id: newId(), added: Date.now(), status: "want" };
    Object.assign(t, { name: g("name"), cat: g("cat"), menu: g("menu"), addr: g("addr"), note: g("note"), vurl: g("vurl"), memo: g("memo") });
    if (changedPlace) {
      $("e_err").textContent = "카카오맵에서 위치를 찾는 중…";
      const p = await geocode({ name: t.name, address: t.addr, area: t.addr });
      if (p) Object.assign(t, { lat: p.lat, lng: p.lng, addr: p.addr || t.addr, placeUrl: p.placeUrl, phone: p.phone });
      else if (!s) Object.assign(t, { lat: null, lng: null });
    }
    if (!s) spots.unshift(t);
    persist(); closeSheet(); select(t.id, true);
  };
}
$("addManual").onclick = () => openEdit(null);

/* ---------------- 캡처 사진 ---------------- */
$("shots").onchange = async (e) => {
  for (const f of [...e.target.files].slice(0, 6 - shots.length)) shots.push(await shrink(f));
  e.target.value = ""; drawShots();
};
function shrink(file) {
  return new Promise((res, rej) => {
    const img = new Image(), url = URL.createObjectURL(file);
    img.onload = () => {
      const k = Math.min(1, 1568 / Math.max(img.width, img.height));
      const c = document.createElement("canvas"); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      const data = c.toDataURL("image/jpeg", 0.85);
      res({ name: file.name, type: "image/jpeg", b64: data.split(",")[1], url: data }); URL.revokeObjectURL(url);
    };
    img.onerror = rej; img.src = url;
  });
}
function drawShots() {
  $("shotList").hidden = !shots.length;
  $("shotList").innerHTML = shots.map((s, i) => `<figure><img src="${s.url}" alt="캡처 ${i + 1}"><button type="button" data-i="${i}" aria-label="빼기">×</button></figure>`).join("");
  updateHint();
}
$("shotList").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) { shots.splice(+b.dataset.i, 1); drawShots(); } });

/* ---------------- 링크 메모 ---------------- */
$("saveMemo").onclick = async () => {
  const url = findUrl($("link").value);
  if (!url) { say("저장할 영상 링크를 넣어 주세요.", "err"); return; }
  const q = { id: newId(), url, added: Date.now(), title: await videoTitle(url) };
  queue.unshift(q); persist(); $("link").value = ""; render();
  say("링크를 저장했어요. 나중에 '정리 대기 링크'에서 정리할 수 있어요.");
};
async function videoTitle(url) {
  if (!/youtu/.test(url)) return "";
  try {
    const r = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`);
    if (!r.ok) return ""; const j = await r.json(); return [j.title, j.author_name].filter(Boolean).join(" · ");
  } catch { return ""; }
}

/* ---------------- 자동 정리 ---------------- */
function buildPrompt(url, extra) {
  return `아래 SNS 영상에서 소개된 식당을 모두 찾아 정리해 줘.
영상 링크: ${url || "(없음 — 첨부한 캡처 사진을 보고 찾아 줘)"}
${extra ? `참고 정보: ${extra}\n` : ""}
- 웹 검색으로 영상 제목·설명란·고정 댓글, 같은 가게를 다룬 블로그를 찾아 가게 이름과 지역을 확인해 줘.
- 영상에 실제로 나온 식당만. 확인이 안 되면 restaurants를 빈 배열로 두고 message에 이유를 적어 줘.
- category는 ${CATS.map((c) => c[0]).join(", ")} 중 하나.
- area는 카카오맵 검색에 쓸 "시/구/동" 수준 지역(예: "서울 성동구 성수동").
- 아래 JSON 하나만 코드 블록으로 답해 줘:
{"video":{"title":"","channel":""},"restaurants":[{"name":"","area":"","address":"","category":"","menu":"","note":"영상 속 포인트 한 줄"}],"message":""}`;
}
function updateHint() {
  const api = !!settings.claudeKey;
  $("autoBtn").textContent = api ? "자동 정리" : "채팅으로 정리 요청";
  $("modeHint").textContent = api
    ? `Claude API로 바로 정리해요${shots.length ? ` (캡처 ${shots.length}장 포함)` : ""}. 위치는 카카오맵에서 확인해요.`
    : "유튜브 링크는 제목·설명란에서 바로 찾을 수 있고, 인스타·틱톡은 캡처 사진을 함께 채팅으로 보내 주시면 더 정확히 정리해 드려요. 답변의 JSON을 복사해 오면 지도에 넣어 드려요.";
}
let running = false;
$("linkForm").onsubmit = (e) => { e.preventDefault(); runAuto(); };
async function runAuto(queueId) {
  if (running) return;
  const url = findUrl($("link").value) || "";
  if (!url && !shots.length) { say("영상 링크를 붙여 넣거나 캡처 사진을 골라 주세요.", "err"); $("link").focus(); return; }
  const title = await videoTitle(url);
  if (!settings.claudeKey) return chatMode(url, title, queueId);
  running = true; $("autoBtn").disabled = true;
  say("Claude가 영상 정보를 검색하고 맛집을 정리하는 중… (보통 30초~1분)", "busy");
  try {
    const { extractWithClaude } = await import("./claude.js");
    const result = await extractWithClaude({ apiKey: settings.claudeKey, prompt: buildPrompt(url, title), images: shots });
    await review(result, url, title, queueId);
  } catch (err) {
    say(err.userMessage || `정리 중 문제가 생겼어요: ${err.message || err}`, "err");
  } finally { running = false; $("autoBtn").disabled = false; }
}
async function copyText(t) {
  try { if (NATIVE?.copy) { NATIVE.copy(t); return true; } await navigator.clipboard.writeText(t); return true; } catch { return false; }
}
async function chatMode(url, title, queueId) {
  const prompt = buildPrompt(url, title);
  const copied = await copyText(prompt);
  openSheet(`<h2>채팅으로 정리 요청</h2>
    <p class="sub2">${copied ? "요청 문장을 복사했어요. " : ""}Claude 채팅을 열어 ${copied ? "붙여 넣고" : "아래 문장을 보내고"}${shots.length ? ", 고른 캡처 사진도 함께 첨부해" : ""} 보내 주세요. 답변의 JSON을 복사해 아래 칸에 붙여 넣으면 지도에 넣어 드려요.</p>
    <div class="row" style="margin-top:0"><a class="btn primary" href="https://claude.ai/new?q=${encodeURIComponent(prompt)}" target="_blank" rel="noopener" style="text-decoration:none">Claude 채팅 열기</a><button class="btn" type="button" id="c_copy">요청 문장 복사</button></div>
    <label class="fl" style="margin-top:16px">Claude 답변 붙여넣기<textarea id="c_json" placeholder='{"restaurants":[...]}'></textarea></label>
    <p class="warn" id="c_err"></p>
    <div class="row"><button class="btn" type="button" id="c_x">닫기</button><button class="btn primary" type="button" id="c_go">지도에 넣기</button></div>`);
  $("c_copy").onclick = async (e) => { e.target.textContent = (await copyText(prompt)) ? "복사했어요" : "복사 실패"; };
  $("c_x").onclick = closeSheet;
  $("c_go").onclick = async () => {
    const r = parseJSONLoose($("c_json").value);
    if (!r) { $("c_err").textContent = "JSON을 읽지 못했어요. 답변 전체를 그대로 붙여 넣어 보세요."; return; }
    await review(r, url, title, queueId);
  };
}
export function parseJSONLoose(text) {
  const t = String(text || ""); const a = t.indexOf("{"), b = t.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try { const j = JSON.parse(t.slice(a, b + 1)); return Array.isArray(j.restaurants) ? j : null; } catch { return null; }
}
async function review(result, url, title, queueId) {
  const list = (result.restaurants || []).filter((r) => r && r.name).slice(0, 30).map((r) => ({
    name: String(r.name).slice(0, 60), area: String(r.area || "").slice(0, 60), address: String(r.address || "").slice(0, 120),
    cat: COL[r.category] ? r.category : "기타", menu: String(r.menu || "").slice(0, 50), note: String(r.note || "").slice(0, 140),
  }));
  const vtitle = String(result.video?.title || "").slice(0, 120) || title;
  if (!list.length) {
    openSheet(`<h2>맛집을 찾지 못했어요</h2><p class="sub2">${esc(result.message || "영상 정보를 확인하지 못했어요.")}</p>
      <p class="sub2">인스타·틱톡은 가게 이름이 보이는 캡처 사진을 함께 넣으면 더 잘 찾아요. '링크 메모 저장'으로 남겨 두셔도 돼요.</p><div class="row"><button class="btn primary" type="button" id="r_x">닫기</button></div>`);
    $("r_x").onclick = closeSheet; say(""); return;
  }
  say("카카오맵에서 가게 위치를 확인하는 중…", "busy");
  await loadKakao();
  for (const r of list) r.place = await geocode(r);
  say("");
  const dup = (r) => spots.some((s) => s.name === (r.place?.name || r.name));
  openSheet(`<h2>맛집 ${list.length}곳을 찾았어요</h2><p class="sub2">${esc(vtitle || url)}</p>
    ${list.map((r, i) => `<div class="pick"><input type="checkbox" id="p_${i}" ${dup(r) ? "" : "checked"}><label for="p_${i}">${esc(r.place?.name || r.name)} <small style="color:var(--mute);font-weight:500">${esc(r.cat)}${r.menu ? " · " + esc(r.menu) : ""}</small></label>
      <div>${r.place ? esc(r.place.addr) : "카카오맵에서 못 찾음 — 위치 미확인으로 저장돼요"}${dup(r) ? " · 이미 저장됨" : ""}</div>${r.note ? `<div>${esc(r.note)}</div>` : ""}</div>`).join("")}
    ${result.message ? `<p class="warn">${esc(result.message)}</p>` : ""}
    <p class="sub2" style="margin-top:12px">AI가 정리한 정보라 틀릴 수 있어요. 가기 전에 카카오맵에서 영업 여부를 확인하세요.</p>
    <div class="row"><button class="btn" type="button" id="r_x">취소</button><button class="btn primary" type="button" id="r_ok">지도에 저장</button></div>`);
  $("r_x").onclick = closeSheet;
  $("r_ok").onclick = () => {
    const now = Date.now(); let n = 0;
    list.forEach((r, i) => {
      if (!$("p_" + i)?.checked) return;
      const p = r.place || {};
      spots.unshift({ id: newId(), added: now - i, status: "want", name: p.name || r.name, cat: r.cat, menu: r.menu, note: r.note, memo: "",
        addr: p.addr || r.address || r.area, lat: p.lat ?? null, lng: p.lng ?? null, placeUrl: p.placeUrl || "", phone: p.phone || "", vurl: url, vtitle });
      n++;
    });
    if (queueId) queue = queue.filter((q) => q.id !== queueId);
    persist(); closeSheet(); $("link").value = ""; shots = []; drawShots();
    filter = "all"; selId = null; render(); fitAll();
    say(`${n}곳을 지도에 저장했어요.`);
    $("map").scrollIntoView({ block: "center", behavior: "smooth" });
  };
}

/* ---------------- 설정 ---------------- */
$("openSettings").onclick = () => {
  const appVer = NATIVE?.appVersion ? NATIVE.appVersion() : "";
  openSheet(`<h2>설정</h2>
    <div class="sec" style="margin-top:12px;border:0;padding-top:0"><h3>카카오맵</h3>
      <p>카카오 개발자 콘솔의 <b>JavaScript 키</b>예요.${CFG.kakaoKey ? " 앱에 기본 키가 들어 있어 비워 둬도 돼요." : ""}</p>
      <label class="fl"><input id="s_kakao" value="${esc(settings.kakaoKey || "")}" placeholder="${CFG.kakaoKey ? "기본 키 사용 중" : "JavaScript 키"}" autocomplete="off"></label></div>
    <div class="sec"><h3>Claude API 키 (선택)</h3>
      <p>넣으면 링크만으로 바로 정리해요. 비워 두면 Claude 채팅으로 요청하는 방식이 돼요. 키는 이 기기에만 저장되고 api.anthropic.com으로만 보내져요. 사용한 만큼 요금이 나가요.</p>
      <label class="fl"><input id="s_claude" type="password" value="${esc(settings.claudeKey || "")}" placeholder="sk-ant-..." autocomplete="off"></label></div>
    <div class="sec"><h3>백업</h3><p>맛집 ${spots.length}곳과 정리 대기 ${queue.length}건을 JSON으로 복사하거나, 복사해 둔 백업을 붙여 넣어 되살려요.</p>
      <div class="row" style="margin-top:0"><button class="btn" type="button" id="s_export">백업 복사</button><button class="btn" type="button" id="s_import">백업 붙여넣기</button></div>
      <label class="fl" id="s_impw" hidden style="margin-top:10px"><textarea id="s_imp" placeholder="백업 JSON"></textarea></label></div>
    <div class="sec"><h3>업데이트</h3>
      <p>화면 버전 <code>${esc(CFG.webVersion)}</code>${appVer ? ` · 앱 버전 <code>${esc(appVer)}</code>` : ""}</p>
      <div class="row" style="margin-top:0">${NATIVE?.checkUpdate ? '<button class="btn" type="button" id="s_upd">앱 업데이트 확인</button>' : ""}<button class="btn" type="button" id="s_reload">최신 화면으로 새로고침</button></div>
      <p id="s_updmsg" style="margin-top:8px"></p></div>
    <div class="row"><button class="btn" type="button" id="s_x">닫기</button><button class="btn primary" type="button" id="s_save">저장</button></div>`);
  $("s_x").onclick = closeSheet;
  $("s_save").onclick = () => {
    const k = $("s_kakao").value.trim(), c = $("s_claude").value.trim();
    const kakaoChanged = k !== (settings.kakaoKey || "");
    settings = { ...settings, kakaoKey: k, claudeKey: c }; save(KEY.set, settings);
    closeSheet(); updateHint();
    if (kakaoChanged) location.reload();
  };
  $("s_export").onclick = async (e) => { e.target.textContent = (await copyText(JSON.stringify({ app: "matjip-map", v: 1, spots, queue }))) ? "복사했어요" : "복사 실패"; };
  $("s_import").onclick = () => {
    const w = $("s_impw");
    if (w.hidden) { w.hidden = false; $("s_imp").focus(); $("s_import").textContent = "되살리기"; return; }
    try {
      const j = JSON.parse($("s_imp").value);
      if (!Array.isArray(j.spots)) throw 0;
      const ids = new Set(spots.map((s) => s.id));
      spots = [...spots, ...j.spots.filter((s) => s && s.id && s.name && !ids.has(s.id))];
      const qids = new Set(queue.map((q) => q.id));
      queue = [...queue, ...(j.queue || []).filter((q) => q && q.id && !qids.has(q.id))];
      persist(); render(); fitAll(); closeSheet(); say("백업을 되살렸어요.");
    } catch { $("s_imp").value = ""; $("s_imp").placeholder = "백업 JSON을 읽지 못했어요. 다시 붙여 넣어 주세요."; }
  };
  $("s_reload").onclick = reloadFresh;
  if ($("s_upd")) $("s_upd").onclick = () => { $("s_updmsg").textContent = "확인 중…"; NATIVE.checkUpdate(true); };
};
window.matjipUpdateMessage = (msg) => { const e = $("s_updmsg"); if (e) e.textContent = msg; };
function reloadFresh() { if (NATIVE?.reloadFresh) NATIVE.reloadFresh(); else location.replace(location.pathname + "?v=" + Date.now()); }

/* ---------------- 화면 업데이트 알림 ---------------- */
async function checkWebVersion() {
  if (CFG.webVersion === "dev") return;
  try {
    const r = await fetch("version.json?t=" + Date.now(), { cache: "no-store" });
    const j = await r.json();
    if (j.web && j.web !== CFG.webVersion) {
      const b = $("banner"); b.hidden = false;
      b.innerHTML = `<span>새 버전이 나왔어요</span><button type="button" id="b_go">업데이트</button>`;
      $("b_go").onclick = reloadFresh;
    }
  } catch {}
}

/* ---------------- 공유받은 링크 ---------------- */
function receiveShare(text) {
  const url = findUrl(text); if (!url) return;
  $("link").value = url;
  $("link").scrollIntoView({ block: "center" });
  say(settings.claudeKey ? "공유받은 링크를 정리할게요." : "공유받은 링크예요. 아래 버튼으로 정리하거나 '링크 메모 저장'으로 남겨 두세요.");
  if (settings.claudeKey) runAuto();
}
window.matjipShare = receiveShare;

/* ---------------- 시작 ---------------- */
$("ver").textContent = `맛집 지도 · ${CFG.webVersion}`;
updateHint(); render(); loadKakao(); checkWebVersion();
document.addEventListener("visibilitychange", () => { if (!document.hidden) checkWebVersion(); });
const sp = new URLSearchParams(location.search).get("share");
if (sp) { history.replaceState(null, "", location.pathname); receiveShare(sp); }
