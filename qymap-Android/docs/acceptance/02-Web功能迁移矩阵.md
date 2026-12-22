# 02｜Web 功能迁移对照矩阵与资产变更台账（阶段 D）

**核对基准**：根目录 Web 用户端源码（`index.html`、`app.js`、`register.html`、`shared.html`）、后端契约（`functions/_lib/api.js`）与 Android 内置前端（`qymap-app/src/main/assets/`）。

---

## 1. Assets 资源数量与变更逐项说明

- **v1.9 基线资源数**：`27` 个文件（详见 `00-基线与源码差异.md`）。
- **整改后资源数**：`25` 个文件（净变化 `-2`）：
  1. **新增（+1）**：`www/privacy-map.js` —— 高德地图首次隐私告知弹窗、懒加载控制器、12s 超时重试与授权撤回销毁器。
  2. **移除（-3）**：
     - `www/admin.html`（管理后台页面，普通用户版无需内置，已归档至忽略目录 `local-deliverables/archived-admin-assets/`，独立 Web 管理端与服务端鉴权保持不变）。
     - `www/admin.js`（管理后台脚本，同上）。
     - `www/vendor/chart.umd.min.js`（205 KB，经全工程检索仅被 `admin.html` 引用，随管理后台一并剥离以精简用户包体积）。

---

## 2. Web 功能逐项迁移对照矩阵

> **状态口径说明**：本机当前 `adb devices -l` 无已连接授权真机或在线测试机，所有代码级实现、契约校验、语法与单测已通过，需要实机触控或线上写库联调的项目严格标记为 **「代码已对齐 · 待真机/联调验证」**，绝不将未实机测试项虚报为已通过真机验收。

