/* 分类色系（低饱和莫兰迪调）：在地图绿底上沉稳耐看，分类间仍可区分；
   应急地图的安全分类保持高饱和高辨识，不受此处影响 */
const categories = {
  all: { label: "全部", color: "#2f6d5a", icon: "ph:sparkle" },
  scenic: { label: "景点", color: "#6e8ca0", icon: "ph:mountains" },
  food: { label: "美食", color: "#c96f5e", icon: "ph:fork-knife" },
  shopping: { label: "商圈", color: "#a97f92", icon: "ph:storefront" },
  medical: { label: "医疗", color: "#7a9b84", icon: "ph:first-aid-kit" },
  school: { label: "学校", color: "#7d8bb5", icon: "ph:graduation-cap" },
  transit: { label: "车站", color: "#c9a063", icon: "ph:bus" }
};

// 演示用默认点位已于 2026-10-10 移除：页面只展示数据库里真实收录的点位。

const API_BASE = "/api";
const OWNER_TOKEN_KEY = "qingyuan-owner-token";
const AUTH_TOKEN_KEY = "qingyuan-auth-token";
const ACTOR_TOKEN_KEY = "qingyuan-actor-token";

const DEFAULT_MAP_CENTER = [113.056, 23.6818];
const DEFAULT_MAP_ZOOM = 12;

let map = null;
let guideMap = null;
let mapClickBound = false;

function hasMapReady() {
  return Boolean(map && typeof window.AMap !== "undefined" && window.AMap);
}

function getSafeMapCenterObj() {
  if (hasMapReady()) {
    try {
      const c = map.getCenter();
      if (c && Number.isFinite(c.getLat()) && Number.isFinite(c.getLng())) {
        return { lat: c.getLat(), lng: c.getLng() };
      }
    } catch (e) { }
  }
  return { lat: DEFAULT_MAP_CENTER[1], lng: DEFAULT_MAP_CENTER[0] };
}

function bindMainMapClick() {
  if (!map || mapClickBound) return;
  mapClickBound = true;
  map.on("click", (event) => {
    if (!state.pickingLocation) return;
    document.querySelector("input[name=lat]").value = event.lnglat.getLat().toFixed(6);
    document.querySelector("input[name=lng]").value = event.lnglat.getLng().toFixed(6);
    document.querySelector("#addressInput").value = `地图选点 ${event.lnglat.getLng().toFixed(6)}, ${event.lnglat.getLat().toFixed(6)}`;
    state.pickingLocation = false;
    modalBackdrop.hidden = false;
    document.querySelector("input[name=name]").focus();
    showToast("已选择地图坐标");
  });
}

function initMainMapInstance() {
  if (typeof window.AMap === "undefined" || !window.AMap || typeof window.AMap.Map !== "function") {
    return null;
  }
  if (!map) {
    map = new AMap.Map("map", {
      zoom: DEFAULT_MAP_ZOOM,
      center: DEFAULT_MAP_CENTER,
      viewMode: "2D",
      mapStyle: "amap://styles/normal"
    });
    mapClickBound = false;
    bindMainMapClick();
    renderMarkers();
  }
  return map;
}

let mainLocateSeq = 0;

function teardownAllMaps() {
  mainLocateSeq += 1;
  try {
    if (typeof emergencyLocateSeq === "number") emergencyLocateSeq += 1;
    if (typeof emergencyLocateInFlight !== "undefined") emergencyLocateInFlight = false;
    if (typeof emergencyCenter !== "undefined") emergencyCenter = null;
  } catch (e) { }
  try { exitCorrectionMode(); } catch (e) { }
  try { closeSpotInfoWindow(); } catch (e) { }
  try { clearEmergencyMarkers(); } catch (e) { }
  try { clearRoute(); } catch (e) { }
  if (currentLocationMarker) {
    try { currentLocationMarker.setMap(null); } catch (e) { }
    currentLocationMarker = null;
  }
  if (state && Array.isArray(state.markers)) {
    state.markers.forEach((m) => { try { m.setMap(null); } catch (e) { } });
    state.markers = [];
  }
  if (guideMap) {
    try { guideMap.destroy(); } catch (e) { }
    guideMap = null;
  }
  guideMapSize = { w: 0, h: 0 };
  guideRouteInput = [];
  guideRouteOrdered = [];
  if (map) {
    try { map.destroy(); } catch (e) { }
    map = null;
  }
  mapClickBound = false;
}

window.QYInitMainMap = initMainMapInstance;
window.QYTeardownMaps = teardownAllMaps;

async function requireMainMap(promptIfExplicitTap = true) {
  if (hasMapReady()) return map;
  if (window.QYPrivacyMap && typeof window.QYPrivacyMap.ensureMapReady === "function") {
    try {
      await window.QYPrivacyMap.ensureMapReady({
        promptIfUnset: true,
        promptIfExplicitTap: Boolean(promptIfExplicitTap)
      });
      return initMainMapInstance();
    } catch (e) {
      return null;
    }
  }
  return initMainMapInstance();
}

/* 向导小地图（tab4）懒创建：容器隐藏 / 尺寸为 0 时绝不 new AMap.Map，
   否则高德只在 0×0 容器里初始化，切回向导页后会变成“只有高德 logo 的空白白框”。
   只有视图切到 guide 且 #guideMap 已显示并有真实宽高时才创建地图并绘制路线。 */
let guideMapSize = { w: 0, h: 0 };
let guideRouteInput = [];   // 最近一次推荐路线的点位（用于切回向导页 / 地图就绪后补画）
let guideRouteOrdered = [];

function guidePanelVisible() {
  const el = document.querySelector("#guideMap");
  if (!el || !el.classList.contains("visible")) return false;
  if (document.body.getAttribute("data-qy-view") !== "guide") return false;
  return el.clientWidth > 0 && el.clientHeight > 0;
}

function ensureGuideMap() {
  if (typeof window.AMap === "undefined" || !window.AMap) return null;
  const el = document.querySelector("#guideMap");
  if (!el) return null;
  const w = el.clientWidth, h = el.clientHeight;
  if (!guideMap) {
    if (w <= 0 || h <= 0) return null;
    guideMap = new AMap.Map(el, {
      zoom: DEFAULT_MAP_ZOOM,
      center: DEFAULT_MAP_CENTER,
      viewMode: "2D",
      mapStyle: "amap://styles/normal"
    });
    guideMapSize = { w, h };
  } else if (w > 0 && h > 0 && (w !== guideMapSize.w || h !== guideMapSize.h)) {
    guideMapSize = { w, h };
    try { guideMap.resize(); } catch (e) { /* 忽略 */ }
  }
  return guideMap;
}

function syncGuideMapSize(fit) {
  const el = document.querySelector("#guideMap");
  if (!el || el.clientWidth <= 0 || el.clientHeight <= 0) return false;
  guideMapSize = { w: el.clientWidth, h: el.clientHeight };
  if (!guideMap) return false;
  try { guideMap.resize(); } catch (e) { /* 忽略 */ }
  if (fit) { try { guideMap.setFitView(null, false, [40, 40, 40, 40]); } catch (e) { /* 忽略 */ } }
  return true;
}

// ---------------- 位置纠偏：拖动标记修正点位位置，提交后转管理员确认 ----------------
let correctionContext = null;
const correctionBar = document.querySelector("#correctionBar");

async function enterCorrectionMode(spot) {
  if (!state.currentUser) {
    showToast("请先登录后再提交纠偏");
    openAuth();
    return;
  }
  const activeMap = await requireMainMap(true);
  if (!activeMap) {
    showToast("需先同意并启用地图服务后才能拖动标记纠偏");
    return;
  }
  if (correctionContext) exitCorrectionMode();
  const marker = new AMap.Marker({
    position: [spot.lng, spot.lat],
    content: '<div class="correction-marker"></div>',
    offset: new AMap.Pixel(-13, -26),
    draggable: true,
    zIndex: 1300
  });
  activeMap.add(marker);
  correctionContext = { spotId: spot.id, marker, lat: spot.lat, lng: spot.lng };
  marker.on("dragend", () => {
    const position = marker.getPosition();
    correctionContext.lat = position.getLat();
    correctionContext.lng = position.getLng();
  });
  activeMap.setZoomAndCenter(16, [spot.lng, spot.lat]);
  correctionBar.hidden = false;
}

function exitCorrectionMode() {
  if (correctionContext) {
    if (map) {
      try { map.remove(correctionContext.marker); } catch (e) { }
    }
    correctionContext = null;
  }
  if (correctionBar) correctionBar.hidden = true;
}

// 导航点击埋点：跳高德前异步上报（sendBeacon 不阻塞跳转，失败静默），
// 次数计入综合热度（点赞 + 点评×2 + 导航×2），导航多的地点推荐更靠前
document.addEventListener("click", (event) => {
  const link = event.target.closest("a[data-nav-id]");
  if (!link) return;
  try { navigator.sendBeacon(`${API_BASE}/spots/${link.dataset.navId}/navigate`); } catch { /* 埋点失败不影响跳转 */ }
});

// 站内地址 /「导航」超链接：不再跳出 App 打开浏览器，改为切到「首页 → 实时地图」，
// 直接定位到该点位并用地图上原有的图钉高亮 + 弹出信息窗（微信/App 内一致的站内闭环）
document.addEventListener("click", (event) => {
  const link = event.target.closest("a.navigate-link[data-nav-id]");
  if (!link) return;
  event.preventDefault();
  focusSpotOnMap(link.dataset.navId);
}, true);

// InfoWindow 内容是字符串模板，用事件委托接「位置纠偏 / 查看点评 / 用户主页 / 删除点评」点击
document.addEventListener("click", (event) => {
  const correctButton = event.target.closest("[data-correct-id]");
  if (correctButton) {
    const spot = state.mapSpots.find((item) => String(item.id) === correctButton.dataset.correctId);
    if (spot) enterCorrectionMode(spot);
    return;
  }
  const detailButton = event.target.closest("[data-detail-id]");
  if (detailButton) { openSpotDetail(detailButton.dataset.detailId); return; }
  // 仅非匿名点评带 data-user-id；匿名点评没有作者信息，永远无法进入任何用户主页
  const userButton = event.target.closest("[data-user-id]");
  if (userButton) { openUserProfile(userButton.dataset.userId); return; }
  const reviewDeleteButton = event.target.closest("[data-review-delete-id]");
  if (reviewDeleteButton) { deleteMyReview(reviewDeleteButton.dataset.reviewDeleteId); return; }
  // 卡片/弹窗上的子标签：点击按该子集分类筛选列表
  const tagChipButton = event.target.closest("[data-tag-filter]");
  if (tagChipButton) { setTagFilter(tagChipButton.dataset.tagFilter); return; }
  // 点击菜单外部时收起所有「⋯」菜单
  if (!event.target.closest(".more-menu-wrap")) document.querySelectorAll(".more-menu-wrap.open").forEach((el) => el.classList.remove("open"));
});

document.querySelector("#correctionSubmit").addEventListener("click", async () => {
  if (!correctionContext) return;
  const submitButton = document.querySelector("#correctionSubmit");
  submitButton.disabled = true;
  try {
    const response = await fetch(`${API_BASE}/spots/${correctionContext.spotId}/correction`, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ lat: correctionContext.lat, lng: correctionContext.lng })
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || "提交失败");
    showToast(payload.message || "纠偏已提交");
    exitCorrectionMode();
  } catch (error) {
    showToast(error.message);
  }
  submitButton.disabled = false;
});

document.querySelector("#correctionCancel").addEventListener("click", exitCorrectionMode);
let currentLocationMarker = null;

const state = { spots: [], mapSpots: [], total: 0, filter: "all", query: "", page: 1, pageSize: 4, markers: [], likes: getLikes(), pickingLocation: false, myOnly: false, currentUser: null, authMode: "login", highlightIds: new Set(), myMaps: [], savedMapName: {}, openMapId: null, pickSpotId: null, tagFilter: "" };
let nearbyFacilities = []; // 金融学院周边检索结果的缓存，防止登录/刷新合并时丢失
const spotList = document.querySelector("#spotList");
const spotCount = document.querySelector("#spotCount");

function getSubmittedSpots() {
  try { return JSON.parse(localStorage.getItem("qingyuan-submissions") || "[]").map((spot) => ({ ...spot, status: "pending", isOwner: true })); } catch { return []; }
}

// 离线提交队列（outbox）：断网时的提交先入队，联网后自动重发，client_token 保证重复发送只写入一次
const OUTBOX_KEY = "qingyuan-outbox";
const MAP_CACHE_KEY = "qingyuan-cache-map";
const LIST_CACHE_KEY = "qingyuan-cache-list";
const SYNC_KEY = "qingyuan-lastsync";
let lastSync = localStorage.getItem(SYNC_KEY) || "";

function getOutbox() { try { return JSON.parse(localStorage.getItem(OUTBOX_KEY) || "[]"); } catch { return []; } }
function setOutbox(items) { localStorage.setItem(OUTBOX_KEY, JSON.stringify(items)); }
function readCache(key) { try { return JSON.parse(localStorage.getItem(key) || "null"); } catch { return null; } }
function writeCache(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* 存储不可用时忽略 */ } }
function nowStamp() { return new Date().toISOString().slice(0, 19).replace("T", " "); }

async function flushOutbox() {
  const items = getOutbox();
  if (!items.length) return;
  const remaining = [];
  for (const item of items) {
    try {
      const response = await fetch(`${API_BASE}/spots`, { method: "POST", headers: authHeaders({ "Content-Type": "application/json", "X-Owner-Token": ownerToken }), body: JSON.stringify(item.spot) });
      // 成功、重复（409）、或后端判定为重复提交都出队；未登录（401）与服务端错误保留待下次重试
      if (response.ok || response.status === 409) continue;
      remaining.push(item);
    } catch {
      remaining.push(item);
    }
  }
  setOutbox(remaining);
  const synced = items.length - remaining.length;
  if (synced > 0) { showToast(`已同步 ${synced} 条离线提交`); await loadPublicSpots(); }
}

// 增量轮询：只问"有没有新点位"，有则提示手动刷新，避免打断当前浏览
async function checkUpdates() {
  if (!lastSync) return;
  try {
    const response = await fetch(`${API_BASE}/spots?since=${encodeURIComponent(lastSync)}&limit=1`);
    if (!response.ok) return;
    const payload = await response.json().catch(() => ({}));
    const count = Number(payload.total || 0);
    if (count > 0) showUpdateBanner(count);
  } catch { /* 轮询失败静默处理，下次再试 */ }
}

/* --------------------------- 审核结果提醒 --------------------------- */
// 与鸿蒙 App 同一套逻辑：轮询「我的提交」，把状态与本地快照比对，
// 一旦发现「待审核」变成「已通过 / 未通过」，就弹一条浏览器通知。
const REVIEW_SNAPSHOT_KEY = "qingyuan-review-snapshot";
const REVIEW_TRACKED_KEY = "qingyuan-review-tracked";
// 网页端提交成功后登记点位 id，覆盖「高德核验秒过审核」的场景
function trackOwnSubmission(spotId) {
  if (!spotId) return;
  let tracked = [];
  try { tracked = JSON.parse(localStorage.getItem(REVIEW_TRACKED_KEY) || "[]"); } catch { tracked = []; }
  if (!tracked.includes(spotId)) { tracked.push(spotId); localStorage.setItem(REVIEW_TRACKED_KEY, JSON.stringify(tracked)); }
}

async function checkReviewResults() {
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  if (!authToken()) return;
  let spots = [];
  try {
    const response = await fetch(`${API_BASE}/my-spots`, { headers: authHeaders() });
    if (!response.ok) return;
    const payload = await response.json();
    spots = Array.isArray(payload.data) ? payload.data : [];
  } catch { return; }

  let previous = {};
  try { previous = JSON.parse(localStorage.getItem(REVIEW_SNAPSHOT_KEY) || "{}"); } catch { previous = {}; }
  let tracked = [];
  try { tracked = JSON.parse(localStorage.getItem(REVIEW_TRACKED_KEY) || "[]"); } catch { tracked = []; }
  const isFirstRun = Object.keys(previous).length === 0;
  const current = {};
  const changed = [];
  for (const spot of spots) {
    const status = spot.status || "pending";
    current[String(spot.id)] = status;
    const before = previous[String(spot.id)];
    if (before === undefined) {
      // 新出现的点位：网页端提交且已是终态（高德核验秒过）→ 补一条通知
      const idx = tracked.indexOf(spot.id);
      if (idx >= 0 && (status === "approved" || status === "rejected")) { tracked.splice(idx, 1); changed.push(spot); }
      continue;
    }
    if (before !== status && (status === "approved" || status === "rejected")) changed.push(spot);
  }
  localStorage.setItem(REVIEW_SNAPSHOT_KEY, JSON.stringify(current));
  localStorage.setItem(REVIEW_TRACKED_KEY, JSON.stringify(tracked));
  if (isFirstRun) return; // 首次只建基线，不补发历史通知
  for (const spot of changed) notifyReviewResult(spot);
}

function notifyReviewResult(spot) {
  const approved = spot.status === "approved";
  new Notification(approved ? "点位已通过审核" : "点位未通过审核", {
    body: approved
      ? `「${spot.name}」已上线，现在所有人都能在地图上看到它`
      : `「${spot.name}」未通过审核，可以调整后重新提交`
  });
}

// 顶栏加一个开关：浏览器要求用户主动授权才能弹通知
function setupReviewReminder() {
  if (!("Notification" in window)) return;
  const holder = document.querySelector(".topbar-actions");
  if (!holder || document.querySelector("#reviewReminderButton")) return;
  const button = document.createElement("button");
  button.className = "text-button";
  button.type = "button";
  button.id = "reviewReminderButton";
  button.textContent = Notification.permission === "granted" ? "🔔 审核提醒已开启" : "🔔 开启审核提醒";
  button.addEventListener("click", async () => {
    if (Notification.permission === "granted") { showToast("审核结果会通过浏览器通知提醒你"); checkReviewResults(); return; }
    const permission = await Notification.requestPermission();
    if (permission === "granted") {
      button.textContent = "🔔 审核提醒已开启";
      showToast("审核结果会通过浏览器通知提醒你");
      checkReviewResults();
    } else {
      showToast("浏览器通知被拒绝，可在地址栏左侧站点设置里允许");
    }
  });
  holder.insertBefore(button, holder.firstChild);
}

/* --------------------------- Turnstile 人机验证（已停用） ---------------------------
 * Turnstile 的 api.js 会向页面注入 connect-src 限定的 CSP，拦截高德渲染器的
 * data: 连接，导致向导区小地图空白。注册防刷已由 IP 注册限额（3 账号/天）兜底，
 * 故移除 Turnstile；如需恢复人机验证，需先解决其 CSP 与地图渲染的冲突。
------------------------------------------------------------------------------------ */
const TURNSTILE_SITE_KEY = "";

function showUpdateBanner(count) {
  let banner = document.querySelector("#updateBanner");
  if (!banner) {
    banner = document.createElement("button");
    banner.id = "updateBanner";
    banner.type = "button";
    banner.style.cssText = "display:block;width:100%;margin:8px 0;padding:10px 12px;border:1px solid #ffd28a;background:#fff6e5;color:#8a5a00;border-radius:10px;font-size:13px;cursor:pointer;";
    banner.addEventListener("click", async () => { banner.remove(); await loadPublicSpots(); });
    spotList.parentElement.insertBefore(banner, spotList);
  }
  banner.textContent = `有 ${count} 个新点位，点击刷新`;
}

function getLikes() {
  try { return JSON.parse(localStorage.getItem("qingyuan-likes") || "{}"); } catch { return {}; }
}

function getOwnerToken() {
  let token = localStorage.getItem(OWNER_TOKEN_KEY);
  if (!token) { token = crypto.randomUUID(); localStorage.setItem(OWNER_TOKEN_KEY, token); }
  return token;
}

function authToken() { return localStorage.getItem(AUTH_TOKEN_KEY) || ""; }

function authHeaders(extra = {}) { return { ...extra, ...(authToken() ? { Authorization: `Bearer ${authToken()}` } : {}) }; }
function actorHeaders(extra = {}) { let token = localStorage.getItem(ACTOR_TOKEN_KEY); if (!token) { token = crypto.randomUUID(); localStorage.setItem(ACTOR_TOKEN_KEY, token); } return { ...extra, "X-Actor-Token": token }; }

const ownerToken = getOwnerToken();

/* ---------------- API 访问层：本地纯静态预览（无后端）时自动切换演示数据 ----------------
 * demo-data.js 提供演示数据与接口模拟。只有当真实 /api 请求不可达（网络错误，或本地
 * 静态服务器对 /api 返回 404）且页面运行在 localhost / 127.0.0.1 时才启用，
 * 线上部署（Cloudflare Pages Functions 可用）不受任何影响。 */
let demoMode = false;
function canFallbackToDemo() { return Boolean(window.QYDemo) && /^(localhost|127\.0\.0\.1)$/.test(location.hostname); }
function showDemoBadge() {
  if (document.querySelector(".demo-badge")) return;
  const badge = document.createElement("div");
  badge.className = "demo-badge";
  badge.textContent = "本地演示模式：内置演示数据，可完整体验点评功能";
  document.body.appendChild(badge);
}
async function apiFetch(path, options = {}) {
  if (demoMode) return window.QYDemo.handle(path, options);
  try {
    const response = await fetch(path, options);
    // 本地静态服务器（python http.server 等）对 /api/* 一律返回 404 HTML 页；
    // 真实后端的 404 是 JSON（如"地点不存在"），两者必须区分开
    const contentType = response.headers.get("Content-Type") || "";
    if (response.status === 404 && !contentType.includes("application/json") && canFallbackToDemo()) {
      demoMode = true;
      showDemoBadge();
      return window.QYDemo.handle(path, options);
    }
    return response;
  } catch (error) {
    if (canFallbackToDemo()) {
      demoMode = true;
      showDemoBadge();
      return window.QYDemo.handle(path, options);
    }
    throw error;
  }
}

// 合并远程收录点与本地默认点/待审核提交/周边设施，已核验的覆盖未核验的同名同分类点，避免登录或刷新后默认点丢失。
// 地图图钉需要的轻量数据：一次拉取坐标，避免列表分页后地图只剩当前页的点
function sanitizeSpotRecord(spot) {
  const lat = Number(spot?.lat);
  const lng = Number(spot?.lng);
  const hasValidCoord = Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
  return {
    ...spot,
    lat: hasValidCoord ? lat : NaN,
    lng: hasValidCoord ? lng : NaN,
    locationVerified: hasValidCoord && spot?.locationVerified !== false
  };
}

function dedupeSpotsById(items) {
  const seen = new Set();
  const out = [];
  for (const raw of items) {
    if (!raw || raw.id == null) continue;
    const key = String(raw.id);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(sanitizeSpotRecord(raw));
  }
  return out;
}

let listLoadSeq = 0;
let listFetchError = "";
let listUsingCacheAt = "";

function renderListStatusBanner() {
  const panel = document.querySelector(".recent-panel");
  const spotListEl = document.querySelector("#spotList");
  if (!panel || !spotListEl) return;
  let banner = document.getElementById("qyListCacheBanner");
  if (!listUsingCacheAt && !listFetchError) {
    if (banner) banner.hidden = true;
    return;
  }
  if (!banner) {
    banner = document.createElement("div");
    banner.id = "qyListCacheBanner";
    banner.className = "qy-cache-banner";
    panel.insertBefore(banner, spotListEl);
    banner.addEventListener("click", (e) => {
      if (e.target.closest("[data-list-retry]")) {
        loadPublicSpots();
      }
    });
  }
  banner.hidden = false;
  if (listUsingCacheAt) {
    banner.innerHTML = `<span>网络或服务异常，当前展示本地缓存（更新于 ${escapeHTML(listUsingCacheAt)}）</span><button type="button" class="qy-cache-retry" data-list-retry="1">重试</button>`;
  } else {
    banner.innerHTML = `<span>${escapeHTML(listFetchError)}</span><button type="button" class="qy-cache-retry" data-list-retry="1">重试</button>`;
  }
}

