// 직접 방문 등록 도우미: 사진 압축(최대 960px · JPEG 0.72)과 사진 보관소(IndexedDB → 안 되면 localStorage)
// - 사진 데이터(data URL)는 맛집 목록(localStorage의 matjip.spots.v2)에 넣지 않아요. 목록에는 {id,w,h}만 둬요.
// - 실제 사진은 IndexedDB 'matjip-photos'에 id로 저장하고, IndexedDB를 못 쓰는 환경에서는 localStorage 보조 키로 넘어가요.
export const MAX_PHOTOS = 5;
export const MAX_DIM = 960;
export const JPEG_Q = 0.72;

const DB_NAME = "matjip-photos";
const STORE = "photos";
const LS_KEY = "matjip.photos.v1";

const mem = new Map(); // id → { dataUrl, w, h, at }
let dbPromise = null;
let idbDown = false; // IndexedDB가 실패하면 이번 실행 동안 localStorage 보조 저장소만 써요

function readLs() {
  try {
    const o = JSON.parse(localStorage.getItem(LS_KEY) || "{}");
    return o && typeof o === "object" ? o : {};
  } catch { return {}; }
}
function writeLs(all) { localStorage.setItem(LS_KEY, JSON.stringify(all)); }

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      if (typeof indexedDB === "undefined" || !indexedDB) return resolve(null);
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch { resolve(null); }
  });
  return dbPromise;
}

function tx(db, mode, fn) {
  return new Promise((resolve, reject) => {
    let req;
    try {
      const t = db.transaction(STORE, mode);
      req = fn(t.objectStore(STORE));
      t.oncomplete = () => resolve(req ? req.result : undefined);
      t.onerror = () => reject(t.error || (req && req.error) || new Error("IndexedDB 오류"));
      t.onabort = () => reject(t.error || (req && req.error) || new Error("IndexedDB 중단"));
    } catch (e) { reject(e); }
  });
}

/** 사진 한 장 저장. 실패하면 오류를 던져요(저장 공간 부족 등). */
export async function putPhoto(id, rec) {
  if (!id || !rec || !rec.dataUrl) throw new Error("사진 데이터가 비어 있어요.");
  const value = { dataUrl: rec.dataUrl, w: Number(rec.w) || 0, h: Number(rec.h) || 0, at: rec.at || Date.now() };
  if (!idbDown) {
    const db = await openDb();
    if (db) {
      try {
        await tx(db, "readwrite", (s) => s.put(value, id));
        mem.set(id, value);
        return "idb";
      } catch { idbDown = true; }
    } else idbDown = true;
  }
  // 보조 저장소(localStorage) — 용량이 작아서 사진이 많으면 실패할 수 있어요
  const all = readLs();
  all[id] = value;
  try { writeLs(all); } catch { throw new Error("사진 저장 공간이 부족해요. 사진을 줄이거나 예전 사진이 있는 가게를 정리해 주세요."); }
  mem.set(id, value);
  return "local";
}

/** 사진 한 장 꺼내기. 없으면 null (다른 기기에서 복원한 백업 등) */
export async function getPhoto(id) {
  if (!id) return null;
  if (mem.has(id)) return mem.get(id);
  if (!idbDown) {
    const db = await openDb();
    if (db) {
      try {
        const rec = await tx(db, "readonly", (s) => s.get(id));
        if (rec && rec.dataUrl) { mem.set(id, rec); return rec; }
      } catch { idbDown = true; }
    } else idbDown = true;
  }
  const rec = readLs()[id] || null;
  if (rec && rec.dataUrl) { mem.set(id, rec); return rec; }
  return null;
}

/** 사진 한 장 지우기 */
export async function deletePhoto(id) {
  if (!id) return;
  mem.delete(id);
  if (!idbDown) {
    const db = await openDb();
    if (db) { try { await tx(db, "readwrite", (s) => s.delete(id)); } catch {} }
  }
  try { const all = readLs(); if (id in all) { delete all[id]; writeLs(all); } } catch {}
}

/** 보관소에 저장된 사진 개수(디버그·확인용) */
export async function photoCount() {
  if (!idbDown) {
    const db = await openDb();
    if (db) { try { const n = await tx(db, "readonly", (s) => s.count()); return Number(n) || 0; } catch {} }
  }
  return Object.keys(readLs()).length;
}

/** 모든 사진 지우기(테스트·초기화용) */
export async function clearPhotos() {
  mem.clear();
  if (!idbDown) {
    const db = await openDb();
    if (db) { try { await tx(db, "readwrite", (s) => s.clear()); } catch {} }
  }
  try { localStorage.removeItem(LS_KEY); } catch {}
}

function readAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result || ""));
    fr.onerror = () => reject(new Error("사진 파일을 읽지 못했어요."));
    fr.readAsDataURL(file);
  });
}
function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("사진을 열지 못했어요(지원하지 않는 형식일 수 있어요)."));
    img.src = src;
  });
}

/** 고른 사진을 줄여서 JPEG data URL로 만들어요 (긴 변 maxDim, 품질 quality) */
export async function compressImage(file, { maxDim = MAX_DIM, quality = JPEG_Q } = {}) {
  if (!file) throw new Error("사진 파일이 없어요.");
  if (file.size && file.size > 40 * 1024 * 1024) throw new Error("사진이 너무 커요(40MB 이하만 올릴 수 있어요).");
  const dataUrl = await readAsDataURL(file);
  const img = await loadImage(dataUrl);
  const w0 = img.naturalWidth || img.width || 0, h0 = img.naturalHeight || img.height || 0;
  if (!w0 || !h0) throw new Error("사진 크기를 읽지 못했어요.");
  const scale = Math.min(1, maxDim / Math.max(w0, h0));
  const w = Math.max(1, Math.round(w0 * scale)), h = Math.max(1, Math.round(h0 * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("이 브라우저에서는 사진을 줄일 수 없어요.");
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);
  const out = canvas.toDataURL("image/jpeg", quality);
  if (!/^data:image\/jpeg;base64,/.test(out)) throw new Error("사진을 변환하지 못했어요.");
  return { dataUrl: out, w, h };
}

/** "data:image/jpeg;base64,...." → Gemini inline_data용 {mime, data} */
export function splitDataUrl(dataUrl) {
  const m = /^data:([^;,]+);base64,(.+)$/.exec(String(dataUrl || ""));
  return m ? { mime: m[1], data: m[2] } : null;
}

/** data URL 대략 크기(바이트) — 파일 크기 안내용 */
export function dataUrlBytes(dataUrl) {
  const s = String(dataUrl || "");
  const i = s.indexOf(",");
  return i < 0 ? 0 : Math.floor((s.length - i - 1) * 3 / 4);
}