| 迁移编号 | 模块 / 功能 | Web 入口 | Android 入口 | 调用真实接口 / 契约 | 数据性质 | 差异与本轮整改修复 | 验证证据 | 当前状态 |
|---|---|---|---|---|---|---|---|---|
| **M0 / 壳层** | 启动屏、五栏黑色 Vista 导航与主题 | Web 顶栏导航 | 原生 `buildGlassSplash` + `AeroNavBar` + `shell.js` | 本地 `SharedPreferences("qy_theme")` + `localStorage` | 真实本地持久化 | 保留 v1.9 黑色任务栏质感、毛玻璃开屏与自定义背景；加固 `MapBridge` 来源与 JSON 体积上限 | Gradle 编译通过 + `verify-web-assets.mjs` | 代码已对齐 · 待真机验证 |
| **M1-01** | 实时地图、六类标记、点选高亮、定位 | `index.html` 主地图 | 首页「进入实时地图」(`data-qy-view="map"`) | `GET /api/spots?fields=map&limit=500`（支持多页循环补齐）+ 高德 JS API 2.0 | 真实后端 API | **修复**：首屏移除高德脚本预加载，经 `privacy-map.js` 同意后再懒加载；支持精确/大致定位提示与拒绝后继续看列表 | `SpotDataNormalizerTest` + `WebSecurityPolicyTest` | 代码已对齐 · 待真机验证 |
| **M1-02** | 热门榜、最近加入、全部地点、搜索、子标签、分页 | `index.html`、`recent.html`、`all.html` | 底部「热门」Tab + 站内 `views.js`（`recent` / `all` 子视图） | `GET /api/spots?page=&limit=&sort=hot&category=&q=&tag=`、`GET /api/tags` | 真实后端 API | **修复**：增加 `listLoadSeq` 请求序号防竞态（快速输入旧响应不覆盖新条件）与 12s 超时提示；兼容 `recent.html`/`all.html` 无刷新站内跳转 | `verify-web-assets.mjs` + `SpotDataNormalizerTest` | 代码已对齐 · 待真机验证 |
| **M1-03** | 地点详情、封面、评分摘要、社区照片轮播、点评列表 | `#detailPanel` | 任意地点卡片 / 图钉点击展开 `#detailPanel` | `GET /api/spots/{id}/reviews`、`GET /api/spots/{id}/photos` | 真实后端 API | **修复**：列表点击详情不再强依赖 `map` 实例（拒绝地图授权也可看详情）；关闭详情恢复进入前地图视野与高亮状态 | `app.js` 静态审计通过 | 代码已对齐 · 待真机验证 |
| **M1-04** | 站内地图聚焦、外部高德导航、导航埋点、系统分享 | 卡片地址链接、顶栏分享 | 地址链接站内定位 + 外链跳系统应用 + `Android.shareText` | `POST /api/spots/{id}/navigate`（`sendBeacon`） | 真实后端 API + 系统 Intent | 校验外链协议白名单（允许 `https`/`tel`/`sms`/`amapuri` 等，拦截 `javascript:`/`file:`/`intent:`） | `WebSecurityPolicyTest` | 代码已对齐 · 待真机验证 |
| **M2-01** | 注册、用户名/手机号查重、登录、退出、会话恢复 | `register.html` + `#authBackdrop` | 左上用户胶囊 / `register.html` | `POST /api/auth/register`、`POST /api/auth/login`、`GET /api/auth/me`、`POST /api/auth/logout`、`GET /api/auth/check-*` | 真实后端 API | 登录后自动展示第 5 栏「私人地图」与「我的提交」；退出后清理 Token、隐藏私人地图 Tab 并自动切回首页 | `shell.js` + `MainActivity.java` | 代码已对齐 · 待真机联调 |
| **M2-02** | 手机号找回密码、人工重置申请、强制改密、个人资料与头像 | `#phoneResetPanel`、`#forgotPanel`、`#settingsBackdrop` | 登录弹窗找回入口 + 左上用户菜单「我的资料」 | `POST /api/auth/reset-password`、`POST /api/auth/reset-request`、`POST /api/auth/change-password`、`POST /api/uploads?purpose=avatar`、`POST /api/auth/profile` | 真实后端 API | 保留完整手机核验重置与头像上传（`ShellChrome` 支持系统图片选择器及取消回调兜底）。**已知边界**：人工审核后的临时密码推送原依赖鸿蒙 Push，Android 端无推送通道，需管理员线下告知或走绑定手机号找回 | 代码审查与契约核对 | 部分受限（人工重置无 Android Push） |
| **M2-03** | 公开个人主页与匿名点评隔离 | `#profileBackdrop` | 点评区点击实名用户头像 | `GET /api/users/{id}/profile` | 真实后端 API | 匿名点评后端不返回 `user_id`，前端渲染模糊匿名图标且无 `data-user-id`，无法还原作者 | `app.js` + `api.js` 核对 | 代码已对齐 · 待真机联调 |
| **M3-01** | 添加地点、地址搜索、地图选点、子标签与多图上传 | `#modalBackdrop` | 首页快捷卡「添加一个地点」 | `POST /api/uploads`、`POST /api/spots`、`POST /api/spots/{id}/photos` | 真实后端 API | **修复**：地址搜索与地图选点接入 `requireMainMap` 按需授权；未开地图时明确提示可手动填坐标或先开授权；保留清远经纬度边界与 `client_token` 幂等重发 | `SpotDataNormalizerTest` | 代码已对齐 · 待测试环境联调 |
| **M3-02** | 我的提交、审核状态查看、编辑分类/配图、删除、位置纠偏 | `#mySpotsButton`、`#editBackdrop`、`#correctionBar` | **本轮补齐**：左上用户菜单「我的提交」+ 热门页 `#mySpotsButton` | `GET /api/my-spots`、`PUT /api/spots/{id}`、`DELETE /api/spots/{id}`、`POST /api/spots/{id}/correction` | 真实后端 API | **修复**：v1.9 此前移除了 `#mySpotsButton` DOM 导致 `app.js` 逻辑悬空，本轮已在用户菜单与热门操作栏完整恢复「我的提交」入口（仅登录可见） | `verify-web-assets.mjs` | 代码已对齐 · 待测试环境联调 |
| **M3-03** | 点赞、举报、1-5 星实名/匿名点评、删除本人点评、照片墙补图 | 列表卡片与 `#detailPanel` | 热门卡片与地点详情面板 | `POST /api/spots/{id}/like`、`POST /api/spots/{id}/report`、`POST /api/spots/{id}/reviews`、`DELETE /api/reviews/{id}` | 真实后端 API | 保持一人一店一条点评（再次提交为更新）及照片墙追加上传逻辑 | 代码核对通过 | 代码已对齐 · 待测试环境联调 |
| **M3-04 / M4-01** | 多张私人地图、创建、重命名、收藏/移除地点、地图高亮 | `#privatePanel`、`#mapPickBackdrop` | 第 5 栏「私人地图」Tab + 卡片「收藏」菜单 | `GET/POST /api/maps`、`PATCH/DELETE /api/maps/{id}`、`GET/POST /api/maps/{id}/spots`、`DELETE /api/maps/{id}/spots/{spotId}` | 真实后端 API | **修复**：在私人地图点击高亮收藏点位时自动切换至地图视图并按需请求地图授权；移除收藏仅删关联关系不删公共点位 | 代码核对通过 | 代码已对齐 · 待测试环境联调 |
| **M4-02** | 协作者管理（含 409 重名候选）、只读分享与撤销 | 私人地图详情协作区、`shared.html` | 私人地图协作面板、`shared.html?t=` | `GET/POST/DELETE /api/maps/{id}/collaborators`、`POST/DELETE /api/maps/{id}/share`、`GET /api/shared/{token}` | 真实后端 API | **修复**：`shared.html` 移除静态高德脚本预加载，增加隐私授权确认按钮，且禁止在非 `localhost` 环境回退 `demo-data.js` | `verify-web-assets.mjs` | 代码已对齐 · 待测试环境联调 |
| **M4-03** | 私人地图回收站（30 天保留）、恢复、彻底删除 | `#trashToggleButton` | 私人地图页「最近删除」 | `GET /api/maps/trash`、`POST /api/maps/{id}/restore`、`DELETE /api/maps/{id}?permanent=1` | 真实后端 API | 保留软删除提示与永久删除二次确认 | 代码核对通过 | 代码已对齐 · 待测试环境联调 |
| **M5-01 ~ M5-03** | Lumina 推荐（AI 向导）、四季快捷标签、路线绘制与编辑、AI 主题建图、3D IP 形象 | `.recommend-panel`、`#routeEditorPanel`、`#autoMapForm` | 第 4 栏「Lumina 推荐」Tab | `POST /api/recommend`、`POST /api/maps/auto` + 高德 `AMap.Driving` + 本地 `nichuangzai-festive.glb` | 真实后端 AI 接口 + 本地 3D 模型 | **修复**：未初始化主地图时 `recommendForm` 使用清远默认中心坐标（不再因 `map.getCenter()` 空指针崩溃）；3D 模型仅在切入 `guide` 视图时旋转省电 | `app.js` + `shell.js` 审计通过 | 代码已对齐 · 待真机联调 |
| **M6-01** | 应急求助（3 公里设施检索、110/120/119 拨号、本地紧急联系人与定位短信） | `#emergencyBackdrop` | 首页「应急求助」快捷卡 + 右下角「应急」浮钮 | 浏览器/系统定位 + `AMap.PlaceSearch` + 系统 `tel:` / `sms:` Intent + 本地 `localStorage` | 真实系统能力 + 本地存储 | **修复**：彻底修复定位失败时静默把地图中心冒充「我的位置」的隐患；定位失败明确提示无法获取本人实时位置，仅在用户主动点击「改用清远市区中心检索周边」时作为明确标注的参考点检索 | `verify-web-assets.mjs` | 代码已对齐 · 待真机验证 |
| **M6-02** | 离线缓存、待发队列（`outbox`）、新点位更新横幅 | `app.js` 缓存层 | `app.js` 缓存与状态提示条 | `localStorage` + `GET /api/spots?since=` | 真实缓存与增量查询 | **修复**：弱网/断网回退缓存时在列表顶部显式展示黄色提示条「当前展示本地缓存（更新于 …）」及「重试」按钮；无缓存时明确显示失败原因，绝不静默切 `demo-data.js` | `verify-web-assets.mjs` | 代码已对齐 · 待真机验证 |
| **Lumina 同行** | 7 步多人出行约束解析、公平排序、最小改动重排、版本回执与反馈 | 无（Android 参赛原型专属） | 第 3 栏凸出蓝色玻璃球「Lumina 同行」Tab | 完全离线 `assets/lumina/index.html`（通过 `https://qymap.pages.dev/__lumina__/index.html` 同源受控加载） | **本地确定性规则 + 合成演示数据**（常驻诚实性水印） | **修复**：由 `file://` 升级为受控 HTTPS 拦截加载（保留 `file://` 异常兜底），绑定独立最小桥 `LuminaBridge`（仅允许 `shareText`） | `WebSecurityPolicyTest` + `verify-web-assets.mjs` | 代码已对齐 · 待真机验证 |
| **Web 管理后台** | 待审地点审批、举报处理、重置审批、纠偏确认 | `admin.html`、`admin.js` | **不纳入用户版 APK** | `/api/admin/*`（服务端 `ADMIN_TOKEN` 鉴权） | 独立 Web 后台 | 已将 `admin.html`、`admin.js`、`chart.umd.min.js` 从 Android `assets/www/` 剥离 | `verify-web-assets.mjs` | 已完成隔离 |