async function loadMapSpots() {
  try {
    const response = await apiFetch(`${API_BASE}/spots?fields=map&limit=500`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const payload = await response.json();
    if (Array.isArray(payload.data)) {
      let rows = [...payload.data];
      const total = Number(payload.total || rows.length);
      const limit = Number(payload.limit || 500) || 500;
      let page = 2;
      while (rows.length < total && page <= 10) {
        const nextResp = await apiFetch(`${API_BASE}/spots?fields=map&limit=${limit}&page=${page}`);
        if (!nextResp.ok) break;
        const nextPayload = await nextResp.json();
        const more = Array.isArray(nextPayload.data) ? nextPayload.data : [];
        if (!more.length) break;
        rows.push(...more);
        page += 1;
      }
      state.mapSpots = dedupeSpotsById(rows);
      writeCache(MAP_CACHE_KEY, { data: state.mapSpots, savedAt: nowStamp() });
    }
  } catch {
    const cache = readCache(MAP_CACHE_KEY);
    if (Array.isArray(cache)) {
      state.mapSpots = dedupeSpotsById(cache);
    } else if (cache && Array.isArray(cache.data)) {
      state.mapSpots = dedupeSpotsById(cache.data);
    }
  }
  syncHomeSpotsToNative();
}

/* ---------------- 本机口袋（主站 与 Lumina 同行 共用）：收藏地点 / 私人地图 / 出行计划 ----------------
   数据存在原生 SharedPreferences("qy_store") 的 qy_pocket_v1（浏览器预览时退回 localStorage），
   两个 WebView 都读写同一份键，因此首页「收藏」与 Lumina 的私人地图里看到的是同一批地点。
   来源受限 WebMessage 通道为异步单通道：storeGet 读取原生注入的 window.__qyStoreCache（同步），
   storeSet 同时更新该缓存再经通道持久化；原生在数据变更时会重新注入缓存并通知另一端刷新。 */
const POCKET_KEY = "qy_pocket_v1";
function spotTagsArray(raw) {
  try {
    const list = typeof raw === "string" ? JSON.parse(raw) : Array.isArray(raw) ? raw : [];
    return list.map((tag) => String(tag));
  } catch { return []; }
}
function readPocket() {
  let raw = "";
  try { if (window.Android && typeof window.Android.storeGet === "function") raw = window.Android.storeGet(POCKET_KEY) || ""; } catch { /* 降级 localStorage */ }
  if (!raw) { try { raw = localStorage.getItem(POCKET_KEY) || ""; } catch { raw = ""; } }
  let pocket = null;
  try { pocket = raw ? JSON.parse(raw) : null; } catch { pocket = null; }
  if (!pocket || typeof pocket !== "object") pocket = {};
  pocket.favorites = Array.isArray(pocket.favorites) ? pocket.favorites : [];
  pocket.plans = Array.isArray(pocket.plans) ? pocket.plans : [];
  pocket.activePlanId = pocket.activePlanId || null;
  return pocket;
}
function writePocket(pocket) {
  const raw = JSON.stringify({
    favorites: pocket.favorites || [], plans: pocket.plans || [], activePlanId: pocket.activePlanId || null,
    draft: pocket.draft || [], draftName: pocket.draftName || "", draftDate: pocket.draftDate || ""
  });
  try { if (window.Android && typeof window.Android.storeSet === "function") window.Android.storeSet(POCKET_KEY, raw); } catch { /* 忽略 */ }
  try { localStorage.setItem(POCKET_KEY, raw); } catch { /* 存储不可用时忽略 */ }
}
// 把首页实时地图的社区点位同步给原生，Lumina 同行的「收藏地点」即可直接收藏它们
function syncHomeSpotsToNative() {
  try {
    if (!window.Android || typeof window.Android.setHomeSpots !== "function") return;
    const list = (state.mapSpots || [])
      .filter((spot) => spot && spot.name && Number.isFinite(Number(spot.lng)) && Number.isFinite(Number(spot.lat)))
      .slice(0, 300)
      .map((spot) => ({ id: spot.id, name: spot.name, lng: Number(spot.lng), lat: Number(spot.lat), address: spot.address || "", category: spot.category || "", tags: spotTagsArray(spot.tags) }));
    if (list.length) window.Android.setHomeSpots(JSON.stringify(list));
  } catch { /* 桥不可用时忽略 */ }
}
// 未登录时也能收藏地点：写入本机口袋 favorites（key 与 Lumina 一致：h + 点位 id）
function toggleLocalFavorite(spot) {
  const pocket = readPocket();
  const key = `h${spot.id}`;
  const index = pocket.favorites.findIndex((item) => String(item.key) === key);
  if (index >= 0) {
    pocket.favorites.splice(index, 1);
    writePocket(pocket);
    renderList();
    showToast(`已从「我的私人地图」取消收藏：${spot.name}`);
    return false;
  }
  pocket.favorites.unshift({ key, name: spot.name, lng: Number(spot.lng), lat: Number(spot.lat), address: spot.address || "", tags: spotTagsArray(spot.tags), source: "home", addedAt: Date.now() });
  writePocket(pocket);
  renderList();
  showToast(`已收藏到「我的私人地图」：${spot.name}`);
  return true;
}
// 原生通知口袋数据已有更新（另一端收藏 / 规划 / 记录计划后）：重绘列表使「已收藏」状态同步
window.QYRefreshPocket = function () {
  try { state.savedMapName = state.savedMapName || {}; renderList(); } catch { /* 忽略 */ }
};

// 列表使用后端真分页：只取当前页，分类与关键词交由后端过滤；主页按综合热度排序（点赞+点评+导航）
// 子标签筛选：再次点击同一标签或点筛选 chip 上的 × 取消；筛选后自动回到列表顶部
function setTagFilter(tag) {
  state.tagFilter = state.tagFilter === tag ? "" : tag;
  state.page = 1;
  updateTagFilterChip();
  renderSkeletonList();
  loadListPage();
  const panel = document.querySelector(".recent-panel");
  if (panel) panel.scrollIntoView({ behavior: "smooth", block: "start" });
}
function updateTagFilterChip() {
  const chip = document.querySelector("#tagFilterChip");
  if (!chip) return;
  chip.hidden = !state.tagFilter;
  const label = chip.querySelector(".tag-filter-label");
  if (label) label.textContent = state.tagFilter || "";
}

// 列表骨架屏：数据加载期间显示占位微光卡片，加载完成后被真实卡片替换
function renderSkeletonList() {
  const spotList = document.querySelector("#spotList");
  if (!spotList) return;
  spotList.innerHTML = Array.from({ length: 4 }, () =>
    '<div class="skeleton-card"><div class="sk sk-cover"></div><div class="sk sk-line w60"></div><div class="sk sk-line w40"></div><div class="sk sk-line w80"></div></div>').join("");
}

async function loadListPage() {
  const reqSeq = ++listLoadSeq;
  renderSkeletonList();
  const params = new URLSearchParams({ page: String(state.page), limit: String(state.pageSize), sort: "hot" });
  if (state.tagFilter) params.set("tag", state.tagFilter);
  if (state.filter !== "all") params.set("category", state.filter);
  if (state.query) params.set("q", state.query);
  try {
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timeoutId = setTimeout(() => { if (controller) controller.abort(); }, 12000);
    let response;
    try {
      response = await apiFetch(`${API_BASE}/spots?${params}`, controller ? { signal: controller.signal } : {});
    } finally {
      clearTimeout(timeoutId);
    }
    if (reqSeq !== listLoadSeq) return; // 防竞态：旧请求不覆盖新筛选条件
    if (!response.ok) {
      throw new Error(response.status >= 500 ? `服务暂时不可用（${response.status}）` : `请求失败（${response.status}）`);
    }
    const payload = await response.json();
    if (reqSeq !== listLoadSeq) return;
    if (!payload || !Array.isArray(payload.data)) {
      throw new Error("接口返回格式异常");
    }
    listFetchError = "";
    listUsingCacheAt = "";
    state.spots = dedupeSpotsById(payload.data);
    state.total = Number(payload.total || 0);
    if (state.page === 1 && state.filter === "all" && !state.query && !state.tagFilter) {
      writeCache(LIST_CACHE_KEY, { list: state.spots, total: state.total, savedAt: nowStamp() });
    }
    render();
  } catch (err) {
    if (reqSeq !== listLoadSeq) return;
    const isDefaultQuery = state.page === 1 && state.filter === "all" && !state.query && !state.tagFilter;
    const cache = isDefaultQuery ? readCache(LIST_CACHE_KEY) : null;
    if (cache && Array.isArray(cache.list) && cache.list.length > 0) {
      state.spots = dedupeSpotsById(cache.list);
      state.total = Number(cache.total || cache.list.length);
      listUsingCacheAt = cache.savedAt || lastSync || "本地历史记录";
      listFetchError = "";
    } else {
      state.spots = [];
      state.total = 0;
      listUsingCacheAt = "";
      listFetchError = (err && err.name === "AbortError")
        ? "地点加载超时，请检查网络连接后重试"
        : (navigator.onLine === false ? "当前无网络连接，无法获取地点数据" : (err && err.message ? `加载失败：${err.message}` : "地点列表加载失败，请稍后重试"));
    }
    render();
  }
}

async function refreshList() {
  if (state.myOnly) { render(); return; }
  await loadListPage();
}

async function loadPublicSpots() {
  renderSkeletonList();
  await Promise.all([loadMapSpots(), refreshList()]);
  if (!listFetchError && !listUsingCacheAt) {
    lastSync = nowStamp();
    localStorage.setItem(SYNC_KEY, lastSync);
  }
}

async function loadMySpots() {
  // 后端 /api/my-spots 按登录态（Authorization）识别用户，X-Owner-Token 仅作兼容保留，
  // 缺少 Authorization 会直接 401，导致「我的提交」始终加载失败
  const response = await fetch(`${API_BASE}/my-spots`, { headers: authHeaders({ "X-Owner-Token": ownerToken }) });
  if (!response.ok) throw new Error("无法加载我的提交");
  const payload = await response.json();
  return payload.data || [];
}

// 以广东金融学院（清远校区）为中心 20km 实时检索周边医院与铁路车站。
// 已于 2026-10-10 停用：这批点位已正式入库，页面统一以数据库为唯一数据源，避免出现重复点位。
const FACILITY_CENTER = { lng: 113.086781, lat: 23.717058 };
const FACILITY_RADIUS_METERS = 20000;
function loadNearbyFacilities() {
  AMap.plugin("AMap.PlaceSearch", () => {
    const search = new AMap.PlaceSearch({ pageSize: 25 });
    // 高德按关键词模糊匹配，会混入名字里带"高铁站"的酒店、充电站等，这里做过滤
    const STATION_NOISE = /酒店|宾馆|公寓|充电|超充|加油|停车场|停车楼|售票|代售|快递|物流|超市|便利店|餐厅|美食|小区|写字楼|汽车站|客运站|公交站|公交|收费|服务区|出入口|厕所|消防|派出所|警务|广场|公园|驿站|基站|泵站|电站|水站|垃圾站|门楼|工地/;
    const MEDICAL_NOISE = /药店|诊所|口腔|美容|宠物|足浴|按摩|停车|充电|超市|便利店|售票|殡仪|养老院|社区卫生|卫生室|服务站|消防|微型消防|派出所|警务|公交|地铁|垃圾站|泵站|电站/;
    // 严格只展示清城区的三甲医院，其余医院一律不收录
    const MEDICAL_WHITELIST = /清远市人民医院|广州中医药大学附属清远中医院/;
    // 用户指定的不展示车站
    const STATION_EXCLUDE = /银盏|龙塘|长隆/;
    // 同一家医院的门诊楼、服务点、康复中心等内部部门不算独立点位
    const MEDICAL_PART = /门诊楼|服务点|服务中心|康复|保健中心|体检|急诊|发热门诊|住院楼|医技楼|核酸|行政楼|出入口/;
    const medicalKeep = (poi) => {
      const name = String(poi.name || "");
      if (MEDICAL_NOISE.test(name) || MEDICAL_PART.test(name)) return false;
      return MEDICAL_WHITELIST.test(name);
    };
    const stationKeep = (poi) => {
      const name = String(poi.name || "");
      const type = `${poi.type || ""} ${poi.typecode || ""}`;
      if (STATION_EXCLUDE.test(name)) return false;
      if (STATION_NOISE.test(name) || STATION_NOISE.test(type)) return false;
      // 类型命中铁路/轨道设施即通过（地铁、磁浮旅游专线不算）；否则要求名称以"站"结尾
      if (/火车站|铁路|高铁|城铁|轻轨/.test(type)) return true;
      return /站$/.test(name);
    };
    // 高德会把一家医院拆成多条（住院大楼、耳鼻喉门诊、急诊、体检中心…），按医院主体归并为一条
    const hospitalGroup = new Map();
    const groupKeyOf = (name) => {
      const match = String(name).match(/^.*?(?:人民医院|中医院|妇幼保健院|中心医院|附属医院|医院)/);
      return match ? match[0].replace(/[·\s]/g, "") : String(name);
    };
    const tasks = [
      { keyword: "医院", category: "medical", keep: medicalKeep },
      { keyword: "人民医院", category: "medical", keep: medicalKeep },
      { keyword: "中医院", category: "medical", keep: medicalKeep },
      { keyword: "中心医院", category: "medical", keep: medicalKeep },
      { keyword: "妇幼保健院", category: "medical", keep: medicalKeep },
      { keyword: "高铁站", category: "transit", keep: stationKeep },
      { keyword: "火车站", category: "transit", keep: stationKeep },
      { keyword: "城轨站", category: "transit", keep: stationKeep }
    ];
    console.log("[facility] PlaceSearch 可用方法：", Object.getOwnPropertyNames(Object.getPrototypeOf(search)).filter((key) => key.startsWith("search")).join(","));
    const added = [];
    // 只与已核验过的点去重，避免未核验的默认演示点（如"清远市人民医院"）遮挡真实高德数据。
    const seen = new Set(state.spots.filter((spot) => spot.locationVerified !== false).map((spot) => `${spot.category}:${String(spot.name).replace(/[·\s]/g, "").toLowerCase()}`));
    let index = 0;
    // 串行检索：并发请求容易触发高德的 QPS 限流导致返回空
    const runNext = () => {
      if (index >= tasks.length) {
        // 归并后的医院：同一家只保留本体那条
        hospitalGroup.forEach((spot) => {
          // 归并后若代表条目仍带噪声后缀（如只剩"XX医院-微型消防站"），整组丢弃
          if (MEDICAL_NOISE.test(spot.name) || MEDICAL_PART.test(spot.name)) return;
          const key = `medical:${String(spot.name).replace(/[·\s]/g, "").toLowerCase()}`;
          if (seen.has(key)) return;
          seen.add(key);
          added.push({ ...spot, id: `facility-medical-${added.length + 1}` });
        });
        if (added.length) {
          nearbyFacilities = [...nearbyFacilities, ...added];
          state.spots.push(...added);
        }
        render();
        console.log(`[facility] 全部完成，共新增 ${added.length} 处`, added.map((spot) => `${spot.category}:${spot.name}`));
        return;
      }
      const task = tasks[index];
      index += 1;
      // 不同版本 SDK 的周边检索方法名不同，逐个兜底
      const runSearch = (callback) => {
        if (typeof search.searchNearBy === "function") {
          search.searchNearBy(task.keyword, [FACILITY_CENTER.lng, FACILITY_CENTER.lat], FACILITY_RADIUS_METERS, callback);
        } else if (typeof search.searchAround === "function") {
          search.searchAround(task.keyword, [FACILITY_CENTER.lng, FACILITY_CENTER.lat], FACILITY_RADIUS_METERS, callback);
        } else {
          search.search(task.keyword, callback);
        }
      };
      runSearch((status, result) => {
        const pois = status === "complete" ? result.poiList?.pois || [] : [];
        if (status !== "complete") console.log(`[facility] ${task.keyword} 检索未成功：${status}`, result?.info || "");
        let kept = 0;
        pois.forEach((poi) => {
          if (!poi.location) return;
          if (task.keep && !task.keep(poi)) return;
          const key = `${task.category}:${String(poi.name).replace(/[·\s]/g, "").toLowerCase()}`;
          if (seen.has(key)) return;
          const spot = {
            name: poi.name,
            address: poi.address || "",
            category: task.category,
            description: `${poi.level ? poi.level + " · " : ""}${poi.address ? "广东金融学院周边 20 公里内 · " + poi.address : "广东金融学院周边 20 公里内"}`,
            lat: poi.location.lat,
            lng: poi.location.lng,
            locationVerified: true,
            status: "approved"
          };
          if (task.category === "medical") {
            // 归并：保留名称最短的那条作为医院本体
            const groupKey = groupKeyOf(poi.name);
            const existing = hospitalGroup.get(groupKey);
            if (!existing || String(poi.name).length < String(existing.name).length) hospitalGroup.set(groupKey, spot);
            return;
          }
          seen.add(key);
          kept += 1;
          added.push({ ...spot, id: `facility-${task.category}-${added.length + 1}` });
        });
        console.log(`[facility] ${task.keyword}：高德返回 ${pois.length} 条，纳入 ${kept} 条`, pois.slice(0, 12).map((poi) => `${poi.name}|等级:${poi.level || "-"}|类型:${poi.type || "-"}`));
        runNext();
      });
    };
    runNext();
  });
}

function escapeHTML(value) {
  return String(value).replace(/[&<>'"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" }[character]));
}

function navigationURL(spot) {
  return `https://uri.amap.com/navigation?to=${spot.lng},${spot.lat},${encodeURIComponent(spot.name)}&mode=car&policy=1&src=qingyuan-map&coordinate=gaode&callnative=1`;
}

function markerIcon(category, highlighted = false) {
  const item = categories[category];
  return `<div class="marker-pin ${highlighted ? "is-highlight" : ""}" style="--marker-color:${item.color}"><span class="marker-pin-body"><iconify-icon icon="${item.icon}" inline></iconify-icon></span></div>`;
}

async function highlightSpots(ids, silentToast = false) {
  state.highlightIds = new Set(ids.map((item) => String(typeof item === "object" && item ? item.id : item)));
  state.filter = "all";
  state.query = "";
  state.page = 1;
  // 处于「我的提交」时：AI 推荐的社区点位不在本地点位集合里，直接筛会导致 targets 为空、小地图不渲染。
  // 因此先自动退出我的提交并恢复公开筛选，再以全量地图点位（mapSpots）匹配推荐坐标。
  if (state.myOnly) { state.myOnly = false; setMySpotsButton(false); }
  document.querySelector("#searchInput").value = "";
  refreshList();
  const source = state.mapSpots.length ? state.mapSpots : state.spots;
  const targets = source.filter((spot) => state.highlightIds.has(String(spot.id)) && spot.locationVerified !== false);
  if (!targets.length) return;
  if (hasMapReady()) {
    if (targets.length === 1) {
      map.setZoomAndCenter(16, [targets[0].lng, targets[0].lat]);
    } else {
      const lngs = targets.map((spot) => spot.lng);
      const lats = targets.map((spot) => spot.lat);
      map.setBounds(new AMap.Bounds(new AMap.LngLat(Math.min(...lngs), Math.min(...lats)), new AMap.LngLat(Math.max(...lngs), Math.max(...lats))));
    }
    if (!silentToast) showToast(`已在地图高亮 ${targets.length} 个推荐点位`);
  } else if (!silentToast) {
    showToast(`已匹配 ${targets.length} 个推荐点位（开启地图授权后可查看路线图）`);
  }
  drawRoute(targets.length >= 2 ? targets : []);
}

/* ---------------- 推荐路线：向导区下方可交互小地图（为路线编辑预留） ---------------- */
let routeOverlay = { polyline: null, badges: [], roadLines: [], straightLines: [], mainRoadLines: [], mainStraightLines: [], mainBadges: [] };
const routePlanTokens = { guide: 0, editor: 0, plan: 0, main: 0 };

// 清除主地图上的路线覆盖物（打开编辑器时让位给编辑 overlay，清除推荐时彻底移除）
function clearMainRouteOverlay() {
  if (routeOverlay.mainRoadLines?.length) { if (map) map.remove(routeOverlay.mainRoadLines); routeOverlay.mainRoadLines = []; }
  if (routeOverlay.mainStraightLines?.length) { if (map) map.remove(routeOverlay.mainStraightLines); routeOverlay.mainStraightLines = []; }
  if (routeOverlay.mainBadges?.length) { if (map) map.remove(routeOverlay.mainBadges); routeOverlay.mainBadges = []; }
}

function clearRoute() {
  routePlanTokens.guide += 1;
  routePlanTokens.main += 1;
  if (routeOverlay.polyline && guideMap) { guideMap.remove(routeOverlay.polyline); routeOverlay.polyline = null; }
  if (routeOverlay.roadLines?.length && guideMap) guideMap.remove(routeOverlay.roadLines);
  routeOverlay.roadLines = [];
  if (routeOverlay.straightLines?.length && guideMap) guideMap.remove(routeOverlay.straightLines);
  routeOverlay.straightLines = [];
  clearMainRouteOverlay();
  if (guideMap) routeOverlay.badges.forEach((badge) => guideMap.remove(badge));
  routeOverlay.badges = [];
  const container = document.querySelector("#guideMap");
  if (container) container.classList.remove("visible");
  const editorButton = document.querySelector("#routeEditorButton");
  if (editorButton) editorButton.hidden = true;
  const clearButton = document.querySelector("#clearRouteButton");
  const orderText = document.querySelector("#routeOrder");
  if (clearButton) clearButton.hidden = true;
  if (orderText) { orderText.hidden = true; orderText.textContent = ""; }
}

// 最近邻贪心：从第一个点出发依次连最近的未访问点，形成顺路的游览顺序（按实际球面距离，避免经纬度直接相减的偏差）
function orderRouteSpots(spots) {
  if (spots.length <= 2) return spots.slice();
  const remaining = spots.slice(1);
  const ordered = [spots[0]];
  let current = spots[0];
  while (remaining.length) {
    let bestIndex = 0;
    let bestDistance = Infinity;
    remaining.forEach((spot, index) => {
      const distance = spotDistanceMeters(current, spot);
      if (distance < bestDistance) { bestDistance = distance; bestIndex = index; }
    });
    current = remaining.splice(bestIndex, 1)[0];
    ordered.push(current);
  }
  return ordered;
}

/* ---------------- 路线贴合道路：高德驾车路径规划逐段取道路点串 ----------------
   相邻点位两两规划（2-10 个点即 1-9 次请求），任一段失败整体降级为直线虚线；
   token 防竞态：连续调序/重画时只保留最后一次规划结果 */
/* 相邻点位过近时驾车规划会返回 no_data（起终点几乎重合），直接直线连接；
   单段规划失败也不再拖垮整条线：失败段画短直线兜底，成功段照常贴合道路 */
const ROUTE_NEAR_METERS = 120;
function spotDistanceMeters(a, b) {
  const rad = Math.PI / 180;
  const x = (b.lng - a.lng) * rad * Math.cos(((a.lat + b.lat) / 2) * rad);
  const y = (b.lat - a.lat) * rad;
  return Math.sqrt(x * x + y * y) * 6371000;
}

async function planRouteLines(spots, token, tokenBox, channel, mode) {
  if (typeof window.AMap === "undefined" || !window.AMap) return null;
  // token 为本次规划的快照值，tokenBox[channel] 为该渠道当前值——不一致即被新的规划取代
  const isStale = () => token !== tokenBox[channel];
  const isWalk = mode === "walk";
  let planner = null;
  try {
    await new Promise((resolve) => AMap.plugin(isWalk ? "AMap.Walking" : "AMap.Driving", resolve));
    if (isStale()) return null;
    if (isWalk && typeof AMap.Walking === "function") {
      planner = new AMap.Walking({});
    } else {
      // 最短路程策略（最短距离路线，而非耗时优先），保证路线沿实际道路而非直线连接
      const policy = (window.AMap.DrivingPolicy && window.AMap.DrivingPolicy.LEAST_DISTANCE) || "LEAST_DISTANCE";
      planner = new AMap.Driving({ policy });
    }
  } catch (e) { return null; }
  const searchOnce = (a, b) => new Promise((resolve) => {
    try {
      planner.search(new AMap.LngLat(a.lng, a.lat), new AMap.LngLat(b.lng, b.lat), (status, result) => resolve({ status, result }));
    } catch (e) { resolve({ status: "error", result: null }); }
  });
  const roadPaths = [];
  const straightPaths = [];
  const legSummaries = [];
  for (let i = 0; i < spots.length - 1; i++) {
    const a = spots[i];
    const b = spots[i + 1];
    if (isStale()) return null;
    if (!isWalk && spotDistanceMeters(a, b) < ROUTE_NEAR_METERS) {
      straightPaths.push([[a.lng, a.lat], [b.lng, b.lat]]);
      legSummaries.push({ from: a.name, to: b.name, minutes: 2, meters: Math.round(spotDistanceMeters(a, b)), source: "near_straight" });
      continue;
    }
    let outcome = await searchOnce(a, b);
    if (isStale()) return null;
    // 单段偶发失败自动重试一次，尽量给出可行道路路线
    if (outcome.status !== "complete" || !outcome.result?.routes?.length) {
      outcome = await searchOnce(a, b);
      if (isStale()) return null;
    }
    if (outcome.status === "complete" && outcome.result?.routes?.length) {
      const route0 = outcome.result.routes[0];
      const path = [];
      (route0.steps || []).forEach((step) => { if (Array.isArray(step.path)) path.push(...step.path); });
      if (path.length) roadPaths.push(path);
      else straightPaths.push([[a.lng, a.lat], [b.lng, b.lat]]);
      legSummaries.push({
        from: a.name,
        to: b.name,
        minutes: Math.max(1, Math.round((Number(route0.time) || 0) / 60)),
        meters: Math.round(Number(route0.distance) || 0),
        source: isWalk ? "amap_walk" : "amap_drive"
      });
    } else {
      straightPaths.push([[a.lng, a.lat], [b.lng, b.lat]]);
      legSummaries.push({ from: a.name, to: b.name, minutes: null, meters: Math.round(spotDistanceMeters(a, b)), source: "estimated_fallback" });
    }
  }
  return { roadPaths, straightPaths, legSummaries, mode: isWalk ? "walk" : "drive" };
}

function addRoadPolylines(targetMap, segments, color, zIndex) {
  if (!targetMap || typeof window.AMap === "undefined") return [];
  const polylines = segments.map((path) => new AMap.Polyline({ path, strokeColor: color, strokeWeight: 6, strokeOpacity: .9, showDir: true, lineJoin: "round", zIndex }));
  targetMap.add(polylines);
  return polylines;
}

// 私人地图「顺路规划」→ 切到首页实时地图，并放大框住这条私人路线
async function openPrivateRouteOnHomeMap(ordered, activeMap) {
  try { if (window.QYShell && typeof window.QYShell.go === "function") window.QYShell.go("map"); } catch (e) { /* 忽略 */ }
  showToast("已在实时地图放大显示这张私人地图的路线");
  const fit = () => {
    try {
      activeMap.resize();
      const marks = (routeOverlay.mainBadges || []).length
        ? routeOverlay.mainBadges
        : [...(routeOverlay.mainRoadLines || []), ...(routeOverlay.mainStraightLines || [])];
      if (marks.length) activeMap.setFitView(marks, false, [70, 100, 80, 150], 13);
      else if (ordered && ordered.length) activeMap.setFitView(null, false, [70, 100, 80, 150], 13);
    } catch (e) { /* 忽略 */ }
  };
  fit();
  setTimeout(fit, 240);
  setTimeout(fit, 640);
  // 贴路实线规划完成后路线可能沿道路弯曲，再框一次确保整条道路路线都在视野内
  try {
    await activeRoutePlan;
    fit();
    setTimeout(fit, 320);
  } catch (e) { /* 忽略 */ }
}

let activeRoutePlan = Promise.resolve();
// 只在首页主地图上规划并绘制贴路实线（向导小地图不可见时使用，例如私人地图「顺路规划」）
async function renderMainRouteRoads(ordered) {
  if (!hasMapReady() || !Array.isArray(ordered) || ordered.length < 2) return;
  const token = ++routePlanTokens.main;
  const lines = await planRouteLines(ordered, token, routePlanTokens, "main");
  if (token !== routePlanTokens.main || !lines || !hasMapReady()) return;
  if (!Array.isArray(guideRouteOrdered) || guideRouteOrdered.length < 2) return;
  clearMainRouteOverlay();
  routeOverlay.mainRoadLines = addRoadPolylines(map, lines.roadPaths, "#1B5E55", 85);
  routeOverlay.mainStraightLines = lines.straightPaths.map((seg) => new AMap.Polyline({ path: seg, strokeColor: "#2F80ED", strokeWeight: 6, strokeOpacity: 0.85, strokeStyle: "dashed", showDir: true, zIndex: 85 }));
  if (routeOverlay.mainStraightLines.length) map.add(routeOverlay.mainStraightLines);
  routeOverlay.mainBadges = ordered.map((spot, index) => {
    const marker = new AMap.Marker({ position: [spot.lng, spot.lat], content: `<div class="route-badge">${index + 1}</div>`, offset: new AMap.Pixel(-13, -40), zIndex: 115 });
    map.add(marker);
    return marker;
  });
}

async function drawRoute(spots) {
  clearRoute();
  if (!Array.isArray(spots) || spots.length < 2) {
    guideRouteInput = [];
    guideRouteOrdered = [];
    activeRoutePlan = Promise.resolve();
    return;
  }
  const ordered = orderRouteSpots(spots);
  guideRouteInput = spots.slice();
  guideRouteOrdered = ordered;
  const orderText = document.querySelector("#routeOrder");
  if (orderText) { orderText.hidden = false; orderText.innerHTML = `<iconify-icon icon="ph:compass" inline></iconify-icon> 推荐路线：${ordered.map((spot, index) => `${index + 1}. ${escapeHTML(spot.name)}`).join(" → ")}`; }
  const clearButton = document.querySelector("#clearRouteButton");
  if (clearButton) clearButton.hidden = false;
  const editorButton = document.querySelector("#routeEditorButton");
  if (editorButton) editorButton.hidden = false;
  // 主地图先画占位虚线与序号（与向导页是否可见无关：私人地图「顺路规划」在 map 视图也走这里）
  paintMainRouteOverlay(ordered);
  if (typeof window.AMap === "undefined" || !window.AMap) return;
  const container = document.querySelector("#guideMap");
  if (container) container.classList.add("visible");
  // 关键修复：向导页当前不可见（首屏恢复草稿 / 私人地图顺路规划 / 从其它视图触发 AI 推荐 / 切换动画中）时，
  // 只在首页主地图上请求贴路实线并在完成后替换占位虚线，等视图切到 guide 后由 QYGuideMapRefresh 再补小地图
  if (!guidePanelVisible()) {
    activeRoutePlan = renderMainRouteRoads(ordered);
    return activeRoutePlan;
  }
  routePlanTokens.main += 1;
  activeRoutePlan = renderGuideRoute();
  return activeRoutePlan;
}

function paintMainRouteOverlay(ordered) {
  clearMainRouteOverlay();
  if (!hasMapReady() || !ordered || ordered.length < 2) return;
  const path = ordered.map((spot) => [spot.lng, spot.lat]);
  routeOverlay.mainStraightLines = [new AMap.Polyline({ path, strokeColor: "#2F80ED", strokeWeight: 6, strokeOpacity: 0.85, strokeStyle: "dashed", showDir: true, zIndex: 85 })];
  map.add(routeOverlay.mainStraightLines);
  routeOverlay.mainBadges = ordered.map((spot, index) => {
    const marker = new AMap.Marker({ position: [spot.lng, spot.lat], content: `<div class="route-badge">${index + 1}</div>`, offset: new AMap.Pixel(-13, -40), zIndex: 115 });
    map.add(marker);
    return marker;
  });
}

async function renderGuideRoute() {
  const ordered = guideRouteOrdered;
  if (!Array.isArray(ordered) || ordered.length < 2) return;
  if (!guidePanelVisible()) return;
  const gm = ensureGuideMap();
  if (!gm) return;
  const container = document.querySelector("#guideMap");
  const path = ordered.map((spot) => [spot.lng, spot.lat]);
  const planToken = ++routePlanTokens.guide;
  const isStale = () => planToken !== routePlanTokens.guide;
  // 路线画在向导区小地图上：先以直线虚线占位，随后尝试替换为贴合道路的实线
  routeOverlay.polyline = new AMap.Polyline({ path, strokeColor: "#2F80ED", strokeWeight: 5, strokeOpacity: 0.85, strokeStyle: "dashed", showDir: true, zIndex: 80 });
  gm.add(routeOverlay.polyline);
  ordered.forEach((spot, index) => {
    const badge = new AMap.Marker({ position: [spot.lng, spot.lat], content: `<div class="route-badge">${index + 1}</div>`, offset: new AMap.Pixel(-13, -40), zIndex: 110 });
    gm.add(badge);
    routeOverlay.badges.push(badge);
  });
  try { gm.setFitView(null, false, [40, 40, 40, 40]); } catch (e) { /* 忽略 */ }
  // 主地图投影先保持占位虚线（稍后与向导小地图一起替换为贴路实线）
  paintMainRouteOverlay(ordered);
  // 强制首次绘制：高德在尺寸未变化时会跳过重绘，轻推 1px 再还原可立刻触发绘制；
  // 视图切换动画（.28s）期间容器尺寸可能还在变化，动画结束后再补一次 resize + fitView
  const nudgeRepaint = () => {
    if (isStale() || !guidePanelVisible()) return;
    window.dispatchEvent(new Event("resize"));
    if (container) {
      container.style.height = "301px";
      requestAnimationFrame(() => {
        if (!container) return;
        container.style.height = "";
        syncGuideMapSize(true);
      });
    }
  };
  nudgeRepaint();
  const timerA = setTimeout(nudgeRepaint, 100);
  const timerB = setTimeout(() => { if (!isStale() && guidePanelVisible()) { nudgeRepaint(); try { gm.setFitView(null, false, [40, 40, 40, 40]); } catch (e) { /* 忽略 */ } } }, 420);
  const lines = await planRouteLines(ordered, planToken, routePlanTokens, "guide");
  clearTimeout(timerA);
  clearTimeout(timerB);
  if (isStale() || !lines || !guideMap) return;
  if (routeOverlay.polyline) { gm.remove(routeOverlay.polyline); routeOverlay.polyline = null; }
  routeOverlay.roadLines = addRoadPolylines(gm, lines.roadPaths, "#1B5E55", 80);
  routeOverlay.straightLines = lines.straightPaths.map((seg) => new AMap.Polyline({ path: seg, strokeColor: "#1B5E55", strokeWeight: 5, strokeOpacity: 0.85, strokeStyle: "dashed", showDir: true, zIndex: 80 }));
  if (routeOverlay.straightLines.length) gm.add(routeOverlay.straightLines);
  try { gm.setFitView(null, false, [40, 40, 40, 40]); } catch (e) { /* 忽略 */ }
  if (hasMapReady()) {
    clearMainRouteOverlay();
    routeOverlay.mainRoadLines = addRoadPolylines(map, lines.roadPaths, "#1B5E55", 85);
    routeOverlay.mainStraightLines = lines.straightPaths.map((seg) => new AMap.Polyline({ path: seg, strokeColor: "#2F80ED", strokeWeight: 6, strokeOpacity: 0.85, strokeStyle: "dashed", showDir: true, zIndex: 85 }));
    if (routeOverlay.mainStraightLines.length) map.add(routeOverlay.mainStraightLines);
  }
}

// 视图切到「Lumina 推荐」/ 地图脚本刚就绪时调用：在可见容器里重绘或补绘向导路线，并校正地图尺寸
window.QYGuideMapRefresh = function () {
  if (typeof document === "undefined" || !document.body) return;
  if (document.body.getAttribute("data-qy-view") !== "guide") return;
  if (guideRouteInput.length >= 2) {
    if (typeof window.AMap === "undefined" || !window.AMap) return;
    drawRoute(guideRouteInput);
    return;
  }
  syncGuideMapSize(true);
};

// 容器从隐藏变为可见 / 尺寸变化时自动校正（覆盖系统栏、横竖屏、页面动画结束等情形）
if (typeof ResizeObserver === "function") {
  const guideEl = document.querySelector("#guideMap");
  if (guideEl) {
    let guideResizeTimer = null;
    const observer = new ResizeObserver(() => {
      if (guideResizeTimer) clearTimeout(guideResizeTimer);
      guideResizeTimer = setTimeout(() => {
        guideResizeTimer = null;
        if (!guidePanelVisible()) return;
        const w = guideEl.clientWidth, h = guideEl.clientHeight;
        if (!guideMap) {
          if (guideRouteInput.length >= 2 && typeof window.AMap !== "undefined" && window.AMap) window.QYGuideMapRefresh();
          return;
        }
        if (w > 0 && h > 0 && (w !== guideMapSize.w || h !== guideMapSize.h)) syncGuideMapSize(true);
      }, 140);
    });
    try { observer.observe(guideEl); } catch (e) { /* 忽略 */ }
  }
}

document.querySelector("#clearRouteButton").addEventListener("click", () => {
  // 向导区「清除推荐路线」与首页实时地图的「清除路线」共用同一套清理逻辑
  clearAllHomeRoutes();
  refreshList();
  showToast("已清除推荐路线");
});
// 筛选状态 chip：点击取消子标签筛选
document.querySelector("#tagFilterChip").addEventListener("click", () => setTagFilter(""));

/* Lumina（节庆版）固定形象，无版本切换 */

/* ---------------- 推荐路线暂存 + 路线编辑器（主地图大画布上调整顺序/增删点位） ---------------- */
const ROUTE_DRAFT_KEY = "qingyuan-route-draft";
const routeEditorPanel = document.querySelector("#routeEditorPanel");
let routeEditor = { spots: [], polyline: null, markers: [], roadLines: [], straightLines: [] };

function readRouteDraft() { try { return JSON.parse(localStorage.getItem(ROUTE_DRAFT_KEY)) || null; } catch { return null; } }
function writeRouteDraft(draft) { try { localStorage.setItem(ROUTE_DRAFT_KEY, JSON.stringify(draft)); } catch { /* 存储不可用时忽略 */ } }
function clearRouteDraft() { localStorage.removeItem(ROUTE_DRAFT_KEY); }

async function drawRouteEditorOverlay() {
  if (routeEditor.polyline) { if (map) map.remove(routeEditor.polyline); routeEditor.polyline = null; }
  if (routeEditor.roadLines?.length) { if (map) map.remove(routeEditor.roadLines); routeEditor.roadLines = []; }
  if (routeEditor.straightLines?.length) { if (map) map.remove(routeEditor.straightLines); routeEditor.straightLines = []; }
  routeEditor.markers.forEach((marker) => { if (map) map.remove(marker); });
  routeEditor.markers = [];
  if (routeEditor.spots.length < 2 || !hasMapReady()) return;
  const planToken = ++routePlanTokens.editor;
  // 先以直线占位（调序立即有反馈），随后替换为贴合道路的实线
  routeEditor.polyline = new AMap.Polyline({ path: routeEditor.spots.map((spot) => [spot.lng, spot.lat]), strokeColor: "#E67E22", strokeWeight: 6, strokeOpacity: .9, showDir: true, zIndex: 90 });
  map.add(routeEditor.polyline);
  routeEditor.spots.forEach((spot, index) => {
    const marker = new AMap.Marker({ position: [spot.lng, spot.lat], content: `<div class="route-badge">${index + 1}</div>`, offset: new AMap.Pixel(-13, -40), zIndex: 120 });
    map.add(marker);
    routeEditor.markers.push(marker);
  });
  const lines = await planRouteLines(routeEditor.spots, planToken, routePlanTokens, "editor");
  if (lines && hasMapReady()) {
    if (routeEditor.polyline) { map.remove(routeEditor.polyline); routeEditor.polyline = null; }
    routeEditor.roadLines = addRoadPolylines(map, lines.roadPaths, "#E67E22", 90);
    routeEditor.straightLines = lines.straightPaths.map((path) => new AMap.Polyline({ path, strokeColor: "#E67E22", strokeWeight: 6, strokeOpacity: .9, strokeStyle: "dashed", showDir: true, zIndex: 90 }));
    if (routeEditor.straightLines.length) map.add(routeEditor.straightLines);
  }
}

function renderRouteEditor() {
  const list = document.querySelector("#routeEditorList");
  list.innerHTML = routeEditor.spots.map((spot, index) => `<div class="private-map-spot"><div class="private-map-spot-info"><strong>${index + 1}. ${escapeHTML(spot.name)}</strong><span>${escapeHTML(spot.address || "")}</span></div><span class="card-actions"><button class="text-button re-up" data-index="${index}" type="button" ${index === 0 ? "disabled" : ""}>↑</button><button class="text-button re-down" data-index="${index}" type="button" ${index === routeEditor.spots.length - 1 ? "disabled" : ""}>↓</button><button class="remove-map-spot re-remove" data-index="${index}" type="button">移除</button></span></div>`).join("");
  list.querySelectorAll(".re-up").forEach((button) => button.addEventListener("click", () => {
    const index = Number(button.dataset.index);
    [routeEditor.spots[index - 1], routeEditor.spots[index]] = [routeEditor.spots[index], routeEditor.spots[index - 1]];
    renderRouteEditor();
    drawRouteEditorOverlay();
    drawRoute(routeEditor.spots); // 实时同步向导区小地图（顺序与路线形状所见即所得）
  }));
  list.querySelectorAll(".re-down").forEach((button) => button.addEventListener("click", () => {
    const index = Number(button.dataset.index);
    [routeEditor.spots[index + 1], routeEditor.spots[index]] = [routeEditor.spots[index], routeEditor.spots[index + 1]];
    renderRouteEditor();
    drawRouteEditorOverlay();
    drawRoute(routeEditor.spots);
  }));
  list.querySelectorAll(".re-remove").forEach((button) => button.addEventListener("click", () => {
    routeEditor.spots.splice(Number(button.dataset.index), 1);
    renderRouteEditor();
    drawRouteEditorOverlay();
    drawRoute(routeEditor.spots);
  }));
  // 可添加的点位：全部图钉数据中不在当前路线的
  const candidates = state.mapSpots.filter((spot) => !routeEditor.spots.some((item) => String(item.id) === String(spot.id)));
  const addSelect = document.querySelector("#routeEditorAddSelect");
  addSelect.innerHTML = candidates.map((spot) => `<option value="${spot.id}">${escapeHTML(spot.name)}</option>`).join("") || '<option value="">没有更多可添加的点位</option>';
  addSelect.disabled = !candidates.length;
  document.querySelector("#saveRouteEditorButton").disabled = routeEditor.spots.length < 2;
}

function closeRouteEditor() {
  if (routeEditor.polyline) { if (map) map.remove(routeEditor.polyline); routeEditor.polyline = null; }
  if (routeEditor.roadLines?.length) { if (map) map.remove(routeEditor.roadLines); routeEditor.roadLines = []; }
  if (routeEditor.straightLines?.length) { if (map) map.remove(routeEditor.straightLines); routeEditor.straightLines = []; }
  routeEditor.markers.forEach((marker) => { if (map) map.remove(marker); });
  routeEditor.markers = [];
  routeEditorPanel.hidden = true;
  if (detailPanel.hidden) introPanel.hidden = false;
  drawRoute(routeEditor.spots);
  const orderText = document.querySelector("#routeOrder");
  if (orderText && !orderText.hidden) orderText.scrollIntoView({ behavior: "smooth", block: "center" });
  renderMarkers();
}

document.querySelector("#routeEditorButton").addEventListener("click", async () => {
  const draft = readRouteDraft();
  const ids = draft?.spotIds?.length ? draft.spotIds : [...state.highlightIds];
  const spots = ids.map((id) => findSpotAnywhere(id)).filter(Boolean);
  if (spots.length < 2) { showToast("请先用 AI 推荐生成一条路线"); return; }
  await requireMainMap(true);
  routeEditor.spots = orderRouteSpots(spots);
  introPanel.hidden = true;
  detailPanel.hidden = true;
  routeEditorPanel.hidden = false;
  clearMainRouteOverlay();
  routeEditorPanel.scrollIntoView({ behavior: "smooth", block: "start" });
  renderRouteEditor();
  drawRouteEditorOverlay();
});
document.querySelector("#closeRouteEditorButton").addEventListener("click", closeRouteEditor);
document.querySelector("#routeEditorAddButton").addEventListener("click", () => {
  const addSelect = document.querySelector("#routeEditorAddSelect");
  if (!addSelect.value) return;
  const spot = findSpotAnywhere(addSelect.value);
  if (!spot) return;
  routeEditor.spots.push(spot);
  renderRouteEditor();
  drawRouteEditorOverlay();
  drawRoute(routeEditor.spots);
});
document.querySelector("#saveRouteEditorButton").addEventListener("click", () => {
  const draft = readRouteDraft() || {};
  draft.spotIds = routeEditor.spots.map((spot) => spot.id);
  draft.savedAt = new Date().toISOString();
  writeRouteDraft(draft);
  drawRoute(routeEditor.spots);
  closeRouteEditor();
  showToast("路线已保存，刷新后也会保留");
});

// 恢复上次的推荐路线草稿：页面加载后等图钉数据就绪，再高亮并画线（刷新不丢内容）
(function restoreRouteDraft() {
  const draft = readRouteDraft();
  if (!draft) return;
  if (draft.prompt) document.querySelector("#recommendInput").value = draft.prompt;
  if (draft.resultText) document.querySelector("#recommendResult").textContent = draft.resultText;
  const ids = draft.spotIds || [];
  if (ids.length < 2) return;
  const waitAndRestore = (tries) => {
    const targets = ids.map((id) => findSpotAnywhere(id)).filter(Boolean);
    if (targets.length >= 2) {
      highlightSpots(targets, true);
      showToast("已恢复上次的推荐路线");
    } else if (tries > 0) setTimeout(() => waitAndRestore(tries - 1), 500);
  };
  waitAndRestore(20);
})();

// 地图图钉的数据源：公开模式用轻量全量数据，我的提交模式用本地列表
function visibleSpots() {
  const source = state.myOnly ? state.spots : state.mapSpots;
  return source.filter((spot) => {
    const matchesCategory = state.filter === "all" || spot.category === state.filter;
    const searchText = `${spot.name} ${spot.description || ""}`.toLowerCase();
    return (state.myOnly || spot.status !== "pending") && spot.locationVerified !== false && matchesCategory && searchText.includes(state.query.toLowerCase());
  });
}

function renderFilters() {
  const container = document.querySelector("#categoryFilters");
  container.innerHTML = Object.entries(categories).map(([key, item]) => `<button class="filter-chip ${state.filter === key ? "active" : ""}" data-filter="${key}" type="button"><span class="chip-dot" style="--chip-color:${item.color}"></span>${item.label}</button>`).join("");
  container.querySelectorAll("button").forEach((button) => button.addEventListener("click", () => { state.filter = button.dataset.filter; state.page = 1; refreshList(); }));

  const hotCats = document.querySelector("#qyHotCats");
  if (hotCats) {
    hotCats.innerHTML = Object.entries(categories).map(([key, item]) => `<button class="qy-hot-cat${state.filter === key ? " is-active" : ""}" data-filter="${key}" type="button" role="tab" aria-selected="${state.filter === key ? "true" : "false"}">${item.label}</button>`).join("");
    hotCats.querySelectorAll("button").forEach((button) => button.addEventListener("click", () => { state.filter = button.dataset.filter; state.page = 1; refreshList(); }));
  }
}

// 地图弹窗模板：封面 + 名称 + 分类 + 子标签 + 导航 + 位置纠偏 + 简介
// （评分与点评已随「点图钉开详情」联动，不再在弹窗里重复展示入口）
function popupContentHTML(spot) {
  const item = categories[spot.category];
  const image = spot.image_url ? `<img src="${escapeHTML(spot.image_url)}" alt="${escapeHTML(spot.name)}">` : "";
  const address = escapeHTML(spot.address || "地图上的目的地");
  const description = escapeHTML(spot.description || "");
  const tagLine = parseSpotTagsClient(spot.tags);
  return `<div class="popup-content">${image}<strong>${escapeHTML(spot.name)}</strong><small style="color:${item.color}">${item.label}</small>${tagLine ? `<div class="spot-tags">${tagLine}</div>` : ""}<a class="navigate-link" href="${navigationURL(spot)}" target="_blank" rel="noopener" data-nav-id="${spot.id}"><iconify-icon icon="ph:navigation-arrow" inline></iconify-icon> ${address} · 导航</a><button class="correction-link" data-correct-id="${spot.id}" type="button"><iconify-icon icon="ph:map-pin" inline></iconify-icon> 位置纠偏</button><p>${description}</p></div>`;
}

// 客户端子标签解析：后端 tags 是 JSON 数组字符串，解析失败返回空；
// 渲染为可点击按钮（点击按该子标签筛选列表）
function parseSpotTagsClient(raw) {
  try {
    const list = typeof raw === "string" ? JSON.parse(raw) : Array.isArray(raw) ? raw : [];
    return list.map((tag) => `<button type="button" class="tag-chip" data-tag-filter="${escapeHTML(String(tag))}" title="点击筛选同类地点">${escapeHTML(String(tag))}</button>`).join("");
  } catch { return ""; }
}

function renderMarkers() {
  state.markers.forEach((marker) => { try { marker.setMap(null); } catch (e) { } });
  state.markers = [];
  if (!hasMapReady()) return;
  state.markers = visibleSpots().map((spot) => {
    const marker = new AMap.Marker({ position: [spot.lng, spot.lat], content: markerIcon(spot.category, state.highlightIds.has(String(spot.id))), offset: new AMap.Pixel(-16, -41), title: spot.name });
    marker.__qySpotId = String(spot.id);
    marker.setMap(map);
    marker.on("click", () => openSpotDetail(spot.id, true));
    return marker;
  });
}

// 按点位 id 找到实时地图上与之对应的那颗原有图钉（名称可能重名，优先用 id 精确匹配）
function markerForSpot(spot) {
  return state.markers.find((marker) => String(marker.__qySpotId) === String(spot.id))
    || state.markers.find((marker) => marker.getTitle() === spot.name)
    || null;
}

// 同一时间只保留一个点位信息窗，避免连续定位时多个弹窗叠在一起
let spotInfoWindow = null;
function closeSpotInfoWindow() {
  if (spotInfoWindow) {
    try { spotInfoWindow.close(); } catch (e) { /* 已随地图关闭 */ }
    spotInfoWindow = null;
  }
}

// 在主地图上弹出指定点位的信息窗（内容含评分 / 导航 / 纠偏；照片展示在左侧详情轮播）
function showSpotInfoWindow(spot) {
  if (!hasMapReady()) return null;
  const marker = markerForSpot(spot);
  if (!marker) return null;
  closeSpotInfoWindow();
  spotInfoWindow = new AMap.InfoWindow({ content: popupContentHTML(spot), offset: new AMap.Pixel(0, -35), closeWhenClickMap: true });
  spotInfoWindow.open(map, marker.getPosition());
  return spotInfoWindow;
}

/* 地址链接站内定位：切到「首页 → 实时地图」，缩放到该点位，
   高亮并弹出实时地图原有的那颗图钉（图钉被筛选隐藏时先自动还原筛选） */
let mapFocusSeq = 0;
async function focusSpotOnMap(spotId) {
  const spot = findSpotAnywhere(spotId);
  const lat = Number(spot && spot.lat);
  const lng = Number(spot && spot.lng);
  if (!spot || !Number.isFinite(lat) || !Number.isFinite(lng)) {
    showToast("该地点暂未标注坐标");
    return false;
  }
  const activeMap = await requireMainMap(true);
  if (!activeMap) {
    if (window.QYShell && typeof window.QYShell.go === "function") window.QYShell.go("map");
    showToast("开启地图授权后即可在地图定位该地点");
    return false;
  }
  if (detailPanel && !detailPanel.hidden) hideDetailPanel();
  if (!visibleSpots().some((item) => String(item.id) === String(spot.id))) {
    if (state.myOnly) {
      state.myOnly = false;
      setMySpotsButton(false);
    }
    state.filter = "all";
    state.query = "";
    state.tagFilter = "";
    const search = document.querySelector("#searchInput");
    if (search) search.value = "";
    state.page = 1;
    updateTagFilterChip();
    refreshList();
  }
  state.highlightIds = new Set([String(spot.id)]);
  renderMarkers();
  if (window.QYShell && typeof window.QYShell.go === "function") window.QYShell.go("map");
  else document.body.setAttribute("data-qy-view", "map");

  const seq = ++mapFocusSeq;
  const center = () => {
    if (!hasMapReady()) return;
    try { map.resize(); } catch (e) { }
    map.setZoomAndCenter(16, [lng, lat], true);
  };
  center();
  const marker = markerForSpot(spot);
  if (marker) {
    showSpotInfoWindow(spot);
  } else {
    closeSpotInfoWindow();
    spotInfoWindow = new AMap.InfoWindow({ content: popupContentHTML(spot), offset: new AMap.Pixel(0, -12), closeWhenClickMap: true });
    spotInfoWindow.open(map, [lng, lat]);
  }
  setTimeout(() => {
    if (seq !== mapFocusSeq || !hasMapReady()) return;
    try { map.resize(); } catch (e) { }
    map.setZoomAndCenter(16, [lng, lat], true);
  }, 180);
  showToast(`已定位到「${spot.name}」`);
  return true;
}

function renderList() {
  // 公开模式：state.spots 已是后端返回的当前页数据；我的提交模式仍按本地切片
  const totalCount = state.myOnly ? state.spots.length : state.total;
  const localFavIds = new Set(readPocket().favorites.map((item) => String(item.key)));
  const totalPages = Math.max(1, Math.ceil(totalCount / state.pageSize));
  state.page = Math.min(Math.max(1, state.page), totalPages);
  const list = state.myOnly ? state.spots.slice((state.page - 1) * state.pageSize, state.page * state.pageSize) : state.spots;
  // 主页为热门榜：第 1 名领衔封面大卡 + 第 2 名起紧凑横排热榜卡（完整保留点赞/收藏/导航/更多操作）
  const CAT_PLACEHOLDERS = {
    scenic: "assets/cat-scenic.jpg",
    food: "assets/cat-food.jpg",
    shopping: "assets/cat-shopping.svg",
    medical: "assets/cat-medical.svg",
    school: "assets/cat-school.svg",
    transit: "assets/cat-transit.svg"
  };
  const cardHTML = (spot, idx) => {
    const item = categories[spot.category] || { label: "地点", color: "#1b5e55" };
    const likeCount = state.likes[spot.id] ?? spot.likes ?? 0;
    const liked = spot.liked === true;
    const rankNum = (state.page - 1) * state.pageSize + idx + 1;
    const rankStr = rankNum < 10 ? `0${rankNum}` : String(rankNum);
    const isTop1 = idx === 0 && state.page === 1 && !state.myOnly;
    const fallbackCover = CAT_PLACEHOLDERS[spot.category] || CAT_PLACEHOLDERS.scenic;
    const coverSrc = escapeHTML(spot.image_url || fallbackCover);

    const editButton = spot.isOwner ? `<button class="edit-button" data-edit-id="${spot.id}" type="button">编辑分类 / 配图</button>` : (state.currentUser ? `<button class="edit-button" data-edit-id="${spot.id}" type="button">补图</button>` : "");
    const deleteButton = spot.isOwner ? `<button class="delete-button" data-delete-id="${spot.id}" type="button">删除地点</button>` : "";
    const savedName = state.savedMapName[String(spot.id)] || (localFavIds.has(`h${spot.id}`) ? "我的私人地图" : "");
    const saveButton = !state.myOnly ? `<button class="save-map-button qy-hot-save${savedName ? " saved" : ""}" data-map-spot-id="${spot.id}" type="button" ${savedName ? `title="已收藏到：${escapeHTML(savedName)}，点击可取消或换一张地图"` : ""}>${savedName ? "已收藏" : "收藏"}</button>` : "";
    const reportButton = !state.myOnly ? `<button class="report-button" data-report-id="${spot.id}" type="button">举报</button>` : "";
    const moreItems = [editButton, reportButton, deleteButton].filter(Boolean);
    const moreMenu = moreItems.length ? `<span class="more-menu-wrap"><button class="more-button" type="button" aria-label="更多操作">⋯</button><span class="more-menu">${moreItems.join("")}</span></span>` : "";
    const pendingTag = spot.status === "pending" ? `<span class="pending-tag">待审核</span>` : "";

    const rawAddr = String(spot.address || "").trim();
    const cleanAddr = rawAddr && rawAddr !== item.label ? rawAddr : "";
    const metaSub = cleanAddr ? `${item.label} · ${cleanAddr}` : item.label;
    const hasRating = Number(spot.review_count || 0) > 0 && Number(spot.avg_rating || 0) > 0;
    const hotScoreVal = Number.isFinite(Number(spot.hot_score)) && Number(spot.hot_score) > 0 ? Number(spot.hot_score) : 0;
    const rightBadge = hasRating ? `${Number(spot.avg_rating).toFixed(1)} ★` : (hotScoreVal > 0 ? `热度 ${hotScoreVal}` : "");
    const descText = String(spot.description || "").trim();
    const heartSvg = liked
      ? '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 21s-7-4.5-9.5-8.5C.5 9 2.5 5 6.5 5c2.2 0 4 1.3 5.5 3 1.5-1.7 3.3-3 5.5-3 4 0 6 4 4 7.5C19 16.5 12 21 12 21z"/></svg>'
      : '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 20.5s-6.8-4.4-9.1-8.2C1.2 9.1 3 5.4 6.7 5.4c2.1 0 3.8 1.2 5.3 2.9 1.5-1.7 3.2-2.9 5.3-2.9 3.7 0 5.5 3.7 3.8 6.9-2.3 3.8-9.1 8.2-9.1 8.2z"/></svg>';

    if (isTop1) {
      const spotTags = parseSpotTagsClient(spot.tags);
      const top1Badge = hotScoreVal > 0 ? `NO.1 · 热度 ${hotScoreVal}` : "NO.1 · 热门榜首";
      return `<article class="spot-card qy-hot-top1" data-lat="${spot.lat}" data-lng="${spot.lng}" data-spot-id="${spot.id}">
        <div class="qy-top1-media">
          <img class="spot-cover${spot.image_url ? "" : " is-placeholder"}" src="${coverSrc}" alt="${escapeHTML(spot.name)}" loading="lazy">
          <span class="qy-rank-badge">${top1Badge}</span>
          <span class="qy-top1-cat">${escapeHTML(item.label)}</span>
          ${hasRating ? `<span class="qy-top1-score">${Number(spot.avg_rating).toFixed(1)} ★</span>` : ""}
        </div>
        <div class="qy-top1-body">
          <div class="qy-top1-head">
            <h3>${escapeHTML(spot.name)}${pendingTag}</h3>
            ${spotTags ? `<div class="spot-tags qy-top1-tags">${spotTags}</div>` : ""}
          </div>
          ${cleanAddr ? `<div class="qy-top1-addr">${escapeHTML(cleanAddr)}</div>` : ""}
          ${descText ? `<p class="qy-top1-desc">${escapeHTML(descText)}</p>` : ""}
          <div class="card-footer qy-top1-foot">
            <div class="qy-hot-stats">
              <button class="like-button${liked ? " liked" : ""}" data-like-id="${spot.id}" type="button" aria-label="点赞 ${escapeHTML(spot.name)}">${heartSvg}<span>${likeCount}</span></button>
              <span class="footer-stat"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg><span>${spot.review_count || 0}</span></span>
            </div>
            <div class="qy-hot-foot-acts">
              <a class="qy-hot-nav navigate-link" href="${navigationURL(spot)}" target="_blank" rel="noopener" data-navigation="true" data-nav-id="${spot.id}">导航</a>
              ${saveButton}
              ${moreMenu}
            </div>
          </div>
        </div>
      </article>`;
    }

    const rankClass = rankNum === 2 ? " is-top2" : (rankNum === 3 ? " is-top3" : "");
    return `<article class="spot-card qy-hot-rank" data-lat="${spot.lat}" data-lng="${spot.lng}" data-spot-id="${spot.id}">
      <div class="qy-rank-thumb">
        <img src="${coverSrc}" alt="${escapeHTML(spot.name)}" loading="lazy">
        ${!state.myOnly ? `<span class="qy-rank-num${rankClass}">${rankStr}</span>` : ""}
      </div>
      <div class="qy-rank-body">
        <div class="qy-rank-top">
          <h3>${escapeHTML(spot.name)}${pendingTag}</h3>
          ${rightBadge ? `<span class="qy-rank-rating">${escapeHTML(rightBadge)}</span>` : ""}
        </div>
        <div class="qy-rank-meta">${escapeHTML(metaSub)}</div>
        ${descText ? `<p class="qy-rank-desc">${escapeHTML(descText)}</p>` : ""}
        <div class="card-footer qy-rank-foot">
          <div class="qy-hot-stats">
            <button class="like-button${liked ? " liked" : ""}" data-like-id="${spot.id}" type="button" aria-label="点赞 ${escapeHTML(spot.name)}">${heartSvg}<span>${likeCount}</span></button>
            ${hotScoreVal > 0 && hasRating ? `<span class="footer-stat">热度 ${hotScoreVal}</span>` : `<span class="footer-stat">点评 ${spot.review_count || 0}</span>`}
          </div>
          <div class="qy-hot-foot-acts">
            <a class="qy-hot-nav navigate-link" href="${navigationURL(spot)}" target="_blank" rel="noopener" data-navigation="true" data-nav-id="${spot.id}">导航</a>
            ${saveButton}
            ${moreMenu}
          </div>
        </div>
      </div>
    </article>`;
  };
  renderListStatusBanner();
  if (!list.length) {
    spotList.innerHTML = listFetchError
      ? `<div class="empty-state"><p>${escapeHTML(listFetchError)}</p><button class="qy-glass-btn" id="qySpotListRetryBtn" type="button"><span class="qy-gb-label">重新加载</span></button></div>`
      : '<div class="empty-state">没有找到匹配的地点，换个关键词或分类试试。</div>';
    const retryBtn = spotList.querySelector("#qySpotListRetryBtn");
    if (retryBtn) retryBtn.addEventListener("click", () => loadPublicSpots());
  } else {
    spotList.innerHTML = list.map((spot, idx) => cardHTML(spot, idx)).join("");
  }
  document.querySelector("#pageInfo").textContent = `${state.page} / ${totalPages}`;
  document.querySelector("#previousPageButton").disabled = state.page <= 1;
  document.querySelector("#nextPageButton").disabled = state.page >= totalPages;
  spotList.querySelectorAll(".like-button").forEach((button) => button.addEventListener("click", async () => {
    const id = button.dataset.likeId;
    try {
      const response = await apiFetch(`${API_BASE}/spots/${id}/like`, { method: "POST", headers: authHeaders(actorHeaders()) });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "点赞失败");
      if (payload.liked === false) { showToast("你已经点过赞了"); return; }
      state.likes[id] = payload.likes; localStorage.setItem("qingyuan-likes", JSON.stringify(state.likes));
      const target = state.spots.find((item) => String(item.id) === String(id));
      if (target) target.liked = true;
      renderList();
    } catch {
      showToast("点赞失败，请稍后重试");
    }
  }));
  spotList.querySelectorAll(".report-button").forEach((button) => button.addEventListener("click", async (event) => {
    event.stopPropagation();
    const reason = window.prompt("请填写举报原因（2-200字）");
    if (!reason) return;
    const response = await fetch(`${API_BASE}/spots/${button.dataset.reportId}/report`, { method: "POST", headers: actorHeaders({ "Content-Type": "application/json" }), body: JSON.stringify({ reason }) });
    const payload = await response.json().catch(() => ({})); showToast(payload.message || payload.error || "举报请求失败");
  }));
  spotList.querySelectorAll(".delete-button").forEach((button) => button.addEventListener("click", async (event) => {
    event.stopPropagation();
    if (!window.confirm("确定删除你提交的这个地点吗？")) return;
    const response = await fetch(`${API_BASE}/spots/${button.dataset.deleteId}`, { method: "DELETE", headers: authHeaders() });
    if (!response.ok) { showToast("删除失败，只能删除自己提交的地点"); return; }
    state.spots = state.spots.filter((spot) => String(spot.id) !== String(button.dataset.deleteId));
    render(); showToast("地点已删除");
  }));
  spotList.querySelectorAll(".edit-button").forEach((button) => button.addEventListener("click", (event) => {
    event.stopPropagation();
    const spot = state.spots.find((item) => String(item.id) === button.dataset.editId);
    if (spot) openEditModal(spot);
  }));
  spotList.querySelectorAll(".save-map-button").forEach((button) => button.addEventListener("click", (event) => {
    event.stopPropagation();
    toggleSpotFavorite(button.dataset.mapSpotId);
  }));
  spotList.querySelectorAll(".more-button").forEach((button) => button.addEventListener("click", (event) => {
    event.stopPropagation();
    const wrap = button.closest(".more-menu-wrap");
    spotList.querySelectorAll(".more-menu-wrap.open").forEach((el) => { if (el !== wrap) el.classList.remove("open"); });
    wrap.classList.toggle("open");
  }));
  spotList.querySelectorAll(".more-menu button").forEach((button) => button.addEventListener("click", () => {
    const wrap = button.closest(".more-menu-wrap");
    if (wrap) wrap.classList.remove("open");
  }));
  spotList.querySelectorAll(".spot-card").forEach((card) => card.addEventListener("click", (event) => {
    if (event.target.closest("button, a")) return;
    openSpotDetail(card.dataset.spotId, false);
  }));
}

function render() { renderFilters(); renderMarkers(); renderList(); spotCount.textContent = state.myOnly ? state.spots.length : state.total; }

const modalBackdrop = document.querySelector("#modalBackdrop");
const categorySelect = document.querySelector("select[name=category]");
categorySelect.innerHTML = Object.entries(categories).filter(([key]) => key !== "all").map(([key, item]) => `<option value="${key}">${item.label}</option>`).join("");

document.querySelector("#addSpotButton").addEventListener("click", () => { if (!state.currentUser) { openAuth(); return; } modalBackdrop.hidden = false; document.querySelector("input[name=name]").focus(); });
document.querySelector("#closeModalButton").addEventListener("click", () => { modalBackdrop.hidden = true; });
modalBackdrop.addEventListener("click", (event) => { if (event.target === modalBackdrop) modalBackdrop.hidden = true; });
document.addEventListener("keydown", (event) => { if (event.key === "Escape") modalBackdrop.hidden = true; });
document.querySelector("#addressSearchButton").addEventListener("click", async () => {
  const addressInput = document.querySelector("#addressInput");
  const addressMessage = document.querySelector("#addressMessage");
  const address = addressInput.value.trim();
  if (!address) { addressMessage.textContent = "请先输入地址或地点名称。"; return; }
  const activeMap = await requireMainMap(true);
  if (!activeMap) {
    addressMessage.textContent = "未开启高德地图授权，您可以直接手动填写经纬度，或在地图页开启授权后检索。";
    return;
  }
  addressMessage.textContent = "正在搜索地址……";
  AMap.plugin(["AMap.PlaceSearch", "AMap.Geocoder"], () => {
    const placeSearch = new AMap.PlaceSearch({ city: "清远", citylimit: true, pageSize: 1 });
    placeSearch.search(address, (status, result) => {
      const poi = status === "complete" && result.poiList?.pois?.[0];
      if (poi?.location) {
        document.querySelector("input[name=name]").value = poi.name || document.querySelector("input[name=name]").value;
        document.querySelector("input[name=lat]").value = poi.location.lat;
        document.querySelector("input[name=lng]").value = poi.location.lng;
        addressMessage.textContent = `已定位：${poi.name}${poi.address ? ` · ${poi.address}` : ""}`;
        if (hasMapReady()) map.setZoomAndCenter(17, [poi.location.lng, poi.location.lat], true);
        return;
      }
      const geocoder = new AMap.Geocoder({ city: "清远" });
      geocoder.getLocation(address, (geocodeStatus, geocodeResult) => {
        const geocode = geocodeStatus === "complete" && geocodeResult.geocodes?.[0];
        if (!geocode?.location) { addressMessage.textContent = "没有找到该地址，请补充街道或地标名称。"; return; }
        document.querySelector("input[name=lat]").value = geocode.location.lat;
        document.querySelector("input[name=lng]").value = geocode.location.lng;
        addressMessage.textContent = `已定位：${geocode.formattedAddress}`;
        if (hasMapReady()) map.setZoomAndCenter(17, [geocode.location.lng, geocode.location.lat], true);
      });
    });
  });
});
document.querySelector("#locateButton").addEventListener("click", async () => {
  const activeMap = await requireMainMap(true);
  if (!activeMap) {
    showToast("请先同意地图服务说明后再使用定位");
    return;
  }
  const reqSeq = ++mainLocateSeq;
  showToast("正在获取你的位置…");
  AMap.plugin("AMap.Geolocation", () => {
    if (reqSeq !== mainLocateSeq || !hasMapReady()) return;
    const geolocation = new AMap.Geolocation({ enableHighAccuracy: true, timeout: 10000, maximumAge: 0, convert: true, showButton: false, showMarker: false, noIpLocate: true });
    geolocation.getCurrentPosition((status, result) => {
      if (reqSeq !== mainLocateSeq || !hasMapReady()) return;
      if (status !== "complete" || !result.position) {
        showToast("无法获取位置（可能未授予权限或手机定位服务已关闭），仍可手动拖动浏览地图");
        return;
      }
      const location = result.position;
      if (currentLocationMarker) currentLocationMarker.setMap(null);
      currentLocationMarker = new AMap.Marker({ position: location, content: '<div class="location-marker"><span></span></div>', offset: new AMap.Pixel(-10, -10), map });
      map.setZoomAndCenter(17, location, true);
      const accuracy = Math.round(result.accuracy || 0);
      showToast(accuracy > 250 ? `仅获得近似位置（精度约 ${accuracy} 米），可手动缩放核对` : "已精确定位到你的位置");
    });
  });
});
let searchTimer = null;
document.querySelector("#searchInput").addEventListener("input", (event) => {
  state.query = event.target.value.trim();
  state.page = 1;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => refreshList(), 250);
});
document.querySelector("#previousPageButton").addEventListener("click", () => { state.page -= 1; refreshList(); });
document.querySelector("#nextPageButton").addEventListener("click", () => { state.page += 1; refreshList(); });
document.querySelector("#pickLocationButton").addEventListener("click", async () => {
  const activeMap = await requireMainMap(true);
  if (!activeMap) {
    showToast("未开启地图授权，请直接输入经纬度或先开启地图");
    return;
  }
  state.pickingLocation = true;
  modalBackdrop.hidden = true;
  if (window.QYShell && typeof window.QYShell.go === "function") window.QYShell.go("map");
  showToast("请点击地图上的位置");
});
/* AI 推荐加速：相同需求 + 相似视野 10 分钟内复用上次结果；请求可取消/不重复提交；先让出主线程再发请求 */
const RECOMMEND_CACHE_KEY = "qingyuan-recommend-cache-v1";
let recommendCache = {};
try { recommendCache = JSON.parse(localStorage.getItem(RECOMMEND_CACHE_KEY) || "{}") || {}; } catch (e) { recommendCache = {}; }
let recommendSeq = 0;
function recommendCacheKey(prompt, center) {
  return prompt + "|" + (Math.round(center.lat * 20) / 20) + "," + (Math.round(center.lng * 20) / 20);
}
function saveRecommendCache() {
  try {
    const keys = Object.keys(recommendCache);
    if (keys.length > 24) {
      keys.sort((a, b) => (recommendCache[a].at || 0) - (recommendCache[b].at || 0));
      keys.slice(0, keys.length - 24).forEach((k) => delete recommendCache[k]);
    }
    localStorage.setItem(RECOMMEND_CACHE_KEY, JSON.stringify(recommendCache));
  } catch (e) { }
}
function applyRecommendResult(payload, prompt, fromCache) {
  const result = document.querySelector("#recommendResult");
  result.textContent = payload.recommendation || "推荐结果已返回，请查看地图点位。";
  highlightSpots(payload.spotIds || []);
  writeRouteDraft({ prompt, resultText: payload.recommendation || "", spotIds: payload.spotIds || [], savedAt: new Date().toISOString() });
  if (fromCache) showToast("已使用上次推荐结果（相同需求）");
}
document.querySelector("#recommendForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  // AI 推荐消耗真实模型配额，必须登录：未登录直接弹出登录页，而不是事后提示
  if (!state.currentUser) {
    openAuth();
    document.querySelector("#recommendResult").textContent = "登录后即可使用 AI 推荐";
    return;
  }
  const result = document.querySelector("#recommendResult");
  const submitButton = event.currentTarget.querySelector("button[type=submit]");
  const prompt = document.querySelector("#recommendInput").value.trim();
  if (!prompt) return;
  const centerObj = getSafeMapCenterObj();
  const cacheKey = recommendCacheKey(prompt, centerObj);
  const cached = recommendCache[cacheKey];
  if (cached && cached.payload && Date.now() - (cached.at || 0) < 10 * 60 * 1000) {
    applyRecommendResult(cached.payload, prompt, true);
    return;
  }
  if (submitButton && submitButton.disabled) return; // 请求进行中：忽略重复点击
  const originalText = submitButton ? submitButton.textContent : "";
  if (submitButton) { submitButton.disabled = true; submitButton.textContent = "Lumina 整理中…"; }
  result.textContent = "正在按你当前地图视野整理推荐……";
  const seq = ++recommendSeq;
  // AI 响应偶尔超时：单次等待放宽到 60s，超时 / 网络抖动 / 5xx 时自动重试一次；仍失败才提示，且保留上次已生成的路线
  const requestOnce = async () => {
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = setTimeout(() => { if (controller) controller.abort(); }, 60000);
    try {
      await new Promise((resolve) => (window.requestAnimationFrame || ((cb) => setTimeout(cb, 0)))(resolve));
      const response = await fetch(`${API_BASE}/recommend`, { method: "POST", headers: authHeaders({ "Content-Type": "application/json" }), body: JSON.stringify({ prompt, center: centerObj }), signal: controller ? controller.signal : undefined });
      const payload = await response.json().catch(() => ({}));
      return { response, payload };
    } finally {
      clearTimeout(timer);
    }
  };
  try {
    let outcome = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        outcome = await requestOnce();
        if (seq !== recommendSeq) return;
        if (outcome.response.ok || outcome.response.status < 500 || attempt === 1) break;
        result.textContent = "AI 服务响应较慢，正在自动重试一次……";
      } catch (requestError) {
        if (seq !== recommendSeq) return;
        if (attempt === 1) throw requestError;
        result.textContent = "AI 思考时间较长，正在自动重试一次……";
      }
    }
    const { response, payload } = outcome;
    if (!response.ok) {
      // 会话过期等导致的 401：直接弹出登录页重新登录
      if (response.status === 401) {
        state.currentUser = null;
        updateAuthUI();
        openAuth();
        throw new Error("登录已过期，请重新登录后使用 AI 推荐");
      }
      throw new Error(payload.error || "推荐暂不可用");
    }
    recommendCache[cacheKey] = { at: Date.now(), payload };
    saveRecommendCache();
    applyRecommendResult(payload, prompt, false);
  } catch (error) {
    if (seq !== recommendSeq) return;
    if (error && error.name === "AbortError") result.textContent = "AI 响应超时（已自动重试 1 次），请稍后再点一次「开始推荐」。";
    else result.textContent = error.message === "Failed to fetch" ? "网络连接中断，请检查网络后再试一次。" : error.message;
  } finally {
    if (seq === recommendSeq && submitButton) { submitButton.disabled = false; submitButton.textContent = originalText; }
  }
});
// 季节推荐：按当前月份把应季主题排最前并高亮，点击即填入需求并直接推荐（复用现有 AI 接口，零额外成本）
const SEASON_THEMES = [
  { months: [2, 3, 4], label: "春 · 赏花踏青", prompt: "春天想赏花踏青，推荐几个适合出游的地方" },
  { months: [5, 6, 7], label: "夏 · 亲水避暑", prompt: "夏天想找亲水避暑的地方，推荐几个凉爽的好去处" },
  { months: [8, 9, 10], label: "秋 · 登高望远", prompt: "秋天想登高望远看秋色，推荐几个适合的地方" },
  { months: [11, 12, 1], label: "冬 · 暖胃食补", prompt: "冬天想暖胃食补，推荐几家好吃又暖和的店" }
];
(function renderSeasonChips() {
  const holder = document.querySelector("#seasonChips");
  if (!holder) return;
  const month = new Date().getMonth() + 1;
  const ordered = [...SEASON_THEMES].sort((a, b) => (b.months.includes(month) ? 1 : 0) - (a.months.includes(month) ? 1 : 0));
  holder.innerHTML = ordered.map((theme) => `<button class="season-chip${theme.months.includes(month) ? " current" : ""}" type="button">${theme.label}</button>`).join("");
  holder.querySelectorAll(".season-chip").forEach((button, index) => button.addEventListener("click", () => {
    // 即时高亮被点的季节标签，给出立刻的点击反馈
    holder.querySelectorAll(".season-chip").forEach((b) => b.classList.remove("current"));
    button.classList.add("current");
    document.querySelector("#recommendInput").value = ordered[index].prompt;
    document.querySelector("#recommendForm").requestSubmit();
  }));
})();

