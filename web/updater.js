// 인앱 자동 업그레이드 — GitHub Releases(jejumoolay/matjip-map)의 최신 버전을 확인하고 APK를 내려받아 설치해요.
// - 확인: https://api.github.com/repos/jejumoolay/matjip-map/releases/latest (GitHub API는 CORS 허용)
// - 다운로드·설치: 안드로이드 브리지 MatjipApp.downloadAndInstallApk(url, fileName)
//   허용 주소는 GitHub Releases(github.com/jejumoolay/matjip-map/releases/)와 그 리다이렉트 호스트
//   (objects.githubusercontent.com, release-assets.githubusercontent.com)뿐이에요. 네이티브에서도 다시 검사해요.
// - 진행률은 네이티브가 window.matjipUpdateProgress(percent, status, message)로 알려 줘요.
//   status: downloading | need_permission | installing | error
// - 자동 확인: 앱 시작 2.5초 뒤 조용히 1회(하루 1회, localStorage 쓰로틀). 실패해도 조용히 넘어가요.

const REPO = "jejumoolay/matjip-map";
export const API_URL = `https://api.github.com/repos/${REPO}/releases/latest`;
export const RELEASES_PAGE = `https://github.com/${REPO}/releases`;
export const APK_URL_RE = /^https:\/\/(?:github\.com\/jejumoolay\/matjip-map\/releases\/|objects\.githubusercontent\.com\/|release-assets\.githubusercontent\.com\/)/i;
export const THROTTLE_KEY = "matjip.updateCheck.v1";
export const DAY_MS = 24 * 60 * 60 * 1000;
export const AUTO_DELAY_MS = 2500;

export const state = {
  currentVersion: "", // 예: "1.0.5"
  versionCode: 0,
  status: "idle", // idle | checking | latest | available | downloading | need_permission | installing | done | legacy | error
  latest: null, // { version, tag, title, notes, apkUrl, apkName, size, htmlUrl, publishedAt, newer }
  progress: 0,
  message: "",
  error: "",
  errorKind: "", // check | download | install
  dialogOpen: false,
  dismissedVersion: "", // '나중에'를 고른 버전(이번 실행 동안만 기억)
  lastCheckedAt: 0,
};

const subs = new Set();
function emit() { subs.forEach((f) => { try { f(); } catch {} }); }
export function subscribe(fn) { subs.add(fn); return () => subs.delete(fn); }

/* ---------- 버전 비교 ---------- */
export function normalizeVersion(v) { return String(v == null ? "" : v).trim().replace(/^v/i, ""); }
function versionParts(v) {
  const s = normalizeVersion(v);
  if (!/^\d+(?:\.\d+)*$/.test(s)) return null;
  return s.split(".").map((n) => parseInt(n, 10));
}
/** semver 숫자 비교: a가 더 크면 1, 작으면 -1, 같으면 0 (예: 1.0.10 > 1.0.5) */
export function compareVersion(a, b) {
  const pa = versionParts(a) || [0], pb = versionParts(b) || [0];
  const n = Math.max(pa.length, pb.length);
  for (let i = 0; i < n; i++) {
    const x = pa[i] || 0, y = pb[i] || 0;
    if (x > y) return 1;
    if (x < y) return -1;
  }
  return 0;
}

