// 맛집 지도 — 유튜브 링크를 넣고 '정리'를 누르면 맛집을 찾아 카테고리·지역별로 정리해요.
import { extractCandidates, regionHints, categorize, regionOf, CATEGORY_ORDER } from "./extract.js";
import { GEMINI_MODELS, DEFAULT_GEMINI_MODEL, shouldMigrateGeminiModel, testGemini, listGeminiModels, pickBestGeminiModel, sortGeminiModelsNewestFirst, extractWithGemini, enrichSpotWithGemini, extractSpotFromPhotos } from "./gemini.js";
import { MAX_PHOTOS, compressImage, putPhoto, getPhoto, deletePhoto, splitDataUrl } from "./visit.js";
import * as Updater from "./updater.js";

const CFG = Object.assign({ kakaoKey: "", repo: "", webVersion: "dev" }, window.MATJIP_CONFIG || {});
const NATIVE = window.MatjipApp || null; // 안드로이드 앱 안에서만 있어요

const COLORS = { "한식": "#ff5a3c", "고기·구이": "#e2552b", "국밥·면": "#f59e0b", "해산물·회": "#38bdf8", "중식": "#f43f5e", "일식": "#818cf8",
  "양식·아시안": "#34d399", "분식": "#f472b6", "치킨·버거·피자": "#fb923c", "술집": "#a78bfa", "카페·디저트": "#d6a77a", "기타": "#9ca3af" };
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const httpsOnly = (u) => (/^https:\/\//i.test(u || "") ? u : "");
const YESUP_URL = "https://yesup.co.kr";
const YESUP_EMAIL = "design@yesup.co.kr";
// Gemini API 키 형식: AQ.(2026-05-28 이후 발급, 마침표 포함) · AIza(기존) 모두 허용. 공백 없는 키 문자 20자 이상.
const GEMINI_KEY_RE = /^[A-Za-z0-9._\-]{20,}$/;
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const findUrl = (t) => (String(t || "").match(/https?:\/\/[^\s<>"']+/) || [""])[0];
const ytId = (u) => (String(u).match(/(?:youtu\.be\/|v=|shorts\/|embed\/|live\/)([\w-]{11})/) || [])[1] || "";
const videoOf = (s) => { const id = ytId(httpsOnly(s.vurl)); return id ? { id, t: Math.max(0, Math.floor(Number(s.t) || 0)) } : null; };
const norm = (s) => String(s || "").replace(/\s|\(.*?\)|본점$|점$/g, "").toLowerCase();
const todayYMD = (d = new Date()) => { const p = (n) => String(n).padStart(2, "0"); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };
// 사진은 보관소(visit.js)에 두고, 가게에는 {id,w,h}만 남겨요
const photosOf = (s) => (Array.isArray(s?.photos) ? s.photos.filter((p) => p && p.id) : []);
const mergePhotoList = (a, b) => {
  const out = [], seen = new Set();
  for (const p of [...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])]) {
    if (!p || !p.id || seen.has(p.id)) continue;
    seen.add(p.id); out.push({ id: String(p.id), w: Number(p.w) || 0, h: Number(p.h) || 0 });
  }
  return out.slice(0, 15);
};
const mergeMenusText = (text, list) => {
  const out = String(text || "").split(/\n+/).map((s) => s.trim()).filter(Boolean);
  for (const m of list || []) { const t = String(m || "").trim(); if (t && !out.some((x) => norm(x) === norm(t))) out.push(t); }
  return out.join("\n");
};
const mergeMemoText = (a, b) => {
  const o = String(a || "").trim(), n = String(b || "").trim();
  if (!n) return o; if (!o) return n;
  if (o.includes(n)) return o; if (n.includes(o)) return n;
  return o + "\n" + n;
};

/* ---------- 저장 ---------- */
const KEY = { spots: "matjip.spots.v2", set: "matjip.settings.v1", old: "matjip.spots.v1" };
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
let settings = load(KEY.set, {});
// 구형 모델(gemini-2.5-* · 2.0-* · 예전 기본값 gemini-helium)은 새 기본 모델로 자동 이동 (키는 그대로 유지)
let modelMigrated = "";
if (shouldMigrateGeminiModel(settings.geminiModel)) {
  modelMigrated = String(settings.geminiModel || "") + " → " + DEFAULT_GEMINI_MODEL;
  settings = { ...settings, geminiModel: DEFAULT_GEMINI_MODEL, geminiChecked: null };
  save(KEY.set, settings);
}
let modelCatalog = []; // '사용 가능한 모델 목록 불러오기'로 받은 모델 id 목록(최신순, 이번 실행 동안만 기억)
let spots = load(KEY.spots, null);
if (!spots) { // 이전 버전 데이터 옮기기
  spots = load(KEY.old, []).map((s) => ({ ...s, visited: s.status === "visited", cat: categorize(s.kcat || "", s.cat || ""), ...regionOf(s.addr) }));
  save(KEY.spots, spots);
}
const persist = () => save(KEY.spots, spots);
const kakaoKey = () => settings.kakaoKey || CFG.kakaoKey;

let view = "cat", filter = "all", subFilter = "all", selId = null;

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
      map.addControl(new kakao.maps.ZoomControl(), kakao.maps.ControlPosition.BOTTOMRIGHT); // 우상단은 '크게 보기' 버튼 자리라서 아랫쪽에 둬요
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

/* ---------- 같은 가게 병합(덮어쓰기 + 정보 추가) ---------- */
const hasText = (v) => typeof v === "string" && v.trim() !== "";
const addrKey = (s) => String(s.addr || "").trim();
const intTime = (v) => Math.max(0, Math.floor(Number(v) || 0));
// 같은 가게 찾기: 같은 id · 같은 카카오 placeId · 또는 이름(norm)+주소가 같음
function findSameSpot(list, s) {
  const n = norm(s.name), a = addrKey(s);
  return list.find((x) => (s.id && x.id === s.id) || (s.placeId && x.placeId && x.placeId === s.placeId) || (n && norm(x.name) === n && addrKey(x) === a)) || null;
}
// 그 가게의 모든 영상 기록을 중복 없이 [{url, title, t}]로 (기본 vurl 포함)
function spotVideos(s) {
  const out = [];
  const add = (v) => {
    if (!v || !hasText(v.url)) return;
    const url = String(v.url).trim(), t = intTime(v.t), title = String(v.title || "").trim();
    const ex = out.find((x) => x.url === url);
    if (ex) { if (!hasText(ex.title) && title) ex.title = title; if (!(ex.t > 0) && t > 0) ex.t = t; return; }
    out.push({ url, title, t });
  };
  for (const v of Array.isArray(s.videos) ? s.videos : []) add(v);
  if (hasText(s.vurl)) add({ url: s.vurl, title: s.vtitle || "", t: s.t });
  return out;
}
const mergeStrings = (a, b) => {
  const out = [], seen = new Set();
  for (const v of [...(a || []), ...(b || [])]) {
    const t = String(v ?? "").trim(); if (!t) continue;
    const k = norm(t); if (seen.has(k)) continue;
    seen.add(k); out.push(t);
  }
  return out;
};
const mergeSources = (a, b) => {
  const out = [], seen = new Set();
  for (const x of [...(a || []), ...(b || [])]) {
    const uri = String(x?.uri || "").trim(), title = String(x?.title || "").trim();
    if (!uri && !title) continue;
    const k = uri || title; if (seen.has(k)) continue;
    seen.add(k); out.push({ title, uri });
  }
  return out.slice(0, 12);
};
function mergeSummaries(a, b) {
  const o = String(a || "").trim(), n = String(b || "").trim();
  if (!n) return o;
  if (!o) return n;
  const no = norm(o), nn = norm(n);
  if (no === nn || no.includes(nn)) return o; // 같은 내용이면 중복 없이 유지
  if (nn.includes(no)) return n;              // 새 요약이 더 자세하면 덮어쓰기
  return o + " / " + n;                       // 새 정보면 추가
}
/**
 * 기존 가게(old)에 새 정보(inc)를 합쳐요.
 * - 비어 있지 않은 최신 값으로 덮어쓰기
 * - 메뉴·요약·영상 기록은 합치기(중복 제거)
 * - visited(다녀옴)·memo(내 메모)·id·added 는 건드리지 않아요
 * 바뀐 항목이 있으면 그 개수를 반환해요.
 */
function mergeSpot(old, inc) {
  let changed = 0;
  const prevVids = spotVideos(old); // 덮어쓰기 전의 영상 기록을 먼저 보관
  for (const k of ["name", "addr", "kcat", "placeId", "placeUrl", "phone", "hours", "parking", "cat", "sido", "sigungu", "vurl", "vtitle"]) {
    const v = inc[k];
    if (hasText(v) && old[k] !== v.trim()) { old[k] = v.trim(); changed++; }
  }
  for (const k of ["lat", "lng", "t"]) {
    const raw = inc[k]; if (raw === "" || raw === null || raw === undefined) continue;
    const v = Number(raw);
    if (Number.isFinite(v) && old[k] !== v) { old[k] = v; changed++; }
  }
  if (inc.unsure === true) { if (old.unsure === undefined && !hasText(old.placeId)) { old.unsure = true; changed++; } } // 이미 카카오에서 확인된 가게는 '확인 필요'로 되돌리지 않아요
  else if (old.unsure) { old.unsure = false; changed++; }

  const menus = mergeStrings(old.menus, inc.menus);
  if (JSON.stringify(menus) !== JSON.stringify(old.menus || [])) { old.menus = menus; changed++; }

  const sum = mergeSummaries(old.summary, inc.summary);
  if (sum !== String(old.summary || "").trim()) { old.summary = sum; changed++; }

  // 영상 기록: 예전 영상 + 새 영상(inc.vurl, inc.videos)을 중복 없이 합쳐요
  const vids = prevVids.map((v) => ({ ...v }));
  const addVid = (v) => {
    if (!v || !hasText(v.url)) return;
    const url = String(v.url).trim(), t = intTime(v.t), title = String(v.title || "").trim();
    const ex = vids.find((x) => x.url === url);
    if (ex) { if (!hasText(ex.title) && title) ex.title = title; if (!(ex.t > 0) && t > 0) ex.t = t; return; }
    vids.push({ url, title, t });
  };
  if (hasText(inc.vurl)) addVid({ url: inc.vurl, title: inc.vtitle || "", t: inc.t });
  for (const v of Array.isArray(inc.videos) ? inc.videos : []) addVid(v);
  // 영상이 2개 이상이거나 이미 videos가 있을 때만 저장해요(같은 영상을 다시 넣은 경우는 변경 아님)
  if (vids.length > 1 || Array.isArray(old.videos)) {
    if (JSON.stringify(vids) !== JSON.stringify(Array.isArray(old.videos) ? old.videos : [])) { old.videos = vids; changed++; }
  }
  return changed;
}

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
    const already = (p) => found.some((f) => (f.placeId && f.placeId === p.placeId) || norm(f.name) === norm(p.name));
    const addAI = async (restaurants) => {
      for (const r of restaurants || []) {
        if (!r || !r.name) continue;
        const c = { names: [r.name], address: r.address || "", hint: r.area || "", summary: r.summary || "", menus: r.menus || [], hours: r.hours || "", phone: r.phone || "", t: Number(r.t) || 0 };
        const p = await resolve(c, ctx);
        if (p && !already(p)) found.push(p);
      }
    };
    for (let i = 0; i < cands.length; i++) {
      steps[1] = [`가게 찾는 중 (${i + 1}/${cands.length})`, "now"]; progress(steps);
      const r = await resolve(cands[i], ctx);
      if (r && !already(r)) found.push(r);
    }
    // 설명란에서 못 찾았거나 설명란이 비어 있으면 Gemini가 영상·음성 내용을 직접 분석해요
    const yid = ytId(url);
    let aiErr = "";
    if ((!found.length || !String(v.description || "").trim()) && settings.geminiKey && yid) {
      steps[1] = ["Gemini가 영상·음성을 살펴보는 중", "now"]; progress(steps);
      try {
        const j = await extractWithGemini({
          apiKey: settings.geminiKey,
          model: settings.geminiModel || DEFAULT_GEMINI_MODEL,
          url: `https://www.youtube.com/watch?v=${yid}`,
          title: v.title,
          description: v.description,
        });
        await addAI(j.restaurants);
      } catch (err) { aiErr = err.userMessage || err.message || String(err); }
    }
    // 그래도 못 찾았고 Claude 키가 있으면 Claude에게
    if (!found.length && settings.claudeKey) {
      steps[1] = ["Claude가 영상 내용을 살펴보는 중", "now"]; progress(steps);
      try {
        const { extractWithClaude } = await import("./claude.js");
        const j = await extractWithClaude({ apiKey: settings.claudeKey, url, title: v.title, description: v.description });
        await addAI(j.restaurants);
      } catch (err) { aiErr = aiErr || err.userMessage || err.message || String(err); }
    }
    steps[1] = [`가게 ${found.length}곳 찾음`, found.length ? "done" : "fail"]; steps[2][1] = found.length ? "done" : ""; progress(steps);

    if (!found.length) { askName(url, v, aiErr); return; }
    const now = Date.now();
    lastAdded = [];
    let updated = 0, same = 0;
    const undoLog = [], touched = new Set(); // 되돌리기용 · 이번에 새로 넣거나 업데이트한 가게 id
    found.forEach((f, i) => {
      const inc = { ...f, vurl: url, vtitle: v.title || "", cat: categorize(f.kcat, f.summary + " " + v.title), ...regionOf(f.addr) };
      const old = findSameSpot(spots, inc);
      if (old) {
        const before = JSON.parse(JSON.stringify(old));
        if (mergeSpot(old, inc) > 0) { undoLog.push({ type: "update", id: old.id, before }); updated++; touched.add(old.id); }
        else same++;
        return;
      }
      const s = { id: newId(), added: now - i, visited: false, memo: "", ...inc, videos: hasText(url) ? [{ url, title: v.title || "", t: intTime(f.t) }] : [] };
      spots.unshift(s); lastAdded.push(s.id); touched.add(s.id); undoLog.push({ type: "add", id: s.id });
    });
    persist();
    filter = "all"; selId = lastAdded[0] || [...touched][0] || null; render(); fit(touched.size ? spots.filter((s) => touched.has(s.id)) : null);
    $("link").value = "";
    setTimeout(() => progress(null), 1200);
    const touchedSpots = spots.filter((s) => touched.has(s.id));
    const bits = [];
    if (lastAdded.length) bits.push(`새로 <b>${lastAdded.length}곳</b> 추가`);
    if (updated) bits.push(`기존 <b>${updated}곳</b> 정보 업데이트`);
    showResult(touched.size
      ? `<p>${bits.join(" · ")}${same ? ` <small>(변경 없는 ${same}곳 제외)</small>` : ""}<br>${touchedSpots.map((s) => `${esc(s.name)} <small>${esc(s.cat)} · ${esc(s.sido)} ${esc(s.sigungu)}</small>`).join(", ")}</p><button type="button" class="ghost" id="undo">되돌리기</button>`
      : `<p>이 영상의 맛집은 이미 모두 저장돼 있어요.</p>`);
    $("undo")?.addEventListener("click", () => {
      [...undoLog].reverse().forEach((u) => {
        if (u.type === "add") spots = spots.filter((s) => s.id !== u.id);
        else { const ix = spots.findIndex((s) => s.id === u.id); if (ix >= 0) spots[ix] = u.before; }
      });
      persist(); lastAdded = []; showResult(""); render(); fit();
    });
  } catch (err) {
    progress(null); showResult(`<p class="warn">${esc(err.userMessage || err.message || err)}</p>`);
  } finally { busy = false; $("goBtn").disabled = false; }
};