// 「我的提交」玻璃按钮：保留图标结构，只更新文字标签与选中态
function setMySpotsButton(myOnly) {
  const btn = document.querySelector("#mySpotsButton");
  if (!btn) return;
  const label = btn.querySelector(".qy-gb-label");
  const text = myOnly ? "返回" : "我的提交";
  if (label) label.textContent = text; else btn.textContent = text;
  btn.classList.toggle("is-active", !!myOnly);
}

const mySpotsButton = document.querySelector("#mySpotsButton");
if (mySpotsButton) mySpotsButton.addEventListener("click", async () => {
  if (state.myOnly) {
    state.myOnly = false; state.query = ""; state.page = 1; document.querySelector("#searchInput").value = ""; setMySpotsButton(false); await loadPublicSpots(); return;
  }
  try { state.spots = await loadMySpots(); state.spots.forEach((spot) => { spot.isOwner = true; spot.locationVerified = true; }); state.myOnly = true; state.filter = "all"; state.query = ""; state.page = 1; document.querySelector("#searchInput").value = ""; setMySpotsButton(true); render(); } catch { showToast("暂时无法加载你的提交"); }
});

document.querySelector("#shareButton").addEventListener("click", async () => { try { await navigator.clipboard.writeText(window.location.href); showToast("地图链接已复制"); } catch { showToast("复制失败，请手动分享当前页面"); } });