/* ---------- 릴리스 해석 ---------- */
/** 릴리스 본문을 짧은 변경 내용 요약으로 (마크다운 기호 제거, 최대 줄·글자 수 제한) */
export function notesSummary(body, maxLines = 6, maxChars = 360) {
  const lines = String(body == null ? "" : body)
    .replace(/\r/g, "")
    .split("\n")
    .map((l) => l
      .replace(/^\s*#{1,6}\s*/, "")
      .replace(/^\s*[-*+]\s+/, "· ")
      .replace(/\*\*|__|`/g, "")
      .trim())
    .filter(Boolean);
  let out = "";
  for (let i = 0; i < lines.length && i < maxLines; i++) {
    const next = out ? out + "\n" + lines[i] : lines[i];
    if (next.length > maxChars) {
      if (!out) out = lines[i].slice(0, maxChars - 1).trimEnd() + "…";
      break;
    }
    out = next;
  }
  return out;
}

/** 릴리스 assets에서 .apk 파일 하나를 고릅니다. 허용 주소가 아니면 null */
export function pickApkAsset(release) {
  const assets = release && Array.isArray(release.assets) ? release.assets : [];
  const apks = assets.filter((a) => a && typeof a.browser_download_url === "string" && /\.apk$/i.test(String(a.name || a.browser_download_url)));
  if (!apks.length) return null;
  const preferred = apks.find((a) => /matjip/i.test(String(a.name || ""))) || apks[0];
  const url = String(preferred.browser_download_url || "");
  if (!APK_URL_RE.test(url)) return null;
  const name = String(preferred.name || "").split(/[\\/]/).pop() || "matjip-map.apk";
  return { url, name, size: Number(preferred.size) || 0 };
}

/** GitHub Releases latest 응답(JSON) → 업데이트 정보. 형식이 아니면 null */
export function parseRelease(json, currentVersion) {
  if (!json || typeof json !== "object" || !json.tag_name) return null;
  const version = normalizeVersion(json.tag_name);
  if (!version) return null;
  const apk = pickApkAsset(json);
  return {
    version,
    tag: String(json.tag_name),
    title: String(json.name || json.tag_name),
    notes: notesSummary(json.body),
    apkUrl: apk ? apk.url : "",
    apkName: apk ? apk.name : "",
    size: apk ? apk.size : 0,
    htmlUrl: String(json.html_url || RELEASES_PAGE),
    publishedAt: String(json.published_at || ""),
    newer: compareVersion(version, currentVersion) > 0,
  };
}

/* ---------- 하루 1회 쓰로틀 ---------- */
function readThrottle() {
  try { const raw = localStorage.getItem(THROTTLE_KEY); return raw ? JSON.parse(raw) : null; } catch { return null; }
}
function writeThrottle() {
  state.lastCheckedAt = Date.now();
  try { localStorage.setItem(THROTTLE_KEY, JSON.stringify({ at: state.lastCheckedAt, version: state.latest ? state.latest.version : "" })); } catch {}
}
export function shouldAutoCheck(now) {
  const rec = readThrottle();
  if (!rec || typeof rec.at !== "number") return true;
  return (now || Date.now()) - rec.at >= DAY_MS;
}
export function clearThrottle() { try { localStorage.removeItem(THROTTLE_KEY); } catch {} }

/* ---------- 확인 ---------- */
const CHECK_ERR = "업데이트 정보를 확인하지 못했어요. 인터넷 연결을 확인하고 다시 시도해 주세요.";
const native = () => (typeof window.MatjipApp !== "undefined" ? window.MatjipApp : null);
const hasNewDownloader = () => { const n = native(); return !!(n && typeof n.downloadAndInstallApk === "function"); };
const hasLegacyUpdater = () => { const n = native(); return !!(n && typeof n.checkUpdate === "function"); };

async function fetchRelease() {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 15000);
  try {
    const r = await fetch(API_URL, { headers: { Accept: "application/vnd.github+json" }, cache: "no-store", signal: ctl.signal });
    const body = await r.text();
    let json = null;
    try { json = JSON.parse(body); } catch {}
    return { ok: r.ok, status: r.status, json };
  } catch (e) {
    return { ok: false, status: 0, json: null, error: String((e && e.message) || e) };
  } finally { clearTimeout(timer); }
}

export async function check({ manual = false } = {}) {
  if (state.status === "checking" || state.status === "downloading") return { ok: false, busy: true };
  state.status = "checking"; state.error = ""; state.errorKind = ""; emit();
  const res = await fetchRelease();
  writeThrottle();
  if (!res.ok) {
    if (manual) {
      state.status = "error"; state.errorKind = "check";
      state.error = res.status === 404 ? "아직 등록된 업데이트가 없어요." : CHECK_ERR;
    } else state.status = "idle"; // 자동 확인 실패는 조용히 넘어가요
    emit();
    return { ok: false, error: state.error };
  }
  const rel = parseRelease(res.json, state.currentVersion);
  if (!rel) {
    if (manual) { state.status = "error"; state.errorKind = "check"; state.error = "업데이트 정보를 읽지 못했어요."; }
    else state.status = "idle";
    emit();
    return { ok: false, error: state.error };
  }
  state.latest = rel;
  if (rel.newer) {
    state.status = "available"; state.progress = 0; state.message = "";
    // 자동 확인에서도 새 버전이면 안내 모달을 띄워요. '나중에'를 고른 버전은 자동으로 다시 띄우지 않아요.
    if (manual || state.dismissedVersion !== rel.version) state.dialogOpen = true;
    emit();
    return { ok: true, available: true, version: rel.version, apkReady: !!rel.apkUrl };
  }
  state.status = "latest"; state.progress = 0; state.message = "";
  emit();
  return { ok: true, available: false, version: rel.version };
}

/* ---------- 다운로드·설치 ---------- */
export function startUpdate() {
  const l = state.latest;
  if (state.status === "downloading") return { ok: false, busy: true };
  if (!l || !l.newer) return { ok: false, error: "새 버전 정보가 없어요." };
  if (!l.apkUrl || !APK_URL_RE.test(l.apkUrl)) {
    state.status = "error"; state.errorKind = "download";
    state.error = "이 릴리스에는 설치 파일(APK)이 없어요. 릴리스 페이지에서 직접 받아 주세요.";
    state.dialogOpen = true; emit();
    return { ok: false, error: state.error };
  }
  // 예전 APK(새 다운로더 브리지가 없는 버전)는 그 앱의 네이티브 업데이트 창에 맡겨요.
  if (!hasNewDownloader()) {
    if (hasLegacyUpdater()) {
      state.status = "legacy"; state.errorKind = "";
      state.message = "앱의 업데이트 안내 창을 열었어요. 안내에 따라 설치해 주세요.";
      state.dialogOpen = false;
      emit();
      try { native().checkUpdate(true); } catch {}
      return { ok: true, legacy: true };
    }
    state.status = "error"; state.errorKind = "download";
    state.error = "이 화면에서는 업데이트를 설치할 수 없어요. 릴리스 페이지에서 직접 받아 주세요.";
    state.dialogOpen = true; emit();
    return { ok: false, error: state.error };
  }
  state.status = "downloading"; state.progress = 0; state.message = "다운로드를 준비하는 중…";
  state.error = ""; state.errorKind = ""; state.dialogOpen = true;
  emit();
  try {
    native().downloadAndInstallApk(l.apkUrl, l.apkName || `matjip-map-${l.version}.apk`);
    return { ok: true };
  } catch (e) {
    state.status = "error"; state.errorKind = "install";
    state.error = "업데이트를 시작하지 못했어요. " + String((e && e.message) || e);
    emit();
    return { ok: false, error: state.error };
  }
}

/** 네이티브 다운로드·설치 진행 콜백 → window.matjipUpdateProgress(percent, status, message) */
export function onProgress(percent, status, message) {
  const p = Math.max(0, Math.min(100, Math.round(Number(percent) || 0)));
  const st = String(status || "");
  const msg = String(message == null ? "" : message);
  if (st === "downloading") {
    state.status = "downloading"; state.progress = p; state.message = msg || `다운로드 중… ${p}%`;
  } else if (st === "need_permission") {
    state.status = "need_permission"; state.progress = 100; state.message = msg || "설치 권한을 켠 뒤 다시 눌러 주세요"; state.dialogOpen = true;
  } else if (st === "installing" || st === "done") {
    state.status = "installing"; state.progress = 100; state.message = msg || "설치 창을 열었어요. ‘설치’를 눌러 주세요"; state.dialogOpen = true;
  } else if (st === "error") {
    state.status = "error"; state.errorKind = "install"; state.error = msg || "업데이트를 설치하지 못했어요"; state.dialogOpen = true;
  } else if (st) state.message = msg;
  emit();
}
if (typeof window !== "undefined") window.matjipUpdateProgress = onProgress;

/* ---------- 모달 조작 ---------- */
export function dismiss() {
  if (state.status === "downloading") return false; // 내려받는 중에는 닫지 않아요
  if (state.latest) state.dismissedVersion = state.latest.version;
  state.dialogOpen = false; emit();
  return true;
}
export function closeDialog() {
  // 설치 창을 열었다가 그냥 닫은 경우(설치 취소 등)에는 다시 업데이트를 올 수 있는 상태로 돌려 놓아요.
  if (state.status === "installing" || state.status === "done") {
    state.status = state.latest && state.latest.newer ? "available" : "idle";
  }
  state.dialogOpen = false; emit();
}
export function openReleasePage(url) {
  let u = String(url || RELEASES_PAGE);
  if (!/^https:\/\/github\.com\/jejumoolay\/matjip-map\/releases(\/|$)/.test(u)) u = RELEASES_PAGE;
  try {
    const n = native();
    if (n && typeof n.openUrl === "function") n.openUrl(u);
    else if (n && typeof n.openExternal === "function") n.openExternal(u);
    else window.open(u, "_blank", "noopener");
  } catch {}
  return u;
}

/* ---------- 시작 ---------- */
export function init() {
  state.currentVersion = "";
  try {
    const n = native();
    if (n && typeof n.getAppVersion === "function") {
      const info = JSON.parse(n.getAppVersion());
      if (info && info.versionName) state.currentVersion = normalizeVersion(info.versionName);
      if (info && info.versionCode) state.versionCode = Number(info.versionCode) || 0;
    }
    if (!state.currentVersion && n && typeof n.appVersion === "function") state.currentVersion = normalizeVersion(n.appVersion());
  } catch {}
  return state.currentVersion;
}

let autoTimer = null;
export function scheduleAutoCheck() {
  if (autoTimer) clearTimeout(autoTimer);
  autoTimer = setTimeout(() => {
    autoTimer = null;
    try {
      if (!native()) return; // 일반 브라우저에서는 앱 업데이트를 확인하지 않아요
      if (!shouldAutoCheck()) return;
      check({ manual: false }).catch(() => {});
    } catch {}
  }, AUTO_DELAY_MS);
}