// 설명란에 가게 정보가 없을 때: 이름만 물어봐요
function askName(url, v, aiErr = "") {
  setTimeout(() => progress(null), 600);
  const why = v.description || NATIVE ? "영상 설명란에서 가게 정보를 찾지 못했어요." : "브라우저에서는 영상 설명란을 읽을 수 없어요(앱에서는 돼요).";
  const gemHint = settings.geminiKey ? "" : `<p class="hintline">설정 → <b>AI 연결</b>에서 Gemini API 키를 넣으면 영상·음성도 분석할 수 있어요. <button type="button" class="ghost small" id="askGem">설정 열기</button></p>`;
  showResult(`<p>${why} 가게 이름을 알려 주시면 위치를 찾아 넣을게요.</p>
    ${aiErr ? `<p class="warn">${esc(aiErr)}</p>` : ""}${gemHint}
    <div class="ask"><input id="askName" placeholder="가게 이름 (예: 을지면옥)" aria-label="가게 이름"><input id="askArea" placeholder="지역 (선택)" aria-label="지역"><button type="button" class="go small" id="askGo">찾기</button></div><p class="warn" id="askErr"></p>`);
  $("askGem")?.addEventListener("click", () => openSettings("ai"));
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
    const inc = { ...f, vurl: url, vtitle: v.title || "", cat: categorize(f.kcat), ...regionOf(f.addr) };
    const old = findSameSpot(spots, inc); // 이미 있는 가게면 새 정보만 합쳐요
    const s = old || { id: newId(), added: Date.now(), visited: false, memo: "", ...inc, videos: hasText(url) ? [{ url, title: v.title || "", t: intTime(f.t) }] : [] };
    if (old) mergeSpot(old, inc); else spots.unshift(s);
    persist(); selId = s.id; showResult(`<p><b>${esc(s.name)}</b>을(를) ${old ? "이미 있어서 정보를 합쳤어요" : "넣었어요"}.</p>`); $("link").value = ""; render(); fit([s]);
  });
}

/* ---------- 화면 ---------- */
// 지역 정보: 저장된 sido·sigungu가 없으면 주소에서 계산하고, 정말 알 수 없으면 '기타'
function areaOf(s) {
  const r = regionOf(s.addr || "");
  const sido = String(s.sido || "").trim() || r.sido || "기타";
  const sigungu = String(s.sigungu || "").trim() || r.sigungu || "기타";
  return { sido, sigungu };
}
const groupKey = (s) => view === "cat" ? s.cat : areaOf(s).sido;
function groups() {
  const g = new Map();
  for (const s of spots) { const k = groupKey(s); if (!g.has(k)) g.set(k, []); g.get(k).push(s); }
  const order = view === "cat" ? (k) => CATEGORY_ORDER.indexOf(k) : (k) => -g.get(k).length;
  return [...g.entries()].sort((a, b) => order(a[0]) - order(b[0]) || a[0].localeCompare(b[0], "ko"));
}
function visible() {
  const base = filter === "all" ? spots : filter === "visited" ? spots.filter((s) => s.visited) : spots.filter((s) => groupKey(s) === filter);
  if (view !== "region" || subFilter === "all") return base;
  return base.filter((s) => { const a = areaOf(s); return a.sido === filter && a.sigungu === subFilter; });
}

/* 지역별: 선택한 시·도 안의 시·군 목록과 개수 */
function subGroups() {
  if (view !== "region" || filter === "all" || filter === "visited") return [];
  const m = new Map();
  for (const s of spots) {
    const a = areaOf(s);
    if (a.sido !== filter) continue;
    m.set(a.sigungu, (m.get(a.sigungu) || 0) + 1);
  }
  return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "ko"));
}
function drawSubChips() {
  const el = $("subchips");
  const subs = subGroups();
  if (!subs.length) { subFilter = "all"; el.hidden = true; el.innerHTML = ""; return; }
  if (subFilter !== "all" && !subs.some(([k]) => k === subFilter)) subFilter = "all";
  const total = subs.reduce((n, [, c]) => n + c, 0);
  el.hidden = false;
  el.innerHTML = [["all", "전체", total], ...subs.map(([sg, n]) => [sg, sg, n])].map(([k, l, n]) =>
    `<button type="button" class="subchip" data-s="${esc(k)}" aria-pressed="${subFilter === k}">${esc(l)} <small>${n}</small></button>`).join("");
}