document.querySelector("#spotForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const submitButton = form.querySelector('button[type="submit"]');
  const originalHTML = submitButton.innerHTML;
  const formMessage = document.querySelector("#formMessage");
  const formData = new FormData(form);
  // 多图上传：第一张作封面（image_url），其余在点位创建成功后追加进照片墙；
  // 总共 ≤20MB、最多 10 张（与照片墙"单人单地点 9 张"上限对齐）
  const imageFiles = [...(form.querySelector('input[name="image"]').files || [])].slice(0, 10);
  if (imageFiles.reduce((sum, file) => sum + file.size, 0) > 20 * 1024 * 1024) { formMessage.textContent = "图片总共不能超过 20MB。"; return; }
  // 子标签：预设选中 + 自定义输入，合计最多 5 个
  const formTags = collectFormTags();
  if (formTags === null) return;
  // client_token 用于离线重发的幂等：同一条提交重复发送只会被写入一次
  const spot = { id: Date.now(), name: formData.get("name").trim(), address: formData.get("address").trim(), category: formData.get("category"), description: formData.get("description").trim(), lat: Number(formData.get("lat")), lng: Number(formData.get("lng")), image_url: "", status: "pending", client_token: crypto.randomUUID(), tags: formTags };
  if (!Number.isFinite(spot.lat) || !Number.isFinite(spot.lng) || spot.lat < 23.4 || spot.lat > 24.8 || spot.lng < 112.4 || spot.lng > 113.8) { formMessage.textContent = "请先搜索清远的地址或地点。"; return; }
  const saveSpotLocally = (imageURL = "") => { spot.image_url = imageURL; const submitted = getSubmittedSpots(); submitted.push(spot); localStorage.setItem("qingyuan-submissions", JSON.stringify(submitted)); state.filter = "all"; state.query = ""; state.page = 1; render(); };
  const restoreButton = () => { submitButton.disabled = false; submitButton.innerHTML = originalHTML; };
  const done = (message, savedLocally) => {
    formMessage.textContent = message;
    form.reset(); document.querySelector("input[name=lat]").value = ""; document.querySelector("input[name=lng]").value = "";
    // 清理子标签选择状态
    selectedTags.clear();
    renderTagChips(formData.get("category"));
    tagCustomInput.value = "";
    restoreButton();
    setTimeout(() => { modalBackdrop.hidden = true; formMessage.textContent = ""; showToast(savedLocally ? "已保存在本机，联网后自动同步" : "提交成功"); }, 1100);
    if (!savedLocally) loadPublicSpots();
  };
  submitButton.disabled = true;
  submitButton.textContent = "提交中…";
  let imageURL = "";
  const extraPhotoUrls = [];
  if (imageFiles.length) {
    for (let i = 0; i < imageFiles.length; i++) {
      submitButton.textContent = `上传图片 ${i + 1}/${imageFiles.length}…`;
      const uploadResponse = await fetch(`${API_BASE}/uploads`, { method: "POST", headers: authHeaders({ "Content-Type": imageFiles[i].type }), body: imageFiles[i] }).catch(() => null);
      if (!uploadResponse || !uploadResponse.ok) {
        const errPayload = uploadResponse ? await uploadResponse.json().catch(() => ({})) : {};
        // 一张失败不拖垮整单：已有封面时跳过该张继续；连封面都没有才中止提交
        if (!imageURL) { formMessage.textContent = errPayload.error || "图片上传失败，请重试或先不添加图片。"; restoreButton(); return; }
        formMessage.textContent = `第 ${i + 1} 张上传失败，将使用其余 ${i} 张继续提交。`;
        break;
      }
      const url = (await uploadResponse.json()).url;
      if (!imageURL) imageURL = url; else extraPhotoUrls.push(url);
    }
    submitButton.textContent = "提交中…";
  }
  spot.image_url = imageURL;
  try {
    const response = await fetch(`${API_BASE}/spots`, { method: "POST", headers: authHeaders({ "Content-Type": "application/json", "X-Owner-Token": ownerToken }), body: JSON.stringify(spot) });
    const payload = await response.json().catch(() => ({}));
    if (response.status === 409) { formMessage.textContent = payload.error || "这个地点已经收录。"; restoreButton(); return; }
    if (!response.ok) {
      // 服务端错误也入队，等恢复后自动重发
      if (response.status >= 500) { const items = getOutbox(); items.push({ spot, at: Date.now() }); setOutbox(items); }
      formMessage.textContent = payload.error || "提交失败，请稍后重试。"; restoreButton(); return;
    }
    if (payload.id) {
      trackOwnSubmission(payload.id);
      // 剩余图片追加进照片墙（单张失败静默跳过，之后还可用「补图」继续添加）
      for (const url of extraPhotoUrls) {
        await fetch(`${API_BASE}/spots/${payload.id}/photos`, { method: "POST", headers: authHeaders({ "Content-Type": "application/json" }), body: JSON.stringify({ url }) }).catch(() => null);
      }
    }
    done(payload.verified ? "地址已由高德核验，自动通过。" : (payload.autocheck ? `${payload.autocheck}。` : "提交成功，等待审核。"), false);
  } catch {
    const items = getOutbox(); items.push({ spot, at: Date.now() }); setOutbox(items);
    saveSpotLocally(imageURL);
    done("网络异常，已在本机保存，联网后会自动同步。", true);
  }
});

/* --------------------------- 编辑地点（分类 + 配图） --------------------------- */
// 按约定：名称/地址/坐标锁定（地点事实不可改，审核结论不受影响），只允许改分类与配图
const editBackdrop = document.querySelector("#editBackdrop");
let editingSpotId = null;
let editingOwner = false;

/* ---------------- 编辑弹窗 · 子标签 chips 编辑器：单个删除（×）+ 回车/逗号添加 ---------------- */
let editTagList = [];
function renderEditTagChips() {
  const box = document.querySelector("#editTagChips");
  if (!box) return;
  box.innerHTML = editTagList.length
    ? editTagList.map((tag, index) => `<span class="tag-chip tag-chip-removable">${escapeHTML(tag)}<button type="button" data-remove-tag="${index}" aria-label="删除 ${escapeHTML(tag)}">×</button></span>`).join("")
    : '<span class="field-note">还没有子标签，在下方输入添加</span>';
  box.querySelectorAll("[data-remove-tag]").forEach((button) => button.addEventListener("click", () => {
    editTagList.splice(Number(button.dataset.removeTag), 1);
    renderEditTagChips();
  }));
}
function addEditTagFromInput() {
  const input = document.querySelector("#editTags");
  const message = document.querySelector("#editMessage");
  const parts = input.value.split(/[,，、\s]+/).map((tag) => tag.trim()).filter(Boolean);
  if (!parts.length) return;
  for (const tag of parts) {
    if (tag.length > 10) { message.textContent = `「${tag}」超过 10 个字，请拆短一点`; continue; }
    if (editTagList.includes(tag)) { message.textContent = `「${tag}」已存在`; continue; }
    if (editTagList.length >= 5) { message.textContent = "子标签最多 5 个"; break; }
    editTagList.push(tag);
  }
  input.value = "";
  message.textContent = "";
  renderEditTagChips();
}

// 输入框交互：回车添加、输入逗号自动收尾添加、失焦兜底添加
const editTagsInput = document.querySelector("#editTags");
editTagsInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") { event.preventDefault(); addEditTagFromInput(); }
});
editTagsInput.addEventListener("input", () => {
  if (/[，,、]$/.test(editTagsInput.value)) addEditTagFromInput();
});
editTagsInput.addEventListener("blur", () => {
  if (editTagsInput.value.trim()) addEditTagFromInput();
});

async function openEditModal(spot) {
  editingSpotId = spot.id;
  // 提交者可以改分类与主图；其他登录用户只能往照片墙追加照片
  editingOwner = spot.isOwner === true;
  document.querySelector("#ownerEditSection").hidden = !editingOwner;
  if (editingOwner) {
    const select = document.querySelector("#editCategory");
    select.innerHTML = Object.keys(categories).filter((key) => key !== "all").map((key) => `<option value="${key}">${categories[key].label}</option>`).join("");
    select.value = spot.category;
    document.querySelector("#editImage").value = "";
    document.querySelector("#editImageNote").textContent = spot.image_url ? "当前已有主图：不选新图则保留原图，选了即替换" : "当前没有主图，可以上传一张";
    document.querySelector("#editMessage").textContent = "";
    // 子标签 chips 编辑器：后端 tags 是 JSON 数组字符串，预填为可单个删除的标签
    let tags = [];
    try { tags = typeof spot.tags === "string" ? JSON.parse(spot.tags) : Array.isArray(spot.tags) ? spot.tags : []; } catch { tags = []; }
    editTagList = Array.isArray(tags) ? tags.slice(0, 5) : [];
    renderEditTagChips();
    document.querySelector("#editTags").value = "";
  }
  document.querySelector("#editWallImage").value = "";
  editBackdrop.hidden = false;
  await refreshPhotoWall(spot.id);
}

