// 맛집 지도 — 유튜브 링크를 넣고 '정리'를 누르면 맛집을 찾아 카테고리·지역별로 정리해요.
import { extractCandidates, regionHints, categorize, regionOf, CATEGORY_ORDER } from "./extract.js";

const CFG = Object.assign({ kakaoKey: "", repo: "", webVersion: "dev" }, window.MATJIP_CONFIG || {});
const NATIVE = window.MatjipApp || null; // 안드로이드 앱 안에서만 있어요

const COLORS = { "한식": "#ff5a3c", "고기·구이": "#e2552b", "국밥·면": "#f59e0b", "해산물·회": "#38bdf8", "중식": "#f43f5e", "일식": "#818cf8",
  "양식·아시안": "#34d399", "분식": "#f472b6", "치킨·버거·피자": "#fb923c", "술집": "#a78bfa", "카페·디저트": "#d6a77a", "기타": "#9ca3af" };
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const httpsOnly = (u) => (/^https:\/\//i.test(u || "") ? u : "");
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const findUrl = (t) => (String(t || "").match(/https?:\/\/[^\s<>"']+/) || [""])[0];
const ytId = (u) => (String(u).match(/(?:youtu\.be\/|v=|shorts\/|embed\/|live\/)([\w-]{11})/) || [])[1] || "";
const norm = (s) => String(s || "").replace(/\s|\(.*?\)|본점$|점$/g, "").toLowerCase();

/* ---------- 저장 ---------- */
const KEY = { spots: "matjip.spots.v2", set: "matjip.settings.v1", old: "matjip.spots.v1" };
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
let settings = load(KEY.set, {});
let spots = load(KEY.spots, null);
if (!spots) { // 이전 버전 데이터 옮기기
  spots = load(KEY.old, []).map((s) => ({ ...s, visited: s.status === "visited", cat: categorize(s.kcat || "", s.cat || ""), ...regionOf(s.addr) }));
  save(KEY.spots, spots);
}
const persist = () => save(KEY.spots, spots);
const kakaoKey = () => settings.kakaoKey || CFG.kakaoKey;

let view = "cat", filter = "all", selId = null;

/* ---------- 카카오 ---------- */
let map, places, geocoder, overlays = [], kakaoReady;
function loadKakao() {
  if (kakaoReady) return kakaoReady;
  if (!kakaoKey()) { mapMsg("카카오맵 키가 없어요", "설정(톱니바퀴)에서 카카오 JavaScript 키를 넣어 주세요."); return (kakaoReady = Promise.resolve(false)); }
  kakaoReady = new Promise((res) => {
    const s = document.createElement("script");
    s.src = `https://dapi.kakao.com/v2/maps/sdk.js?appkey=${encodeURIComponent(kakaoKey())}&libraries=services&autoload=false`;
    s.onload = () => kakao.maps.load(() => {
      $("mapEmpty")?.remove();
      map = new kakao.maps.Map($("map"), { center: new kakao.maps.LatLng(36.3, 127.8), level: 13 });
      map.addControl(new kakao.maps.ZoomControl(), kakao.maps.ControlPosition.RIGHT);
      places = new kakao.maps.services.Places();
      geocoder = new kakao.maps.services.Geocoder();
      res(true); drawPins(); fit();
    });
    s.onerror = () => { mapMsg("카카오맵을 불러오지 못했어요", "인터넷 연결과 카카오 키·등록 도메인을 확인해 주세요."); res(false); };
    document.head.appendChild(s);
  });
  return kakaoReady;
}
function mapMsg(t, b) { const e = $("mapEmpty"); if (e) e.innerHTML = `<div><b>${esc(t)}</b>${esc(b)}</div>`; }
const kOK = () => kakao.maps.services.Status.OK;
const keyword = (q, opt = {}) => new Promise((r) => places.keywordSearch(q, (d, st) => r(st === kOK() ? d : []), { size: 15, ...opt }));
const category = (code, opt) => new Promise((r) => places.categorySearch(code, (d, st) => r(st === kOK() ? d : []), opt));
const addrSearch = (a) => new Promise((r) => geocoder.addressSearch(a, (d, st) => r(st === kOK() && d[0] ? { x: +d[0].x, y: +d[0].y, addr: d[0].road_address?.address_name || d[0].address_name } : null)));
const isFood = (p) => p.category_group_code === "FD6" || p.category_group_code === "CE7" || /음식점|카페/.test(p.category_name);
const similar = (a, b) => { a = norm(a); b = norm(b); return a.length >= 2 && b.length >= 2 && (a.includes(b) || b.includes(a)); };

/** 후보 하나 → 카카오에서 확인한 가게 (못 찾으면 null 또는 주소만 있는 가게) */
async function resolve(c, ctx) {
  const names = c.names.filter(Boolean).slice(0, 4);
  if (c.address) {
    const pos = await addrSearch(c.address);
    if (pos) {
      const near = { x: pos.x, y: pos.y, radius: 400, sort: kakao.maps.services.SortBy.DISTANCE };
      for (const n of names) {
        const hit = (await keyword(n, near)).filter(isFood).find((p) => similar(p.place_name, n));
        if (hit) return place(hit, c);
      }
      // 이름이 애매하면 그 주소 건물의 식당 중에서 고르기
      const here = { x: pos.x, y: pos.y, radius: 30, sort: kakao.maps.services.SortBy.DISTANCE };
      const cand = [...(await category("FD6", here)), ...(await category("CE7", here))];
      const clue = [...names, ...ctx.hashtags, ctx.title];
      const byName = cand.find((p) => clue.some((w) => similar(p.place_name, w)));
      if (byName) return place(byName, c);
      if (cand.length && +cand[0].distance <= 15 && cand.filter((p) => +p.distance <= 15).length === 1) return place(cand[0], c);
      return { name: names[0] || "이름 확인 필요", addr: pos.addr || c.address, lat: pos.y, lng: pos.x, kcat: "", placeUrl: "", phone: c.phone, unsure: true, ...content(c) };
    }
  }
  // 주소가 없을 때: 이름(+지역 힌트)으로 검색, 이름이 맞는 식당만
  for (const n of names) {
    const qs = [...(c.hint ? [c.hint] : []), ...ctx.hints].map((h) => `${h} ${n}`).concat(n);
    for (const q of qs) {
      const hits = (await keyword(q)).filter(isFood).filter((p) => c.strict ? norm(p.place_name).startsWith(norm(n)) : similar(p.place_name, n));
      if (hits.length) return { ...place(hits[0], c), unsure: hits.length > 1 && q === n };
    }
  }
  return null;
}
function place(p, c) {
  return { name: p.place_name, addr: p.road_address_name || p.address_name, lat: +p.y, lng: +p.x, kcat: p.category_name || "", placeId: p.id,
    placeUrl: p.place_url, phone: p.phone || c.phone || "", ...content(c) };
}
const content = (c) => ({ summary: c.summary || "", menus: c.menus || [], hours: c.hours || "", t: c.t || 0 });

/* ---------- 영상 정보 ---------- */
function fetchVideoNative(url) {
  return new Promise((res) => {
    const id = "cb" + newId();
    const timer = setTimeout(() => { delete window.__videoCb[id]; res(null); }, 20000);
    window.__videoCb = window.__videoCb || {};
    window.__videoCb[id] = (json) => { clearTimeout(timer); delete window.__videoCb[id]; try { res(JSON.parse(json)); } catch { res(null); } };
    NATIVE.fetchVideo(url, id);
  });
}
async function videoInfo(url) {
  if (NATIVE?.fetchVideo) { const v = await fetchVideoNative(url); if (v && (v.title || v.description)) return v; }
  try { // 브라우저에서는 제목만 가져올 수 있어요
    const r = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`);
    if (r.ok) { const j = await r.json(); return { title: j.title || "", channel: j.author_name || "", description: "" }; }
  } catch {}
  return { title: "", channel: "", description: "" };
}

/* ---------- 정리 ---------- */
let busy = false, lastAdded = [];
function progress(steps) {
  const p = $("progress"); p.hidden = !steps;
  if (steps) p.innerHTML = steps.map(([t, st]) => `<div class="step ${st}"><i></i>${esc(t)}</div>`).join("");
}
function showResult(html) { const r = $("result"); r.hidden = !html; r.innerHTML = html || ""; }

$("addForm").onsubmit = async (e) => {
  e.preventDefault();
  if (busy) return;
  const url = findUrl($("link").value) || $("link").value.trim();
  if (!/^https?:\/\//.test(url)) { showResult(`<p class="warn">유튜브 링크를 붙여 넣어 주세요.</p>`); $("link").focus(); return; }
  busy = true; $("goBtn").disabled = true; showResult("");
  const steps = [["영상 정보 읽는 중", "now"], ["가게 찾는 중", ""], ["카테고리·지역 정리", ""]];
  progress(steps);
  try {
    const okMap = await loadKakao();
    if (!okMap) throw new Error("카카오맵 키가 필요해요. 설정에서 넣어 주세요.");
    const v = await videoInfo(url);
    steps[0] = [v.title ? `영상: ${v.title}` : "영상 정보 읽기", "done"]; steps[1][1] = "now"; progress(steps);

    let cands = extractCandidates({ title: v.title, description: v.description });
    const ctx = { title: v.title, hashtags: cands[0]?.hashtags || [], hints: regionHints(v.title, cands[0]?.hashtags) };
    let found = [];
    const seen = new Set(spots.map((s) => s.placeId || norm(s.name) + s.addr));
    for (let i = 0; i < cands.length; i++) {
      steps[1] = [`가게 찾는 중 (${i + 1}/${cands.length})`, "now"]; progress(steps);
      const r = await resolve(cands[i], ctx);
      if (r && !found.some((f) => (f.placeId && f.placeId === r.placeId) || norm(f.name) === norm(r.name))) found.push(r);
    }
    // 설명란으로 못 찾았고 Claude 키가 있으면 Claude에게
    if (!found.length && settings.claudeKey) {
      steps[1] = ["Claude가 영상 내용을 살펴보는 중", "now"]; progress(steps);
      const { extractWithClaude } = await import("./claude.js");
      const j = await extractWithClaude({ apiKey: settings.claudeKey, url, title: v.title, description: v.description });
      for (const r of j.restaurants || []) {
        const c = { names: [r.name], address: r.address || "", hint: r.area || "", summary: r.summary || "", menus: r.menus || [] };
        const p = await resolve(c, ctx);
        if (p && !found.some((f) => f.placeId === p.placeId)) found.push(p);
      }
    }
    steps[1] = [`가게 ${found.length}곳 찾음`, found.length ? "done" : "fail"]; steps[2][1] = found.length ? "done" : ""; progress(steps);

    if (!found.length) { askName(url, v); return; }
    const now = Date.now();
    lastAdded = [];
    let dup = 0;
    found.forEach((f, i) => {
      if (seen.has(f.placeId || norm(f.name) + f.addr)) { dup++; return; }
      const s = { id: newId(), added: now - i, visited: false, memo: "", vurl: url, vtitle: v.title || "", ...f, cat: categorize(f.kcat, f.summary + " " + v.title), ...regionOf(f.addr) };
      spots.unshift(s); lastAdded.push(s.id);
    });
    persist();
    filter = "all"; selId = lastAdded[0] || null; render(); fit(lastAdded.length ? spots.filter((s) => lastAdded.includes(s.id)) : null);
    $("link").value = "";
    setTimeout(() => progress(null), 1200);
    showResult(lastAdded.length
      ? `<p><b>${lastAdded.length}곳</b>을 정리했어요: ${spots.filter((s) => lastAdded.includes(s.id)).map((s) => `${esc(s.name)} <small>${esc(s.cat)} · ${esc(s.sido)} ${esc(s.sigungu)}</small>`).join(", ")}${dup ? ` <small>(이미 있던 ${dup}곳 제외)</small>` : ""}</p><button type="button" class="ghost" id="undo">되돌리기</button>`
      : `<p>이 영상의 맛집은 이미 모두 저장돼 있어요.</p>`);
    $("undo")?.addEventListener("click", () => { spots = spots.filter((s) => !lastAdded.includes(s.id)); persist(); lastAdded = []; showResult(""); render(); fit(); });
  } catch (err) {
    progress(null); showResult(`<p class="warn">${esc(err.userMessage || err.message || err)}</p>`);
  } finally { busy = false; $("goBtn").disabled = false; }
};

// 설명란에 가게 정보가 없을 때: 이름만 물어봐요
function askName(url, v) {
  setTimeout(() => progress(null), 600);
  showResult(`<p>${v.description || NATIVE ? "영상 설명란에서 가게 정보를 찾지 못했어요." : "브라우저에서는 영상 설명란을 읽을 수 없어요(앱에서는 돼요)."} 가게 이름을 알려 주시면 위치를 찾아 넣을게요.</p>
    <div class="ask"><input id="askName" placeholder="가게 이름 (예: 을지면옥)" aria-label="가게 이름"><input id="askArea" placeholder="지역 (선택)" aria-label="지역"><button type="button" class="go small" id="askGo">찾기</button></div><p class="warn" id="askErr"></p>`);
  $("askName").focus();
  $("askGo").onclick = async () => {
    const n = $("askName").value.trim(); if (!n) return;
    $("askErr").textContent = "찾는 중…";
    const hits = (await keyword([$("askArea").value.trim(), n].filter(Boolean).join(" "))).filter(isFood);
    if (!hits.length) { $("askErr").textContent = "카카오맵에서 찾지 못했어요. 지역을 함께 적어 보세요."; return; }
    pickPlace(hits.slice(0, 5), url, v);
  };
}
function pickPlace(hits, url, v) {
  showResult(`<p>어느 가게인가요?</p>${hits.map((p, i) => `<button type="button" class="pickrow" data-i="${i}"><b>${esc(p.place_name)}</b><small>${esc(p.road_address_name || p.address_name)} · ${esc((p.category_name || "").split(" > ").slice(-1)[0])}</small></button>`).join("")}`);
  $("result").querySelectorAll(".pickrow").forEach((b) => b.onclick = () => {
    const f = place(hits[+b.dataset.i], { summary: "", menus: [] });
    const s = { id: newId(), added: Date.now(), visited: false, memo: "", vurl: url, vtitle: v.title || "", ...f, cat: categorize(f.kcat), ...regionOf(f.addr) };
    spots.unshift(s); persist(); selId = s.id; showResult(`<p><b>${esc(s.name)}</b>을(를) 넣었어요.</p>`); $("link").value = ""; render(); fit([s]);
  });
}

/* ---------- 화면 ---------- */
const groupKey = (s) => view === "cat" ? s.cat : s.sido || "기타";
function groups() {
  const g = new Map();
  for (const s of spots) { const k = groupKey(s); if (!g.has(k)) g.set(k, []); g.get(k).push(s); }
  const order = view === "cat" ? (k) => CATEGORY_ORDER.indexOf(k) : (k) => -g.get(k).length;
  return [...g.entries()].sort((a, b) => order(a[0]) - order(b[0]) || a[0].localeCompare(b[0], "ko"));
}
const visible = () => filter === "all" ? spots : filter === "visited" ? spots.filter((s) => s.visited) : spots.filter((s) => groupKey(s) === filter);

function drawChips() {
  const g = groups();
  if (filter !== "all" && filter !== "visited" && !g.some(([k]) => k === filter)) filter = "all";
  $("chips").innerHTML = [["all", "전체", spots.length], ...g.map(([k, l]) => [k, k, l.length]), ["visited", "다녀옴", spots.filter((s) => s.visited).length]]
    .map(([k, l, n]) => `<button class="chip" data-f="${esc(k)}" aria-pressed="${filter === k}">${view === "cat" && COLORS[k] ? `<i style="background:${COLORS[k]}"></i>` : ""}${esc(l)} <small>${n}</small></button>`).join("");
}
function itemHTML(s) {
  const v = httpsOnly(s.vurl), id = ytId(v);
  const vlink = id ? `https://www.youtube.com/watch?v=${id}${s.t ? `&t=${s.t}s` : ""}` : v;
  const sub = (s.kcat || "").split(" > ").slice(-1)[0];
  return `<article class="item${s.id === selId ? " sel" : ""}" id="i_${esc(s.id)}" data-id="${esc(s.id)}">
    <div class="ihead" data-a="sel"><i style="background:${COLORS[s.cat] || COLORS["기타"]}"></i><h3>${esc(s.name)}</h3>
      ${s.visited ? '<span class="tag ok">다녀옴</span>' : ""}${s.unsure ? '<span class="tag">확인 필요</span>' : ""}</div>
    <div class="meta">${esc(view === "cat" ? `${s.sido || ""} ${s.sigungu || ""}` : s.cat)}${sub && sub !== s.cat ? " · " + esc(sub) : ""}${s.addr ? ` · ${esc(s.addr)}` : ""}</div>
    ${s.summary ? `<p class="note">${esc(s.summary)}</p>` : ""}
    ${s.menus?.length ? `<ul class="menus">${s.menus.map((m) => `<li>${esc(m)}</li>`).join("")}</ul>` : ""}
    ${s.hours || s.phone ? `<div class="meta">${s.hours ? "🕒 " + esc(s.hours) : ""}${s.hours && s.phone ? " · " : ""}${s.phone ? esc(s.phone) : ""}</div>` : ""}
    ${s.memo ? `<div class="memo">${esc(s.memo)}</div>` : ""}
    <div class="acts">
      <a class="kakao" href="${esc(httpsOnly(s.placeUrl) || `https://map.kakao.com/?q=${encodeURIComponent(s.name + " " + (s.addr || ""))}`)}" target="_blank" rel="noopener">카카오맵</a>
      ${Number.isFinite(s.lat) ? `<a href="https://map.kakao.com/link/to/${encodeURIComponent(s.name)},${s.lat},${s.lng}" target="_blank" rel="noopener">길찾기</a>` : ""}
      ${vlink ? `<a href="${esc(vlink)}" target="_blank" rel="noopener">영상${s.t ? " " + Math.floor(s.t / 60) + ":" + String(s.t % 60).padStart(2, "0") : ""}</a>` : ""}
      <button type="button" data-a="visit" class="${s.visited ? "on" : ""}">${s.visited ? "다녀옴 ✓" : "다녀왔어요"}</button>
      <button type="button" data-a="more" aria-label="더보기">⋯</button>
    </div></article>`;
}
function drawGroups() {
  if (!spots.length) {
    $("groups").innerHTML = `<div class="empty"><b>유튜브 링크를 넣고 '정리'를 눌러 보세요</b>
      영상 설명란의 가게 이름·주소를 읽고, 카카오맵에서 위치를 확인해 카테고리와 지역별로 정리해 드려요.
      ${NATIVE ? "유튜브 앱에서 <b>공유 → 맛집 지도</b>를 눌러도 돼요." : ""}</div>`;
    return;
  }
  const g = groups().filter(([k]) => filter === "all" || filter === "visited" || k === filter);
  $("groups").innerHTML = g.map(([k, list]) => {
    const items = filter === "visited" ? list.filter((s) => s.visited) : list;
    if (!items.length) return "";
    const sub = view === "region" ? subgroups(items) : [["", items]];
    return `<section class="group"><h2>${view === "cat" ? `<i style="background:${COLORS[k] || COLORS["기타"]}"></i>` : ""}${esc(k)} <small>${items.length}곳</small></h2>
      ${sub.map(([sg, l]) => `${sg ? `<h4>${esc(sg)} <small>${l.length}</small></h4>` : ""}${l.map(itemHTML).join("")}`).join("")}</section>`;
  }).join("") || `<div class="empty">다녀온 곳이 아직 없어요.</div>`;
}
function subgroups(list) {
  const m = new Map();
  for (const s of list) { const k = s.sigungu || "기타"; if (!m.has(k)) m.set(k, []); m.get(k).push(s); }
  return [...m.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0], "ko"));
}
function drawSel() {
  const s = spots.find((x) => x.id === selId);
  $("sel").hidden = !s;
  if (s) $("sel").innerHTML = `<b>${esc(s.name)}</b> <small>${esc(s.cat)} · ${esc(s.sido || "")} ${esc(s.sigungu || "")}</small>`;
}
function drawPins() {
  if (!map) return;
  overlays.forEach((o) => o.setMap(null)); overlays = [];
  for (const s of visible()) {
    if (!Number.isFinite(s.lat)) continue;
    const el = document.createElement("div");
    el.className = "pin" + (s.id === selId ? " sel" : "") + (s.visited ? " visited" : "");
    el.style.setProperty("--c", COLORS[s.cat] || COLORS["기타"]);
    const t = document.createElement("span"); t.textContent = s.name;
    el.append(t, document.createElement("i"));
    el.onclick = () => select(s.id, false);
    const o = new kakao.maps.CustomOverlay({ position: new kakao.maps.LatLng(s.lat, s.lng), content: el, yAnchor: 1, zIndex: s.id === selId ? 10 : 1 });
    o.setMap(map); overlays.push(o);
  }
}
function fit(list) {
  if (!map) return;
  const pts = (list || visible()).filter((s) => Number.isFinite(s.lat));
  if (!pts.length) return;
  if (pts.length === 1) { map.setLevel(4); map.setCenter(new kakao.maps.LatLng(pts[0].lat, pts[0].lng)); return; }
  const b = new kakao.maps.LatLngBounds(); pts.forEach((s) => b.extend(new kakao.maps.LatLng(s.lat, s.lng)));
  map.setBounds(b, 50, 40, 40, 40);
}
function render() {
  $("nAll").textContent = spots.length;
  $("nRegion").textContent = new Set(spots.map((s) => s.sido + s.sigungu)).size;
  $("nVisited").textContent = spots.filter((s) => s.visited).length;
  $("byCat").setAttribute("aria-selected", view === "cat"); $("byRegion").setAttribute("aria-selected", view === "region");
  drawChips(); drawGroups(); drawSel(); drawPins();
}
function select(id, fromList) {
  selId = id; render();
  const s = spots.find((x) => x.id === id);
  if (fromList && s && map && Number.isFinite(s.lat)) { map.setLevel(Math.min(map.getLevel(), 4)); map.panTo(new kakao.maps.LatLng(s.lat, s.lng)); $("map").scrollIntoView({ block: "center", behavior: "smooth" }); }
  else $("i_" + id)?.scrollIntoView({ block: "center", behavior: "smooth" });
}

$("byCat").onclick = () => { view = "cat"; filter = "all"; render(); fit(); };
$("byRegion").onclick = () => { view = "region"; filter = "all"; render(); fit(); };
$("chips").addEventListener("click", (e) => { const b = e.target.closest(".chip"); if (!b) return; filter = b.dataset.f; render(); fit(); });
$("groups").addEventListener("click", (e) => {
  const el = e.target.closest(".item"), a = e.target.closest("[data-a]")?.dataset.a;
  if (!el || !a) return;
  const s = spots.find((x) => x.id === el.dataset.id); if (!s) return;
  if (a === "sel") select(s.id, true);
  if (a === "visit") { s.visited = !s.visited; persist(); render(); }
  if (a === "more") openMore(s);
});

/* ---------- 시트 ---------- */
const sheet = $("sheet");
const openSheet = (html) => { $("sheetBody").innerHTML = html; if (!sheet.open) sheet.showModal(); };
const closeSheet = () => sheet.close();
sheet.addEventListener("click", (e) => { if (e.target === sheet) closeSheet(); });

function openMore(s) {
  openSheet(`<h2>${esc(s.name)}</h2><p class="sub2">${esc(s.addr || "")}</p>
    <label class="fl">카테고리<select id="m_cat">${CATEGORY_ORDER.map((c) => `<option${c === s.cat ? " selected" : ""}>${c}</option>`).join("")}</select></label>
    <label class="fl">내 메모<textarea id="m_memo" placeholder="같이 간 사람, 먹은 메뉴, 별점…">${esc(s.memo || "")}</textarea></label>
    <div class="row"><button class="btn" type="button" id="m_del">삭제</button><button class="btn" type="button" id="m_x">닫기</button><button class="btn primary" type="button" id="m_ok">저장</button></div>`);
  $("m_x").onclick = closeSheet;
  $("m_ok").onclick = () => { s.cat = $("m_cat").value; s.memo = $("m_memo").value.trim(); s.unsure = false; persist(); closeSheet(); render(); };
  $("m_del").onclick = (e) => {
    if (!e.target.dataset.sure) { e.target.dataset.sure = 1; e.target.textContent = "한 번 더 누르면 삭제"; return; }
    spots = spots.filter((x) => x.id !== s.id); persist(); closeSheet(); render();
  };
}

async function copyText(t) { try { if (NATIVE?.copy) { NATIVE.copy(t); return true; } await navigator.clipboard.writeText(t); return true; } catch { return false; } }
$("openSettings").onclick = () => {
  const appVer = NATIVE?.appVersion ? NATIVE.appVersion() : "";
  openSheet(`<h2>설정</h2>
    <div class="sec first"><h3>업데이트</h3><p>화면 <code>${esc(CFG.webVersion)}</code>${appVer ? ` · 앱 <code>${esc(appVer)}</code>` : ""}</p>
      <div class="row tight">${NATIVE?.checkUpdate ? '<button class="btn" type="button" id="s_upd">앱 업데이트 확인</button>' : ""}<button class="btn" type="button" id="s_reload">화면 새로고침</button></div><p id="s_updmsg"></p></div>
    <div class="sec"><h3>백업</h3><p>맛집 ${spots.length}곳을 복사해 두거나, 복사한 백업을 붙여 넣어 되살려요.</p>
      <div class="row tight"><button class="btn" type="button" id="s_export">백업 복사</button><button class="btn" type="button" id="s_import">백업 붙여넣기</button></div>
      <label class="fl" id="s_impw" hidden><textarea id="s_imp" placeholder="백업 내용"></textarea></label></div>
    <details class="sec"><summary>고급 설정</summary>
      <label class="fl">카카오 JavaScript 키${CFG.kakaoKey ? " (비워 두면 기본 키)" : ""}<input id="s_kakao" value="${esc(settings.kakaoKey || "")}" autocomplete="off"></label>
      <label class="fl">Claude API 키 (선택 — 설명란에 정보가 없는 영상도 찾아줘요, 사용량만큼 요금)<input id="s_claude" type="password" value="${esc(settings.claudeKey || "")}" placeholder="sk-ant-..." autocomplete="off"></label>
      <button class="btn" type="button" id="s_save">키 저장</button></details>
    <div class="row"><button class="btn primary" type="button" id="s_x">닫기</button></div>`);
  $("s_x").onclick = closeSheet;
  $("s_save").onclick = () => {
    const k = $("s_kakao").value.trim(), changed = k !== (settings.kakaoKey || "");
    settings = { ...settings, kakaoKey: k, claudeKey: $("s_claude").value.trim() }; save(KEY.set, settings); closeSheet();
    if (changed) location.reload();
  };
  $("s_export").onclick = async (e) => { e.target.textContent = (await copyText(JSON.stringify({ app: "matjip-map", v: 2, spots }))) ? "복사했어요" : "복사 실패"; };
  $("s_import").onclick = () => {
    if ($("s_impw").hidden) { $("s_impw").hidden = false; $("s_import").textContent = "되살리기"; return; }
    try {
      const j = JSON.parse($("s_imp").value); if (!Array.isArray(j.spots)) throw 0;
      const ids = new Set(spots.map((s) => s.id));
      spots = [...spots, ...j.spots.filter((s) => s && s.id && s.name && !ids.has(s.id)).map((s) => ({ ...s, cat: s.cat && CATEGORY_ORDER.includes(s.cat) ? s.cat : categorize(s.kcat || "", s.cat || ""), ...(s.sido ? {} : regionOf(s.addr)) }))];
      persist(); closeSheet(); render(); fit();
    } catch { $("s_imp").value = ""; $("s_imp").placeholder = "백업을 읽지 못했어요. 다시 붙여 넣어 주세요."; }
  };
  $("s_reload").onclick = reloadFresh;
  if ($("s_upd")) $("s_upd").onclick = () => { $("s_updmsg").textContent = "확인 중…"; NATIVE.checkUpdate(true); };
};
window.matjipUpdateMessage = (m) => { const e = $("s_updmsg"); if (e) e.textContent = m; };
function reloadFresh() { if (NATIVE?.reloadFresh) NATIVE.reloadFresh(); else location.replace(location.pathname + "?v=" + Date.now()); }

async function checkWebVersion() {
  if (CFG.webVersion === "dev") return;
  try {
    const j = await (await fetch("version.json?t=" + Date.now(), { cache: "no-store" })).json();
    if (j.web && j.web !== CFG.webVersion) {
      const b = $("banner"); b.hidden = false;
      b.innerHTML = `<span>새 버전이 나왔어요</span><button type="button" id="b_go">업데이트</button>`;
      $("b_go").onclick = reloadFresh;
    }
  } catch {}
}

/* ---------- 공유받은 링크: 바로 정리 ---------- */
function receiveShare(text) {
  const url = findUrl(text); if (!url) return;
  $("link").value = url; window.scrollTo({ top: 0 });
  $("addForm").requestSubmit();
}
window.matjipShare = receiveShare;

$("ver").textContent = `맛집 지도 · ${CFG.webVersion}`;
render(); loadKakao(); checkWebVersion();
document.addEventListener("visibilitychange", () => { if (!document.hidden) checkWebVersion(); });
const sp = new URLSearchParams(location.search).get("share");
if (sp) { history.replaceState(null, "", location.pathname); receiveShare(sp); }