function drawChips() {
  const g = groups();
  if (filter !== "all" && filter !== "visited" && !g.some(([k]) => k === filter)) { filter = "all"; subFilter = "all"; }
  $("chips").innerHTML = [["all", "전체", spots.length], ...g.map(([k, l]) => [k, k, l.length]), ["visited", "다녀옴", spots.filter((s) => s.visited).length]]
    .map(([k, l, n]) => `<button class="chip" data-f="${esc(k)}" aria-pressed="${filter === k}">${view === "cat" && COLORS[k] ? `<i style="background:${COLORS[k]}"></i>` : ""}${esc(l)} <small>${n}</small></button>`).join("");
}
function itemHTML(s) {
  const v = httpsOnly(s.vurl), vid = videoOf(s), area = areaOf(s);
  const sub = (s.kcat || "").split(" > ").slice(-1)[0];
  return `<article class="item${s.id === selId ? " sel" : ""}" id="i_${esc(s.id)}" data-id="${esc(s.id)}">
    <div class="ihead" data-a="sel"><i style="background:${COLORS[s.cat] || COLORS["기타"]}"></i><h3>${esc(s.name)}</h3>
      ${s.visited ? '<span class="tag ok">다녀옴</span>' : ""}${s.visitedDate ? `<span class="tag date">📅 ${esc(s.visitedDate)}</span>` : ""}${photosOf(s).length ? `<span class="tag">📷 ${photosOf(s).length}</span>` : ""}${s.unsure ? '<span class="tag">확인 필요</span>' : ""}</div>
    <div class="meta">${esc(view === "cat" ? `${area.sido} ${area.sigungu}` : s.cat)}${sub && sub !== s.cat ? " · " + esc(sub) : ""}${s.addr ? ` · ${esc(s.addr)}` : ""}</div>
    ${s.summary ? `<p class="note">${esc(s.summary)}</p>` : ""}
    ${s.menus?.length ? `<ul class="menus">${s.menus.map((m) => `<li>${esc(m)}</li>`).join("")}</ul>` : ""}
    ${s.hours || s.phone ? `<div class="meta">${s.hours ? "🕒 " + esc(s.hours) : ""}${s.hours && s.phone ? " · " : ""}${s.phone ? esc(s.phone) : ""}</div>` : ""}
    ${s.memo ? `<div class="memo">${esc(s.memo)}</div>` : ""}
    <div class="acts">
      <a class="kakao" href="${esc(httpsOnly(s.placeUrl) || `https://map.kakao.com/?q=${encodeURIComponent(s.name + " " + (s.addr || ""))}`)}" target="_blank" rel="noopener">카카오맵</a>
      ${Number.isFinite(s.lat) ? `<a href="https://map.kakao.com/link/to/${encodeURIComponent(s.name)},${s.lat},${s.lng}" target="_blank" rel="noopener">길찾기</a>` : ""}
      ${vid ? `<button type="button" data-a="video" class="vid">▶ 영상 보기${vid.t ? " " + Math.floor(vid.t / 60) + ":" + String(vid.t % 60).padStart(2, "0") : ""}</button>` : v ? `<a href="${esc(v)}" target="_blank" rel="noopener">영상</a>` : ""}
      <button type="button" data-a="visit" class="${s.visited ? "on" : ""}">${s.visited ? "다녀옴 ✓" : "다녀왔어요"}</button>
      <button type="button" data-a="more" aria-label="더보기">⋯</button>
    </div></article>`;
}
function drawGroups() {
  if (!spots.length) {
    $("groups").innerHTML = `<div class="empty"><b>유튜브 링크를 넣고 '정리'를 눌러 보세요</b>
      영상 설명란의 가게 이름·주소를 읽고, 카카오맵에서 위치를 확인해 카테고리와 지역별로 정리해 드려요.
      ${NATIVE ? "유튜브 앱에서 <b>공유 → 맛집 지도</b>를 눌러도 돼요." : ""}
      직접 다녀온 집은 위 <b>📷 직접 방문한 집 등록</b>에서 사진을 올려 넣을 수 있어요.</div>`;
    return;
  }
  const g = groups().filter(([k]) => filter === "all" || filter === "visited" || k === filter);
  $("groups").innerHTML = g.map(([k, list]) => {
    let items = filter === "visited" ? list.filter((s) => s.visited) : list;
    if (view === "region" && subFilter !== "all") items = items.filter((s) => areaOf(s).sigungu === subFilter);
    if (!items.length) return "";
    const sub = view === "region" ? subgroups(items) : [["", items]];
    return `<section class="group"><h2>${view === "cat" ? `<i style="background:${COLORS[k] || COLORS["기타"]}"></i>` : ""}${esc(k)} <small>${items.length}곳</small></h2>
      ${sub.map(([sg, l]) => `${sg ? `<h4>${esc(sg)} <small>${l.length}</small></h4>` : ""}${l.map(itemHTML).join("")}`).join("")}</section>`;
  }).join("") || `<div class="empty">다녀온 곳이 아직 없어요.</div>`;
}
function subgroups(list) {
  const m = new Map();
  for (const s of list) { const k = areaOf(s).sigungu; if (!m.has(k)) m.set(k, []); m.get(k).push(s); }
  return [...m.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0], "ko"));
}
function drawSel() {
  const s = spots.find((x) => x.id === selId);
  $("sel").hidden = !s;
  if (s) { const a = areaOf(s); $("sel").innerHTML = `<b>${esc(s.name)}</b> <small>${esc(s.cat)} · ${esc(a.sido)} ${esc(a.sigungu)}</small>`; }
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
  $("nRegion").textContent = new Set(spots.map((s) => { const a = areaOf(s); return a.sido + " " + a.sigungu; })).size;
  $("nVisited").textContent = spots.filter((s) => s.visited).length;
  $("byCat").setAttribute("aria-selected", view === "cat"); $("byRegion").setAttribute("aria-selected", view === "region");
  drawChips(); drawSubChips(); drawGroups(); drawSel(); drawPins();
}
function select(id, fromList) {
  selId = id; render();
  // (선택·필터는 history 항목을 만들지 않고, 뒤로가기 때 window.matjipBack()이 한 번에 풀어요)
  const s = spots.find((x) => x.id === id);
  if (fromList && s && map && Number.isFinite(s.lat)) { map.setLevel(Math.min(map.getLevel(), 4)); map.panTo(new kakao.maps.LatLng(s.lat, s.lng)); $("map").scrollIntoView({ block: "center", behavior: "smooth" }); }
  else if (!mapFull) $("i_" + id)?.scrollIntoView({ block: "center", behavior: "smooth" }); // 전체화면 지도일 때는 뒤의 목록으로 스크롤하지 않아요
}

$("byCat").onclick = () => { view = "cat"; filter = "all"; subFilter = "all"; render(); fit(); };
$("byRegion").onclick = () => { view = "region"; filter = "all"; subFilter = "all"; render(); fit(); };
$("chips").addEventListener("click", (e) => {
  const b = e.target.closest(".chip"); if (!b) return;
  const next = b.dataset.f;
  if (next !== filter) subFilter = "all"; // 시·도를 바꾸면 시·군 선택은 초기화
  filter = next; render(); fit();
});
$("subchips").addEventListener("click", (e) => {
  const b = e.target.closest(".subchip"); if (!b) return;
  subFilter = b.dataset.s; render(); fit();
});
$("groups").addEventListener("click", (e) => {
  const el = e.target.closest(".item"), a = e.target.closest("[data-a]")?.dataset.a;
  if (!el || !a) return;
  const s = spots.find((x) => x.id === el.dataset.id); if (!s) return;
  if (a === "sel") select(s.id, true);
  if (a === "visit") { s.visited = !s.visited; persist(); render(); }
  if (a === "video") openVideo(s);
  if (a === "more") openMore(s);
});

/* ---------- 시트 ---------- */
const sheet = $("sheet");
const openSheet = (html) => { $("sheetBody").innerHTML = html; if (!sheet.open) { sheet.showModal(); syncBackLayer(); } };
const closeSheet = () => sheet.close();
sheet.addEventListener("click", (e) => { if (e.target === sheet) closeSheet(); });
sheet.addEventListener("close", syncBackLayer);

function openMore(s) {
  const vid = videoOf(s);
  // 병합되며 모인 다른 영상들(기본 vurl 말고)도 여기서 볼 수 있게 해요
  const extra = spotVideos(s).map((v) => ({ id: ytId(httpsOnly(v.url)), t: v.t, title: v.title, url: v.url })).filter((v) => v.id && v.url !== s.vurl);
  const hasKey = !!settings.geminiKey;
  const q = encodeURIComponent(`${s.name} ${s.addr || ""}`.trim());
  const kakaoUrl = httpsOnly(s.placeUrl) || `https://map.kakao.com/?q=${encodeURIComponent(s.name + " " + (s.addr || ""))}`;
  const links = `<div class="acts qlinks">
      <a href="https://search.naver.com/search.naver?query=${q}" target="_blank" rel="noopener">네이버 검색</a>
      <a href="${esc(kakaoUrl)}" target="_blank" rel="noopener">카카오맵</a>
      <a href="https://www.google.com/search?q=${encodeURIComponent(`${s.name} ${s.addr || ""} 영업시간`.trim())}" target="_blank" rel="noopener">구글 검색</a>
    </div>`;
  const enrichUI = hasKey
    ? `<button class="btn primary vbtn" type="button" id="m_enrich">🌐 자세한 정보 인터넷에서 찾기</button><p class="hintline" id="m_enrichmsg" role="status"></p>`
    : `<p class="hintline">설정 → <b>AI 연결</b>에서 Gemini API 키를 넣으면 인터넷에서 영업시간·메뉴·주차 정보를 자동으로 찾아서 채워 드려요. <button type="button" class="ghost small" id="m_set">설정 열기</button></p>`;
  const sources = (s.sources || []).filter((x) => x && (x.uri || x.title));
  const ps = photosOf(s);
  const info = [];
  if (s.visitedDate) info.push(`📅 ${esc(s.visitedDate)} 방문`);
  if (s.hours) info.push(`🕒 ${esc(s.hours)}`);
  if (s.parking) info.push(`🅿 ${esc(s.parking)}`);
  const infoHTML = info.length ? `<p class="hintline dinfo">${info.join("<br>")}</p>` : "";
  const sumHTML = s.summary ? `<p class="note dnote">${esc(s.summary)}</p>` : "";
  const menusHTML = s.menus?.length ? `<div class="dmenus"><b>메뉴</b><ul class="menus">${s.menus.map((m) => `<li>${esc(m)}</li>`).join("")}</ul></div>` : "";
  openSheet(`<h2>${esc(s.name)}</h2><p class="sub2">${esc(s.addr || "")}</p>
    <div class="pgrid" id="m_photos" hidden></div>
    ${infoHTML}${sumHTML}${menusHTML}
    ${enrichUI}
    ${sources.length ? `<p class="hintline srcs">출처: ${sources.slice(0, 5).map((x) => x.uri ? `<a href="${esc(httpsOnly(x.uri))}" target="_blank" rel="noopener">${esc(x.title || x.uri)}</a>` : esc(x.title)).join(" · ")}</p>` : ""}
    ${links}
    ${vid ? `<button class="btn primary vbtn" type="button" id="m_video">▶ 영상 보기${vid.t ? ` <small>${Math.floor(vid.t / 60)}:${String(vid.t % 60).padStart(2, "0")}부터</small>` : ""}</button>` : ""}
    ${extra.map((v, i) => `<button class="btn vbtn extravid" type="button" data-i="${i}">▶ 다른 영상 보기${v.t ? ` <small>${Math.floor(v.t / 60)}:${String(v.t % 60).padStart(2, "0")}부터</small>` : ""}${v.title ? ` <small>${esc(v.title)}</small>` : ""}</button>`).join("")}
    <label class="fl">카테고리<select id="m_cat">${CATEGORY_ORDER.map((c) => `<option${c === s.cat ? " selected" : ""}>${c}</option>`).join("")}</select></label>
    <label class="fl">내 메모<textarea id="m_memo" placeholder="같이 간 사람, 먹은 메뉴, 별점…">${esc(s.memo || "")}</textarea></label>
    <div class="row"><button class="btn" type="button" id="m_del">삭제</button><button class="btn" type="button" id="m_x">닫기</button><button class="btn primary" type="button" id="m_ok">저장</button></div>`);
  if ($("m_video")) $("m_video").onclick = () => { closeSheet(); openVideo(s); };
  if (ps.length) fillPhotoGrid(s);
  $("sheetBody").querySelectorAll(".extravid").forEach((b) => b.onclick = () => { const v = extra[+b.dataset.i]; closeSheet(); openVideo(s, { id: v.id, t: v.t }); });
  $("m_set")?.addEventListener("click", () => { closeSheet(); openSettings("ai"); });
  $("m_enrich")?.addEventListener("click", () => enrichSpotFromWeb(s));
  $("m_x").onclick = closeSheet;
  $("m_ok").onclick = () => { s.cat = $("m_cat").value; s.memo = $("m_memo").value.trim(); s.unsure = false; persist(); closeSheet(); render(); };
  $("m_del").onclick = (e) => {
    if (!e.target.dataset.sure) { e.target.dataset.sure = 1; e.target.textContent = "한 번 더 누르면 삭제"; return; }
    photosOf(s).forEach((p) => { try { deletePhoto(p.id); } catch {} }); // 이 가게 사진도 보관소에서 지워요
    spots = spots.filter((x) => x.id !== s.id); persist(); closeSheet(); render();
  };
}

/** 상세 시트의 '자세한 정보 인터넷에서 찾기': Gemini가 구글 검색으로 찾은 정보를 합쳐요(visited·memo는 유지) */
async function enrichSpotFromWeb(s) {
  const btn = $("m_enrich"), msg = $("m_enrichmsg");
  if (!btn || !msg) return;
  btn.disabled = true; msg.className = "hintline"; msg.textContent = "인터넷에서 정보를 찾는 중…";
  try {
    const r = await enrichSpotWithGemini({ apiKey: settings.geminiKey, model: settings.geminiModel || DEFAULT_GEMINI_MODEL, spot: s });
    const inc = {
      hours: [r.hours, r.closed ? `휴무: ${r.closed}` : ""].filter(Boolean).join(" · "),
      menus: r.menus,
      phone: r.phone,
      summary: [r.summary, r.parking ? `주차: ${r.parking}` : ""].filter(Boolean).join(" "),
    };
    const changed = mergeSpot(s, inc);
    s.updatedAt = Date.now();
    s.sources = mergeSources(s.sources, r.sources);
    persist(); render();
    if (!sheet.open) { showResult(`<p><b>${esc(s.name)}</b> 정보를 인터넷에서 찾아 반영했어요.</p>`); return; } // 기다리는 사이 시트를 닫았을 때
    openMore(s); // 최신 정보로 상세 시트를 바로 다시 그려요
    const m2 = $("m_enrichmsg");
    const fbNote = r.usedModel && r.usedModel !== (settings.geminiModel || DEFAULT_GEMINI_MODEL) ? ` · ${r.usedModel}` : "";
    const okTail = r.sources?.length ? ` (출처 ${r.sources.length}곳${fbNote})` : fbNote ? ` (${r.usedModel})` : "";
    if (m2) { m2.textContent = changed ? `인터넷에서 찾은 정보를 반영했어요${okTail}` : "새로 추가할 정보를 찾지 못했어요. 이미 비슷한 정보가 있어요."; m2.className = "hintline " + (changed ? "okmsg" : ""); }
  } catch (err) {
    btn.disabled = false; msg.className = "hintline warn"; msg.textContent = err.userMessage || err.message || String(err);
  }
}

/* ---------- 직접 방문 등록 (사진 → Gemini 사진 읽기 → 카카오·인터넷 추가정보 → 저장) ---------- */
const addsheet = $("addsheet");
const lbox = $("lbox");
let visit = null; // 등록 시트 상태

function vStatus(text, cls = "") { const e = $("v_status"); if (e) { e.textContent = text || ""; e.className = "hintline " + cls; } }
function vEnrichMsg(text, cls = "") { const e = $("v_enrichmsg"); if (e) { e.textContent = text || ""; e.className = "hintline " + cls; } }
function vKeyHint(show) { const e = $("v_keyhint"); if (e) e.hidden = !show; }