async function refreshPhotoWall(spotId) {
  const list = document.querySelector("#editWallList");
  list.innerHTML = '<span class="field-note">加载中…</span>';
  try {
    const response = await fetch(`${API_BASE}/spots/${spotId}/photos`);
    const payload = await response.json();
    const photos = Array.isArray(payload.data) ? payload.data : [];
    if (!photos.length) { list.innerHTML = '<span class="field-note">还没有社区照片，来传第一张</span>'; return; }
    list.innerHTML = photos.map((photo) => `<figure class="wall-item"><img src="${escapeHTML(photo.url)}" alt="社区照片"><figcaption>${escapeHTML(photo.nickname || "社区成员")}</figcaption>${state.currentUser && photo.user_id === state.currentUser.id ? `<button class="wall-delete" type="button" data-wall-photo-id="${photo.id}" aria-label="删除">×</button>` : ""}</figure>`).join("");
    list.querySelectorAll(".wall-delete").forEach((button) => button.addEventListener("click", async () => {
      const response = await fetch(`${API_BASE}/photos/${button.dataset.wallPhotoId}`, { method: "DELETE", headers: authHeaders() });
      if (response.ok) { showToast("照片已删除"); await refreshPhotoWall(spotId); } else { showToast("只能删除自己上传的照片"); }
    }));
  } catch {
    list.innerHTML = '<span class="field-note">照片加载失败</span>';
  }
}

// 照片墙追加公共函数：照片已上传（/api/uploads）后提交到点位照片墙
async function requestPhotoAppend(spotId, url) {
  const response = await fetch(`${API_BASE}/spots/${spotId}/photos`, { method: "POST", headers: authHeaders({ "Content-Type": "application/json" }), body: JSON.stringify({ url }) });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || "照片提交失败");
  return payload;
}

document.querySelector("#addWallPhotoButton").addEventListener("click", async () => {
  if (!editingSpotId) return;
  const file = document.querySelector("#editWallImage").files[0];
  if (!file) { showToast("请先选择一张照片"); return; }
  if (file.size > 20 * 1024 * 1024) { showToast("单张图片不能超过 20MB"); return; }
  const button = document.querySelector("#addWallPhotoButton");
  button.disabled = true; button.textContent = "上传中…";
  try {
    const uploadResponse = await fetch(`${API_BASE}/uploads`, { method: "POST", headers: authHeaders({ "Content-Type": file.type }), body: file });
    const uploadPayload = await uploadResponse.json().catch(() => ({}));
    if (!uploadResponse.ok) throw new Error(uploadPayload.error || "图片上传失败");
    await requestPhotoAppend(editingSpotId, uploadPayload.url);
    document.querySelector("#editWallImage").value = "";
    showToast("照片已补充到点位");
    await refreshPhotoWall(editingSpotId);
  } catch (error) {
    showToast(error.message);
  } finally {
    button.disabled = false; button.textContent = "上传补充照片";
  }
});

document.querySelector("#closeEditButton").addEventListener("click", () => { editBackdrop.hidden = true; });

document.querySelector("#editForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!editingSpotId) return;
  const message = document.querySelector("#editMessage");
  const submitButton = event.currentTarget.querySelector('button[type="submit"]');
  submitButton.disabled = true; submitButton.textContent = "保存中…";
  try {
    const body = { category: document.querySelector("#editCategory").value };
    // 子标签：chips 编辑器的当前列表（先把输入框里未回车的内容收进来）
    const pendingTagInput = document.querySelector("#editTags");
    if (pendingTagInput.value.trim()) addEditTagFromInput();
    body.tags = [...editTagList];
    const file = document.querySelector("#editImage").files[0];
    if (file) {
      if (file.size > 20 * 1024 * 1024) throw new Error("单张图片不能超过 20MB。");
      const uploadResponse = await fetch(`${API_BASE}/uploads`, { method: "POST", headers: authHeaders({ "Content-Type": file.type }), body: file });
      const uploadPayload = await uploadResponse.json().catch(() => ({}));
      if (!uploadResponse.ok) throw new Error(uploadPayload.error || "图片上传失败");
      body.image_url = uploadPayload.url;
    }
    const response = await fetch(`${API_BASE}/spots/${editingSpotId}`, { method: "PUT", headers: authHeaders({ "Content-Type": "application/json" }), body: JSON.stringify(body) });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || "保存失败");
    editBackdrop.hidden = true;
    showToast("地点信息已更新");
    await loadPublicSpots();
  } catch (error) {
    message.textContent = error.message;
  } finally {
    submitButton.disabled = false; submitButton.textContent = "保存修改";
  }
});

function showToast(message) { const toast = document.querySelector("#toast"); toast.textContent = message; toast.classList.add("visible"); setTimeout(() => toast.classList.remove("visible"), 2200); }

const authBackdrop = document.querySelector("#authBackdrop");
function openAuth() { authBackdrop.hidden = false; document.querySelector("#authMessage").textContent = ""; document.querySelector("input[name=username]").focus(); }
function updateAuthUI() {
  document.querySelector("#authButton").textContent = state.currentUser ? `${state.currentUser.nickname || state.currentUser.username} · 退出` : "登录 / 注册";
  document.querySelector("#privatePanel").hidden = !state.currentUser;
  document.querySelector("#settingsButton").hidden = !state.currentUser;
  renderList();
}

async function checkLogin() {
  if (!authToken()) return;
  const response = await apiFetch(`${API_BASE}/auth/me`, { headers: authHeaders() });
  if (response.ok) {
    const payload = await response.json();
    state.currentUser = payload.user;
    updateAuthUI();
    // 强制改密最优先：先弹窗，再加载其他数据（地图加载失败也不能阻塞弹窗）
    if (payload.mustChangePassword) showForceChange();
    if (state.currentUser) {
      try { await loadMaps(); } catch { /* 私人地图加载失败不阻塞页面 */ }
    }
  }
}

function localFavKey(spotId) { return `h${spotId}`; }
function isLocalFavorite(spotId) {
  return readPocket().favorites.some((item) => String(item.key) === localFavKey(spotId));
}
function removeLocalFavorite(spotId) {
  const pocket = readPocket();
  const index = pocket.favorites.findIndex((item) => String(item.key) === localFavKey(spotId));
  if (index < 0) return false;
  pocket.favorites.splice(index, 1);
  writePocket(pocket);
  return true;
}
function mapsContainingSpot(spotId) {
  return (state.myMaps || []).filter((m) => (m.spot_ids || []).some((id) => String(id) === String(spotId)));
}
// 卡片收藏按钮：已收藏（登录账号的私人地图 / 本机口袋）再点一次即取消收藏；未收藏则走原有收藏流程
async function toggleSpotFavorite(spotId) {
  const spot = findSpotAnywhere(spotId) || { id: spotId, name: spotNameById(spotId) };
  const remoteMaps = state.currentUser ? mapsContainingSpot(spotId) : [];
  const localFav = isLocalFavorite(spotId);
  if (remoteMaps.length || (state.currentUser && localFav)) {
    let allOk = true;
    for (const m of remoteMaps) {
      try {
        const response = await apiFetch(`${API_BASE}/maps/${m.id}/spots/${spotId}`, { method: "DELETE", headers: authHeaders() });
        if (!response || !response.ok) allOk = false;
      } catch { allOk = false; }
    }
    if (!allOk) { showToast("取消收藏失败，请稍后重试"); return; }
    if (localFav) removeLocalFavorite(spotId);
    showToast(`已取消收藏：${spot.name}`);
    if (state.currentUser) await loadMaps();
    else renderList();
    return;
  }
  await saveSpotToMap(spotId);
}

async function saveSpotToMap(spotId) {
  // 未登录：直接收藏到本机「我的私人地图」（与 Lumina 同行的收藏地点 / 私人地图共享同一份口袋）
  if (!state.currentUser) {
    const spot = findSpotAnywhere(spotId);
    if (spot) toggleLocalFavorite(spot);
    return;
  }
  if (!state.myMaps.length) { showToast("请先在下方创建私人地图"); document.querySelector("#mapForm input").focus(); return; }
  // 只有一张地图直接收藏；多张时弹出选择器，避免所有收藏都堆进同一张
  if (state.myMaps.length === 1) { await collectSpotToMap(state.myMaps[0].id, spotId); return; }
  openMapPicker(spotId);
}

async function collectSpotToMap(mapId, spotId) {
  try {
    const response = await apiFetch(`${API_BASE}/maps/${mapId}/spots`, { method: "POST", headers: authHeaders({ "Content-Type": "application/json" }), body: JSON.stringify({ spot_id: spotId }) });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || "收藏失败");
    const mapItem = state.myMaps.find((m) => m.id === Number(mapId));
    if (payload.added === false) { showToast(`「${escapeHTML(spotNameById(spotId))}」已在 ${mapItem?.name || "该地图"} 中`); return; }
    showToast(`已收藏到：${mapItem?.name || "私人地图"}`);
    await loadMaps();
    renderList();
  } catch { showToast("收藏失败，请稍后重试"); }
}

function spotNameById(spotId) {
  const source = [...state.spots, ...state.mapSpots];
  const spot = source.find((item) => String(item.id) === String(spotId));
  return spot ? spot.name : "该地点";
}

/* ---------------- 收藏选择器：多张地图时选择收藏到哪张，也可现场新建 ---------------- */
const mapPickBackdrop = document.querySelector("#mapPickBackdrop");

function openMapPicker(spotId) {
  state.pickSpotId = spotId;
  const list = document.querySelector("#mapPickList");
  list.innerHTML = state.myMaps.map((mapItem, index) => `<label class="map-pick-option"><input type="radio" name="pick-map" value="${mapItem.id}" ${index === 0 ? "checked" : ""}><span>${escapeHTML(mapItem.name)}</span><small>${(mapItem.spot_ids || []).length} 个点位</small></label>`).join("");
  mapPickBackdrop.hidden = false;
}

document.querySelector("#closeMapPickButton").addEventListener("click", () => { mapPickBackdrop.hidden = true; });
document.querySelector("#confirmMapPickButton").addEventListener("click", async () => {
  const selected = document.querySelector('input[name="pick-map"]:checked');
  if (!selected || !state.pickSpotId) return;
  mapPickBackdrop.hidden = true;
  await collectSpotToMap(Number(selected.value), state.pickSpotId);
});
document.querySelector("#createAndPickButton").addEventListener("click", async () => {
  const name = document.querySelector("#mapPickNewName").value.trim();
  if (name.length < 2) { showToast("地图名称需 2-40 个字符"); return; }
  try {
    const response = await apiFetch(`${API_BASE}/maps`, { method: "POST", headers: authHeaders({ "Content-Type": "application/json" }), body: JSON.stringify({ name }) });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || "创建失败");
    const newId = payload.id;
    mapPickBackdrop.hidden = true;
    document.querySelector("#mapPickNewName").value = "";
    await loadMaps();
    await collectSpotToMap(newId, state.pickSpotId);
  } catch (error) { showToast(error.message || "创建失败"); }
});

const PM_CAT_ART = {
  scenic: "assets/cat-scenic.jpg",
  food: "assets/cat-food.jpg",
  shopping: "assets/cat-shopping.svg",
  medical: "assets/cat-medical.svg",
  school: "assets/cat-school.svg",
  transit: "assets/cat-transit.svg"
};
let pmActiveFilter = "all";
let pmTrashOpen = false;
let pmCreateOpen = false;

function setPrivateChromeHidden(hidden) {
  try {
    const ssOpen = Boolean(window.QYShareSheet && typeof window.QYShareSheet.isOpen === "function" && window.QYShareSheet.isOpen());
    const pzMask = document.getElementById("qyPzMask");
    const pzOpen = Boolean(pzMask && !pzMask.hidden);
    if (!hidden && (ssOpen || pzOpen)) return;
    if (window.Android && typeof window.Android.setChromeHidden === "function") {
      window.Android.setChromeHidden(Boolean(hidden));
    }
  } catch (e) { }
}

function setPrivateSubViewVisible(showDetail) {
  const listView = document.getElementById("pmListView");
  const detail = document.getElementById("privateMapDetail");
  if (listView) listView.hidden = Boolean(showDetail);
  if (detail) {
    detail.hidden = !showDetail;
    if (!showDetail) detail.innerHTML = "";
  }
  setPrivateChromeHidden(Boolean(showDetail || pmCreateOpen));
  if (showDetail) {
    try { window.scrollTo(0, 0); } catch (e) { }
  }
}

function closePrivateSubView() {
  state.openMapId = null;
  pmTrashOpen = false;
  const trashBtn = document.getElementById("trashToggleButton");
  if (trashBtn) trashBtn.classList.remove("active");
  setPrivateSubViewVisible(false);
  renderPrivateMaps();
}

function openPrivateCreateSheet(tab) {
  const mask = document.getElementById("pmCreateMask");
  if (!mask) return;
  pmCreateOpen = true;
  mask.hidden = false;
  switchPrivateCreateTab(tab === "ai" ? "ai" : "manual");
  setPrivateChromeHidden(true);
}

function closePrivateCreateSheet() {
  const mask = document.getElementById("pmCreateMask");
  if (mask) mask.hidden = true;
  pmCreateOpen = false;
  const inDetail = Boolean(state.openMapId != null || pmTrashOpen);
  setPrivateChromeHidden(inDetail);
}

function switchPrivateCreateTab(tab) {
  const mode = tab === "ai" ? "ai" : "manual";
  document.querySelectorAll("#pmCreateTabs [data-pm-tab]").forEach((btn) => {
    const on = btn.getAttribute("data-pm-tab") === mode;
    btn.classList.toggle("is-on", on);
    btn.setAttribute("aria-selected", on ? "true" : "false");
  });
  document.querySelectorAll("#pmCreateMask [data-pm-pane]").forEach((pane) => {
    pane.hidden = pane.getAttribute("data-pm-pane") !== mode;
  });
}

function spotThumbOf(spot) {
  if (spot && spot.image_url) return spot.image_url;
  return PM_CAT_ART[spot && spot.category] || PM_CAT_ART.scenic;
}

async function quickPlanPrivateMap(mapId) {
  const response = await apiFetch(`${API_BASE}/maps/${mapId}/spots`, { headers: authHeaders() });
  if (!response || !response.ok) { showToast("读取点位失败，请稍后重试"); return; }
  const payload = await response.json().catch(() => ({}));
  const spots = payload.data || [];
  if (spots.length < 2) { showToast("这张地图至少要 2 个点位才能规划路线"); return; }
  const activeMap = await requireMainMap(true).catch(() => null);
  if (!activeMap) { showToast("开启地图授权后即可在实时地图查看私人路线"); return; }
  closePrivateSubView();
  const ordered = orderRouteSpots(spots);
  drawRoute(ordered);
  await openPrivateRouteOnHomeMap(ordered, activeMap);
}

async function quickSharePrivateMap(mapId, preloadedSpots) {
  const mapItem = state.myMaps.find((m) => m.id === mapId);
  if (!mapItem) return;
  let spots = Array.isArray(preloadedSpots) ? preloadedSpots : null;
  if (!spots) {
    const resp = await apiFetch(`${API_BASE}/maps/${mapId}/spots`, { headers: authHeaders() });
    const pl = resp && resp.ok ? await resp.json().catch(() => ({})) : {};
    spots = pl.data || [];
  }
  const revokeShare = async () => {
    if (!window.confirm("取消后，之前分享的链接将立即失效（再次点「分享」会生成新链接）。确定吗？")) return;
    const response2 = await apiFetch(`${API_BASE}/maps/${mapId}/share`, { method: "DELETE", headers: authHeaders() });
    if (!response2 || !response2.ok) { showToast("操作失败，请稍后重试"); return; }
    if (window.QYShareSheet && typeof window.QYShareSheet.close === "function") window.QYShareSheet.close();
    showToast("已取消分享");
    await loadMaps();
    if (state.openMapId === mapId) await openMapDetail(mapId);
  };
  const openPrivateSheet = (targetMap, tokenStr) => {
    const url = `${location.origin}/shared.html?t=${tokenStr}`;
    if (window.QYShareSheet && typeof window.QYShareSheet.open === "function") {
      window.QYShareSheet.open({
        mode: "private",
        title: (targetMap && targetMap.name) || "清远私人地图",
        map: Object.assign({}, targetMap, { shared: true, share_token: tokenStr }),
        spots: Array.isArray(spots) ? spots : [],
        url,
        onRevokeShare: mapItem.role !== "editor" ? revokeShare : null
      });
      return;
    }
    try { navigator.clipboard.writeText(url); showToast("只读分享链接已复制，发给朋友即可查看"); }
    catch { window.prompt("复制下面的只读分享链接", url); }
  };
  if (mapItem.shared && mapItem.share_token) {
    openPrivateSheet(mapItem, mapItem.share_token);
    return;
  }
  if (mapItem.role === "editor") {
    showToast("仅清单创建者可开启公开分享链接");
    return;
  }
  const response2 = await apiFetch(`${API_BASE}/maps/${mapId}/share`, { method: "POST", headers: authHeaders() });
  const payload2 = await response2.json().catch(() => ({}));
  if (!response2 || !response2.ok) { showToast(payload2.error || "生成分享链接失败"); return; }
  const newToken = payload2.share_token || "";
  await loadMaps();
  if (state.openMapId === mapId) await openMapDetail(mapId);
  if (newToken) {
    openPrivateSheet(mapItem, newToken);
  }
}

async function loadMaps() {
  const response = await apiFetch(`${API_BASE}/maps`, { headers: authHeaders() });
  if (!response || !response.ok) return;
  const payload = await response.json();
  state.myMaps = payload.data || [];
  // 构建「已收藏」映射：spotId → 地图名（同一地点收藏进多张地图时显示第一张）
  state.savedMapName = {};
  state.myMaps.forEach((mapItem) => (mapItem.spot_ids || []).forEach((id) => { if (!state.savedMapName[String(id)]) state.savedMapName[String(id)] = mapItem.name; }));
  renderPrivateMaps();
  renderList();
}

function renderPrivateMaps() {
  const container = document.querySelector("#privateMapList");
  const summaryEl = document.getElementById("pmSummary");
  if (!container) return;
  const allMaps = state.myMaps || [];
  const totalSpots = allMaps.reduce((acc, m) => acc + ((m.spot_ids && m.spot_ids.length) || 0), 0);
  if (summaryEl) {
    summaryEl.textContent = allMaps.length
      ? `${allMaps.length} 张清远清单 · 共收藏 ${totalSpots} 处去处`
      : "还没有私人地图，点右上角「+ 新建」开始整理";
  }

  const filtered = allMaps.filter((m) => {
    if (pmActiveFilter === "mine") return m.role !== "editor";
    if (pmActiveFilter === "collab") return m.role === "editor" || Number(m.collaborator_count || 0) > 0;
    if (pmActiveFilter === "shared") return Boolean(m.shared);
    return true;
  });

  if (!allMaps.length) {
    container.innerHTML = '<div class="pm-empty-card">还没有私人地图。<br>点右上角「+ 新建」，或在「热门」页收藏喜欢的清远去处吧。</div>';
    return;
  }
  if (!filtered.length) {
    container.innerHTML = '<div class="pm-empty-card">当前筛选下还没有清单，试试切换「全部」查看。</div>';
    return;
  }

  container.innerHTML = filtered.map((mapItem) => {
    const ids = Array.isArray(mapItem.spot_ids) ? mapItem.spot_ids : [];
    const resolved = ids.map((id) => findSpotAnywhere(id)).filter(Boolean);
    const thumbs = resolved.slice(0, 3).map((sp) => spotThumbOf(sp));
    const catLabels = [];
    resolved.forEach((sp) => {
      const lb = (categories[sp.category] && categories[sp.category].label) || "";
      if (lb && !catLabels.includes(lb)) catLabels.push(lb);
    });
    const metaText = `${ids.length} 个点位` + (catLabels.length ? ` · ${catLabels.slice(0, 3).join(" / ")}` : "");
    const previewNames = resolved.length
      ? resolved.slice(0, 3).map((sp) => sp.name).join(" · ") + (ids.length > 3 ? "…" : "")
      : (ids.length ? "点开查看已收藏的清远点位" : "还没有点位，去「热门」页收藏吧");

    const badges = [];
    if (mapItem.shared) badges.push('<span class="pm-badge is-brand">已公开分享</span>');
    if (mapItem.role === "editor") badges.push('<span class="pm-badge">协作地图</span>');
    if (!mapItem.shared && mapItem.role !== "editor") badges.push('<span class="pm-badge">仅自己可见</span>');

    let mediaHTML = "";
    if (thumbs.length >= 2) {
      const t0 = escapeHTML(thumbs[0]);
      const t1 = escapeHTML(thumbs[1]);
      const t2 = escapeHTML(thumbs[2] || PM_CAT_ART.shopping);
      mediaHTML = `<div class="pm-mosaic"><img loading="lazy" src="${t0}" alt=""><div class="pm-mosaic-right"><img loading="lazy" src="${t1}" alt=""><img loading="lazy" src="${t2}" alt=""></div><div class="pm-badge-row">${badges.join("")}</div></div>`;
    } else {
      const singleSrc = escapeHTML(thumbs[0] || PM_CAT_ART.scenic);
      mediaHTML = `<div class="pm-mosaic-single"><img loading="lazy" src="${singleSrc}" alt=""><div class="pm-badge-row">${badges.join("")}</div></div>`;
    }

    const canPlan = ids.length >= 2;
    const isOwner = mapItem.role !== "editor";
    return `<article class="pm-card" data-map-id="${mapItem.id}">
      ${mediaHTML}
      <div class="pm-card-body">
        <div class="pm-card-top">
          <div>
            <div class="pm-card-name">${escapeHTML(mapItem.name)}</div>
            <div class="pm-card-meta">${escapeHTML(metaText)}</div>
          </div>
          <span class="pm-card-chev" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M9 6l6 6-6 6"/></svg></span>
        </div>
        <div class="pm-card-foot">
          <span class="pm-stops-preview">${escapeHTML(previewNames)}</span>
          <div class="pm-quick-acts">
            <button class="pm-mini-btn is-pri pm-card-plan" type="button" data-map-id="${mapItem.id}" ${canPlan ? "" : "disabled"}>顺路规划</button>
            ${isOwner ? `<button class="pm-mini-btn pm-card-share" type="button" data-map-id="${mapItem.id}">分享</button>` : ""}
          </div>
        </div>
      </div>
    </article>`;
  }).join("");

  container.querySelectorAll(".pm-card").forEach((card) => {
    card.addEventListener("click", (e) => {
      if (e.target.closest("button")) return;
      toggleMapDetail(Number(card.dataset.mapId));
    });
  });
  container.querySelectorAll(".pm-card-plan").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      quickPlanPrivateMap(Number(btn.dataset.mapId));
    });
  });
  container.querySelectorAll(".pm-card-share").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      quickSharePrivateMap(Number(btn.dataset.mapId));
    });
  });
}

/* ---------------- 地图详情：方案 A 独立清单全视图 ---------------- */
async function toggleMapDetail(mapId) {
  pmTrashOpen = false;
  const trashBtn = document.getElementById("trashToggleButton");
  if (trashBtn) trashBtn.classList.remove("active");
  state.openMapId = mapId;
  await openMapDetail(mapId);
}

