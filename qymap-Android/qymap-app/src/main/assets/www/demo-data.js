/* 本地预览演示数据：当 /api 后端不可达（例如用 serve_local.py / python -m http.server 做
 * 纯静态预览）时，app.js 的 apiFetch 会自动切换到本模块，让评分、大众点评（匿名 / 实名）、
 * 用户主页、资料设置等功能在没有 Cloudflare 后端的情况下也能完整体验。
 * 线上环境后端正常时本模块不会被触发，不影响生产逻辑。
 * 演示数据保存在 localStorage（key: qingyuan-demo-store），刷新不丢失。 */
(function () {
  "use strict";

  const STORE_KEY = "qingyuan-demo-store";
  const DEMO_TOKEN = "offline-fixture-token";
  // 2026-11-13：曾临时升级过种子数据（版本号 2026-11-13-r2），现还原为原始演示数据；
  // 若本地缓存里仍是 r2 版本，首次加载时自动换回原始种子（保留登录用户）
  const LEGACY_R2_VERSION = "2026-11-13-r2";

  /* ---------------- 演示数据种子 ---------------- */
  // 演示账号统一密码（仅存在于本地演示环境，线上不使用）：
  const DEMO_PASSWORD = "fixture-only-example";
  // 手机号归一化与脱敏：与真实后端规则一致
  function normalizePhone(value) {
    let phone = String(value ?? "").replace(/[\s-]/g, "");
    if (/^\+?86(?=\d{11}$)/.test(phone)) phone = phone.replace(/^\+?86/, "");
    return /^1[3-9]\d{9}$/.test(phone) ? phone : null;
  }
  function maskPhone(phone) { return phone ? `${String(phone).slice(0, 3)}****${String(phone).slice(-4)}` : null; }
  const seedUsers = Array.from({length:6}, (_,i)=>({id:i+1,username:"fixture_"+(i+1),nickname:"演示成员"+(i+1),avatar_url:null,password:DEMO_PASSWORD,phone:null,created_at:"2026-01-01"}));
  const seedSpots = Array.from({length:9}, (_,i)=>({id:i+1,name:"模拟地点"+(i+1),category:i<4?"scenic":i<7?"food":"shopping",address:"虚构样例",tags:[],image_url:null,likes:0,user_id:1,created_at:"2026-01-01",lng:113.05+i*0.002,lat:23.68+i*0.001,description:"仅供离线测试"}));
  const seedReviews = [];
  /* ---------------- 存取 ---------------- */
  // 种子来源优先级：线上快照（remote-seed.js，由 compete/本地路演/fetch_remote_data.mjs 只读抓取）> 内置演示数据
  function dataSourceMarker() {
    const seed = window.QY_REMOTE_SEED;
    return seed && Array.isArray(seed.spots) && seed.spots.length ? `remote:${seed.fetched_at}` : "builtin";
  }
  function remoteSeeds() {
    const seed = window.QY_REMOTE_SEED;
    if (!seed || !Array.isArray(seed.spots) || !seed.spots.length) return null;
    const remoteUsers = Array.isArray(seed.users) ? seed.users : [];
    const reviews = Array.isArray(seed.reviews) ? seed.reviews : [];
    const maxReviewId = reviews.reduce((max, r) => Math.max(max, Number(r.id) || 0), 0);
    return {
      marker: `remote:${seed.fetched_at}`,
      users: seedUsers.concat(remoteUsers.map((u) => ({ ...u, password: DEMO_PASSWORD, phone: null }))),
      spots: JSON.parse(JSON.stringify(seed.spots)),
      reviews: JSON.parse(JSON.stringify(reviews)),
      photos: seed.photos && typeof seed.photos === "object" ? seed.photos : {},
      nextReviewId: Math.max(100, maxReviewId + 1)
    };
  }
  /* ---------------- 私人地图演示种子 ---------------- */
  // 登录（演示账号 fixture_1，用户 id=1）后即可演示：地图列表 / 收藏 / 协作 / 分享 / 回收站
  function buildDemoMaps(spots) {
    const list = Array.isArray(spots) ? spots : [];
    const pick = (category, n) => list.filter((s) => s.category === category).slice(0, n).map((s) => s.id);
    const scenic = pick("scenic", 4);
    const food = pick("food", 3);
    const shopping = pick("shopping", 2);
    const stamp = (daysAgo) => new Date(Date.now() - daysAgo * 864e5).toISOString().slice(0, 19).replace("T", " ");
    return {
      maps: [
        { id: 1, user_id: 1, name: "周末遛娃清单", description: "公园、商圈和能坐下来慢慢吃饭的地方", created_at: stamp(6) },
        { id: 2, user_id: 1, name: "北江边的日与夜", description: "散步、看日落、吃河鲜", created_at: stamp(2), share_token: "offline-fixture-share" },
        { id: 3, user_id: 1, name: "旧版收藏（已删除）", description: "演示回收站：30 天内可恢复", created_at: stamp(9), deleted_at: stamp(2) }
      ],
      mapSpots: {
        1: [...scenic.slice(0, 3), ...food.slice(0, 1)],
        2: [...food.slice(1, 3), ...scenic.slice(3, 4)],
        3: [...shopping]
      },
      collab: { 1: [2] }, // 清远小灵通（用户 2）作为「周末遛娃清单」的协作者
      nextMapId: 4
    };
  }

  function defaultStore() {
    const remote = remoteSeeds();
    const spots = remote ? remote.spots : JSON.parse(JSON.stringify(seedSpots));
    const demoMaps = buildDemoMaps(spots); // 私人地图演示种子（清单/协作/已分享/回收站）
    if (remote) {
      return {
        users: remote.users,
        spots,
        reviews: remote.reviews,
        photos: remote.photos,
        likedBy: {},
        currentUser: null,
        nextReviewId: remote.nextReviewId,
        ...demoMaps,
        nextUserId: 1000,
        seeded_maps: true,
        data_source: remote.marker
      };
    }
    return {
      users: JSON.parse(JSON.stringify(seedUsers)),
      spots,
      reviews: JSON.parse(JSON.stringify(seedReviews)),
      photos: {},
      likedBy: {},
      currentUser: null,
      nextReviewId: 100,
      ...demoMaps,
      nextUserId: 1000,
      seeded_maps: true,
      data_source: "builtin"
    };
  }
  function loadStore() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (raw) {
        let store = JSON.parse(raw);
        if (store && Array.isArray(store.spots) && Array.isArray(store.reviews)) {
          // 2026-11-13 临时升级过种子数据（r2 版本）：按用户要求还原为原始演示数据，保留登录用户
          if (store.seed_version === LEGACY_R2_VERSION) {
            const fresh = defaultStore();
            if (store.currentUser && store.currentUser.username) {
              const kept = fresh.users.find((u) => u.username === store.currentUser.username);
              if (kept) fresh.currentUser = kept;
            }
            store = fresh;
            persistStore(store);
            return store;
          }
          // 旧版本演示数据没有私人地图字段，补默认值避免报错
          if (!Array.isArray(store.maps)) store.maps = [];
          if (!store.mapSpots || typeof store.mapSpots !== "object") store.mapSpots = {};
          if (!store.nextMapId) store.nextMapId = 1;
          if (!store.collab || typeof store.collab !== "object") store.collab = {};
          if (!store.nextUserId) store.nextUserId = 1000;
          // 旧版本演示数据没有密码字段，统一补默认密码，保证「登录必须密码正确」对存量数据也生效
          store.users.forEach((user) => { if (typeof user.password !== "string") user.password = DEMO_PASSWORD; });
          if (!store.photos || typeof store.photos !== "object") store.photos = {};
          // 私人地图演示种子：旧缓存没有时补一次（不覆盖用户已建地图，也不重复注入）
          if (!store.seeded_maps && (!Array.isArray(store.maps) || store.maps.length === 0)) {
            const demo = buildDemoMaps(store.spots);
            store.maps = demo.maps;
            store.mapSpots = demo.mapSpots;
            store.collab = demo.collab;
            store.nextMapId = demo.nextMapId;
            store.seeded_maps = true;
            persistStore(store);
          }
          // 数据源变化（线上快照更新 / 无快照回退内置数据）：重建种子，保留登录用户
          if (store.data_source !== dataSourceMarker()) {
            const fresh = defaultStore();
            if (store.currentUser && store.currentUser.username) {
              const kept = fresh.users.find((u) => u.username === store.currentUser.username);
              if (kept) fresh.currentUser = kept;
            }
            store = fresh;
            persistStore(store);
            return store;
          }
          return store;
        }
      }
    } catch { /* 存储不可用时回到内存种子 */ }
    return defaultStore();
  }
  let store = loadStore();
  function persistStore(target) { try { localStorage.setItem(STORE_KEY, JSON.stringify(target || store)); } catch { /* 忽略 */ } }
  function persist() { persistStore(); }

  function json(body, status) {
    return new Response(JSON.stringify(body), { status: status || 200, headers: { "Content-Type": "application/json" } });
  }

  // 当前演示登录用户：由 Authorization: Bearer offline-fixture-token 识别
  function viewerOf(options) {
    const header = (options && options.headers && (options.headers.Authorization || options.headers.authorization)) || "";
    if (!String(header).includes(DEMO_TOKEN) || !store.currentUser) return null;
    return store.currentUser;
  }

  function spotRating(spotId) {
    const ratings = store.reviews.filter((review) => review.spot_id === spotId).map((review) => review.rating);
    if (!ratings.length) return { avg_rating: null, review_count: 0 };
    const sum = ratings.reduce((total, value) => total + value, 0);
    return { avg_rating: Math.round((sum / ratings.length) * 10) / 10, review_count: ratings.length };
  }

  function withRating(spot) {
    return { ...spot, ...spotRating(spot.id) };
  }

  function userById(id) { return store.users.find((user) => user.id === Number(id)) || null; }

  // 与后端 reviewPublicFields 保持一致：匿名评论不带任何作者信息
  function publicReview(review, viewer) {
    const mine = Boolean(viewer) && review.user_id === viewer.id;
    if (review.anonymous) {
      return { id: review.id, rating: review.rating, content: review.content, anonymous: true, created_at: review.created_at, user: null, mine };
    }
    const author = userById(review.user_id) || { username: "社区成员" };
    return {
      id: review.id,
      rating: review.rating,
      content: review.content,
      anonymous: false,
      created_at: review.created_at,
      user: { id: review.user_id, nickname: author.nickname || author.username, avatar_url: author.avatar_url || null },
      mine
    };
  }

  function parseBody(raw) {
    if (typeof raw !== "string" || !raw) return {};
    try { return JSON.parse(raw); } catch { return {}; }
  }

  function readFileAsDataURL(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error("读取图片失败"));
      reader.readAsDataURL(file);
    });
  }

  /* ---------------- 路由 ---------------- */
  async function route(url, method, body, options, viewer) {
    const path = url.pathname;
    // 子标签聚合：与真实后端一致，按分类聚合已上线点位的 tags 并按使用次数排序
    if (path === "/api/tags" && method === "GET") {
      const category = url.searchParams.get("category");
      const counts = {};
      for (const spot of store.spots) {
        if (spot.category !== category || spot.status === "rejected") continue;
        for (const tag of Array.isArray(spot.tags) ? spot.tags : []) counts[tag] = (counts[tag] || 0) + 1;
      }
      return json({ data: Object.entries(counts).map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count) });
    }
    // 子标签筛选：列表接口支持 tag 参数（JSON 数组字符串的精确匹配）
    if (path === "/api/spots" && method === "GET" && url.searchParams.get("tag")) {
      const tag = url.searchParams.get("tag");
      const filtered = store.spots.filter((spot) => spot.status === "approved" && Array.isArray(spot.tags) && spot.tags.includes(tag));
      return json({ data: filtered, total: filtered.length });
    }
    const spotReviews = path.match(/^\/api\/spots\/(\d+)\/reviews$/);
    if (spotReviews && method === "GET") {
      const reviews = store.reviews.filter((review) => review.spot_id === Number(spotReviews[1]))
        .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
      const stats = spotRating(Number(spotReviews[1]));
      return json({ data: reviews.map((review) => publicReview(review, viewer)), stats: { average: stats.avg_rating, count: stats.review_count } });
    }
    if (spotReviews && method === "POST") {
      if (!viewer) return json({ error: "请先登录后再点评" }, 401);
      const rating = Math.round(Number(body.rating));
      if (!Number.isInteger(rating) || rating < 1 || rating > 5) return json({ error: "评分需为 1-5 星" }, 400);
      const content = String(body.content || "").trim().slice(0, 500);
      if (content.length < 2) return json({ error: "点评内容至少 2 个字" }, 400);
      const spot = store.spots.find((item) => item.id === Number(spotReviews[1]));
      if (!spot) return json({ error: "地点不存在" }, 404);
      const anonymous = body.anonymous === true || body.anonymous === 1;
      const now = new Date().toISOString().slice(0, 19).replace("T", " ");
      const existing = store.reviews.find((review) => review.spot_id === spot.id && review.user_id === viewer.id);
      let saved;
      if (existing) {
        existing.rating = rating; existing.content = content; existing.anonymous = anonymous; existing.updated_at = now;
        saved = existing;
      } else {
        saved = { id: store.nextReviewId++, spot_id: spot.id, user_id: viewer.id, rating, content, anonymous, created_at: now, updated_at: null };
        store.reviews.push(saved);
      }
      persist();
      return json({ data: publicReview(saved, viewer), updated: Boolean(saved.updated_at) }, 201);
    }
    const reviewDelete = path.match(/^\/api\/reviews\/(\d+)$/);
    if (reviewDelete && method === "DELETE") {
      if (!viewer) return json({ error: "请先登录" }, 401);
      const index = store.reviews.findIndex((review) => review.id === Number(reviewDelete[1]) && review.user_id === viewer.id);
      if (index < 0) return json({ error: "只能删除自己的点评" }, 403);
      store.reviews.splice(index, 1);
      persist();
      return json({ id: Number(reviewDelete[1]), deleted: true });
    }
    const profile = path.match(/^\/api\/users\/(\d+)\/profile$/);
    if (profile && method === "GET") {
      const user = userById(profile[1]);
      if (!user) return json({ error: "用户不存在" }, 404);
      const publicReviews = store.reviews
        .filter((review) => review.user_id === user.id && !review.anonymous)
        .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
      return json({
        user: { id: user.id, nickname: user.nickname || user.username, avatar_url: user.avatar_url || null, created_at: user.created_at },
        stats: {
          public_reviews: publicReviews.length,
          spots: store.spots.filter((spot) => spot.user_id === user.id).length
        },
        reviews: publicReviews.slice(0, 10).map((review) => ({
          id: review.id,
          spot_id: review.spot_id,
          rating: review.rating,
          content: review.content,
          created_at: review.created_at,
          spot_name: (store.spots.find((spot) => spot.id === review.spot_id) || {}).name || "已删除的地点"
        }))
      });
    }
    if (path === "/api/auth/profile" && method === "POST") {
      if (!viewer) return json({ error: "请先登录" }, 401);
      const updates = {};
      if (body.nickname !== undefined) {
        const nickname = String(body.nickname || "").trim();
        if (nickname && (nickname.length < 2 || nickname.length > 24)) return json({ error: "昵称需为 2-24 个字符" }, 400);
        updates.nickname = nickname || null;
      }
      if (body.avatar_url !== undefined) updates.avatar_url = String(body.avatar_url || "") || null;
      if (body.phone !== undefined) {
        const phone = normalizePhone(body.phone);
        if (!phone) return json({ error: "手机号格式不正确：请输入 11 位大陆手机号" }, 400);
        if (store.users.some((u) => u.phone === phone && u.id !== viewer.id)) return json({ error: "该手机号已绑定其他账号" }, 409);
        updates.phone = phone;
      }
      Object.assign(viewer, updates);
      const record = userById(viewer.id);
      if (record) Object.assign(record, updates);
      persist();
      return json({ user: { id: viewer.id, username: viewer.username, nickname: viewer.nickname || null, avatar_url: viewer.avatar_url || null, phone: maskPhone(viewer.phone) } });
    }
    if (path === "/api/auth/me" && method === "GET") {
      return json({ user: viewer ? { id: viewer.id, username: viewer.username, nickname: viewer.nickname || null, avatar_url: viewer.avatar_url || null, phone: maskPhone(viewer.phone) } : null });
    }
    if (path === "/api/auth/register" && method === "POST") {
      const username = String(body.username || "").trim().toLowerCase();
      if (!username || !/^[\w\u4e00-\u9fff-]{2,24}$/.test(username)) return json({ error: "用户名需为 2-24 个字符（支持中文、字母、数字、下划线、连字符）" }, 400);
      if (typeof body.password !== "string" || body.password.length < 8 || !/[A-Za-z]/.test(body.password) || !/\d/.test(body.password)) return json({ error: "密码至少 8 位，需同时包含字母和数字" }, 400);
      // 手机号：与真实后端一致，网页端注册必填，用于忘记密码自助找回
      const phone = normalizePhone(body.phone);
      if (!phone) return json({ error: "请填写 11 位大陆手机号（用于忘记密码时找回账号）" }, 400);
      // 用户名唯一：已存在的用户名不可重复注册；手机号同样唯一
      if (store.users.some((u) => u.username === username && u.id !== 999)) return json({ error: "用户名已存在" }, 409);
      if (store.users.some((u) => u.phone === phone)) return json({ error: "该手机号已绑定其他账号" }, 409);
      const now = new Date().toISOString().slice(0, 19).replace("T", " ");
      const user = { id: store.nextUserId++, username, nickname: null, avatar_url: null, password: body.password, phone, created_at: now };
      store.users.push(user);
      store.currentUser = user;
      persist();
      return json({ token: DEMO_TOKEN, user: { id: user.id, username: user.username, nickname: null, avatar_url: null, phone: maskPhone(phone) } }, 201);
    }
    if (path === "/api/auth/check-username" && method === "GET") {
      const username = String(url.searchParams.get("username") || "").trim().toLowerCase();
      if (!/^[\w\u4e00-\u9fff-]{2,24}$/.test(username)) return json({ available: false, reason: "格式不符" });
      const exists = store.users.some((u) => u.username === username && u.id !== 999);
      return json({ available: !exists, reason: exists ? "已存在" : null });
    }
    if (path === "/api/auth/check-phone" && method === "GET") {
      const phone = normalizePhone(url.searchParams.get("phone"));
      if (!phone) return json({ available: false, reason: "格式不符" });
      const taken = store.users.some((u) => u.phone === phone);
      return json({ available: !taken, reason: taken ? "已绑定" : null });
    }
    if (path === "/api/auth/reset-password" && method === "POST") {
      // 与真实后端一致：用户名 + 手机号核验通过后重设密码
      const username = String(body.username || "").trim().toLowerCase();
      const phone = normalizePhone(body.phone);
      if (!username) return json({ error: "请输入注册时的用户名" }, 400);
      if (!phone) return json({ error: "请输入注册时绑定的手机号" }, 400);
      if (typeof body.newPassword !== "string" || body.newPassword.length < 8 || !/[A-Za-z]/.test(body.newPassword) || !/\d/.test(body.newPassword)) return json({ error: "新密码至少 8 位，需同时包含字母和数字" }, 400);
      const user = store.users.find((u) => u.username === username && u.id !== 999);
      if (!user || user.phone !== phone) return json({ error: "用户名或手机号不匹配，无法重置密码" }, 400);
      user.password = body.newPassword;
      persist();
      return json({ ok: true });
    }
    if (path === "/api/auth/login" && method === "POST") {
      // 与真实后端一致：账号必须真实存在，密码必须正确；不再「任意用户名自动建号」
      const username = String(body.username || "").trim().toLowerCase();
      const password = typeof body.password === "string" ? body.password : "";
      if (!username || username.length < 2) return json({ error: "请输入用户名" }, 400);
      const user = store.users.find((u) => u.username === username && u.id !== 999);
      if (!user || user.password !== password) return json({ error: "用户名或密码错误。演示环境可用体验账号 fixture_1（密码 fixture-only-example）" }, 401);
      store.currentUser = user;
      persist();
      return json({ token: DEMO_TOKEN, user: { id: user.id, username: user.username, nickname: user.nickname || null, avatar_url: user.avatar_url || null } }, 201);
    }
    if (path === "/api/auth/logout" && method === "POST") {
      store.currentUser = null;
      persist();
      return json({ loggedOut: true });
    }
    if (path === "/api/uploads" && method === "POST") {
      if (!viewer) return json({ error: "请先登录" }, 401);
      const file = options && options.body;
      if (!(file instanceof Blob) || !file.size) return json({ error: "请选择图片文件" }, 400);
      if (file.size > 2 * 1024 * 1024) return json({ error: "图片不能超过 2MB" }, 400);
      const dataUrl = await readFileAsDataURL(file);
      return json({ url: dataUrl }, 201);
    }
    const photos = path.match(/^\/api\/spots\/(\d+)\/photos$/);
    if (photos && method === "GET") {
      const list = (store.photos && store.photos[Number(photos[1])]) || [];
      return json({ data: list });
    }
    const like = path.match(/^\/api\/spots\/(\d+)\/like$/);
    if (like && method === "POST") {
      const spotId = Number(like[1]);
      const spot = store.spots.find((item) => item.id === spotId);
      if (!spot) return json({ error: "地点不存在" }, 404);
      const actor = viewer ? `user:${viewer.id}` : "guest";
      store.likedBy[spotId] = store.likedBy[spotId] || [];
      if (store.likedBy[spotId].includes(actor)) {
        return json({ id: spotId, likes: spot.likes + store.likedBy[spotId].length, liked: false, message: "你已经点过赞了" }, 200);
      }
      store.likedBy[spotId].push(actor);
      persist();
      return json({ id: spotId, likes: spot.likes + store.likedBy[spotId].length, liked: true }, 201);
    }
    if (path === "/api/spots" && method === "GET") {
      let spots = store.spots.slice();
      const category = url.searchParams.get("category");
      if (category) spots = spots.filter((spot) => spot.category === category);
      const q = (url.searchParams.get("q") || "").trim().toLowerCase();
      if (q) spots = spots.filter((spot) => `${spot.name} ${spot.description} ${(Array.isArray(spot.tags) ? spot.tags.join(" ") : "")}`.toLowerCase().includes(q));
      spots.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
      const page = Math.max(1, Number(url.searchParams.get("page") || 1));
      const limit = Math.min(500, Math.max(1, Number(url.searchParams.get("limit") || 20)));
      const slice = spots.slice((page - 1) * limit, page * limit);
      return json({ data: slice.map(withRating), page, limit, total: spots.length });
    }
    /* ---------------- 私人地图（演示） ---------------- */
    if (path === "/api/maps" && method === "GET") {
      if (!viewer) return json({ error: "请先登录" }, 401);
      store.maps = store.maps || [];
      const visible = store.maps.filter((m) => !m.deleted_at && (m.user_id === viewer.id || (store.collab[m.id] || []).includes(viewer.id)));
      return json({ data: visible.map((m) => ({ id: m.id, name: m.name, description: m.description, created_at: m.created_at, spot_ids: (store.mapSpots[m.id] || []).slice(), shared: !!m.share_token, role: m.user_id === viewer.id ? "owner" : "editor" })) });
    }
    if (path === "/api/maps" && method === "POST") {
      if (!viewer) return json({ error: "请先登录" }, 401);
      const name = String(body.name || "").trim();
      if (name.length < 2 || name.length > 40) return json({ error: "私人地图名称需为 2-40 个字符" }, 400);
      const id = store.nextMapId++;
      store.maps.push({ id, user_id: viewer.id, name, description: String(body.description || "").slice(0, 120), created_at: new Date().toISOString().slice(0, 19).replace("T", " ") });
      store.mapSpots[id] = [];
      persist();
      return json({ id, name }, 201);
    }
    const mapSpotAdd = path.match(/^\/api\/maps\/(\d+)\/spots$/);
    if (mapSpotAdd && method === "POST") {
      if (!viewer) return json({ error: "请先登录" }, 401);
      const mapId = Number(mapSpotAdd[1]);
      const map = (store.maps || []).find((m) => m.id === mapId && !m.deleted_at && (m.user_id === viewer.id || (store.collab[m.id] || []).includes(viewer.id)));
      if (!map) return json({ error: "私人地图不存在" }, 404);
      const spotId = Number(body.spot_id);
      if (!store.spots.some((s) => s.id === spotId)) return json({ error: "公共地点不存在" }, 404);
      store.mapSpots[mapId] = store.mapSpots[mapId] || [];
      const existed = store.mapSpots[mapId].includes(spotId);
      if (!existed) { store.mapSpots[mapId].push(spotId); persist(); }
      return json({ map_id: mapId, spot_id: spotId, added: !existed }, existed ? 200 : 201);
    }
    if (mapSpotAdd && method === "GET") {
      if (!viewer) return json({ error: "请先登录" }, 401);
      const mapId = Number(mapSpotAdd[1]);
      const map = (store.maps || []).find((m) => m.id === mapId && !m.deleted_at && (m.user_id === viewer.id || (store.collab[m.id] || []).includes(viewer.id)));
      if (!map) return json({ error: "私人地图不存在" }, 404);
      const ids = store.mapSpots[mapId] || [];
      return json({ data: ids.map((id) => store.spots.find((s) => s.id === id)).filter(Boolean).map(withRating) });
    }
    const mapSpotRemove = path.match(/^\/api\/maps\/(\d+)\/spots\/(\d+)$/);
    if (mapSpotRemove && method === "DELETE") {
      if (!viewer) return json({ error: "请先登录" }, 401);
      const mapId = Number(mapSpotRemove[1]);
      const spotId = Number(mapSpotRemove[2]);
      const map = (store.maps || []).find((m) => m.id === mapId && !m.deleted_at && (m.user_id === viewer.id || (store.collab[m.id] || []).includes(viewer.id)));
      if (!map) return json({ error: "私人地图不存在" }, 404);
      const list = store.mapSpots[mapId] || [];
      const index = list.indexOf(spotId);
      if (index === -1) return json({ error: "该点位不在此地图中" }, 404);
      list.splice(index, 1);
      persist();
      return json({ map_id: mapId, spot_id: spotId, removed: true });
    }
    const mapIdOnly = path.match(/^\/api\/maps\/(\d+)$/);
    if (mapIdOnly && method === "PATCH") {
      if (!viewer) return json({ error: "请先登录" }, 401);
      const map = (store.maps || []).find((m) => m.id === Number(mapIdOnly[1]) && !m.deleted_at && (m.user_id === viewer.id || (store.collab[m.id] || []).includes(viewer.id)));
      if (!map) return json({ error: "私人地图不存在" }, 404);
      if (body.name !== undefined) {
        const name = String(body.name || "").trim();
        if (name.length < 2 || name.length > 40) return json({ error: "私人地图名称需为 2-40 个字符" }, 400);
        map.name = name;
      }
      if (body.description !== undefined) map.description = String(body.description || "").slice(0, 120);
      persist();
      return json({ id: map.id, name: map.name });
    }
    if (mapIdOnly && method === "DELETE") {
      if (!viewer) return json({ error: "请先登录" }, 401);
      const index = (store.maps || []).findIndex((m) => m.id === Number(mapIdOnly[1]) && m.user_id === viewer.id);
      if (index === -1) return json({ error: "私人地图不存在" }, 404);
      const map = store.maps[index];
      if (url.searchParams.get("permanent") === "1") {
        // 彻底删除：从回收站清掉，不可恢复
        store.maps.splice(index, 1);
        delete store.mapSpots[map.id];
        delete store.collab[map.id];
        persist();
        return json({ removed: true, id: map.id, permanent: true });
      }
      // 软删除：打上删除时间戳进回收站，30 天内可恢复
      map.deleted_at = new Date().toISOString().slice(0, 19).replace("T", " ");
      persist();
      return json({ removed: true, id: map.id, trash: true });
    }
    if (path === "/api/maps/trash" && method === "GET") {
      if (!viewer) return json({ error: "请先登录" }, 401);
      const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
      // 顺带清理超过 30 天的回收站地图
      (store.maps || []).filter((m) => m.deleted_at && new Date(m.deleted_at.replace(" ", "T")).getTime() < cutoff).forEach((m) => {
        delete store.mapSpots[m.id];
        delete store.collab[m.id];
      });
      store.maps = store.maps.filter((m) => !(m.deleted_at && new Date(m.deleted_at.replace(" ", "T")).getTime() < cutoff));
      persist();
      const rows = store.maps.filter((m) => m.user_id === viewer.id && m.deleted_at)
        .sort((a, b) => String(b.deleted_at).localeCompare(String(a.deleted_at)))
        .map((m) => ({ id: m.id, name: m.name, deleted_at: m.deleted_at, spot_count: (store.mapSpots[m.id] || []).length }));
      return json({ data: rows });
    }
    const mapRestore = path.match(/^\/api\/maps\/(\d+)\/restore$/);
    if (mapRestore && method === "POST") {
      if (!viewer) return json({ error: "请先登录" }, 401);
      const map = (store.maps || []).find((m) => m.id === Number(mapRestore[1]) && m.user_id === viewer.id && m.deleted_at);
      if (!map) return json({ error: "地图不在回收站中" }, 404);
      delete map.deleted_at;
      persist();
      return json({ restored: true, id: map.id });
    }
    const mapCollab = path.match(/^\/api\/maps\/(\d+)\/collaborators$/);
    if (mapCollab && method === "GET") {
      if (!viewer) return json({ error: "请先登录" }, 401);
      const mapId = Number(mapCollab[1]);
      const map = (store.maps || []).find((m) => m.id === mapId && !m.deleted_at && (m.user_id === viewer.id || (store.collab[m.id] || []).includes(viewer.id)));
      if (!map) return json({ error: "私人地图不存在" }, 404);
      const members = (store.collab[mapId] || []).map((id) => store.users.find((u) => u.id === id)).filter(Boolean)
        .map((u) => ({ id: u.id, username: u.username, nickname: u.nickname, avatar_url: u.avatar_url }));
      return json({ data: members, isOwner: map.user_id === viewer.id });
    }
    if (mapCollab && method === "POST") {
      if (!viewer) return json({ error: "请先登录" }, 401);
      const mapId = Number(mapCollab[1]);
      const map = (store.maps || []).find((m) => m.id === mapId && m.user_id === viewer.id && !m.deleted_at);
      if (!map) return json({ error: "只有地图主人可以管理协作者" }, map ? 403 : 404);
      // 重名消歧：先按用户名精确匹配，再按昵称；昵称撞名时返回候选列表
      let target = null;
      if (body.user_id) {
        target = store.users.find((u) => u.id === Number(body.user_id));
        if (!target) return json({ error: "用户不存在" }, 404);
      } else {
        const username = String(body.username || "").trim();
        if (username.length < 2) return json({ error: "请输入对方的用户名" }, 400);
        target = store.users.find((u) => u.username === username);
        if (!target) {
          const matches = store.users.filter((u) => u.nickname === username).slice(0, 6);
          if (!matches.length) return json({ error: "用户不存在，请确认对方已注册" }, 404);
          if (matches.length === 1) target = matches[0];
          else return json({ error: `有 ${matches.length} 位用户昵称相同，请选择具体用户`, candidates: matches.map((u) => ({ id: u.id, username: u.username, nickname: u.nickname, avatar_url: u.avatar_url })) }, 409);
        }
      }
      if (target.id === viewer.id) return json({ error: "不需要添加自己" }, 400);
      store.collab[mapId] = store.collab[mapId] || [];
      const existed = store.collab[mapId].includes(target.id);
      if (!existed) { store.collab[mapId].push(target.id); persist(); }
      return json({ added: !existed, user: { id: target.id, username: target.username, nickname: target.nickname, avatar_url: target.avatar_url } }, existed ? 200 : 201);
    }
    const mapCollabRemove = path.match(/^\/api\/maps\/(\d+)\/collaborators\/(\d+)$/);
    if (mapCollabRemove && method === "DELETE") {
      if (!viewer) return json({ error: "请先登录" }, 401);
      const mapId = Number(mapCollabRemove[1]);
      const map = (store.maps || []).find((m) => m.id === mapId && m.user_id === viewer.id && !m.deleted_at);
      if (!map) return json({ error: "只有地图主人可以管理协作者" }, map ? 403 : 404);
      const list = store.collab[mapId] || [];
      const index = list.indexOf(Number(mapCollabRemove[2]));
      if (index === -1) return json({ error: "该用户不是这张地图的协作者" }, 404);
      list.splice(index, 1);
      persist();
      return json({ removed: true, id: mapId, user_id: Number(mapCollabRemove[2]) });
    }
    const mapShare = path.match(/^\/api\/maps\/(\d+)\/share$/);
    if (mapShare && method === "POST") {
      if (!viewer) return json({ error: "请先登录" }, 401);
      const map = (store.maps || []).find((m) => m.id === Number(mapShare[1]) && m.user_id === viewer.id && !m.deleted_at);
      if (!map) return json({ error: "私人地图不存在" }, 404);
      if (!map.share_token) {
        const bytes = new Uint8Array(16);
        crypto.getRandomValues(bytes);
        map.share_token = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
        persist();
      }
      return json({ share_token: map.share_token });
    }
    if (mapShare && method === "DELETE") {
      if (!viewer) return json({ error: "请先登录" }, 401);
      const map = (store.maps || []).find((m) => m.id === Number(mapShare[1]) && m.user_id === viewer.id);
      if (!map) return json({ error: "私人地图不存在" }, 404);
      map.share_token = null;
      persist();
      return json({ revoked: true, id: map.id });
    }
    const sharedMap = path.match(/^\/api\/shared\/([a-f0-9]{16,64})$/);
    if (sharedMap && method === "GET") {
      const map = (store.maps || []).find((m) => m.share_token === sharedMap[1] && !m.deleted_at);
      if (!map) return json({ error: "分享链接无效" }, 404);
      const ids = store.mapSpots[map.id] || [];
      return json({ map: { name: map.name, description: map.description }, spots: ids.map((id) => store.spots.find((s) => s.id === id)).filter(Boolean) });
    }
    if (path === "/api/maps/auto" && method === "POST") {
      if (!viewer) return json({ error: "请先登录后再使用 AI 功能" }, 401);
      const theme = String(body.theme || "").trim();
      if (theme.length < 2 || theme.length > 200) return json({ error: "请输入 2-200 字的主题" }, 400);
      // 演示环境没有模型：按主题关键词在点位名称/简介里打分挑选，最多 5 个
      const keywords = theme.split(/[，。！？、\s,!?]+/).filter((word) => word.length >= 2);
      const scored = store.spots
        .map((spot) => {
          const text = `${spot.name}${spot.description}${spot.category}`;
          const score = keywords.reduce((total, word) => total + (text.includes(word) ? 1 : 0), 0);
          return { spot, score };
        })
        .filter((item) => item.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, 5);
      const picked = (scored.length >= 2 ? scored : store.spots.slice(0, 4)).map((item) => item.spot || item);
      const id = store.nextMapId++;
      store.maps.push({ id, user_id: viewer.id, name: theme.slice(0, 40), description: "AI 根据主题自动挑选的地点清单（演示）", created_at: new Date().toISOString().slice(0, 19).replace("T", " ") });
      store.mapSpots[id] = picked.map((spot) => spot.id);
      persist();
      return json({ id, name: theme.slice(0, 40), spot_ids: store.mapSpots[id] }, 201);
    }
    return json({ error: "Not found" }, 404);
  }

  window.QYDemo = {
    // 与 fetch 相同的调用签名，返回 Response；path 为带 /api 前缀的完整路径
    async handle(path, options) {
      const url = new URL(path, location.origin);
      const method = (options && options.method || "GET").toUpperCase();
      const body = parseBody(options && options.body);
      const viewer = viewerOf(options);
      try {
        return await route(url, method, body, options, viewer);
      } catch (error) {
        return json({ error: (error && error.message) || "演示环境请求失败" }, 400);
      }
    },
    reset() { store = defaultStore(); persist(); }
  };
})();