function visitSheetHTML(today, hasKey) {
  return `<div class="vhead2">
      <h2>📷 직접 방문한 집 등록</h2>
      <button type="button" class="icon xbtn" id="v_close" aria-label="닫기">✕</button>
    </div>
    <p class="hintline">매장 간판·메뉴판·음식 사진을 올리면 AI가 상호·메뉴를 읽어 채우고, 인터넷에서 영업시간·주차 같은 정보를 더 찾아 드려요.</p>

    <div class="vsec">
      <div class="vphoto-btns">
        <button type="button" class="btn" id="v_cambtn">📷 사진 찍기</button>
        <button type="button" class="btn" id="v_albbtn">🖼 앨범에서 선택</button>
        <input id="v_cam" type="file" accept="image/*" capture="environment" hidden>
        <input id="v_alb" type="file" accept="image/*" multiple hidden>
      </div>
      <p class="hintline" id="v_pcount">사진 0/${MAX_PHOTOS} · 간판, 메뉴판, 음식 사진</p>
      <div class="vthumbs" id="v_thumbs"></div>
      <button type="button" class="btn primary wide" id="v_ai" disabled>✨ 사진에서 정보 읽기</button>
      <p class="hintline" id="v_keyhint"${hasKey ? " hidden" : ""}>Gemini API 키를 넣으면 사진에서 상호·메뉴를 자동으로 읽어요. <button type="button" class="ghost small" id="v_set">설정 열기</button></p>
      <p class="hintline" id="v_status" role="status"></p>
    </div>

    <div class="vsec">
      <label class="fl">상호명 *<input id="v_name" placeholder="예: 용명횟집" autocomplete="off"></label>
      <div class="two">
        <label class="fl">업종<select id="v_cat"><option value="">자동으로 정하기</option>${CATEGORY_ORDER.map((c) => `<option>${c}</option>`).join("")}</select></label>
        <label class="fl">전화번호<input id="v_phone" inputmode="tel" placeholder="선택" autocomplete="off"></label>
      </div>
      <label class="fl">주소<input id="v_addr" placeholder="카카오맵에서 찾으면 자동으로 채워요" autocomplete="off"></label>
      <p class="hintline" id="v_addrhint" hidden></p>
      <div class="row tight"><button type="button" class="btn wide" id="v_find">🔎 카카오맵에서 위치 찾기</button></div>
      <div id="v_cands" class="vcands" hidden></div>
      <label class="fl">대표 메뉴·가격 (한 줄에 하나)<textarea id="v_menus" placeholder="예: 모둠회 15,000원"></textarea></label>
      <label class="fl">영업시간·휴무<input id="v_hours" placeholder="예: 11:00-21:00 · 매주 월요일 휴무" autocomplete="off"></label>
      <label class="fl">주차<input id="v_parking" placeholder="예: 가게 앞 주차 3대" autocomplete="off"></label>
      <label class="fl">특징·분위기 한 줄<input id="v_summary" placeholder="예: 40년 전통, 재료 소진 시 조기 마감" autocomplete="off"></label>
      <label class="fl">내 메모<textarea id="v_memo" placeholder="같이 간 사람, 먹은 메뉴, 별점…"></textarea></label>
      <div class="two">
        <label class="fl">다녀온 날짜<input id="v_date" type="date" value="${today}"></label>
        <label class="fl">저장 상태<select id="v_visited"><option value="1" selected>다녀옴 ✓</option><option value="0">가보고 싶음</option></select></label>
      </div>
    </div>

    <div class="vsec">
      <button type="button" class="btn wide" id="v_enrich">🌐 인터넷에서 추가정보 찾기</button>
      <p class="hintline" id="v_enrichmsg" role="status"></p>
      <div id="v_sources" class="hintline srcs"></div>
      <div class="acts qlinks">
        <a id="v_naver" href="https://search.naver.com/search.naver" target="_blank" rel="noopener">네이버 검색</a>
        <a id="v_kakao" href="https://map.kakao.com/" target="_blank" rel="noopener">카카오맵 검색</a>
      </div>
    </div>

    <div class="row"><button class="btn" type="button" id="v_cancel">닫기</button><button class="btn primary" type="button" id="v_save">저장</button></div>`;
}

function openVisitSheet() {
  visit = { photos: [], cands: [], candSel: -1, candTried: false, sources: [], addrHint: "", picked: null, vision: null, processing: false, enriching: false, saving: false, keyBroken: false };
  $("addsheetBody").innerHTML = visitSheetHTML(todayYMD(), !!settings.geminiKey);
  bindVisitSheet();
  if (!addsheet.open) { addsheet.showModal(); syncBackLayer(); }
  updateVisitLinks(); updateVisitAI();
  vStatus(settings.geminiKey ? "사진을 올리면 AI가 상호·메뉴를 읽어 채워요." : "사진을 올리거나 아래에 직접 적어 주세요.");
}

function closeAddSheet(saved = false) {
  const v = visit;
  if (v && !saved && v.photos.length) {
    // 저장하지 않고 닫으면 이번에 올린 사진은 보관소에서 지워요
    v.photos.forEach((p) => { try { deletePhoto(p.id); } catch {} });
  }
  visit = null;
  if (addsheet.open) addsheet.close();
}
addsheet.addEventListener("click", (e) => { if (e.target === addsheet) closeAddSheet(false); });
addsheet.addEventListener("cancel", (e) => { e.preventDefault(); closeAddSheet(false); });
addsheet.addEventListener("close", syncBackLayer);

function bindVisitSheet() {
  $("v_close").onclick = () => closeAddSheet(false);
  $("v_cancel").onclick = () => closeAddSheet(false);
  $("v_cambtn").onclick = () => $("v_cam").click();
  $("v_albbtn").onclick = () => $("v_alb").click();
  $("v_cam").onchange = (e) => { const fs = [...(e.target.files || [])]; e.target.value = ""; addVisitFiles(fs); };
  $("v_alb").onchange = (e) => { const fs = [...(e.target.files || [])]; e.target.value = ""; addVisitFiles(fs); };
  $("v_thumbs").addEventListener("click", (e) => {
    const b = e.target.closest(".vx"); if (!b || !visit) return;
    const p = visit.photos[+b.dataset.i]; if (!p) return;
    visit.photos.splice(+b.dataset.i, 1);
    try { deletePhoto(p.id); } catch {}
    drawVisitThumbs(); updateVisitAI();
  });
  $("v_ai").onclick = () => runVisitVision();
  $("v_set").onclick = () => openSettings("ai");
  $("v_find").onclick = () => kakaoCandidates();
  $("v_enrich").onclick = () => runVisitEnrich();
  $("v_save").onclick = () => saveVisit();
  ["v_name", "v_addr", "v_phone"].forEach((id) => $(id).addEventListener("input", updateVisitLinks));
}

function updateVisitLinks() {
  const name = $("v_name")?.value.trim() || "";
  const addr = $("v_addr")?.value.trim() || visit?.addrHint || "";
  const q = `${name} ${addr}`.trim() || "맛집";
  const nv = $("v_naver"), kk = $("v_kakao");
  if (nv) nv.href = `https://search.naver.com/search.naver?query=${encodeURIComponent(q)}`;
  if (kk) kk.href = `https://map.kakao.com/?q=${encodeURIComponent(q)}`;
}

function updateVisitAI() {
  const btn = $("v_ai"); if (!btn) return;
  btn.disabled = !visit || visit.processing || !visit.photos.length;
  btn.textContent = visit?.processing ? "AI가 사진을 읽는 중…" : "✨ 사진에서 정보 읽기";
  vKeyHint(!settings.geminiKey || !!visit?.keyBroken);
}

async function addVisitFiles(files) {
  const v = visit; if (!v || !files?.length) return;
  const room = MAX_PHOTOS - v.photos.length;
  if (room <= 0) { vStatus(`사진은 최대 ${MAX_PHOTOS}장까지 올릴 수 있어요.`, "warn"); return; }
  const take = files.slice(0, room);
  vStatus(`사진 ${take.length}장을 준비하는 중…`);
  let added = 0; const errs = [];
  for (const f of take) {
    try {
      const c = await compressImage(f);
      if (v !== visit) return;
      const id = "ph" + newId();
      await putPhoto(id, { dataUrl: c.dataUrl, w: c.w, h: c.h, at: Date.now() });
      if (v !== visit) { try { await deletePhoto(id); } catch {} return; }
      v.photos.push({ id, w: c.w, h: c.h });
      added++;
    } catch (err) { errs.push(err.userMessage || err.message || String(err)); }
  }
  if (v !== visit || !addsheet.open) return;
  drawVisitThumbs(); updateVisitAI();
  const bits = [];
  if (added) bits.push(`사진 ${added}장을 올렸어요(전체 ${v.photos.length}/${MAX_PHOTOS}장).`);
  if (files.length > room) bits.push(`최대 ${MAX_PHOTOS}장까지라 ${room}장만 담았어요.`);
  if (errs.length) bits.push(`못 올린 사진 ${errs.length}장: ${errs[0]}`);
  if (added && settings.geminiKey) { await runVisitVision(); return; }
  if (added) bits.push("Gemini API 키를 넣으면 사진에서 상호·메뉴를 자동으로 읽어요.");
  if (bits.length) vStatus(bits.join(" "), errs.length ? "warn" : "");
}

function drawVisitThumbs() {
  const v = visit; if (!v) return;
  const box = $("v_thumbs"); if (!box) return;
  const pc = $("v_pcount"); if (pc) pc.textContent = `사진 ${v.photos.length}/${MAX_PHOTOS} · 간판, 메뉴판, 음식 사진`;
  box.innerHTML = v.photos.map((p, i) => `<figure class="vthumb"><img alt="사진 ${i + 1}" data-pid="${esc(p.id)}"><button type="button" class="vx" data-i="${i}" aria-label="사진 ${i + 1} 빼기">✕</button></figure>`).join("");
  box.querySelectorAll("img[data-pid]").forEach(async (img) => {
    const rec = await getPhoto(img.dataset.pid);
    if (rec?.dataUrl) img.src = rec.dataUrl;
  });
}

function applyVision(r, v) {
  if (r.name) $("v_name").value = r.name;
  if (r.category) { const c = categorize("", r.category); if (c !== "기타") $("v_cat").value = c; }
  if (r.addressHint) {
    v.addrHint = r.addressHint;
    const el = $("v_addrhint"); if (el) { el.hidden = false; el.textContent = `사진에서 읽은 주소 단서: ${r.addressHint}`; }
    const addrEl = $("v_addr");
    if (addrEl && !addrEl.value.trim() && /\d/.test(r.addressHint)) addrEl.value = r.addressHint;
  }
  if (r.phone && !$("v_phone").value.trim()) $("v_phone").value = r.phone;
  if (r.menus?.length) $("v_menus").value = mergeMenusText($("v_menus").value, r.menus);
  if (r.note && !$("v_summary").value.trim()) $("v_summary").value = r.note;
  updateVisitLinks();
}

async function runVisitVision() {
  const v = visit; if (!v || v.processing) return;
  if (!v.photos.length) { vStatus("사진을 먼저 올려 주세요.", "warn"); return; }
  if (!settings.geminiKey) { vStatus("Gemini API 키를 넣으면 사진에서 상호·메뉴를 자동으로 읽어요. 설정 → AI 연결에서 키를 넣어 주세요.", "warn"); vKeyHint(true); return; }
  v.processing = true; updateVisitAI();
  vStatus("AI가 사진을 읽는 중… (간판·메뉴판에서 상호와 메뉴를 찾고 있어요)");
  try {
    const photos = [];
    for (const p of v.photos) { const rec = await getPhoto(p.id); const s = splitDataUrl(rec?.dataUrl); if (s) photos.push(s); }
    if (v !== visit || !addsheet.open) return;
    const r = await extractSpotFromPhotos({ apiKey: settings.geminiKey, model: settings.geminiModel || DEFAULT_GEMINI_MODEL, photos, hint: $("v_name").value.trim() });
    if (v !== visit || !addsheet.open) return;
    v.vision = r;
    applyVision(r, v);
    const got = [r.name && `상호 ${r.name}`, r.menus?.length && `메뉴 ${r.menus.length}개`, r.addressHint && "주소 단서", r.phone && "전화번호", r.category && `업종 ${r.category}`].filter(Boolean);
    if (got.length) vStatus(`사진에서 읽었어요: ${got.join(" · ")}. 내용을 확인한 뒤 저장해 주세요.`, "okmsg");
    else vStatus("사진에서 상호를 읽지 못했어요. 아래에 직접 적어 주세요.", "warn");
    if (r.name) await runVisitEnrich(); // 상호를 찾았으면 바로 인터넷·카카오 추가정보 찾기
  } catch (err) {
    if (v !== visit || !addsheet.open) return;
    vStatus(`${err.userMessage || err.message || String(err)} 사진을 바꿔 다시 시도하거나 아래에 직접 적어 저장할 수 있어요.`, "warn");
    if (err.status === 400 || err.status === 401 || err.status === 403 || err.status === 404) v.keyBroken = true;
  } finally {
    if (v === visit) { v.processing = false; updateVisitAI(); }
  }
}