async function openMapDetail(mapId) {
  const detail = document.querySelector("#privateMapDetail");
  setPrivateSubViewVisible(true);
  detail.innerHTML = '<div class="pm-empty-card">正在读取清单详情…</div>';
  const mapItem = state.myMaps.find((m) => m.id === mapId);
  const response = await apiFetch(`${API_BASE}/maps/${mapId}/spots`, { headers: authHeaders() });
  if (!response || !response.ok) {
    detail.innerHTML = '<div class="pd-topbar"><button class="pd-back" id="pdBackBtn" type="button">‹ 全部清单</button></div><div class="pm-empty-card">加载失败，请稍后重试</div>';
    const b = detail.querySelector("#pdBackBtn");
    if (b) b.addEventListener("click", closePrivateSubView);
    return;
  }
  const payload = await response.json();
  const spots = payload.data || [];
  const isOwnerMap = mapItem?.role !== "editor";
  const catNames = [];
  spots.forEach((sp) => {
    const lb = (categories[sp.category] && categories[sp.category].label) || "";
    if (lb && !catNames.includes(lb)) catNames.push(lb);
  });
  const heroTags = [
    mapItem?.shared ? '<span class="pd-hero-tag is-sand">已公开分享</span>' : '<span class="pd-hero-tag">仅自己可见</span>',
    `<span class="pd-hero-tag">${spots.length} 处清远点位</span>`,
    mapItem?.role === "editor" ? '<span class="pd-hero-tag">协作地图</span>' : ""
  ].join("");
  const heroMeta = (catNames.length ? `涵盖 ${catNames.slice(0, 3).join(" / ")} · ` : "")
    + (isOwnerMap ? "右上「···」可改名或移入回收站" : "协作者可增删点位与修改名称");

  const spotsHTML = spots.length
    ? spots.map((spot, idx) => {
      const thumb = escapeHTML(spotThumbOf(spot));
      const catLb = (categories[spot.category] && categories[spot.category].label) || "点位";
      return `<article class="pd-spot" data-spot-id="${spot.id}">
        <div class="pd-thumb">
          <img loading="lazy" src="${thumb}" alt="${escapeHTML(spot.name)}">
          <span class="pd-num${idx === 1 ? " is-accent" : ""}">${idx + 1}</span>
        </div>
        <div class="pd-spot-info" data-open-spot="${spot.id}">
          <div class="pd-spot-name">${escapeHTML(spot.name)}</div>
          <div class="pd-spot-sub">${escapeHTML(catLb)} · ${escapeHTML(spot.address || "清远市")}</div>
        </div>
        <div class="pd-spot-acts">
          <button class="pd-spot-pin highlight-map-spot" data-spot-id="${spot.id}" type="button">定位</button>
          <button class="pd-spot-rm remove-map-spot" data-spot-id="${spot.id}" type="button" aria-label="从清单移除"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M18 6L6 18M6 6l12 12"/></svg></button>
        </div>
      </article>`;
    }).join("")
    : '<div class="pm-empty-card">这张清单还没有收藏点位。<br>前往底部「热门」页，点击任意地点卡片上的「收藏」即可加入。</div>';

  detail.innerHTML = `
    <div class="pd-topbar">
      <button class="pd-back" id="pdBackBtn" type="button">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M15 18l-6-6 6-6"/></svg>
        <span>全部清单</span>
      </button>
      <button class="pd-more" id="pdMoreBtn" type="button" aria-label="更多操作">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>
      </button>
      <div class="pd-more-menu" id="pdMoreMenu" hidden>
        <button type="button" id="pdMenuRename">重命名清单</button>
        ${isOwnerMap ? '<button type="button" id="pdMenuDelete" class="is-danger delete-map-button">移入回收站</button>' : ""}
      </div>
    </div>

    <div class="pd-hero-card">
      <div class="pd-hero-tags">${heroTags}</div>
      <div class="pd-hero-title">${escapeHTML(mapItem?.name || "未命名清单")}</div>
      <div class="pd-hero-meta">${escapeHTML(heroMeta)}</div>
    </div>

    <div class="pd-rename-bar" id="pdRenameBar" hidden>
      <input id="pmRenameInput" type="text" value="${escapeHTML(mapItem?.name || "")}" maxlength="40" aria-label="修改清单名称">
      <button class="pd-rename-save rename-save-button" type="button">保存</button>
    </div>

    <button class="pd-collab-bar collab-button" type="button">
      <span class="pd-collab-left">
        <span class="pd-av-badge" aria-hidden="true"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg></span>
        <span class="pd-collab-tx">${mapItem?.role === "editor" ? "多人协作维护此清单" : "邀请好友一起维护此清单"}</span>
      </span>
      <span class="pd-collab-go">管理协作 ›</span>
    </button>
    <div id="collabSection" class="collab-section pd-collab-box" hidden></div>

    <div class="pd-sec-head">
      <h3>已收藏点位</h3>
      ${spots.length ? '<button class="pd-sec-link" id="pdHighlightAll" type="button">在主地图全部高亮 ›</button>' : ""}
    </div>
    <div class="pd-spot-list">${spotsHTML}</div>

    <div class="pd-bottom-bar">
      ${isOwnerMap ? '<button class="pd-btn-sec share-map-button" type="button"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12"/><path d="M7.5 7.5L12 3l4.5 4.5"/><path d="M5 14v5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5"/></svg><span>分享卡片</span></button>' : ""}
      <button class="pd-btn-pri plan-route-button" type="button" ${spots.length < 2 ? 'disabled title="至少收藏 2 个点位才能规划路线"' : ""}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>
        <span>在实时地图顺路规划</span>
      </button>
    </div>
  `;

  detail.querySelector("#pdBackBtn").addEventListener("click", closePrivateSubView);

  const moreBtn = detail.querySelector("#pdMoreBtn");
  const moreMenu = detail.querySelector("#pdMoreMenu");
  if (moreBtn && moreMenu) {
    moreBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      moreMenu.hidden = !moreMenu.hidden;
    });
    detail.addEventListener("click", () => { if (!moreMenu.hidden) moreMenu.hidden = true; });
  }

  const renameBar = detail.querySelector("#pdRenameBar");
  const nameInput = detail.querySelector("#pmRenameInput");
  const menuRename = detail.querySelector("#pdMenuRename");
  if (menuRename && renameBar) {
    menuRename.addEventListener("click", () => {
      moreMenu.hidden = true;
      renameBar.hidden = !renameBar.hidden;
      if (!renameBar.hidden && nameInput) { nameInput.focus(); nameInput.select(); }
    });
  }
  const saveName = async () => {
    const name = nameInput ? nameInput.value.trim() : "";
    if (!name || name === (mapItem?.name || "")) { if (renameBar) renameBar.hidden = true; return; }
    const response2 = await apiFetch(`${API_BASE}/maps/${mapId}`, { method: "PATCH", headers: authHeaders({ "Content-Type": "application/json" }), body: JSON.stringify({ name }) });
    const payload2 = await response2.json().catch(() => ({}));
    if (!response2.ok) { showToast(payload2.error || "保存失败"); return; }
    showToast("名称已保存");
    await loadMaps();
    if (state.openMapId === mapId) await openMapDetail(mapId);
  };
  const renameSaveBtn = detail.querySelector(".rename-save-button");
  if (renameSaveBtn) renameSaveBtn.addEventListener("click", saveName);
  if (nameInput) nameInput.addEventListener("keydown", (event) => { if (event.key === "Enter") saveName(); });

  const highlightAllBtn = detail.querySelector("#pdHighlightAll");
  if (highlightAllBtn) highlightAllBtn.addEventListener("click", () => {
    closePrivateSubView();
    highlightMapSpots(mapId);
  });
  detail.querySelectorAll(".highlight-map-spot").forEach((button) => button.addEventListener("click", (e) => {
    e.stopPropagation();
    const sid = button.dataset.spotId;
    closePrivateSubView();
    if (sid && typeof focusSpotOnMap === "function") focusSpotOnMap(sid);
    else highlightMapSpots(mapId);
  }));
  detail.querySelectorAll("[data-open-spot]").forEach((el) => el.addEventListener("click", () => {
    const sid = el.getAttribute("data-open-spot");
    if (sid) openSpotDetail(sid, false);
  }));

  const planButton = detail.querySelector(".plan-route-button");
  if (planButton) planButton.addEventListener("click", async () => {
    if (spots.length < 2) { showToast("这张地图至少要 2 个点位才能规划路线"); return; }
    const activeMap = await requireMainMap(true).catch(() => null);
    if (!activeMap) { showToast("开启地图授权后即可在实时地图查看私人路线"); return; }
    closePrivateSubView();
    const ordered = orderRouteSpots(spots);
    drawRoute(ordered);
    await openPrivateRouteOnHomeMap(ordered, activeMap);
  });

  const shareButton = detail.querySelector(".share-map-button");
  if (shareButton) shareButton.addEventListener("click", () => quickSharePrivateMap(mapId, spots));

  detail.querySelector(".collab-button").addEventListener("click", () => {
    const section = detail.querySelector("#collabSection");
    if (!section.hidden) { section.hidden = true; section.innerHTML = ""; return; }
    renderCollabSection(section, mapId);
  });

  detail.querySelectorAll(".remove-map-spot[data-spot-id]").forEach((button) => button.addEventListener("click", async (event) => {
    event.stopPropagation();
    const response2 = await apiFetch(`${API_BASE}/maps/${mapId}/spots/${button.dataset.spotId}`, { method: "DELETE", headers: authHeaders() });
    if (!response2 || !response2.ok) { showToast("移除失败，请稍后重试"); return; }
    showToast("已从地图移除");
    await loadMaps();
    if (state.openMapId === mapId) await openMapDetail(mapId);
  }));

  const deleteButton = detail.querySelector(".delete-map-button");
  if (deleteButton) deleteButton.addEventListener("click", async () => {
    if (moreMenu) moreMenu.hidden = true;
    const target = state.myMaps.find((m) => m.id === mapId);
    if (!window.confirm(`确定删除「${target?.name || "这张地图"}」吗？删除后可在「最近删除」中找回（保留 30 天）。`)) return;
    const response2 = await apiFetch(`${API_BASE}/maps/${mapId}`, { method: "DELETE", headers: authHeaders() });
    if (!response2 || !response2.ok) { showToast("删除失败，请稍后重试"); return; }
    showToast("已移入回收站，30 天内可恢复");
    closePrivateSubView();
    await loadMaps();
  });
}

async function renderCollabSection(section, mapId) {
  section.hidden = false;
  section.innerHTML = '<span class="field-note">加载中……</span>';
  const response = await apiFetch(`${API_BASE}/maps/${mapId}/collaborators`, { headers: authHeaders() });
  const payload = await response.json().catch(() => ({}));
  if (!response || !response.ok) { section.innerHTML = `<span class="field-note">${escapeHTML(payload.error || "加载失败")}</span>`; return; }
  const members = payload.data || [];
  const isOwner = !!payload.isOwner;
  section.innerHTML = '<p class="private-map-detail-title"><span>协作成员（均可收藏/移除点位、重命名）</span></p>' +
    (members.length ? members.map((member) => `<div class="private-map-spot"><div class="private-map-spot-info"><strong>${escapeHTML(member.nickname || "社区成员")}</strong><span>用户 ID ${member.id}</span></div><span class="card-actions">${isOwner ? `<button class="remove-map-spot remove-collab-button" data-user-id="${member.id}" type="button">移除</button>` : ""}</span></div>`).join("") : '<p class="field-note">还没有协作者。添加后，对方能在自己的「我的私人地图」里看到这张地图并一起编辑。</p>') +
    (isOwner ? '<div class="collab-add"><input id="collabUsernameInput" type="text" placeholder="输入对方的用户名（或昵称）" maxlength="40"><button class="text-button" id="addCollabButton" type="button">添加协作者 +</button></div><div id="collabCandidates" class="collab-candidates"></div>' : "");
  section.querySelectorAll(".remove-collab-button").forEach((button) => button.addEventListener("click", async () => {
    const response2 = await apiFetch(`${API_BASE}/maps/${mapId}/collaborators/${button.dataset.userId}`, { method: "DELETE", headers: authHeaders() });
    if (!response2 || !response2.ok) { showToast("移除失败，请稍后重试"); return; }
    showToast("已移除协作者");
    await renderCollabSection(section, mapId);
  }));
  const addButton = section.querySelector("#addCollabButton");
  if (addButton) addButton.addEventListener("click", async () => {
    const input = section.querySelector("#collabUsernameInput");
    const username = input.value.trim();
    if (username.length < 2) { showToast("请输入对方的用户名"); return; }
    const response2 = await apiFetch(`${API_BASE}/maps/${mapId}/collaborators`, { method: "POST", headers: authHeaders({ "Content-Type": "application/json" }), body: JSON.stringify({ username }) });
    const payload2 = await response2.json().catch(() => ({}));
    if (!response2 || !response2.ok) {
      // 昵称撞名：展示候选列表让主人选择具体用户
      if (payload2.candidates?.length) { renderCandidatePicker(section, mapId, payload2.candidates); return; }
      showToast(payload2.error || "添加失败");
      return;
    }
    showToast(payload2.added ? `已添加 ${payload2.user.nickname || "社区成员"} 为协作者` : "该用户已经是协作者");
    input.value = "";
    await renderCollabSection(section, mapId);
  });
}

// 昵称重名时的候选选择：选中后按 user_id 精确添加（候选只含昵称与用户 ID，不暴露登录名）
function renderCandidatePicker(section, mapId, candidates) {
  const box = section.querySelector("#collabCandidates");
  if (!box) return;
  box.innerHTML = '<p class="field-note">以下用户昵称相同，请选择要添加的人：</p>' +
    candidates.map((candidate) => `<label class="map-pick-option"><input type="radio" name="collab-candidate" value="${candidate.id}"><span>${escapeHTML(candidate.nickname || "社区成员")}</span><small>用户 ID ${candidate.id}</small></label>`).join("") +
    '<button class="text-button" id="confirmCandidateButton" type="button">添加选中的用户 →</button>';
  const first = box.querySelector('input[name="collab-candidate"]');
  if (first) first.checked = true;
  box.querySelector("#confirmCandidateButton").addEventListener("click", async () => {
    const selected = box.querySelector('input[name="collab-candidate"]:checked');
    if (!selected) return;
    const response2 = await apiFetch(`${API_BASE}/maps/${mapId}/collaborators`, { method: "POST", headers: authHeaders({ "Content-Type": "application/json" }), body: JSON.stringify({ user_id: Number(selected.value) }) });
    const payload2 = await response2.json().catch(() => ({}));
    if (!response2 || !response2.ok) { showToast(payload2.error || "添加失败"); return; }
    showToast(payload2.added ? `已添加 ${payload2.user.nickname || "社区成员"} 为协作者` : "该用户已经是协作者");
    await renderCollabSection(section, mapId);
  });
}

/* ---------------- 应急地图：附近救援设施 + 一键求助（纯前端，联系人只存本机浏览器） ---------------- */
/* R3 隐私约束：打开面板绝不主动定位；只有用户点击「获取当前位置」按钮才发起；
   迟到/失效回调不得更新页面（seq 令牌防护）；调试事件只输出类别与计数，禁止输出经纬度。 */
const EMERGENCY_CATEGORIES = [
  { key: "police", icon: "ph:police-car", label: "警察局", keywords: "派出所|公安局", color: "#2F80ED" },
  { key: "hospital", icon: "ph:hospital", label: "医院", keywords: "医院|卫生院", color: "#E53E3E" },
  { key: "fire", icon: "ph:fire-truck", label: "消防", keywords: "消防", color: "#DD6B20" },
  { key: "shelter", icon: "ph:house-line", label: "避难所", keywords: "应急避难所|避难场所", color: "#38A169" }
];
const EMERGENCY_CONTACTS_KEY = "qingyuan-emergency-contacts";
const emergencyBackdrop = document.querySelector("#emergencyBackdrop");
const emergencyButton = document.querySelector("#emergencyButton");
let emergencyCenter = null;
let emergencyLocateSeq = 0; // 竞态令牌：面板关闭或再次请求后，旧回调全部失效
let emergencyLocateInFlight = false; // 重复点击防护
const emergencyMarkers = [];
const emergencyDebug = { panelOpen: 0, locateRequest: 0, locateGranted: 0, locateDenied: 0, locateTimeout: 0, locateUnsupported: 0 };

/* 可观察调试事件（无坐标）：真机验证用 logcat 过滤 "qy-debug" 即可确认定位调用时机 */
function emergencyDebugEvent(name) {
  if (Object.prototype.hasOwnProperty.call(emergencyDebug, name)) emergencyDebug[name] += 1;
  const payload = { event: `qy-debug:emergency-${name}`, total: { ...emergencyDebug } };
  try { console.debug(JSON.stringify(payload)); } catch { /* 忽略 */ }
  try { window.dispatchEvent(new CustomEvent("qy-debug", { detail: payload })); } catch { /* 非关键路径 */ }
}

function emergencyContacts() {
  try { return JSON.parse(localStorage.getItem(EMERGENCY_CONTACTS_KEY)) || []; } catch { return []; }
}

function sosText() {
  const time = new Date().toLocaleString("zh-CN");
  if (!emergencyCenter) return `【紧急求助】我需要帮助！定位暂不可用，请直接拨打我的电话。发送时间：${time}`;
  const label = emergencyCenter.isFallback ? "参考中心（非本人实时GPS）" : "我的位置";
  const url = `https://uri.amap.com/marker?position=${emergencyCenter.lng},${emergencyCenter.lat}&name=${encodeURIComponent(label)}`;
  const accuracy = emergencyCenter.isFallback
    ? "（注意：当前未获取实时定位，坐标为手动确认的清远市区参考点）"
    : (emergencyCenter.accuracy ? `（误差约 ${Math.round(emergencyCenter.accuracy)} 米）` : "");
  return `【紧急求助】我需要帮助！位置参考：${url}${accuracy} 发送时间：${time}`;
}

function updateSosText() {
  const box = document.querySelector("#sosText");
  if (box) box.value = sosText();
}

function offerEmergencyFallbackCenter(reasonText) {
  const status = document.querySelector("#emergencyLocateStatus");
  emergencyCenter = null;
  updateSosText();
  if (!status) return;
  status.innerHTML = `${escapeHTML(reasonText)} <button type="button" class="text-button" id="useFallbackEmergencyCenterBtn">改用清远市区中心检索周边 →</button>`;
  const btn = document.getElementById("useFallbackEmergencyCenterBtn");
  if (btn) {
    btn.addEventListener("click", () => {
      const c = getSafeMapCenterObj();
      emergencyCenter = { lng: c.lng, lat: c.lat, accuracy: 0, isFallback: true };
      status.textContent = "当前使用清远市区参考中心（非本人实时定位），可点击下方分类检索周边 3 公里设施。";
      updateSosText();
    });
  }
}

function locateForEmergency() {
  /* 重复点击防护：上一次请求未结束时忽略新的点击 */
  if (emergencyLocateInFlight) {
    const busyStatus = document.querySelector("#emergencyLocateStatus");
    if (busyStatus) busyStatus.textContent = "正在等待上一次定位结果，请稍候……";
    return;
  }
  const seq = ++emergencyLocateSeq;
  emergencyLocateInFlight = true;
  emergencyDebugEvent("locateRequest"); // 调试事件：此处（且仅此处）允许发起一次系统定位
  const status = document.querySelector("#emergencyLocateStatus");
  emergencyCenter = null;
  updateSosText();
  if (!navigator.geolocation) {
    emergencyLocateInFlight = false;
    emergencyDebugEvent("locateUnsupported");
    offerEmergencyFallbackCenter("当前环境不支持定位服务。");
    return;
  }
  status.textContent = "正在请求实时定位……";
  navigator.geolocation.getCurrentPosition((position) => {
    if (seq !== emergencyLocateSeq) return; // 面板已关闭或已有更新请求，丢弃迟到回调
    emergencyLocateInFlight = false;
    emergencyDebugEvent("locateGranted");
    const acc = Math.round(position.coords.accuracy || 0);
    emergencyCenter = { lng: position.coords.longitude, lat: position.coords.latitude, accuracy: acc, isFallback: false };
    status.textContent = acc > 250
      ? `已获取近似位置（误差约 ${acc} 米，可能仅授予了大致位置权限）`
      : `已获取实时位置（误差约 ${acc} 米）`;
    updateSosText();
  }, (error) => {
    if (seq !== emergencyLocateSeq) return;
    emergencyLocateInFlight = false;
    emergencyDebugEvent(error && error.code === error.TIMEOUT ? "locateTimeout" : "locateDenied");
    const reason = error && error.code === error.TIMEOUT
      ? "定位请求超时，可再试一次，或改用清远市区中心检索周边。"
      : "未授予精确定位权限或定位服务已关闭，无法获取本人实时坐标。";
    offerEmergencyFallbackCenter(reason);
  }, { enableHighAccuracy: true, timeout: 8000 });
}

/* 打开应急面板：仅展示入口与联系人，绝不主动定位（R3 核心整改点） */
function openEmergencyPanel() {
  emergencyDebugEvent("panelOpen");
  emergencyLocateSeq += 1; // 使任何仍在途的旧定位回调失效
  emergencyLocateInFlight = false;
  emergencyCenter = null; // 历史位置不带入本次会话，更不会被标为实时位置
  emergencyBackdrop.hidden = false;
  renderEmergencyContacts();
  updateSosText();
  const status = document.querySelector("#emergencyLocateStatus");
  if (status) status.textContent = "未获取实时定位。所有拨号入口立即可用；需要按位置检索周边设施时，请点击下方「获取当前位置」（仅在你点击后才申请定位）。";
  const results = document.querySelector("#emergencyResults");
  if (results) results.innerHTML = '<p class="field-note">点上面的分类，搜索你附近 3 公里内的应急设施（需先完成定位或改用参考中心）。</p>';
}

function renderEmergencyContacts() {
  const list = document.querySelector("#contactList");
  if (!list) return;
  const contacts = emergencyContacts();
  list.innerHTML = contacts.length ? contacts.map((contact, index) => `<div class="private-map-spot"><div class="private-map-spot-info"><strong>${escapeHTML(contact.name)}</strong><span>${escapeHTML(contact.phone)}</span></div><span class="card-actions"><a class="text-button" href="tel:${escapeHTML(contact.phone)}"><iconify-icon icon="ph:phone" inline></iconify-icon> 电话</a><button class="text-button sms-contact-button" data-phone="${escapeHTML(contact.phone)}" type="button"><iconify-icon icon="ph:envelope-simple" inline></iconify-icon> 发定位短信</button><button class="remove-map-spot" data-index="${index}" type="button">移除</button></span></div>`).join("") : '<p class="field-note">还没有紧急联系人。联系人只保存在这台设备的浏览器里，不会上传。</p>';
  list.querySelectorAll(".remove-map-spot").forEach((button) => button.addEventListener("click", () => {
    const contacts = emergencyContacts();
    contacts.splice(Number(button.dataset.index), 1);
    localStorage.setItem(EMERGENCY_CONTACTS_KEY, JSON.stringify(contacts));
    renderEmergencyContacts();
  }));
  list.querySelectorAll(".sms-contact-button").forEach((button) => button.addEventListener("click", () => {
    location.href = `sms:${button.dataset.phone}?body=${encodeURIComponent(sosText())}`;
  }));
}

function clearEmergencyMarkers() {
  if (typeof map !== "undefined" && map) emergencyMarkers.forEach((marker) => map.remove(marker));
  emergencyMarkers.length = 0;
}

async function searchEmergencyFacilities(key) {
  const category = EMERGENCY_CATEGORIES.find((item) => item.key === key);
  const results = document.querySelector("#emergencyResults");
  if (!category || !results) return;
  if (!emergencyCenter) {
    showToast("请先完成定位，或点击上方「改用清远市区中心检索周边」");
    return;
  }
  const activeMap = await requireMainMap(true);
  if (!activeMap || typeof AMap === "undefined") {
    showToast("需先同意开启高德地图服务后才能检索周边 3 公里设施，您仍可直接使用下方 110/120/119 快捷拨号");
    return;
  }
  results.innerHTML = '<span class="field-note">搜索中……</span>';
  AMap.plugin("AMap.PlaceSearch", () => {
    const search = new AMap.PlaceSearch({ pageSize: 10, extensions: "base" });
    search.searchNearBy(category.keywords, [emergencyCenter.lng, emergencyCenter.lat], 3000, (status, result) => {
      const pois = status === "complete" && result.poiList ? result.poiList.pois || [] : [];
      if (!pois.length) { results.innerHTML = '<p class="field-note">附近 3 公里内没有找到，可以换个分类，或直接用下面的快捷拨号。</p>'; return; }
      clearEmergencyMarkers();
      results.innerHTML = pois.map((poi) => {
        const address = typeof poi.address === "string" ? poi.address : "";
        const distance = poi.distance ? ` · 约 ${Math.round(poi.distance)} 米` : "";
        const link = `https://uri.amap.com/navigation?to=${poi.location.lng},${poi.location.lat},${encodeURIComponent(poi.name)}&mode=car&src=qymap-emergency`;
        return `<div class="private-map-spot"><div class="private-map-spot-info"><strong>${category.icon} ${escapeHTML(poi.name)}</strong><span>${escapeHTML(address)}${distance}</span></div><span class="card-actions"><a class="text-button navigate-link" href="${link}" target="_blank" rel="noopener">导航 →</a></span></div>`;
      }).join("");
      if (!hasMapReady()) return;
      pois.forEach((poi) => {
        const marker = new AMap.Marker({
          position: [poi.location.lng, poi.location.lat],
          content: `<div class="marker-pin"><span class="marker-pin-body" style="--marker-color:${category.color}"><iconify-icon icon="${category.icon}" inline></iconify-icon></span></div>`,
          offset: new AMap.Pixel(-16, -41),
          title: poi.name
        });
        map.add(marker);
        emergencyMarkers.push(marker);
      });
      map.setFitView(emergencyMarkers, false, [60, 60, 60, 60]);
    });
  });
}

emergencyButton.addEventListener("click", () => {
  openEmergencyPanel();
});
const emergencyLocateBtn = document.querySelector("#emergencyLocateBtn");
if (emergencyLocateBtn) emergencyLocateBtn.addEventListener("click", () => locateForEmergency());
document.querySelector("#closeEmergencyButton").addEventListener("click", () => {
  emergencyLocateSeq += 1; // 撤回：所有在途定位回调立即失效，页面不再被更新
  emergencyLocateInFlight = false;
  emergencyCenter = null;
  emergencyBackdrop.hidden = true;
  clearEmergencyMarkers();
});
document.querySelectorAll(".emergency-categories button").forEach((button) => button.addEventListener("click", () => searchEmergencyFacilities(button.dataset.ekey)));
document.querySelector("#copySosButton").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText(sosText()); showToast("求救信息已复制，粘贴发给家人朋友即可"); }
  catch { window.prompt("复制下面的求救信息", sosText()); }
});
document.querySelector("#addContactButton").addEventListener("click", () => {
  const nameInput = document.querySelector("#contactName");
  const phoneInput = document.querySelector("#contactPhone");
  const name = nameInput.value.trim();
  const phone = phoneInput.value.trim();
  if (name.length < 1) { showToast("请填写联系人称呼"); return; }
  if (!/^[+\d][\d\-]{4,14}$/.test(phone)) { showToast("请填写正确的手机号"); return; }
  const contacts = emergencyContacts();
  if (contacts.some((contact) => contact.phone === phone)) { showToast("这个号码已经添加过了"); return; }
  contacts.push({ name, phone });
  localStorage.setItem(EMERGENCY_CONTACTS_KEY, JSON.stringify(contacts));
  nameInput.value = "";
  phoneInput.value = "";
  renderEmergencyContacts();
  showToast("已添加紧急联系人");
});

/* ---------------- 回收站：最近删除的地图可恢复或彻底删除 ---------------- */
const trashToggleButton = document.querySelector("#trashToggleButton");

async function refreshTrashView() {
  const detail = document.querySelector("#privateMapDetail");
  pmTrashOpen = true;
  state.openMapId = null;
  setPrivateSubViewVisible(true);
  detail.innerHTML = '<div class="pd-topbar"><button class="pd-back" id="pdTrashBack" type="button">‹ 全部清单</button></div><div class="pm-empty-card">正在加载回收站…</div>';
  const back0 = detail.querySelector("#pdTrashBack");
  if (back0) back0.addEventListener("click", closePrivateSubView);

  const response = await apiFetch(`${API_BASE}/maps/trash`, { headers: authHeaders() });
  const payload = await response.json().catch(() => ({}));
  const headHTML = `<div class="pd-topbar"><button class="pd-back" id="pdTrashBack" type="button"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M15 18l-6-6 6-6"/></svg><span>全部清单</span></button></div>
    <div class="pd-sec-head"><h3>最近删除（保留 30 天）</h3></div>`;
  if (!response || !response.ok) {
    detail.innerHTML = headHTML + `<div class="pm-empty-card">${escapeHTML(payload.error || "加载失败，请稍后重试")}</div>`;
    detail.querySelector("#pdTrashBack").addEventListener("click", closePrivateSubView);
    return;
  }
  const rows = payload.data || [];
  if (!rows.length) {
    detail.innerHTML = headHTML + '<div class="pm-empty-card">回收站是空的。<br>移入回收站的私人地图会在这里保留 30 天，随时可以恢复。</div>';
    detail.querySelector("#pdTrashBack").addEventListener("click", closePrivateSubView);
    return;
  }
  detail.innerHTML = headHTML + '<div class="pd-spot-list">' + rows.map((row) => `<article class="pd-spot"><div class="pd-spot-info"><div class="pd-spot-name">${escapeHTML(row.name)}</div><div class="pd-spot-sub">${row.spot_count || 0} 个点位 · 删除于 ${escapeHTML(String(row.deleted_at || "").slice(0, 10))}</div></div><div class="pd-spot-acts"><button class="pd-spot-pin restore-map-button" data-map-id="${row.id}" type="button">恢复</button><button class="pd-spot-rm purge-map-button" data-map-id="${row.id}" type="button" aria-label="彻底删除"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M18 6L6 18M6 6l12 12"/></svg></button></div></article>`).join("") + "</div>";
  detail.querySelector("#pdTrashBack").addEventListener("click", closePrivateSubView);
  detail.querySelectorAll(".restore-map-button").forEach((button) => button.addEventListener("click", async () => {
    const response2 = await apiFetch(`${API_BASE}/maps/${button.dataset.mapId}/restore`, { method: "POST", headers: authHeaders() });
    const payload2 = await response2.json().catch(() => ({}));
    if (!response2 || !response2.ok) { showToast(payload2.error || "恢复失败"); return; }
    showToast("已恢复到私人地图");
    await loadMaps();
    await refreshTrashView();
  }));
  detail.querySelectorAll(".purge-map-button").forEach((button) => button.addEventListener("click", async () => {
    if (!window.confirm("彻底删除后无法恢复，确定吗？")) return;
    const response2 = await apiFetch(`${API_BASE}/maps/${button.dataset.mapId}?permanent=1`, { method: "DELETE", headers: authHeaders() });
    if (!response2 || !response2.ok) { showToast("删除失败，请稍后重试"); return; }
    showToast("已彻底删除");
    await refreshTrashView();
  }));
}

if (trashToggleButton) {
  trashToggleButton.addEventListener("click", () => {
    if (pmTrashOpen) {
      closePrivateSubView();
      return;
    }
    trashToggleButton.classList.add("active");
    refreshTrashView();
  });
}