---

## 3. 清远三点真实坐标基准核对表

默认地图中心：**经度 `113.056`，纬度 `23.6818`，缩放级别 `12`**（清远市清城区中心视野，GCJ-02 国测局坐标系）。

选取线上数据库快照（`remote-seed.js`）中三个覆盖北江两岸及景区的真实收录地点核对坐标顺序与坐标系：

| 地点 ID | 地点名称 | 分类 | 数据库经度 (`lng`) | 数据库纬度 (`lat`) | 坐标系 | 传入高德 `[lng, lat]` 顺序核验 | 清远范围校验 (`lat∈[23.4,24.8], lng∈[112.4,113.8]`) |
|---|---|---|---|---|---|---|---|
| `92` | 燃野烤肉(杨巢围店) | `food`（美食） | `113.105000` | `23.743922` | GCJ-02 | `[113.105, 23.743922]`（东城街道杨巢围，无经纬颠倒） | 通过（单测已覆盖） |
| `88` | 清远长隆度假区 | `scenic`（景点） | `113.161845` | `23.574046` | GCJ-02 | `[113.161845, 23.574046]`（龙塘镇长隆大道，无二次偏移） | 通过（单测已覆盖） |
| `87` | 美林湖 | `scenic`（景点） | `113.036209` | `23.496971` | GCJ-02 | `[113.036209, 23.496971]`（石角镇山前旅游大道，无二次偏移） | 通过（单测已覆盖） |

- **坐标转换次数核查**：
  1. 后端入库点位通过高德地理编码 / 地图选点采集，本身即为 **GCJ-02**，前端渲染 `AMap.Marker({ position: [spot.lng, spot.lat] })` 直接使用，**0 次额外转换**。
  2. 主地图点击「定位」调用 `AMap.Geolocation({ convert: true })`，由高德 SDK 将系统 GPS（WGS-84）转换 **1 次**为 GCJ-02，不重复偏移。
  3. 应急求助使用 `navigator.geolocation` 获取系统 WGS-84 坐标，生成高德 URI 时未重复叠加偏移（后续若改用原生高德定位 SDK 可直接统一输出 GCJ-02）。