/** 카카오맵 후보 중 이름·주소 단서가 분명히 맞는 하나를 골라요(없으면 -1) */
function pickBestCandidate(cands, name, hint) {
  if (!cands?.length) return -1;
  const nn = norm(name);
  const tokens = String(hint || "").split(/\s+/).map((t) => t.trim()).filter((t) => t.length >= 2 && !/^\d+$/.test(t));
  let best = -1, bestScore = 0;
  cands.forEach((p, i) => {
    const pn = norm(p.place_name);
    let score = 0;
    if (pn && nn && pn === nn) score += 5;
    else if (pn && nn && (pn.startsWith(nn) || pn.includes(nn) || nn.includes(pn))) score += 2;
    const addr = `${p.road_address_name || ""} ${p.address_name || ""}`;
    if (tokens.some((t) => addr.includes(t))) score += 2;
    if (isFood(p)) score += 1;
    if (i === 0) score += 0.5;
    if (score > bestScore) { bestScore = score; best = i; }
  });
  return bestScore >= 4 ? best : -1;
}

function drawVisitCands() {
  const box = $("v_cands"); if (!box) return;
  const v = visit;
  if (!v || !v.candTried) { box.hidden = true; box.innerHTML = ""; return; }
  box.hidden = false;
  const c = v.cands || [];
  if (!c.length) { box.innerHTML = `<p class="hintline">카카오맵 검색 결과가 없어요.</p>`; return; }
  box.innerHTML = `<p class="hintline">카카오맵 검색 결과 ${c.length}곳 — 맞는 가게를 눌러 주세요.</p>` + c.map((p, i) => `<button type="button" class="pickrow vcand${i === v.candSel ? " on" : ""}" data-i="${i}" aria-pressed="${i === v.candSel}"><b>${esc(p.place_name)}${i === v.candSel ? " ✓" : ""}</b><small>${esc([p.road_address_name || p.address_name, p.phone, (p.category_name || "").split(" > ").slice(-1)[0]].filter(Boolean).join(" · "))}</small></button>`).join("");
  box.querySelectorAll(".vcand").forEach((b) => { b.onclick = () => selectVisitCand(+b.dataset.i); });
}

function selectVisitCand(i, { silent = false } = {}) {
  const v = visit; const p = v?.cands?.[i]; if (!p) return;
  v.candSel = i; v.picked = p;
  if (!$("v_name").value.trim() && p.place_name) $("v_name").value = p.place_name; // 직접 적은 상호명은 그대로 둬요
  $("v_addr").value = p.road_address_name || p.address_name || "";
  if (p.phone) $("v_phone").value = p.phone;
  const curCat = v.vision?.category ? categorize("", v.vision.category) : "";
  const cat = categorize(p.category_name || "", curCat === "기타" ? "" : curCat);
  if (cat && cat !== "기타") $("v_cat").value = cat;
  $("v_addrhint").hidden = true;
  drawVisitCands(); updateVisitLinks();
  if (!silent) vStatus(`카카오맵에서 '${p.place_name}'을 찾아 주소·전화·업종을 채웠어요.`, "okmsg");
}

async function kakaoCandidates() {
  const v = visit; if (!v) return;
  const name = $("v_name").value.trim();
  if (!name) { vStatus("상호명을 먼저 적어 주세요.", "warn"); $("v_name").focus(); return; }
  const ok = await loadKakao();
  if (v !== visit || !addsheet.open) return;
  const box = $("v_cands");
  if (!ok || !places) {
    v.cands = []; v.candSel = -1; v.candTried = true;
    if (box) { box.hidden = false; box.innerHTML = `<p class="hintline warn">카카오맵을 불러오지 못해 위치를 찾지 못했어요. 아래 네이버·카카오맵 검색으로 확인해 보세요.</p>`; }
    return;
  }
  const hintParts = [$("v_addr").value.trim(), v.addrHint].filter((x, i, a) => x && a.indexOf(x) === i);
  const hint = hintParts.join(" ");
  const q = hint && !hint.includes(name) ? `${name} ${hint}` : name;
  vStatus(`카카오맵에서 '${name}' 찾는 중…`);
  let hits = [];
  try { hits = (await keyword(q, { size: 5 })).slice(0, 5); } catch { hits = []; }
  if (!hits.length && hint && q !== name) { try { hits = (await keyword(name, { size: 5 })).slice(0, 5); } catch { hits = []; } }
  if (v !== visit || !addsheet.open) return;
  v.cands = hits; v.candTried = true;
  // 사용자가 이미 고른 후보가 있으면 그대로 유지하고, 없을 때만 분명한 하나를 자동으로 골라요
  const pickedIdx = v.picked ? hits.findIndex((p) => (p.id && v.picked.id && p.id === v.picked.id) || (p.place_name === v.picked.place_name && (p.road_address_name || p.address_name || "") === (v.picked.road_address_name || v.picked.address_name || ""))) : -1;
  if (v.picked && pickedIdx < 0) v.picked = null; // 상호가 바뀌어 예전에 고른 후보가 목록에 없으면 다시 고르게 해요
  v.candSel = pickedIdx >= 0 ? pickedIdx : (v.picked ? -1 : pickBestCandidate(hits, name, hint));
  drawVisitCands();
  if (!hits.length) vStatus(`카카오맵에서 '${name}'을 찾지 못했어요. 주소나 지역을 넣어 다시 찾거나, 아래 네이버·카카오맵 검색을 눌러 보세요.`, "warn");
  else if (v.candSel >= 0) { selectVisitCand(v.candSel, { silent: true }); vStatus(`카카오맵에서 '${hits[v.candSel].place_name}'을 찾아 주소·좌표를 채웠어요.`, "okmsg"); }
  else vStatus("카카오맵 검색 결과 중 맞는 가게를 눌러 주세요.");
}

function drawVisitSources() {
  const el = $("v_sources"); if (!el) return;
  const srcs = (visit?.sources || []).filter((x) => x && (x.uri || x.title));
  el.innerHTML = srcs.length ? `출처: ${srcs.slice(0, 5).map((x) => (x.uri ? `<a href="${esc(httpsOnly(x.uri))}" target="_blank" rel="noopener">${esc(x.title || x.uri)}</a>` : esc(x.title))).join(" · ")}` : "";
}

function applyEnrich(r, v) {
  const hours = [r.hours, r.closed ? `휴무: ${r.closed}` : ""].filter(Boolean).join(" · ");
  if (hours) $("v_hours").value = hours;
  if (r.parking) $("v_parking").value = r.parking;
  if (r.phone && !$("v_phone").value.trim()) $("v_phone").value = r.phone;
  if (r.menus?.length) $("v_menus").value = mergeMenusText($("v_menus").value, r.menus);
  if (r.summary) $("v_summary").value = $("v_summary").value.trim() ? mergeSummaries($("v_summary").value, r.summary) : r.summary;
  v.sources = mergeSources(v.sources, r.sources);
  drawVisitSources();
}

async function runVisitEnrich() {
  const v = visit; if (!v || v.enriching) return;
  const name = $("v_name").value.trim();
  if (!name) { vStatus("상호명을 먼저 적어 주세요.", "warn"); $("v_name").focus(); return; }
  v.enriching = true;
  const btn = $("v_enrich"); if (btn) btn.disabled = true;
  vEnrichMsg("인터넷에서 추가정보를 찾는 중…");
  try {
    await kakaoCandidates(); // 1) 카카오맵 장소 후보 → 주소·좌표·전화·업종
    if (v !== visit || !addsheet.open) return;
    if (!settings.geminiKey) { vEnrichMsg("Gemini API 키를 넣으면 영업시간·주차·대표 메뉴도 인터넷에서 찾아요."); return; }
    vEnrichMsg("인터넷 검색으로 영업시간·주차·메뉴를 찾는 중…");
    const st = { name: $("v_name").value.trim(), addr: $("v_addr").value.trim() || v.addrHint || "", phone: $("v_phone").value.trim() };
    try {
      const r = await enrichSpotWithGemini({ apiKey: settings.geminiKey, model: settings.geminiModel || DEFAULT_GEMINI_MODEL, spot: st });
      if (v !== visit || !addsheet.open) return;
      applyEnrich(r, v);
      const fb = r.usedModel && r.usedModel !== (settings.geminiModel || DEFAULT_GEMINI_MODEL) ? ` · ${r.usedModel}` : "";
      vEnrichMsg(`인터넷에서 찾은 정보를 채웠어요${r.sources?.length ? ` (출처 ${r.sources.length}곳${fb})` : fb ? ` (${r.usedModel})` : ""}. 저장 전에 꼭 확인해 주세요.`, "okmsg");
    } catch (err) {
      if (v !== visit || !addsheet.open) return;
      vEnrichMsg(`${err.userMessage || err.message || String(err)} 아래 네이버·카카오맵 검색으로 직접 확인해 보세요.`, "warn");
    }
  } finally {
    if (v === visit) { v.enriching = false; const b = $("v_enrich"); if (b) b.disabled = false; }
  }
}

async function saveVisit() {
  const v = visit; if (!v || v.saving) return;
  const name = $("v_name").value.trim();
  if (!name) { vStatus("상호명을 꼭 적어 주세요.", "warn"); $("v_name").focus(); return; }
  v.saving = true; const btn = $("v_save"); if (btn) btn.disabled = true;
  try {
    let addr = $("v_addr").value.trim();
    let lat, lng, placeId = "", placeUrl = "", kcat = "";
    const p = v.picked;
    if (p) {
      placeId = p.id || ""; placeUrl = p.place_url || ""; kcat = p.category_name || "";
      lat = +p.y; lng = +p.x;
      addr = addr || p.road_address_name || p.address_name || "";
    }
    if (!Number.isFinite(lat) && addr) { // 좌표가 없으면 주소로 위치를 한 번 찾아 핀을 올려요
      try { const pos = await addrSearch(addr); if (pos) { lat = pos.y; lng = pos.x; } } catch {}
      if (v !== visit) return;
    }
    const menus = $("v_menus").value.split(/\n+/).map((s) => s.trim()).filter(Boolean).slice(0, 20);
    const summary = $("v_summary").value.trim();
    const catVal = $("v_cat").value;
    const inc = {
      name, cat: catVal || categorize(kcat, `${summary} ${name} ${v.vision?.category || ""}`),
      addr, kcat, placeId, placeUrl,
      phone: $("v_phone").value.trim(), hours: $("v_hours").value.trim(), parking: $("v_parking").value.trim(),
      summary, menus, visited: $("v_visited").value === "1", visitedDate: $("v_date").value || todayYMD(),
      memo: $("v_memo").value.trim(), photos: v.photos.map((ph) => ({ id: ph.id, w: ph.w, h: ph.h })),
      sources: v.sources || [],
    };
    if (Number.isFinite(lat) && Number.isFinite(lng)) { inc.lat = lat; inc.lng = lng; }
    Object.assign(inc, regionOf(addr));
    const old = findSameSpot(spots, inc);
    let s, merged = false;
    if (old) { // 같은 가게가 이미 있으면 정보를 합치고 사진·메모는 이어 붙여요
      merged = true;
      mergeSpot(old, inc);
      if (inc.visited) old.visited = true;
      if (inc.visitedDate) old.visitedDate = inc.visitedDate;
      if (inc.memo) old.memo = mergeMemoText(old.memo, inc.memo);
      old.photos = mergePhotoList(old.photos, inc.photos);
      old.sources = mergeSources(old.sources, inc.sources);
      old.updatedAt = Date.now();
      s = old;
    } else {
      s = { id: newId(), added: Date.now(), memo: "", visited: false, ...inc };
      spots.unshift(s);
    }
    persist();
    selId = s.id;
    closeAddSheet(true);
    filter = "all";
    render(); fit([s]);
    showResult(`<p>${merged ? `<b>${esc(s.name)}</b>은(는) 이미 저장돼 있어 정보를 합쳤어요` : `직접 방문한 <b>${esc(s.name)}</b>을(를) 지도에 넣었어요`}${photosOf(s).length ? ` · 사진 ${photosOf(s).length}장` : ""}.</p><button type="button" class="ghost" id="openAdded">상세 보기</button>`);
    $("openAdded").onclick = () => openMore(s);
  } catch (err) {
    vStatus(err.userMessage || err.message || String(err), "warn");
  } finally {
    v.saving = false;
    if ($("v_save")) $("v_save").disabled = false;
  }
}