// 私人地图筛选条与二合一新建抽屉事件接线
const pmFiltersEl = document.getElementById("pmFilters");
if (pmFiltersEl) {
  pmFiltersEl.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-pm-filter]");
    if (!btn) return;
    pmActiveFilter = btn.getAttribute("data-pm-filter") || "all";
    pmFiltersEl.querySelectorAll("[data-pm-filter]").forEach((el) => {
      const on = el.getAttribute("data-pm-filter") === pmActiveFilter;
      el.classList.toggle("is-active", on);
      el.setAttribute("aria-selected", on ? "true" : "false");
    });
    renderPrivateMaps();
  });
}
const pmOpenCreateBtn = document.getElementById("pmOpenCreateBtn");
if (pmOpenCreateBtn) pmOpenCreateBtn.addEventListener("click", () => openPrivateCreateSheet("manual"));
const pmAiShortcut = document.getElementById("pmAiShortcut");
if (pmAiShortcut) pmAiShortcut.addEventListener("click", () => openPrivateCreateSheet("ai"));
const pmCreateMask = document.getElementById("pmCreateMask");
if (pmCreateMask) {
  pmCreateMask.addEventListener("click", (e) => { if (e.target === pmCreateMask) closePrivateCreateSheet(); });
  const closeBtn = pmCreateMask.querySelector("#pmCreateClose");
  if (closeBtn) closeBtn.addEventListener("click", closePrivateCreateSheet);
  const tabsEl = pmCreateMask.querySelector("#pmCreateTabs");
  if (tabsEl) {
    tabsEl.addEventListener("click", (e) => {
      const b = e.target.closest("[data-pm-tab]");
      if (b) switchPrivateCreateTab(b.getAttribute("data-pm-tab"));
    });
  }
  const chipsEl = pmCreateMask.querySelector("#pmThemeChips");
  if (chipsEl) {
    chipsEl.addEventListener("click", (e) => {
      const chip = e.target.closest("[data-pm-theme]");
      if (!chip) return;
      const inp = document.getElementById("autoThemeInput");
      if (inp) { inp.value = chip.getAttribute("data-pm-theme") || ""; inp.focus(); }
    });
  }
}

window.QYPrivateUI = {
  handleBack() {
    if (pmCreateOpen) { closePrivateCreateSheet(); return true; }
    if (state.openMapId != null || pmTrashOpen) { closePrivateSubView(); return true; }
    return false;
  },
  closeAll() {
    if (pmCreateOpen) closePrivateCreateSheet();
    if (state.openMapId != null || pmTrashOpen) closePrivateSubView();
  },
  openCreateSheet: openPrivateCreateSheet
};

async function highlightMapSpots(mapId) {
  const mapItem = state.myMaps.find((m) => m.id === mapId);
  const ids = new Set((mapItem?.spot_ids || []).map(String));
  if (!ids.size) { showToast("这张地图还没有点位"); return; }
  const activeMap = await requireMainMap(true);
  state.highlightIds = ids;
  renderMarkers();
  const source = state.myOnly ? state.spots : state.mapSpots;
  const targets = source.filter((spot) => ids.has(String(spot.id)) && spot.locationVerified !== false);
  if (!targets.length) { showToast("地图数据尚未同步，稍后再试"); return; }
  if (!activeMap) {
    showToast("开启地图授权后即可在主地图查看高亮收藏点位");
    return;
  }
  if (window.QYShell && typeof window.QYShell.go === "function") window.QYShell.go("map");
  if (targets.length === 1) {
    map.setZoomAndCenter(16, [targets[0].lng, targets[0].lat]);
  } else {
    const lngs = targets.map((spot) => spot.lng);
    const lats = targets.map((spot) => spot.lat);
    map.setBounds(new AMap.Bounds(new AMap.LngLat(Math.min(...lngs), Math.min(...lats)), new AMap.LngLat(Math.max(...lngs), Math.max(...lats))));
  }
  showToast(`已在主地图高亮 ${targets.length} 个收藏点位`);
}

document.querySelector("#authButton").addEventListener("click", async () => {
  if (!state.currentUser) { openAuth(); return; }
  await apiFetch(`${API_BASE}/auth/logout`, { method: "POST", headers: authHeaders() }); localStorage.removeItem(AUTH_TOKEN_KEY); state.currentUser = null; state.myMaps = []; state.savedMapName = {}; state.openMapId = null; renderPrivateMaps(); trashToggleButton.classList.remove("active"); document.querySelector("#privateMapDetail").hidden = true; updateAuthUI(); showToast("已退出登录");
});
document.querySelector("#closeAuthButton").addEventListener("click", () => { authBackdrop.hidden = true; });
document.querySelector("#authSwitchButton").addEventListener("click", () => {
  // 注册已移至独立页面 register.html：Turnstile 只在注册页加载，避免其 CSP 影响主页面地图
  location.href = "register.html";
});
// 手机号归一化：与后端一致（去空格/连字符/+86 前缀）
function normalizePhone(value) {
  let phone = String(value ?? "").replace(/[\s-]/g, "");
  if (/^\+?86(?=\d{11}$)/.test(phone)) phone = phone.replace(/^\+?86/, "");
  return /^1[3-9]\d{9}$/.test(phone) ? phone : null;
}

function showAuthLoginView() {
  document.querySelector("#authForm").hidden = false;
  document.querySelector("#authSwitchButton").hidden = false;
  document.querySelector("#forgotPasswordButton").hidden = false;
  document.querySelector("#phoneResetPanel").hidden = true;
  document.querySelector("#forgotPanel").hidden = true;
  document.querySelector("#authTitle").textContent = "登录清远地图";
  document.querySelector("#authMessage").textContent = "";
}

document.querySelector("#forgotPasswordButton").addEventListener("click", () => {
  // 默认走手机号快速找回：核验通过立即改密，无需等管理员审核
  document.querySelector("#authForm").hidden = true;
  document.querySelector("#authSwitchButton").hidden = true;
  document.querySelector("#forgotPasswordButton").hidden = true;
  document.querySelector("#phoneResetPanel").hidden = false;
  document.querySelector("#authTitle").textContent = "通过手机号找回密码";
  document.querySelector("#authMessage").textContent = "";
  document.querySelector("#phoneResetMessage").textContent = "";
  document.querySelector("#phoneResetUsername").focus();
});

document.querySelector("#phoneResetBackButton").addEventListener("click", showAuthLoginView);
document.querySelector("#toAdminResetButton").addEventListener("click", () => {
  document.querySelector("#phoneResetPanel").hidden = true;
  document.querySelector("#forgotPanel").hidden = false;
  document.querySelector("#authTitle").textContent = "申请重置密码（人工审核）";
  document.querySelector("#forgotMessage").textContent = "";
});
document.querySelector("#toPhoneResetButton").addEventListener("click", () => {
  document.querySelector("#forgotPanel").hidden = true;
  document.querySelector("#phoneResetPanel").hidden = false;
  document.querySelector("#authTitle").textContent = "通过手机号找回密码";
});

document.querySelector("#phoneResetForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const message = document.querySelector("#phoneResetMessage");
  const username = document.querySelector("#phoneResetUsername").value.trim();
  const phone = normalizePhone(document.querySelector("#phoneResetPhone").value);
  const newPassword = document.querySelector("#phoneResetPassword").value;
  if (!username) { message.textContent = "请填写注册时的用户名"; return; }
  if (!phone) { message.textContent = "手机号格式不正确：请输入 11 位大陆手机号"; return; }
  if (newPassword.length < 8 || !/[A-Za-z]/.test(newPassword) || !/\d/.test(newPassword)) { message.textContent = "新密码至少 8 位，需同时包含字母和数字"; return; }
  const button = document.querySelector("#phoneResetSubmitButton");
  button.disabled = true;
  message.textContent = "核验中……";
  try {
    const response = await apiFetch(`${API_BASE}/auth/reset-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, phone, newPassword })
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || "重置失败");
    // 重置成功：直接用新密码自动登录（把用户名带回登录框，体验更顺）
    message.textContent = "密码已重置，正在自动登录……";
    const loginResponse = await apiFetch(`${API_BASE}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password: newPassword })
    });
    const loginPayload = await loginResponse.json().catch(() => ({}));
    if (!loginResponse.ok) throw new Error(loginPayload.error || "自动登录失败，请手动登录");
    localStorage.setItem(AUTH_TOKEN_KEY, loginPayload.token);
    state.currentUser = loginPayload.user;
    updateAuthUI();
    showToast("密码已重置并登录成功");
    authBackdrop.hidden = true;
  } catch (error) {
    message.textContent = error.message;
  }
  button.disabled = false;
});

document.querySelector("#forgotBackButton").addEventListener("click", showAuthLoginView);

document.querySelector("#forgotForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const message = document.querySelector("#forgotMessage");
  const username = document.querySelector("#forgotUsername").value.trim();
  if (!username) { message.textContent = "请填写用户名"; return; }
  document.querySelector("#forgotSubmitButton").disabled = true;
  message.textContent = "提交中……";
  try {
    const response = await fetch(`${API_BASE}/auth/reset-request`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, note: document.querySelector("#forgotNote").value.trim() }) });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || "提交失败");
    message.textContent = payload.message || "申请已提交";
  } catch (error) {
    message.textContent = error.message;
  }
  document.querySelector("#forgotSubmitButton").disabled = false;
});

// 强制改密：临时密码登录后必须设置新密码才能继续
const forceChangeBackdrop = document.querySelector("#forceChangeBackdrop");
function showForceChange() { forceChangeBackdrop.hidden = false; }
document.querySelector("#forceChangeForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const message = document.querySelector("#forceChangeMessage");
  const newPassword = document.querySelector("#forceNewPassword").value;
  message.textContent = "保存中……";
  try {
    const response = await fetch(`${API_BASE}/auth/change-password`, { method: "POST", headers: authHeaders({ "Content-Type": "application/json" }), body: JSON.stringify({ newPassword }) });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || "修改失败");
    // 改密成功：重载页面清掉 URL 参数与全部临时状态
    location.href = location.pathname;
  } catch (error) {
    message.textContent = error.message;
  }
});
document.querySelector("#authForm").addEventListener("submit", async (event) => {
  event.preventDefault(); const data = Object.fromEntries(new FormData(event.currentTarget));
  const message = document.querySelector("#authMessage"); message.textContent = "处理中……";
  try { const response = await apiFetch(`${API_BASE}/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: data.username, password: data.password }) }); const payload = await response.json(); if (!response.ok) throw new Error(payload.error || "请求失败"); localStorage.setItem(AUTH_TOKEN_KEY, payload.token); state.currentUser = payload.user; authBackdrop.hidden = true; updateAuthUI(); if (payload.mustChangePassword) { location.href = location.pathname + "?forceChange=1"; return; } await loadMaps(); showToast(`欢迎，${payload.user.nickname || payload.user.username}`); } catch (error) { message.textContent = error.message; }
});
/* ---------------- 提交表单 · 子标签：分类下再细分自定义标签（美食有预设建议） ---------------- */
const TAG_PRESETS = { food: ["早茶", "烧烤", "火锅", "小炒", "甜品", "夜宵", "粉面", "奶茶"] };
const tagSection = document.querySelector("#tagSection");
const tagChips = document.querySelector("#tagChips");
const tagCustomInput = document.querySelector("#tagCustomInput");
const selectedTags = new Set();

async function renderTagChips(category) {
  const presets = TAG_PRESETS[category] || [];
  // 从后端聚合该分类下现存子标签（按使用次数排序）——用户输入新标签即「创建」子集分类
  let existing = [];
  try {
    const response = await apiFetch(`${API_BASE}/tags?category=${encodeURIComponent(category)}`);
    const payload = await response.json();
    existing = (Array.isArray(payload.data) ? payload.data : []).map((item) => item.tag);
  } catch { /* 聚合失败时只用预设标签 */ }
  const suggestions = [...new Set([...presets, ...existing])];
  tagChips.innerHTML = suggestions.length
    ? suggestions.map((tag) => `<button type="button" class="tag-chip${selectedTags.has(tag) ? " on" : ""}" data-tag="${tag}">${tag}</button>`).join("")
    : '<span class="field-note">该分类暂无建议标签，可直接在下方输入创建自定义子标签</span>';
  tagChips.querySelectorAll("button[data-tag]").forEach((button) => button.addEventListener("click", () => {
    const tag = button.dataset.tag;
    if (selectedTags.has(tag)) { selectedTags.delete(tag); button.classList.remove("on"); return; }
    if (selectedTags.size >= 5) { showToast("最多选 5 个子标签"); return; }
    selectedTags.add(tag);
    button.classList.add("on");
  }));
}

document.querySelector("select[name=category]").addEventListener("change", (event) => {
  selectedTags.clear();
  renderTagChips(event.target.value);
});
renderTagChips(document.querySelector("select[name=category]").value || "food");

// 组装提交的子标签：选中的预设 + 自定义输入（逗号分隔），合计最多 5 个
function collectFormTags() {
  const custom = tagCustomInput.value.split(/[,，、\s]+/).map((tag) => tag.trim()).filter(Boolean);
  const tags = [...new Set([...selectedTags, ...custom])];
  if (tags.length > 5) { showToast("子标签最多 5 个"); return null; }
  return tags;
}

document.querySelector("#mapForm").addEventListener("submit", async (event) => { event.preventDefault(); const form = event.currentTarget; const name = new FormData(form).get("name"); try { const response = await apiFetch(`${API_BASE}/maps`, { method: "POST", headers: authHeaders({ "Content-Type": "application/json" }), body: JSON.stringify({ name }) }); const payload = await response.json().catch(() => ({})); if (!response.ok) throw new Error(payload.error || "创建失败"); form.reset(); closePrivateCreateSheet(); await loadMaps(); showToast(`私人地图“${payload.name}”已创建`); } catch (error) { showToast(error.message || "创建失败"); } });
// AI 生成私人地图：输入主题，模型从已上线点位中挑 2-8 个自动建图
document.querySelector("#autoMapForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const theme = new FormData(form).get("theme");
  const button = form.querySelector("button");
  button.disabled = true; button.textContent = "正在挑选点位…";
  try {
    const response = await apiFetch(`${API_BASE}/maps/auto`, { method: "POST", headers: authHeaders({ "Content-Type": "application/json" }), body: JSON.stringify({ theme }) });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || "生成失败");
    form.reset();
    closePrivateCreateSheet();
    await loadMaps();
    showToast(`已创建「${payload.name}」，挑了 ${payload.spot_ids?.length || 0} 个点位`);
  } catch (error) { showToast(error.message || "生成失败"); }
  finally { button.disabled = false; button.textContent = "生成私人地图"; }
});
render();
loadPublicSpots();
checkLogin();
// 从「全部地点 / 最近加入」页点地址跳回时（index.html?spot=ID&focus=map）：
// 直接切到首页实时地图并定位到该点位（与热门卡片上点地址的站内定位一致）；
// 带 &detail=1 时打开点评详情（all.html 的「点评」入口）
const requestedSpot = new URLSearchParams(location.search).get("spot");
if (requestedSpot) {
  const openDetail = new URLSearchParams(location.search).has("detail");
  const focusMap = new URLSearchParams(location.search).get("focus") === "map";
  const waitForSpot = (tries) => {
    const spot = findSpotAnywhere(requestedSpot);
    if (spot) {
      if (focusMap) {
        setTimeout(() => focusSpotOnMap(spot.id), 30);
        return;
      }
      if (openDetail) {
        openSpotDetail(spot.id, false);
      } else {
        setTimeout(() => focusSpotOnMap(spot.id), 30);
      }
    } else if (tries > 0) {
      setTimeout(() => waitForSpot(tries - 1), 500);
    }
  };
  waitForSpot(20);
}
// 离线提交重发 + 联网即同步 + 定时检查新点位 + 审核结果提醒
flushOutbox();
window.addEventListener("online", flushOutbox);
setInterval(checkUpdates, 60000);
setInterval(checkReviewResults, 60000);
setupReviewReminder();
checkReviewResults();

/* ==================================================================
 * 大众点评：评分与评论（匿名 / 实名）
 * - 匿名点评：显示「匿名用户」+ 模糊头像，不返回任何作者信息，无法进入用户主页
 * - 实名点评：显示用户昵称 + 头像，点击头像可进入该用户公开主页
 * ================================================================== */
const AVATAR_COLORS = ["#5995a8", "#eb765e", "#b4778e", "#68a678", "#6f7fc0", "#d39a47"];
function avatarColor(seed) {
  const text = String(seed ?? "");
  let sum = 0;
  for (const ch of text) sum += ch.charCodeAt(0);
  return AVATAR_COLORS[sum % AVATAR_COLORS.length];
}
// 头像：有自定义头像用图片；没有则用昵称首字 + 按用户生成的底色
function avatarSpan(user, options = {}) {
  const size = options.small ? " small" : "";
  const seed = options.seed ?? (user ? (user.id ?? user.nickname ?? user.username ?? "") : "");
  const name = user ? (user.nickname || user.username || "用") : "?";
  const inner = user && user.avatar_url
    ? `<img src="${escapeHTML(user.avatar_url)}" alt="${escapeHTML(name)}的头像">`
    : escapeHTML(String(name).trim().charAt(0).toUpperCase() || "?");
  return `<span class="avatar${size}" style="--avatar-color:${avatarColor(seed)}">${inner}</span>`;
}
// 匿名头像：模糊人形图标，配合「匿名用户」名称展示
function anonymousAvatarSpan(small = false) {
  return `<span class="avatar anonymous${small ? " small" : ""}" aria-hidden="true"><iconify-icon icon="ph:user" inline></iconify-icon></span>`;
}
function starsHTML(rating) {
  const value = Math.max(0, Math.min(5, Math.round(Number(rating) || 0)));
  return Array.from({ length: 5 }, (_, index) => `<span class="${index < value ? "on" : ""}">★</span>`).join("");
}
function ratingLineHTML(spot) {
  if (!spot || !spot.review_count) return "";
  return `<div class="card-rating"><span class="stars">${starsHTML(spot.avg_rating)}</span>${Number(spot.avg_rating).toFixed(1)}<small>${spot.review_count} 条点评</small></div>`;
}
function formatReviewTime(value) { return escapeHTML(String(value || "").slice(0, 16)); }

/* ---------------- 地点详情 + 评论区（左列就地面板：覆盖 hero，右侧地图保留定位显示） ---------------- */
const detailPanel = document.querySelector("#detailPanel");
const introPanel = document.querySelector(".intro-panel");
let detailSpotId = null;
let reviewStarValue = 5;

function showDetailPanel() {
  if (introPanel) introPanel.hidden = true;
  detailPanel.hidden = false;
  detailPanel.scrollIntoView({ behavior: "smooth", block: "start" });
}
// 进入详情前的高亮集合（如 AI 推荐的高亮），关闭详情时恢复
let highlightBeforeDetail = null;
let mapViewportBeforeDetail = null;
function hideDetailPanel() {
  stopPhotoAutoPlay();
  closePhotoLightbox();
  closeSpotInfoWindow();
  detailPanel.hidden = true;
  if (introPanel) introPanel.hidden = false;
  state.highlightIds = highlightBeforeDetail || new Set();
  highlightBeforeDetail = null;
  renderMarkers();
  if (mapViewportBeforeDetail && hasMapReady()) {
    try {
      map.setZoomAndCenter(mapViewportBeforeDetail.zoom, mapViewportBeforeDetail.center, true);
    } catch (e) { }
  }
  mapViewportBeforeDetail = null;
}

function setReviewStars(value) {
  reviewStarValue = value;
  document.querySelectorAll("#starInput button").forEach((button, index) => button.classList.toggle("on", index < value));
}

function renderStarInput() {
  const holder = document.querySelector("#starInput");
  holder.innerHTML = Array.from({ length: 5 }, (_, index) => `<button type="button" data-star="${index + 1}" class="${index < reviewStarValue ? "on" : ""}" aria-label="${index + 1} 星">★</button>`).join("");
  holder.querySelectorAll("button").forEach((button) => button.addEventListener("click", () => setReviewStars(Number(button.dataset.star))));
}

function findSpotAnywhere(spotId) {
  return state.spots.find((item) => String(item.id) === String(spotId))
    || state.mapSpots.find((item) => String(item.id) === String(spotId));
}

function openSpotDetail(spotId, panMap = false) {
  const spot = findSpotAnywhere(spotId);
  if (!spot) { showToast("未找到该地点"); return; }
  detailSpotId = spot.id;
  if (detailPanel.hidden) {
    highlightBeforeDetail = state.highlightIds;
    if (hasMapReady()) {
      try {
        const c = map.getCenter();
        mapViewportBeforeDetail = { zoom: map.getZoom(), center: [c.getLng(), c.getLat()] };
      } catch (e) {
        mapViewportBeforeDetail = null;
      }
    }
  }
  state.highlightIds = new Set([String(spot.id)]);
  renderMarkers();
  if (panMap && hasMapReady() && Number.isFinite(spot.lat) && Number.isFinite(spot.lng)) {
    try { map.setZoomAndCenter(16, [spot.lng, spot.lat], true); } catch (e) { }
  }
  showSpotInfoWindow(spot);
  const item = categories[spot.category] || categories.all;
  const image = document.querySelector("#detailImage");
  if (spot.image_url) { image.src = spot.image_url; image.hidden = false; image.alt = spot.name; } else { image.hidden = true; image.removeAttribute("src"); }
  document.querySelector("#detailTitle").textContent = spot.name;
  const tag = document.querySelector("#detailCategory");
  tag.textContent = item.label;
  tag.style.setProperty("--chip-color", item.color);
  const navigate = document.querySelector("#detailNavigate");
  navigate.href = navigationURL(spot);
  navigate.dataset.navId = spot.id;
  navigate.innerHTML = `<iconify-icon icon="ph:navigation-arrow" inline></iconify-icon> ${escapeHTML(spot.address || "地图上的目的地")} · 导航`;
  document.querySelector("#detailDescription").textContent = spot.description || "";
  // 子标签展示在详情元信息区
  const detailTags = parseSpotTagsClient(spot.tags);
  document.querySelector("#detailTags").innerHTML = detailTags ? detailTags : "";
  document.querySelector("#ratingSummary").innerHTML = '<span class="field-note">评分加载中…</span>';
  document.querySelector("#reviewList").innerHTML = '<span class="field-note">点评加载中…</span>';
  document.querySelector("#reviewMessage").textContent = "";
  // 表单可见性：未登录提示登录；登录则展示（提交逻辑里会预填我的点评）
  document.querySelector("#reviewForm").hidden = !state.currentUser;
  document.querySelector("#reviewLoginHint").hidden = Boolean(state.currentUser);
  // 补图区块：登录用户在详情页直接给点位追加照片
  document.querySelector("#detailPhotoBlock").hidden = !state.currentUser;
  document.querySelector("#detailWallImage").value = "";
  renderDetailPhotoCarousel(spot.id);
  showDetailPanel();
  renderStarInput();
  setReviewStars(5);
  document.querySelector("#reviewContent").value = "";
  document.querySelector("#reviewAnonymous").checked = false;
  document.querySelector("#reviewSubmitButton").innerHTML = '发表点评 <span>→</span>';
  document.querySelector("#reviewFormLabel").textContent = "我的点评（一人一店一条，再次提交为修改）";
  loadSpotReviews(spot.id);
}

async function loadSpotReviews(spotId) {
  try {
    const response = await apiFetch(`${API_BASE}/spots/${spotId}/reviews`, { headers: authHeaders() });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || "点评加载失败");
    const reviews = Array.isArray(payload.data) ? payload.data : [];
    const stats = payload.stats || {};
    renderRatingSummary(stats);
    renderReviewList(reviews);
    prefillMyReview(reviews);
    syncSpotRating(spotId, stats);
  } catch (error) {
    document.querySelector("#ratingSummary").innerHTML = `<span class="field-note">${escapeHTML(error.message || "评分加载失败")}</span>`;
    document.querySelector("#reviewList").innerHTML = '<span class="field-note">点评加载失败，请稍后重试</span>';
  }
}

function renderRatingSummary(stats) {
  const holder = document.querySelector("#ratingSummary");
  if (!stats || !stats.count) { holder.innerHTML = '<span class="field-note">还没有评分，来做第一个点评的人吧</span>'; return; }
  holder.innerHTML = `<span class="rating-value">${Number(stats.average).toFixed(1)}</span><span class="rating-sub"><span class="stars">${starsHTML(stats.average)}</span><span>${stats.count} 条点评</span></span>`;
}

function renderReviewList(reviews) {
  const holder = document.querySelector("#reviewList");
  if (!reviews.length) { holder.innerHTML = '<div class="empty-state">还没有点评，点上方评分抢个沙发吧。</div>'; return; }
  holder.innerHTML = reviews.map((review) => {
    // 匿名点评：user 为空（后端不返回任何作者字段），展示匿名用户 + 模糊头像
    const head = review.anonymous || !review.user
      ? `<div class="review-anon-name">${anonymousAvatarSpan()}匿名用户<span class="review-badge">匿名</span></div>`
      : `<button class="review-user" data-user-id="${review.user.id}" type="button" title="查看 TA 的主页">${avatarSpan(review.user)}<strong class="review-name">${escapeHTML(review.user.nickname || review.user.username || "社区成员")}</strong></button>`;
    return `<article class="review-item${review.anonymous ? " anonymous" : ""}">${head}<div class="review-body"><span class="stars">${starsHTML(review.rating)}</span><p>${escapeHTML(review.content)}</p><span class="review-foot"><small>${formatReviewTime(review.created_at)}</small>${review.mine ? `<button class="review-delete" data-review-delete-id="${review.id}" type="button">删除我的点评</button>` : ""}</span></div></article>`;
  }).join("");
}

// 已有我的点评：预填评分/内容/匿名状态，按钮变为「保存修改」
function prefillMyReview(reviews) {
  const mine = reviews.find((review) => review.mine);
  if (!mine || !state.currentUser) return;
  setReviewStars(mine.rating);
  document.querySelector("#reviewContent").value = mine.content;
  document.querySelector("#reviewAnonymous").checked = Boolean(mine.anonymous);
  document.querySelector("#reviewSubmitButton").innerHTML = '保存修改 <span>→</span>';
  document.querySelector("#reviewFormLabel").textContent = "我的点评（再次提交会覆盖原内容）";
}

// 评分变化同步到列表卡片与地图弹窗的展示
function syncSpotRating(spotId, stats) {
  const patch = (list) => {
    const target = list.find((item) => String(item.id) === String(spotId));
    if (target) { target.avg_rating = stats.average; target.review_count = stats.count; }
  };
  patch(state.spots);
  patch(state.mapSpots);
  renderList();
  renderMarkers();
}

document.querySelector("#reviewForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!state.currentUser) { openAuth(); return; }
  const message = document.querySelector("#reviewMessage");
  const content = document.querySelector("#reviewContent").value.trim();
  if (content.length < 2) { message.textContent = "点评内容至少 2 个字"; return; }
  const button = document.querySelector("#reviewSubmitButton");
  button.disabled = true;
  message.textContent = "提交中……";
  try {
    const response = await apiFetch(`${API_BASE}/spots/${detailSpotId}/reviews`, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ rating: reviewStarValue, content, anonymous: document.querySelector("#reviewAnonymous").checked })
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || "点评失败");
    message.textContent = "";
    showToast(payload.updated ? "点评已更新" : "点评已发表");
    await loadSpotReviews(detailSpotId);
  } catch (error) {
    message.textContent = error.message;
  }
  button.disabled = false;
});

async function deleteMyReview(reviewId) {
  if (!window.confirm("确定删除这条点评吗？")) return;
  try {
    const response = await apiFetch(`${API_BASE}/reviews/${reviewId}`, { method: "DELETE", headers: authHeaders() });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || "删除失败");
    showToast("点评已删除");
    if (detailSpotId) await loadSpotReviews(detailSpotId);
  } catch (error) {
    showToast(error.message);
  }
}

/* ---------------- 详情页照片轮播（自动播放 + 触摸滑动）与点击放大灯箱 ---------------- */
let detailPhotos = [];
let detailPhotoIndex = 0;
let detailPhotoTimer = null;

function stopPhotoAutoPlay() { if (detailPhotoTimer) { clearInterval(detailPhotoTimer); detailPhotoTimer = null; } }
function showDetailPhoto(index) {
  if (!detailPhotos.length) return;
  detailPhotoIndex = (index + detailPhotos.length) % detailPhotos.length;
  document.querySelector("#detailPhotoTrack").style.transform = `translateX(-${detailPhotoIndex * 100}%)`;
  document.querySelectorAll("#detailPhotoDots button").forEach((dot, i) => dot.classList.toggle("on", i === detailPhotoIndex));
}

async function renderDetailPhotoCarousel(spotId) {
  stopPhotoAutoPlay();
  detailPhotos = [];
  detailPhotoIndex = 0;
  const carousel = document.querySelector("#detailPhotoCarousel");
  const empty = document.querySelector("#detailPhotoEmpty");
  const dots = document.querySelector("#detailPhotoDots");
  const track = document.querySelector("#detailPhotoTrack");
  carousel.hidden = true;
  empty.hidden = false;
  empty.innerHTML = '<span class="field-note">照片加载中…</span>';
  try {
    const response = await apiFetch(`${API_BASE}/spots/${spotId}/photos`);
    const payload = await response.json();
    detailPhotos = (Array.isArray(payload.data) ? payload.data : []).map((photo) => photo.url);
  } catch { /* 加载失败按无照片处理，不影响补图 */ }
  if (!detailPhotos.length) { empty.innerHTML = '<span class="field-note">还没有照片，来传第一张</span>'; return; }
  empty.hidden = true;
  carousel.hidden = false;
  track.innerHTML = detailPhotos.map((url) => `<img src="${escapeHTML(url)}" alt="社区照片" data-lightbox-index="${detailPhotos.indexOf(url)}">`).join("");
  dots.innerHTML = detailPhotos.map((_, index) => `<button type="button" data-dot="${index}" aria-label="第 ${index + 1} 张"></button>`).join("");
  dots.querySelectorAll("button").forEach((button) => button.addEventListener("click", () => showDetailPhoto(Number(button.dataset.dot))));
  showDetailPhoto(0);
  // 自动轮播：4 秒一张；触摸滑动切换（手机直接划）
  detailPhotoTimer = setInterval(() => showDetailPhoto(detailPhotoIndex + 1), 4000);
}

document.querySelector("#detailPhotoPrev").addEventListener("click", () => { stopPhotoAutoPlay(); showDetailPhoto(detailPhotoIndex - 1); });
document.querySelector("#detailPhotoNext").addEventListener("click", () => { stopPhotoAutoPlay(); showDetailPhoto(detailPhotoIndex + 1); });
// 点击照片打开灯箱放大查看
document.querySelector("#detailPhotoTrack").addEventListener("click", (event) => {
  const img = event.target.closest("img");
  if (!img) return;
  stopPhotoAutoPlay();
  openPhotoLightbox(Number(img.dataset.lightboxIndex));
});
// 触摸滑动：左右划切换
(() => {
  const carousel = document.querySelector("#detailPhotoCarousel");
  let startX = 0;
  carousel.addEventListener("touchstart", (event) => { startX = event.touches[0].clientX; }, { passive: true });
  carousel.addEventListener("touchend", (event) => {
    const dx = event.changedTouches[0].clientX - startX;
    if (Math.abs(dx) > 40) { stopPhotoAutoPlay(); showDetailPhoto(detailPhotoIndex + (dx < 0 ? 1 : -1)); }
  }, { passive: true });
})();

/* ---------------- 灯箱：全屏放大查看，左右切换，Esc / 点空白关闭 ---------------- */
const photoLightbox = document.querySelector("#photoLightbox");
let lightboxIndex = 0;

function openPhotoLightbox(index) {
  if (!detailPhotos.length) return;
  // 先显示灯箱再更新内容：updateLightbox 有 hidden 守卫，顺序颠倒会导致 src 永远不设置
  photoLightbox.hidden = false;
  lightboxIndex = ((index % detailPhotos.length) + detailPhotos.length) % detailPhotos.length;
  updateLightbox();
}
function updateLightbox() {
  if (photoLightbox.hidden) return;
  document.querySelector("#lightboxImage").src = detailPhotos[lightboxIndex] || "";
  document.querySelector("#lightboxCount").textContent = `${lightboxIndex + 1} / ${detailPhotos.length}`;
  const single = detailPhotos.length < 2;
  document.querySelector("#lightboxPrev").hidden = single;
  document.querySelector("#lightboxNext").hidden = single;
}
function closePhotoLightbox() { photoLightbox.hidden = true; document.querySelector("#lightboxImage").src = ""; }

document.querySelector("#closeLightboxButton").addEventListener("click", closePhotoLightbox);
photoLightbox.addEventListener("click", (event) => { if (event.target === photoLightbox) closePhotoLightbox(); });
document.querySelector("#lightboxPrev").addEventListener("click", () => { lightboxIndex = (lightboxIndex - 1 + detailPhotos.length) % detailPhotos.length; updateLightbox(); });
document.querySelector("#lightboxNext").addEventListener("click", () => { lightboxIndex = (lightboxIndex + 1) % detailPhotos.length; updateLightbox(); });

document.querySelector("#reviewLoginButton").addEventListener("click", openAuth);
// 详情页补图：与编辑弹窗的补图同一后端流程（uploads → 照片墙追加）
document.querySelector("#detailUploadPhotoButton").addEventListener("click", async () => {
  if (!state.currentUser) { openAuth(); return; }
  if (!detailSpotId) return;
  const file = document.querySelector("#detailWallImage").files[0];
  if (!file) { showToast("请先选择一张照片"); return; }
  if (file.size > 20 * 1024 * 1024) { showToast("单张图片不能超过 20MB"); return; }
  const button = document.querySelector("#detailUploadPhotoButton");
  button.disabled = true; button.textContent = "上传中…";
  try {
    const uploadResponse = await fetch(`${API_BASE}/uploads`, { method: "POST", headers: authHeaders({ "Content-Type": file.type }), body: file });
    const uploadPayload = await uploadResponse.json().catch(() => ({}));
    if (!uploadResponse.ok) throw new Error(uploadPayload.error || "图片上传失败");
    await requestPhotoAppend(detailSpotId, uploadPayload.url);
    document.querySelector("#detailWallImage").value = "";
    showToast("照片已补充到点位");
    renderDetailPhotoCarousel(detailSpotId);
  } catch (error) {
    showToast(error.message);
  } finally {
    button.disabled = false; button.textContent = "上传照片";
  }
});
document.querySelector("#closeDetailButton").addEventListener("click", hideDetailPanel);
const shareDetailBtn = document.querySelector("#shareDetailButton");
if (shareDetailBtn) {
  shareDetailBtn.addEventListener("click", () => {
    const spot = findSpotAnywhere(detailSpotId);
    if (!spot) { showToast("暂无可分享的地点信息"); return; }
    if (window.QYShareSheet && typeof window.QYShareSheet.open === "function") {
      window.QYShareSheet.open({
        mode: "spot",
        title: spot.name || "清远好去处",
        spot
      });
    } else if (window.Android && typeof window.Android.shareText === "function") {
      window.Android.shareText(spot.name || "清远社区共享地图", `推荐一个清远好去处「${spot.name}」：${location.origin}/?spot=${encodeURIComponent(String(spot.id))}`);
    }
  });
}

/* ---------------- 用户公开主页（点击实名点评头像进入） ---------------- */
const profileBackdrop = document.querySelector("#profileBackdrop");

async function openUserProfile(userId) {
  document.querySelector("#profileTitle").textContent = "加载中…";
  document.querySelector("#profileJoined").textContent = "";
  document.querySelector("#profileStats").innerHTML = "";
  document.querySelector("#profileReviews").innerHTML = '<span class="field-note">加载中…</span>';
  profileBackdrop.hidden = false;
  try {
    const response = await apiFetch(`${API_BASE}/users/${userId}/profile`);
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || "加载失败");
    const user = payload.user;
    document.querySelector("#profileTitle").textContent = user.nickname || `用户 #${user.id}`;
    const avatarHolder = document.querySelector("#profileAvatar");
    avatarHolder.style.setProperty("--avatar-color", avatarColor(user.id));
    avatarHolder.innerHTML = user.avatar_url
      ? `<img src="${escapeHTML(user.avatar_url)}" alt="${escapeHTML(user.nickname)}的头像">`
      : escapeHTML(String(user.nickname || user.username || "?").charAt(0).toUpperCase());
    document.querySelector("#profileJoined").textContent = `加入于 ${String(user.created_at || "").slice(0, 10)}`;
    document.querySelector("#profileStats").innerHTML = `<div><strong>${payload.stats.public_reviews}</strong><span>公开点评</span></div><div><strong>${payload.stats.spots}</strong><span>提交地点</span></div>`;
    const reviews = Array.isArray(payload.reviews) ? payload.reviews : [];
    document.querySelector("#profileReviews").innerHTML = reviews.length
      ? reviews.map((review) => `<article class="review-item"><div class="review-anon-name">${avatarSpan(user)}<span class="profile-review-spot">${escapeHTML(review.spot_name)}</span></div><div class="review-body"><span class="stars">${starsHTML(review.rating)}</span><p>${escapeHTML(review.content)}</p><small>${formatReviewTime(review.created_at)}</small></div></article>`).join("")
      : '<div class="empty-state">TA 还没有公开点评（匿名点评不会出现在主页）。</div>';
  } catch (error) {
    document.querySelector("#profileTitle").textContent = "加载失败";
    document.querySelector("#profileReviews").innerHTML = `<span class="field-note">${escapeHTML(error.message)}</span>`;
  }
}

document.querySelector("#closeProfileButton").addEventListener("click", () => { profileBackdrop.hidden = true; });
profileBackdrop.addEventListener("click", (event) => { if (event.target === profileBackdrop) profileBackdrop.hidden = true; });

/* ---------------- 我的资料：昵称与头像（实名点评中展示） ---------------- */
const settingsBackdrop = document.querySelector("#settingsBackdrop");
let pendingAvatarFile = null;
// 「移除头像」标志：点保存后才真正提交 avatar_url=null（保存接口支持清空回默认首字头像）
let pendingRemoveAvatar = false;

function renderSettingsPreview(name, avatarUrl, seed) {
  const holder = document.querySelector("#settingsPreviewAvatar");
  holder.style.setProperty("--avatar-color", avatarColor(seed ?? name));
  holder.innerHTML = avatarUrl ? `<img src="${escapeHTML(avatarUrl)}" alt="头像预览">` : escapeHTML(String(name || "?").charAt(0).toUpperCase());
  document.querySelector("#settingsPreviewName").textContent = name || "未设置昵称";
}

function syncRemoveAvatarButton() {
  const button = document.querySelector("#removeAvatarButton");
  const hasAvatar = Boolean(state.currentUser?.avatar_url);
  button.hidden = !hasAvatar || pendingAvatarFile || pendingRemoveAvatar;
}

function openSettings() {
  if (!state.currentUser) return;
  document.querySelector("#settingsNickname").value = state.currentUser.nickname || "";
  // 手机号脱敏显示（138****5678）：完整号码只在填写新号码时使用
  document.querySelector("#settingsPhone").value = "";
  document.querySelector("#settingsPhone").placeholder = state.currentUser.phone
    ? `当前绑定：${state.currentUser.phone}（留空 = 不修改）`
    : "尚未绑定，绑定后可自助找回密码";
  document.querySelector("#settingsAvatar").value = "";
  pendingAvatarFile = null;
  pendingRemoveAvatar = false;
  document.querySelector("#settingsAvatarNote").textContent = "选择新图片后会先上传再保存。";
  document.querySelector("#settingsMessage").textContent = "";
  renderSettingsPreview(state.currentUser.nickname || state.currentUser.username, state.currentUser.avatar_url, state.currentUser.id);
  syncRemoveAvatarButton();
  settingsBackdrop.hidden = false;
}

document.querySelector("#settingsButton").addEventListener("click", openSettings);
document.querySelector("#closeSettingsButton").addEventListener("click", () => { settingsBackdrop.hidden = true; });
settingsBackdrop.addEventListener("click", (event) => { if (event.target === settingsBackdrop) settingsBackdrop.hidden = true; });
document.querySelector("#settingsAvatar").addEventListener("change", () => {
  const file = document.querySelector("#settingsAvatar").files[0];
  pendingAvatarFile = file || null;
  if (pendingAvatarFile) pendingRemoveAvatar = false;
  document.querySelector("#settingsAvatarNote").textContent = file ? `已选择：${file.name}（${Math.round(file.size / 1024)} KB）` : "选择新图片后会先上传再保存。";
  syncRemoveAvatarButton();
});

// 恢复默认头像：无需重新上传，保存时提交 avatar_url=null 即可
document.querySelector("#removeAvatarButton").addEventListener("click", () => {
  pendingRemoveAvatar = true;
  pendingAvatarFile = null;
  document.querySelector("#settingsAvatar").value = "";
  document.querySelector("#settingsAvatarNote").textContent = "已选择移除头像，点「保存资料」后恢复默认首字头像。";
  renderSettingsPreview(document.querySelector("#settingsNickname").value.trim() || state.currentUser.username, "", state.currentUser.id);
  syncRemoveAvatarButton();
});

document.querySelector("#settingsForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!state.currentUser) return;
  const message = document.querySelector("#settingsMessage");
  const nickname = document.querySelector("#settingsNickname").value.trim();
  // 按 Unicode code point 计数（emoji 占 1 个字），与后端规则一致
  const nicknameLength = [...nickname].length;
  if (nickname && (nicknameLength < 2 || nicknameLength > 24)) { message.textContent = "昵称需为 2-24 个字"; return; }
  const button = document.querySelector("#settingsSubmitButton");
  button.disabled = true;
  message.textContent = "保存中……";
  try {
    let avatarUrl = pendingRemoveAvatar ? "" : (state.currentUser.avatar_url || "");
    if (pendingAvatarFile) {
      if (pendingAvatarFile.size > 2 * 1024 * 1024) throw new Error("头像不能超过 2MB");
      // purpose=avatar：服务端按头像规则复核（≤2MB、最小分辨率 64×64）
      const upload = await apiFetch(`${API_BASE}/uploads?purpose=avatar`, { method: "POST", headers: authHeaders({ "Content-Type": pendingAvatarFile.type }), body: pendingAvatarFile });
      const uploadPayload = await upload.json().catch(() => ({}));
      if (!upload.ok) throw new Error(uploadPayload.error || "头像上传失败");
      avatarUrl = uploadPayload.url;
    }
    renderSettingsPreview(nickname || state.currentUser.username, avatarUrl, state.currentUser.id);
    const body = { nickname, avatar_url: avatarUrl };
    // 手机号留空 = 不修改；填写了才提交改绑
    const phoneRaw = document.querySelector("#settingsPhone").value.trim();
    if (phoneRaw) {
      const phone = normalizePhone(phoneRaw);
      if (!phone) { message.textContent = "手机号格式不正确：请输入 11 位大陆手机号"; button.disabled = false; return; }
      body.phone = phone;
    }
    const response = await apiFetch(`${API_BASE}/auth/profile`, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(body)
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || "保存失败");
    state.currentUser = { ...state.currentUser, ...payload.user };
    updateAuthUI();
    message.textContent = "资料已保存";
    showToast("资料已保存，实名点评将展示新形象");
  } catch (error) {
    message.textContent = error.message;
  }
  button.disabled = false;
});

// Esc 关闭点评相关弹窗
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  // 灯箱开着时 Esc 只关灯箱（优先级高于详情面板）
  if (!photoLightbox.hidden) { closePhotoLightbox(); return; }
  hideDetailPanel();
  profileBackdrop.hidden = true;
  settingsBackdrop.hidden = true;
});