/* ---------- 상세 시트 사진 확대(라이트박스) ---------- */
async function fillPhotoGrid(s) {
  const grid = $("m_photos"); if (!grid) return;
  const ps = photosOf(s); const urls = [];
  for (const p of ps) { const rec = await getPhoto(p.id); if (rec?.dataUrl) urls.push(rec.dataUrl); }
  if (!grid.isConnected || !sheet.open) return;
  if (!urls.length) { grid.hidden = true; return; } // 사진이 이 기기에 없으면(다른 기기 백업 복원 등) 조용히 숨겨요
  grid.hidden = false;
  grid.innerHTML = urls.map((u, i) => `<button type="button" class="pthumb" data-i="${i}" aria-label="사진 ${i + 1} 크게 보기"><img src="${esc(u)}" alt="${esc(s.name)} 사진 ${i + 1}"></button>`).join("");
  grid.querySelectorAll(".pthumb").forEach((b) => { b.onclick = () => openLightbox(urls[+b.dataset.i]); });
}
function openLightbox(src) {
  const img = $("lboxImg"); if (!img) return;
  img.src = src;
  if (!lbox.open) { lbox.showModal(); syncBackLayer(); }
}
function closeLightbox() {
  if (lbox.open) lbox.close();
  $("lboxImg")?.removeAttribute("src");
}
lbox.addEventListener("click", (e) => { if (e.target === lbox) closeLightbox(); });
lbox.addEventListener("cancel", (e) => { e.preventDefault(); closeLightbox(); });
lbox.addEventListener("close", syncBackLayer);
$("lboxX").onclick = closeLightbox;

async function copyText(t) { try { if (NATIVE?.copy) { NATIVE.copy(t); return true; } await navigator.clipboard.writeText(t); return true; } catch { return false; } }
/* ---------- 영상 보기 (앱 안에서 바로 재생) ---------- */
const vsheet = $("vsheet");
function stopVideo() {
  const f = $("vframe");
  if (f) { try { f.src = "about:blank"; } catch {} } // iframe src를 비워 소리가 계속 나지 않게 해요
  $("vsheetBody").innerHTML = "";
}
function closeVideo() { stopVideo(); if (vsheet.open) vsheet.close(); }
function openVideo(s, custom = null) {
  const vid = custom || videoOf(s); if (!vid) return;
  const src = `https://www.youtube.com/embed/${vid.id}?autoplay=1&rel=0${vid.t ? `&start=${vid.t}` : ""}`;
  const watch = `https://www.youtube.com/watch?v=${vid.id}${vid.t ? `&t=${vid.t}s` : ""}`;
  const ts = vid.t ? ` · ${Math.floor(vid.t / 60)}:${String(vid.t % 60).padStart(2, "0")}부터` : "";
  $("vsheetBody").innerHTML = `<div class="vhead"><h2>${esc(s.name)} 영상<small>${ts}</small></h2></div>
    <div class="vframe"><iframe id="vframe" src="${esc(src)}" title="${esc(s.name)} 유튜브 영상" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe></div>
    <div class="vacts">
      <a class="btn" href="${esc(watch)}" target="_blank" rel="noopener">유튜브에서 열기</a>
      <button class="btn primary" type="button" id="v_close">닫기</button>
    </div>`;
  if (!vsheet.open) { vsheet.showModal(); syncBackLayer(); }
  $("v_close").onclick = closeVideo;
}
vsheet.addEventListener("click", (e) => { if (e.target === vsheet) closeVideo(); });
vsheet.addEventListener("close", () => { stopVideo(); syncBackLayer(); }); // Esc·뒤로가기로 닫아도 소리가 멈춰요

/* ---------- 업데이트 모달(dialog) ---------- */
const usheet = $("usheet");
usheet.addEventListener("cancel", (e) => { if (Updater.state.status === "downloading") e.preventDefault(); }); // 내려받는 중에는 못 닫아요
usheet.addEventListener("click", (e) => { if (e.target === usheet && Updater.state.status !== "downloading") Updater.dismiss(); });
usheet.addEventListener("close", () => { if (Updater.state.dialogOpen && Updater.state.status !== "downloading") Updater.dismiss(); syncBackLayer(); });

/* ---------- 뒤로가기: 열린 화면을 한 단계씩 닫아요 ---------- */
// 안드로이드 앱은 MainActivity가 window.matjipBack()을 불러요. 처리했으면 true, 맨 처음 화면이면 false.
window.matjipBack = () => {
  if (usheet.open) { if (Updater.state.status !== "downloading") Updater.dismiss(); return true; }
  if (lbox.open) { closeLightbox(); return true; }
  if (vsheet.open) { closeVideo(); return true; }
  if (sheet.open) { closeSheet(); return true; }
  if (addsheet.open) { closeAddSheet(false); return true; }
  if (mapFull) { setMapFull(false); return true; }
  if (selId) { selId = null; render(); return true; }                      // 1) 가게 선택 해제
  if (subFilter !== "all") { subFilter = "all"; render(); fit(); return true; } // 2) 시·군 선택 해제
  if (filter !== "all") { filter = "all"; render(); fit(); return true; }      // 3) 시·도(또는 카테고리) 필터 해제
  return false;
};

/* ---------- 지도 작게 보기 / 크게 보기(전체화면) ---------- */
let mapFull = false, scrollBeforeMap = 0;
function setMapFull(on) {
  if (mapFull === on) return;
  mapFull = on;
  if (on) { scrollBeforeMap = window.scrollY; document.body.classList.add("map-full"); }
  else document.body.classList.remove("map-full");
  const b = $("mapToggle");
  b.textContent = on ? "✕ 작게 보기" : "⤢ 크게 보기";
  b.setAttribute("aria-label", on ? "지도 작게 보기" : "지도 크게 보기");
  b.setAttribute("aria-pressed", on);
  requestAnimationFrame(() => {
    if (map && map.relayout) map.relayout(); // 컨테이너 크기가 바뀐 뒤 타일 다시 그리기
    fit();
    if (!on) window.scrollTo(0, scrollBeforeMap); // 크게 보기 전 보던 위치로 돌아오기
  });
}
$("mapToggle").onclick = () => setMapFull(!mapFull);
window.addEventListener("keydown", (e) => { if (e.key === "Escape" && mapFull) setMapFull(false); });
window.addEventListener("resize", () => { if (mapFull && map && map.relayout) map.relayout(); });
// 브라우저(웹앱)에서는 시트·영상이 열려 있는 동안 history 항목을 하나만 밀어 두어
// 브라우저 뒤로가기(popstate)로도 한 단계씩 닫히게 해요. 앱(WebView) 안에서는 건드리지 않아요.
let backLayer = false, backLayerDropping = false;
function syncBackLayer() {
  if (NATIVE) return;
  const open = vsheet.open || sheet.open || usheet.open || addsheet.open || lbox.open;
  if (open && !backLayer) { backLayer = true; try { history.pushState({ matjipBack: true }, ""); } catch {} }
  if (!open && backLayer) { backLayer = false; backLayerDropping = true; try { history.back(); } catch { backLayerDropping = false; } }
}
window.addEventListener("popstate", () => {
  if (backLayerDropping) { backLayerDropping = false; return; } // 버튼으로 닫을 때 생긴 popstate는 무시
  backLayer = false;
  window.matjipBack();
});

/* ---------- 설정 ---------- */
function gStatus() {
  if (!settings.geminiKey) return { cls: "", text: "키 없음" };
  const c = settings.geminiChecked, model = settings.geminiModel || DEFAULT_GEMINI_MODEL;
  if (c && c.ok && c.model === model) return { cls: "ok", text: "연결 확인됨" };
  return { cls: "", text: "키 저장됨 · 확인 전" };
}
function setGStatus(st) { const e = $("s_gstate"); if (!e) return; e.className = "pill " + (st.cls || ""); e.textContent = st.text; }

/* ---------- 앱 업데이트 (웹 모달 + 네이티브 다운로드·설치) ---------- */
const fmtBytes = (n) => { n = Number(n) || 0; if (!n) return ""; if (n < 1024 * 1024) return Math.round(n / 1024) + " KB"; return (n / 1024 / 1024).toFixed(1) + " MB"; };
function updStatusInfo() {
  const st = Updater.state;
  const appVer = NATIVE?.appVersion ? NATIVE.appVersion() : "";
  switch (st.status) {
    case "checking": return { kind: "", text: "업데이트를 확인하는 중…" };
    case "available": return { kind: "okmsg", text: `새 버전 v${st.latest.version}이 있어요 (지금 v${st.currentVersion})` };
    case "downloading": return { kind: "", text: `내려받는 중… ${st.progress}%` };
    case "need_permission": return { kind: "warn", text: st.message || "설치 권한을 켠 뒤 다시 시도해 주세요" };
    case "installing": return { kind: "okmsg", text: st.message || "설치 창을 열었어요" };
    case "legacy": return { kind: "", text: st.message || "앱의 업데이트 안내 창을 열었어요" };
    case "error": return { kind: "warn", text: st.error || "업데이트를 확인하지 못했어요" };
    case "latest": return { kind: "okmsg", text: `최신 버전이에요 (v${st.currentVersion})` };
    default:
      return appVer ? { kind: "", text: `현재 앱 v${appVer}` } : { kind: "", text: "브라우저(웹)에서는 화면만 새로고침할 수 있어요" };
  }
}
function updBoxHTML() {
  const info = updStatusInfo();
  if (!NATIVE) return `<p class="hintline ${info.kind}" id="s_updmsg" role="status">${esc(info.text)}</p>`;
  const st = Updater.state;
  const busy = st.status === "checking" || st.status === "downloading";
  const canInstall = st.status === "available" || st.status === "need_permission";
  let extra = "";
  if (st.status === "downloading") extra += `<div class="upbar"><span style="width:${st.progress}%"></span></div>`;
  if (st.status === "error" && st.errorKind === "check") extra += `<div class="row tight"><button class="btn" type="button" data-upd="release">릴리스 페이지 열기</button></div>`;
  return `<div class="row tight">
      <button class="btn" type="button" id="s_upd"${busy ? " disabled" : ""}>${st.status === "checking" ? "확인 중…" : "앱 업데이트 확인"}</button>
      ${canInstall ? `<button class="btn primary" type="button" id="s_updnow">${st.status === "need_permission" ? "다시 시도" : "지금 업데이트"}</button>` : ""}
    </div>${extra}<p class="hintline ${info.kind}" id="s_updmsg" role="status">${esc(info.text)}</p>`;
}
function bindUpdBox() {
  const box = $("s_updbox"); if (!box) return;
  $("s_upd")?.addEventListener("click", () => Updater.check({ manual: true }));
  $("s_updnow")?.addEventListener("click", () => Updater.startUpdate());
  box.querySelector('[data-upd="release"]')?.addEventListener("click", () => Updater.openReleasePage());
}
function refreshUpdateBox() {
  const box = $("s_updbox");
  if (box) { box.innerHTML = updBoxHTML(); bindUpdBox(); }
  renderUpdateDialog();
}
function renderUpdateDialog() {
  const dlg = $("usheet"), st = Updater.state, l = st.latest;
  if (!dlg) return;
  const show = st.dialogOpen && ["available", "downloading", "need_permission", "installing", "done", "error"].includes(st.status) && !(st.status === "error" && st.errorKind === "check");
  if (!show) { if (dlg.open) dlg.close(); return; }
  const v = l ? "v" + esc(l.version) : "";
  let html = "";
  if (st.status === "available") {
    html = `<h2 id="uTitle">새 버전 ${v}이 나왔어요!</h2>
      <p class="usub">지금 v${esc(st.currentVersion)} · 새 버전 v${esc(l.version)}${l.size ? ` · 설치 파일 ${esc(fmtBytes(l.size))}` : ""}</p>
      <div class="unotes">${esc(l.notes || "새 버전이 준비됐어요.")}</div>
      <div class="row"><button class="btn" type="button" data-u="later">나중에</button><button class="btn primary" type="button" data-u="now">지금 업데이트</button></div>`;
  } else if (st.status === "downloading") {
    html = `<h2 id="uTitle">새 버전 ${v} 내려받는 중…</h2>
      <div class="upbar"><span style="width:${st.progress}%"></span></div>
      <p class="usub">${esc(st.message || `다운로드 중… ${st.progress}%`)}</p>`;
  } else if (st.status === "need_permission") {
    html = `<h2 id="uTitle">설치 권한이 필요해요</h2>
      <p class="usub">${esc(st.message || "설치 권한을 켠 뒤 다시 눌러 주세요")}</p>
      <p class="hintline">'이 출처 허용'을 켜고 돌아오면 설치가 이어져요.</p>
      <div class="row"><button class="btn" type="button" data-u="close">닫기</button><button class="btn primary" type="button" data-u="now">다시 시도</button></div>`;
  } else if (st.status === "installing" || st.status === "done") {
    html = `<h2 id="uTitle">설치 창을 열었어요</h2><p class="usub">${esc(st.message || "설치 창에서 ‘설치’를 눌러 주세요")}</p>
      <div class="row"><button class="btn primary" type="button" data-u="close">닫기</button></div>`;
  } else if (st.status === "error") {
    html = `<h2 id="uTitle">업데이트를 설치하지 못했어요</h2><p class="usub">${esc(st.error || "알 수 없는 오류")}</p>
      <div class="row"><button class="btn" type="button" data-u="release">릴리스 페이지 열기</button><button class="btn primary" type="button" data-u="close">닫기</button></div>`;
  }
  $("usheetBody").innerHTML = html;
  $("usheetBody").querySelectorAll("[data-u]").forEach((b) => {
    b.onclick = () => {
      const a = b.dataset.u;
      if (a === "later") Updater.dismiss();
      else if (a === "close") Updater.closeDialog();
      else if (a === "now") Updater.startUpdate();
      else if (a === "release") Updater.openReleasePage();
    };
  });
  if (!dlg.open) { try { dlg.showModal(); } catch {} syncBackLayer(); }
}

/* ---------- 백업 파일 (JSON 저장·공유·불러오기) ---------- */
const b64encodeUtf8 = (str) => { const bytes = new TextEncoder().encode(str); let bin = ""; const chunk = 0x8000; for (let i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk)); return btoa(bin); };
const backupFileName = () => { const d = new Date(), p = (n) => String(n).padStart(2, "0"); return `matjip-map-backup-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.json`; };
/** 내보내기 형식: {"app":"matjip-map","v":2,"exportedAt":"...","spots":[...]} — API 키·설정은 넣지 않아요 */
const backupJson = () => JSON.stringify({ app: "matjip-map", v: 2, exportedAt: new Date().toISOString(), spots });
const bmsg = (text, cls = "") => { const e = $("s_bmsg"); if (e) { e.textContent = text; e.className = "hintline " + cls; } };
/** 사진 포함 백업(선택): 사진은 보관소(IndexedDB)에만 있어서, 파일에 넣으려면 여기서 data URL로 실어요 (spots는 그대로) */
async function backupJsonWithPhotos(includePhotos) {
  if (!includePhotos) return backupJson();
  const out = [];
  let n = 0;
  for (const s of spots) {
    const copy = { ...s };
    const ps = photosOf(s);
    if (ps.length) {
      const list = [];
      for (const p of ps) { const rec = await getPhoto(p.id); if (rec?.dataUrl) { list.push({ id: p.id, w: rec.w || p.w || 0, h: rec.h || p.h || 0, dataUrl: rec.dataUrl }); n++; } }
      if (list.length) copy.photoData = list;
    }
    out.push(copy);
  }
  return JSON.stringify({ app: "matjip-map", v: 2, exportedAt: new Date().toISOString(), photosIncluded: true, photoCount: n, spots: out });
}