// 本地验证开关：访问 index.html?demoRoute=1 时自动在向导区文字下方画一条演示路线，
// 不依赖后端接口，用于确认小地图渲染正常
if (new URLSearchParams(location.search).has("demoRoute")) {
  drawRoute([
    { id: "demo-1", name: "飞来湖", lng: 113.02, lat: 23.70 },
    { id: "demo-2", name: "清远市博物馆", lng: 113.06, lat: 23.68 },
    { id: "demo-3", name: "笔架山", lng: 113.09, lat: 23.72 }
  ]);
}

/* =====================================================================
   Lumina 同行 → 首页实时地图：路线投屏（QYPlanMap）
   Lumina 小地图上给出的路线，点「在首页实时地图查看」后由原生桥调用 QYPlanMap.show，
   在首页大地图上画出同一条路线（编号图钉 + 贴路实线，失败降级虚线），并切到实时地图视图。
   主地图按隐私合规为懒加载：先经 requireMainMap 取得实例，再做覆盖物操作。
   ===================================================================== */
const planOverlay = { lines: [], straight: [], badges: [], bar: null };
function clearPlanOverlay(keepBar) {
  routePlanTokens.plan++;
  if (!hasMapReady()) {
    planOverlay.lines = []; planOverlay.straight = []; planOverlay.badges = [];
  } else {
    if (planOverlay.lines.length) { try { map.remove(planOverlay.lines); } catch { /* 已移除 */ } planOverlay.lines = []; }
    if (planOverlay.straight.length) { try { map.remove(planOverlay.straight); } catch { /* 已移除 */ } planOverlay.straight = []; }
    if (planOverlay.badges.length) { try { map.remove(planOverlay.badges); } catch { /* 已移除 */ } planOverlay.badges = []; }
  }
  if (!keepBar && planOverlay.bar) { try { planOverlay.bar.remove(); } catch { /* 已移除 */ } planOverlay.bar = null; }
}
function showPlanBar(title, count, mode, nextStop) {
  if (!planOverlay.bar) {
    const panel = document.querySelector(".map-panel");
    if (!panel) return;
    const bar = document.createElement("div");
    bar.className = "qy-plan-bar";
    bar.innerHTML = '<span class="qy-plan-bar-icon">✦</span><span class="qy-plan-bar-text"></span>' +
      '<button type="button" class="qy-plan-bar-action qy-plan-nav-next" style="margin-left:6px;padding:4px 8px;border:none;border-radius:8px;background:#0f766e;color:#fff;font-size:11.5px;cursor:pointer">导航下一站</button>' +
      '<button type="button" class="qy-plan-bar-action qy-plan-back-trip" style="margin-left:4px;padding:4px 8px;border:none;border-radius:8px;background:rgba(15,23,42,.12);color:inherit;font-size:11.5px;cursor:pointer">返回行程</button>' +
      '<button type="button" class="qy-plan-bar-close" aria-label="清除地图路线">×</button>';
    bar.querySelector(".qy-plan-bar-close").addEventListener("click", () => {
      clearPlanOverlay(false);
      showToast("已清除地图上的路线");
    });
    bar.querySelector(".qy-plan-back-trip").addEventListener("click", () => {
      try {
        if (window.Android && typeof window.Android.openLumina === "function") window.Android.openLumina("");
      } catch { /* 忽略 */ }
    });
    panel.appendChild(bar);
    planOverlay.bar = bar;
  }
  const navBtn = planOverlay.bar.querySelector(".qy-plan-nav-next");
  if (navBtn) {
    navBtn.hidden = !nextStop;
    navBtn.onclick = () => {
      if (!nextStop) return;
      try {
        if (hasMapReady()) {
          map.setZoomAndCenter(16, [nextStop.lng, nextStop.lat]);
        }
        showToast(`已定位下一站：${nextStop.name}（${mode === "walk" ? "步行" : "驾车"}）`);
      } catch { /* 忽略 */ }
    };
  }
  const text = planOverlay.bar.querySelector(".qy-plan-bar-text");
  const modeLabel = mode === "walk" ? "步行" : "驾车";
  if (text) text.textContent = `Lumina · ${title || "出行路线"}（${count} 站 · ${modeLabel}${nextStop ? ` · 下一站 ${nextStop.name}` : ""}）`;
}
async function showPlanOnHomeMap(payload) {
  let data = payload;
  if (typeof payload === "string") { try { data = JSON.parse(payload); } catch { data = null; } }
  const stations = ((data && Array.isArray(data.stations) ? data.stations : []))
    .filter((item) => item && item.lng !== "" && item.lng != null && item.lat !== "" && item.lat != null && Number.isFinite(Number(item.lng)) && Number.isFinite(Number(item.lat)))
    .map((item, index) => ({ id: `plan-${index}`, name: String(item.name || `第 ${index + 1} 站`), lng: Number(item.lng), lat: Number(item.lat) }));
  if (!stations.length) { showToast("这条路线没有可用的点位"); return; }
  // 收掉会与投屏路线重叠的其他覆盖物：路线编辑器 / 推荐路线 / 旧的高亮
  try { if (routeEditorPanel && !routeEditorPanel.hidden) closeRouteEditor(); } catch { /* 忽略 */ }
  if (hasMapReady()) {
    try { clearMainRouteOverlay(); } catch { /* 忽略 */ }
    if (state.highlightIds.size) { state.highlightIds = new Set(); renderMarkers(); }
  }
  clearPlanOverlay(false);
  const token = routePlanTokens.plan;
  // 先切到实时地图视图：地图显示后尺寸才正确，再 fitView 才能完整框住整条路线
  try { if (window.QYShell && typeof window.QYShell.go === "function") window.QYShell.go("map"); } catch { /* 忽略 */ }
  const activeMap = await requireMainMap(true).catch(() => null);
  if (token !== routePlanTokens.plan) return;
  if (!activeMap) {
    showToast("开启地图授权后即可在实时地图查看这条路线");
    return;
  }
  const planMode = (data && data.mode === "walk") ? "walk" : "drive";
  const doneOffset = (data && typeof data.completedCount === "number") ? data.completedCount : 0;
  const nextStation = stations[Math.min(stations.length - 1, 1 + doneOffset)] || stations[0];
  showPlanBar(data && data.title, stations.length, planMode, nextStation);
  const path = stations.map((item) => [item.lng, item.lat]);
  planOverlay.straight = [new AMap.Polyline({ path, strokeColor: "#2F80ED", strokeWeight: 6, strokeOpacity: 0.85, strokeStyle: "dashed", showDir: true, zIndex: 105 })];
  activeMap.add(planOverlay.straight);
  planOverlay.badges = stations.map((item, index) => {
    const marker = new AMap.Marker({ position: [item.lng, item.lat], content: `<div class="route-badge">${index + 1}</div>`, offset: new AMap.Pixel(-13, -40), zIndex: 130, title: item.name });
    activeMap.add(marker);
    return marker;
  });
  const fit = () => {
    try {
      if (stations.length === 1) { activeMap.setZoomAndCenter(16, [stations[0].lng, stations[0].lat]); return; }
      activeMap.setFitView(planOverlay.badges, false, [70, 90, 70, 110]);
    } catch { /* 忽略 */ }
  };
  fit();
  setTimeout(() => { try { activeMap.resize(); } catch { /* 忽略 */ } fit(); }, 280);
  showToast(`已在实时地图显示：${(data && data.title) || "出行路线"}（${planMode === "walk" ? "步行" : "驾车"}）`);
  // 贴合道路：按步行/驾车模式规划真实路段，成功段替换为实线、失败/过近段保留虚线
  try {
    const lines = await planRouteLines(stations, token, routePlanTokens, "plan", planMode);
    if (!lines || token !== routePlanTokens.plan) return;
    if (planOverlay.straight.length) { activeMap.remove(planOverlay.straight); planOverlay.straight = []; }
    planOverlay.lines = addRoadPolylines(activeMap, lines.roadPaths, planMode === "walk" ? "#C65D3B" : "#1B5E55", 105);
    planOverlay.straight = lines.straightPaths.map((seg) => new AMap.Polyline({ path: seg, strokeColor: planMode === "walk" ? "#C65D3B" : "#1B5E55", strokeWeight: 6, strokeOpacity: 0.85, strokeStyle: "dashed", showDir: true, zIndex: 105 }));
    if (planOverlay.straight.length) activeMap.add(planOverlay.straight);
    fit();
  } catch { /* 高德路径规划不可用时保留直线虚线 */ }
}
window.QYPlanMap = { show: showPlanOnHomeMap, clear: () => clearPlanOverlay(false) };
// 原生在页面还没就绪时先把路线 JSON 挂在 window.__qyPendingPlan，首屏加载后补投屏
if (window.__qyPendingPlan) {
  const pending = window.__qyPendingPlan;
  window.__qyPendingPlan = null;
  setTimeout(() => showPlanOnHomeMap(pending), 400);
}

/* 首页「私人地图 · 路线」入口（页面提供 #qyPocketBtn 时）：仅在 App 内显示，点击直达 Lumina 同行的私人地图 */
(function bindPocketEntry() {
  const button = document.querySelector("#qyPocketBtn");
  if (!button) return;
  let available = false;
  try { available = Boolean(window.Android && typeof window.Android.openLumina === "function"); } catch { available = false; }
  if (!available) return;
  button.hidden = false;
  button.addEventListener("click", () => {
    try { window.Android.openLumina("pocket"); } catch { showToast("无法打开私人地图"); }
  });
})();

/* =====================================================================
   首页实时地图 · 清除路线
   Lumina 推荐路线地图、私人地图顺路规划、Lumina 同行投屏遗留的路线 / 图钉 / 高亮，
   统一由首页地图上的「清除路线」按钮一次清干净（向导页小地图与文字也一并收起）
   ===================================================================== */
function hasAnyHomeRoute() {
  const marks = [
    routeOverlay.mainRoadLines?.length, routeOverlay.mainStraightLines?.length, routeOverlay.mainBadges?.length,
    routeOverlay.roadLines?.length, routeOverlay.straightLines?.length, routeOverlay.badges?.length, routeOverlay.polyline,
    routeEditor.polyline, routeEditor.roadLines?.length, routeEditor.straightLines?.length, routeEditor.markers?.length,
    planOverlay.lines?.length, planOverlay.straight?.length, planOverlay.badges?.length,
    state && state.highlightIds ? state.highlightIds.size : 0
  ];
  return marks.some(Boolean);
}
function clearAllHomeRoutes() {
  try { clearRoute(); } catch (e) { /* 忽略 */ }
  try { clearPlanOverlay(false); } catch (e) { /* 忽略 */ }
  try { routePlanTokens.editor += 1; } catch (e) { /* 忽略 */ }
  try {
    if (routeEditor.polyline) { if (map) map.remove(routeEditor.polyline); routeEditor.polyline = null; }
    if (routeEditor.roadLines?.length) { if (map) map.remove(routeEditor.roadLines); routeEditor.roadLines = []; }
    if (routeEditor.straightLines?.length) { if (map) map.remove(routeEditor.straightLines); routeEditor.straightLines = []; }
    routeEditor.markers.forEach((marker) => { if (map) map.remove(marker); });
    routeEditor.markers = [];
    routeEditor.spots = [];
  } catch (e) { /* 忽略 */ }
  try {
    if (routeEditorPanel && !routeEditorPanel.hidden) {
      routeEditorPanel.hidden = true;
      if (detailPanel && detailPanel.hidden && introPanel) introPanel.hidden = false;
    }
  } catch (e) { /* 忽略 */ }
  try {
    if (state && state.highlightIds && state.highlightIds.size) {
      state.highlightIds = new Set();
      if (hasMapReady()) renderMarkers();
    }
  } catch (e) { /* 忽略 */ }
  try { closeSpotInfoWindow(); } catch (e) { /* 忽略 */ }
  try { clearRouteDraft(); } catch (e) { /* 忽略 */ }
  guideRouteInput = [];
  guideRouteOrdered = [];
}
(function bindHomeClearRoute() {
  const button = document.querySelector("#qyClearRouteBtn");
  if (!button) return;
  button.addEventListener("click", () => {
    if (!hasAnyHomeRoute()) { showToast("地图上还没有可清除的路线"); return; }
    clearAllHomeRoutes();
    showToast("已清除地图上的路线");
  });
})();