async function exportBackupFile(mode) {
  const includePhotos = !!$("s_impphotos")?.checked;
  const name = backupFileName();
  try {
    const json = includePhotos ? await backupJsonWithPhotos(true) : backupJson();
    if (NATIVE?.saveBase64File) {
      const b64 = b64encodeUtf8(json);
      if (mode === "share" && NATIVE?.shareBase64File) { NATIVE.shareBase64File(name, b64, "application/json"); bmsg("공유할 앱을 골라 주세요.", "okmsg"); return; }
      const where = NATIVE.saveBase64File(name, b64, "application/json");
      bmsg(`백업 파일을 저장했어요 (${where || name})`, "okmsg"); return;
    }
    const blob = new Blob([json], { type: "application/json" });
    if (mode === "share" && navigator.share && navigator.canShare) {
      const file = new File([blob], name, { type: "application/json" });
      if (navigator.canShare({ files: [file] })) {
        try { await navigator.share({ files: [file], title: "맛집 지도 백업" }); bmsg("백업 파일을 공유했어요.", "okmsg"); return; }
        catch (e) { if (e?.name === "AbortError") { bmsg("공유를 취소했어요."); return; } }
      }
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    bmsg(`백업 파일을 내려받았어요 (${name}${includePhotos ? " · 사진 포함" : ""})`, "okmsg");
  } catch { bmsg("백업 파일을 저장하지 못했어요.", "warn"); }
}

/** 불러온 가게 하나를 정리: id·카테고리 보정, 비어 있는 sido/sigungu는 주소에서 자동 계산 */
function normalizeImportedSpot(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const name = String(raw.name || "").trim();
  if (!name) return null;
  const inc = { ...raw, name };
  if (!inc.id) inc.id = newId();
  inc.cat = inc.cat && CATEGORY_ORDER.includes(inc.cat) ? inc.cat : categorize(inc.kcat || "", inc.cat || inc.summary || "");
  const r = regionOf(inc.addr || "");
  if (!String(inc.sido || "").trim()) inc.sido = r.sido;
  if (!String(inc.sigungu || "").trim()) inc.sigungu = r.sigungu;
  inc.visited = !!inc.visited;
  if (typeof inc.memo !== "string") inc.memo = "";
  // 사진 포함 백업의 photoData는 불러올 때 보관소에 넣고 목록에는 {id,w,h}만 남겨요
  if (Array.isArray(raw.photoData)) inc.photoData = raw.photoData.filter((x) => x && x.id && typeof x.dataUrl === "string" && /^data:image\//.test(x.dataUrl));
  else delete inc.photoData;
  return inc;
}
/** 불러온 가게의 photoData를 사진 보관소에 넣고 photos 목록({id,w,h})으로 바꿔요 */
async function materializePhotos(items) {
  let stored = 0, failed = 0;
  for (const it of items) {
    const list = Array.isArray(it.photoData) ? it.photoData : [];
    delete it.photoData;
    for (const pd of list) {
      try { await putPhoto(pd.id, { dataUrl: pd.dataUrl, w: pd.w, h: pd.h, at: Date.now() }); }
      catch { failed++; continue; }
      stored++;
      it.photos = mergePhotoList(it.photos, [{ id: pd.id, w: pd.w, h: pd.h }]);
    }
  }
  return { stored, failed };
}
/** 백업 텍스트 → 가게 목록. {spots:[...]} 와 최상위 배열 [...] 둘 다 받아요 */
function parseBackupText(text) {
  let j; try { j = JSON.parse(String(text || "")); } catch { return { error: "백업을 읽지 못했어요. 맛집 지도 JSON 백업 파일인지 확인해 주세요." }; }
  let list = null;
  if (Array.isArray(j)) list = j;
  else if (j && typeof j === "object" && Array.isArray(j.spots)) list = j.spots;
  if (!list) return { error: "맛집 지도 백업 형식이 아니에요." };
  if (!list.length) return { error: "백업에 가게가 없어요." };
  const items = list.map(normalizeImportedSpot).filter(Boolean);
  if (!items.length) return { error: "백업에서 읽을 수 있는 가게가 없어요." };
  return { ok: true, items, skipped: list.length - items.length };
}
function applyImport(items, mode) {
  let added = 0, updated = 0, same = 0, replaced = 0;
  if (mode === "replace") { replaced = spots.length; spots = items.map((x) => ({ ...x })); added = spots.length; }
  else {
    for (const inc of items) {
      const old = findSameSpot(spots, inc);
      if (old) { if (mergeSpot(old, inc) > 0) updated++; else same++; }
      else { spots.push(inc); added++; }
    }
  }
  persist(); render(); fit();
  if (mode === "replace") return `기존 ${replaced}곳을 덮어쓰고 백업 ${added}곳으로 복원`;
  const bits = [];
  if (added) bits.push(`새로 ${added}곳 추가`);
  if (updated) bits.push(`기존 ${updated}곳 정보 업데이트`);
  if (same) bits.push(`변경 없는 ${same}곳`);
  return bits.join(" · ") || "가져올 가게가 없어요";
}
function showImportChoice(res) {
  const box = $("s_impchoice"); if (!box) return;
  if (!res.ok) { box.hidden = false; box.innerHTML = `<p class="warn">${esc(res.error)}</p>`; return; }
  const { items, skipped } = res;
  const regions = [...new Set(items.map((x) => `${x.sido} ${x.sigungu}`.trim()))];
  const photoCount = items.reduce((n, x) => n + (Array.isArray(x.photoData) ? x.photoData.length : 0), 0);
  box.hidden = false;
  box.innerHTML = `<p class="hintline">백업 파일에서 <b>${items.length}곳</b>을 읽었어요${skipped ? ` (이름 없는 ${skipped}곳 제외)` : ""}${photoCount ? ` · 사진 ${photoCount}장 포함` : ""}.<br>${esc(regions.slice(0, 4).join(", "))}${regions.length > 4 ? " 등" : ""} · 지금 기기에는 ${spots.length}곳<br>어떻게 넣을까요?</p>
    <div class="row tight"><button class="btn primary" type="button" id="s_imp_merge">합쳐서 병합</button><button class="btn" type="button" id="s_imp_replace">덮어쓰기(복원)</button><button class="btn" type="button" id="s_imp_cancel">취소</button></div>`;
  $("s_imp_merge").onclick = () => finishImport(items, "merge");
  $("s_imp_replace").onclick = () => finishImport(items, "replace");
  $("s_imp_cancel").onclick = () => { box.hidden = true; box.innerHTML = ""; };
}
async function finishImport(items, mode) {
  const ph = await materializePhotos(items);
  const summary = applyImport(items, mode);
  closeSheet();
  showResult(`<p>백업에서 <b>${items.length}곳</b>을 읽어 ${mode === "replace" ? "" : "— "}${esc(summary)}${ph.stored ? ` · 사진 ${ph.stored}장 복원` : ""}${ph.failed ? ` · 사진 ${ph.failed}장은 저장하지 못했어요` : ""}.</p>`);
}
function openYesup(e) {
  if (e) e.preventDefault();
  try {
    if (NATIVE?.openUrl) { NATIVE.openUrl(YESUP_URL); return; }
    if (NATIVE?.openExternal) { NATIVE.openExternal(YESUP_URL); return; }
  } catch {}
  window.open(YESUP_URL, "_blank", "noopener");
}
window.matjipUpdateMessage = (m) => { const e = $("s_updmsg"); if (e) e.textContent = m; };

$("openSettings").onclick = () => openSettings("ai");
$("openVisit").onclick = () => openVisitSheet();

/** AI 탭 모델 선택지: 내장 목록 + '모델 목록 불러오기'로 받은 모델(최신순) + 현재 저장된 모델 */
function modelOptionsHTML(current) {
  const labelOf = (id) => (GEMINI_MODELS.find((m) => m.id === id) || {}).label || id;
  const rows = [], seen = new Set();
  for (const id of [...modelCatalog, ...GEMINI_MODELS.map((m) => m.id)]) {
    if (seen.has(id)) continue;
    seen.add(id); rows.push([id, labelOf(id)]);
  }
  if (current && !seen.has(current)) rows.push([current, current]);
  return rows.map(([id, label]) => `<option value="${esc(id)}"${id === current ? " selected" : ""}>${esc(label)}</option>`).join("");
}

function openSettings(tab = "ai") {
  const appVer = NATIVE?.appVersion ? NATIVE.appVersion() : "";
  const model = settings.geminiModel || DEFAULT_GEMINI_MODEL;
  const st = gStatus();
  openSheet(`<h2>설정</h2>
    <div class="tabs" role="tablist" aria-label="설정 구분">
      <button type="button" role="tab" data-tab="ai" aria-selected="${tab === "ai"}">AI 연결</button>
      <button type="button" role="tab" data-tab="backup" aria-selected="${tab === "backup"}">백업</button>
      <button type="button" role="tab" data-tab="app" aria-selected="${tab === "app"}">앱·기타</button>
    </div>
    <section class="pane" data-pane="ai"${tab === "ai" ? "" : " hidden"}>
      <div class="sec first">
        <h3>Gemini AI <span class="pill ${st.cls}" id="s_gstate">${esc(st.text)}</span></h3>
        <p>Gemini API 키를 넣으면 영상 설명란에 가게 정보가 없어도 <b>영상·음성 내용을 직접 살펴</b> 맛집을 찾아요.</p>
        <label class="fl">Gemini API 키<input id="s_gemini" type="password" value="${esc(settings.geminiKey || "")}" placeholder="AQ.… 또는 AIza…" autocomplete="off" autocapitalize="off" spellcheck="false"></label>
        <p class="hintline">키 발급 → <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener">aistudio.google.com/apikey</a> (AQ. 키 · AIza 키 모두 돼요)<br>키는 이 기기에만 저장되고 Google(generativelanguage.googleapis.com)로만 보내요.</p>
        <label class="fl">모델<select id="s_gmodel">${modelOptionsHTML(model)}</select></label>
        <div class="row tight">
          <button class="btn primary" type="button" id="s_gsave">키 저장</button>
          <button class="btn" type="button" id="s_gtest">연결 테스트</button>
          <button class="btn" type="button" id="s_gdel">키 삭제</button>
        </div>
        <div class="row tight">
          <button class="btn wide" type="button" id="s_gmodels">사용 가능한 모델 목록 불러오기</button>
        </div>
        <p id="s_gmsg" class="hintline" role="status">${modelMigrated ? `이전 모델(${esc(modelMigrated)})을 새 기본 모델로 자동 변경했어요.` : ""}</p>
      </div>
      <details class="sec"><summary>Claude API 키 · 카카오 JavaScript 키 (고급 설정)</summary>
        <label class="fl">카카오 JavaScript 키${CFG.kakaoKey ? " (비워 두면 기본 키)" : ""}<input id="s_kakao" value="${esc(settings.kakaoKey || "")}" autocomplete="off"></label>
        <label class="fl">Claude API 키 (선택 — 설명란에 정보가 없는 영상도 찾아줘요, 사용량만큼 요금)<input id="s_claude" type="password" value="${esc(settings.claudeKey || "")}" placeholder="sk-ant-..." autocomplete="off"></label>
        <button class="btn" type="button" id="s_save">키 저장</button>
      </details>
    </section>
    <section class="pane" data-pane="backup"${tab === "backup" ? "" : " hidden"}>
      <div class="sec first"><h3>백업</h3><p>맛집 ${spots.length}곳을 파일로 저장하거나 복사해 두고, 백업 파일·복사한 내용을 불러와 되살려요. <b>Gemini API 키는 백업에 들어가지 않아요.</b><br>사진은 이 기기에만 저장돼요 — 파일에 함께 넣으려면 아래 <b>사진도 함께 넣기</b>를 체크해 주세요(사진이 많으면 파일이 커져요 · 백업 복사에는 사진이 들어가지 않아요).</p>
        <label class="chk"><input type="checkbox" id="s_impphotos"> JSON 파일에 사진도 함께 넣기</label>
        <div class="row tight">
          <button class="btn" type="button" id="s_savefile">JSON 파일 저장</button>
          <button class="btn" type="button" id="s_sharefile">JSON 공유</button>
        </div>
        <div class="row tight">
          <button class="btn" type="button" id="s_export">백업 복사</button>
          <button class="btn" type="button" id="s_import">백업 붙여넣기</button>
        </div>
        <div class="row tight">
          <label class="btn wide filebtn" for="s_impfile">JSON 불러오기(복원)</label>
          <input id="s_impfile" type="file" accept="application/json,.json" hidden>
        </div>
        <label class="fl" id="s_impw" hidden><textarea id="s_imp" placeholder="백업 내용"></textarea></label>
        <div id="s_impchoice" class="impchoice" hidden></div>
        <p id="s_bmsg" class="hintline" role="status"></p>
      </div>
    </section>
    <section class="pane" data-pane="app"${tab === "app" ? "" : " hidden"}>
      <div class="sec first"><h3>업데이트</h3><p>화면 <code>${esc(CFG.webVersion)}</code>${appVer ? ` · 앱 <code>${esc(appVer)}</code>` : ""}</p>
        <div id="s_updbox">${updBoxHTML()}</div>
        <div class="row tight"><button class="btn" type="button" id="s_reload">화면 새로고침</button></div>
      </div>
    </section>
    <div class="row"><button class="btn primary" type="button" id="s_x">닫기</button></div>
    <a class="yesup-banner" id="yesupBanner" href="${YESUP_URL}" target="_blank" rel="noopener" aria-label="제작·디자인예숲 홈페이지 열기">
      <span class="yesup-ic" aria-hidden="true"><svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M20 4c-8 0-14 3.6-14 10.5 0 1.6.4 3 1 4.1L4 21.6l1.4 1.4 3-2.9c1 .5 2.2.9 3.6.9C18.8 21 20 13.6 20 4Zm-2.2 2.3c-.3 4.8-1.8 10.5-6.2 11.6-.5-5.5 1.5-9.6 6.2-11.6Z"/></svg></span>
      <span class="yesup-txt">
        <span class="yesup-title">제작 · 디자인예숲</span>
        <span class="yesup-sub">지역 소상공인·농가·교회 맞춤 제작 · 상담 후 견적</span>
        <span class="yesup-mail">${YESUP_EMAIL}</span>
      </span>
      <span class="yesup-go">yesup.co.kr ›</span>
    </a>`);

  const body = $("sheetBody");
  body.querySelectorAll(".tabs [role=tab]").forEach((b) => b.onclick = () => {
    body.querySelectorAll(".tabs [role=tab]").forEach((x) => x.setAttribute("aria-selected", x === b));
    body.querySelectorAll(".pane").forEach((p) => { p.hidden = p.dataset.pane !== b.dataset.tab; });
  });
  const gmsg = (text, cls = "") => { const e = $("s_gmsg"); if (e) { e.textContent = text; e.className = "hintline " + cls; } };
  const gInputs = () => ({ key: $("s_gemini").value.trim(), model: $("s_gmodel").value || DEFAULT_GEMINI_MODEL });

  $("s_x").onclick = closeSheet;
  const checkKeyFormat = (key) => {
    if (!GEMINI_KEY_RE.test(key)) { gmsg("Gemini API 키 형식이 아니에요. AQ. 또는 AIza로 시작하는 전체 키(공백 없음)를 붙여넣어 주세요.", "warn"); return false; }
    return true;
  };
  $("s_gsave").onclick = () => {
    const { key, model: m } = gInputs();
    if (!key) { gmsg("Gemini API 키를 먼저 넣어 주세요.", "warn"); $("s_gemini").focus(); return; }
    if (!checkKeyFormat(key)) { $("s_gemini").focus(); return; }
    const changed = key !== (settings.geminiKey || "") || m !== (settings.geminiModel || DEFAULT_GEMINI_MODEL);
    settings = { ...settings, geminiKey: key, geminiModel: m, geminiChecked: changed ? null : settings.geminiChecked };
    save(KEY.set, settings); modelMigrated = "";
    setGStatus(gStatus()); gmsg("저장했어요. '연결 테스트'로 잘 되는지 확인해 보세요.", "okmsg");
  };
  $("s_gtest").onclick = async () => {
    const { key, model: m } = gInputs();
    if (!key) { gmsg("Gemini API 키를 먼저 넣어 주세요.", "warn"); $("s_gemini").focus(); return; }
    if (!checkKeyFormat(key)) { $("s_gemini").focus(); return; }
    $("s_gtest").disabled = true; gmsg("확인 중…");
    try {
      const r = await testGemini({ apiKey: key, model: m });
      settings = { ...settings, geminiKey: key, geminiModel: m, geminiChecked: { ok: true, model: r.model, at: Date.now() } };
      save(KEY.set, settings); modelMigrated = "";
      setGStatus(gStatus());
      gmsg(`연결됐어요 · ${r.model}${r.displayName ? ` (${r.displayName})` : ""} · ${r.ms}ms`, "okmsg");
    } catch (err) { gmsg(err.userMessage || err.message || String(err), "warn"); }
    finally { if ($("s_gtest")) $("s_gtest").disabled = false; }
  };
  $("s_gmodels").onclick = async () => {
    const { key } = gInputs();
    if (!key) { gmsg("Gemini API 키를 먼저 넣어 주세요.", "warn"); $("s_gemini").focus(); return; }
    const btn = $("s_gmodels"); btn.disabled = true; gmsg("사용 가능한 모델 목록을 불러오는 중…");
    try {
      const res = await listGeminiModels({ apiKey: key });
      const sorted = sortGeminiModelsNewestFirst(res.models || []);
      if (!sorted.length) { gmsg("이 키로 쓸 수 있는 Gemini 모델이 없어요.", "warn"); return; }
      modelCatalog = sorted;
      const cur = $("s_gmodel").value || settings.geminiModel || DEFAULT_GEMINI_MODEL;
      let picked = cur, auto = false;
      if (!sorted.includes(cur)) { picked = pickBestGeminiModel(sorted) || cur; auto = true; }
      $("s_gmodel").innerHTML = modelOptionsHTML(picked);
      if (picked !== (settings.geminiModel || DEFAULT_GEMINI_MODEL)) {
        settings = { ...settings, geminiModel: picked, geminiChecked: null };
        save(KEY.set, settings); setGStatus(gStatus());
      }
      gmsg(`모델 ${sorted.length}개를 불러왔어요 · ${picked} 선택됨${auto ? " (지금 모델이 이 키의 목록에 없어 자동 선택했어요)" : ""}`, "okmsg");
    } catch (err) { gmsg(err.userMessage || err.message || String(err), "warn"); }
    finally { if ($("s_gmodels")) $("s_gmodels").disabled = false; }
  };
  $("s_gdel").onclick = (e) => {
    if (!e.target.dataset.sure) { e.target.dataset.sure = "1"; e.target.textContent = "한 번 더 누르면 삭제"; return; }
    settings = { ...settings, geminiKey: "", geminiChecked: null };
    save(KEY.set, settings);
    $("s_gemini").value = ""; setGStatus(gStatus());
    e.target.dataset.sure = ""; e.target.textContent = "키 삭제";
    gmsg("Gemini API 키를 지웠어요.");
  };
  $("s_save").onclick = () => {
    const k = $("s_kakao").value.trim(), changed = k !== (settings.kakaoKey || "");
    settings = { ...settings, kakaoKey: k, claudeKey: $("s_claude").value.trim() }; save(KEY.set, settings); closeSheet();
    if (changed) location.reload();
  };
  $("s_export").onclick = async (e) => { e.target.textContent = (await copyText(backupJson())) ? "복사했어요" : "복사 실패"; };
  $("s_savefile").onclick = () => exportBackupFile("save");
  $("s_sharefile").onclick = () => exportBackupFile("share");
  $("s_impfile").onchange = () => {
    const f = $("s_impfile").files?.[0]; if (!f) return;
    const reader = new FileReader();
    reader.onload = () => { $("s_impfile").value = ""; showImportChoice(parseBackupText(String(reader.result || ""))); };
    reader.onerror = () => { $("s_impfile").value = ""; bmsg("파일을 읽지 못했어요.", "warn"); };
    reader.readAsText(f);
  };
  $("s_import").onclick = async () => {
    if ($("s_impw").hidden) { $("s_impw").hidden = false; $("s_import").textContent = "되살리기"; return; }
    const res = parseBackupText($("s_imp").value);
    if (!res.ok) { bmsg(res.error, "warn"); return; }
    const items = res.items;
    const ph = await materializePhotos(items);
    let added = 0, updated = 0, same = 0;
    for (const inc of items) {
      const old = findSameSpot(spots, inc);
      if (old) { if (mergeSpot(old, inc) > 0) updated++; else same++; }
      else { spots.push(inc); added++; }
    }
    persist(); closeSheet(); render(); fit();
    const bits = [];
    if (added) bits.push(`새로 ${added}곳 추가`);
    if (updated) bits.push(`기존 ${updated}곳 정보 업데이트`);
    if (same) bits.push(`변경 없는 ${same}곳`);
    if (ph.stored) bits.push(`사진 ${ph.stored}장 복원`);
    if (ph.failed) bits.push(`사진 ${ph.failed}장은 저장하지 못했어요`);
    $("s_imp").value = ""; $("s_imp").placeholder = "백업 내용"; $("s_impw").hidden = true; $("s_import").textContent = "백업 붙여넣기";
    showResult(`<p>백업에서 ${bits.length ? bits.join(" · ") : "가져올 가게가 없어요"}.</p>`);
  };
  $("s_reload").onclick = reloadFresh;
  bindUpdBox();
  $("yesupBanner")?.addEventListener("click", openYesup);
  if (tab === "backup") bmsg("");
}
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
Updater.init();
Updater.subscribe(() => refreshUpdateBox());
Updater.scheduleAutoCheck();
document.addEventListener("visibilitychange", () => { if (!document.hidden) checkWebVersion(); });
const sp = new URLSearchParams(location.search).get("share");
if (sp) { history.replaceState(null, "", location.pathname); receiveShare(sp); }
