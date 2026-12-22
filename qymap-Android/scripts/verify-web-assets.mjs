#!/usr/bin/env node
/**
 * Android 内置 Web 静态资源与 Lumina 模块自动化静态审计及回归测试
 */
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ASSETS_DIR = path.resolve(__dirname, "../qymap-app/src/main/assets");
const WWW_DIR = path.join(ASSETS_DIR, "www");
const LUMINA_FILE = path.join(ASSETS_DIR, "lumina/index.html");

let passed = 0;
let failed = 0;

function assert(cond, msg) {
  if (cond) {
    passed++;
    console.log(`[PASS] ${msg}`);
  } else {
    failed++;
    console.error(`[FAIL] ${msg}`);
  }
}

// 1. 语法编译校验（确保修改后的 JS 0 语法错误）
const jsFiles = ["native-bridge.js", "privacy-map.js", "app.js", "shell.js", "theme.js", "views.js", "all.js"];
for (const file of jsFiles) {
  const fullPath = path.join(WWW_DIR, file);
  assert(fs.existsSync(fullPath), `存在必需脚本 assets/www/${file}`);
  if (fs.existsSync(fullPath)) {
    const code = fs.readFileSync(fullPath, "utf8");
    try {
      new vm.Script(code, { filename: file });
      assert(true, `脚本语法编译通过: ${file}`);
    } catch (err) {
      assert(false, `脚本语法错误 ${file}: ${err.message}`);
    }
  }
}

// 2. 管理端资源剥离检查
assert(!fs.existsSync(path.join(WWW_DIR, "admin.html")), "用户版 APK 已移除 admin.html");
assert(!fs.existsSync(path.join(WWW_DIR, "admin.js")), "用户版 APK 已移除 admin.js");
assert(!fs.existsSync(path.join(WWW_DIR, "vendor/chart.umd.min.js")), "用户版 APK 已移除仅后台使用的 chart.umd.min.js");

// 3. 隐私合规检查：HTML 首屏禁止静态加载高德地图脚本
const indexHtml = fs.readFileSync(path.join(WWW_DIR, "index.html"), "utf8");
const sharedHtml = fs.readFileSync(path.join(WWW_DIR, "shared.html"), "utf8");
assert(!/<script[^>]+src=["']https:\/\/webapi\.amap\.com/i.test(indexHtml), "index.html 首屏未预加载高德地图脚本（需隐私同意后懒加载）");
assert(!/<script[^>]+src=["']https:\/\/webapi\.amap\.com/i.test(sharedHtml), "shared.html 首屏未预加载高德地图脚本");
assert(indexHtml.includes('src="privacy-map.js'), "index.html 已挂载隐私授权与懒加载控制器 privacy-map.js");

// 4. v1.9 UI 与功能回归关键元素核对
assert(indexHtml.includes("把清远的") && indexHtml.includes("好地方</em>交给大家。"), "保留 v1.9 首页两行主视觉文案");
assert(!indexHtml.includes("LOCAL / 01"), "保留 v1.9 精简设定（无 LOCAL / 01 小标题）");
assert(indexHtml.includes('id="mySpotsButton"'), "已补齐登录用户「我的提交」入口按钮");
assert(indexHtml.includes('id="qyMenuSubmissions"'), "已补齐左上用户菜单「我的提交」快捷入口");

// 5. app.js 关键安全与稳定性守卫检查
const appJs = fs.readFileSync(path.join(WWW_DIR, "app.js"), "utf8");
assert(!/^const map = new AMap\.Map/m.test(appJs), "app.js 已移除顶层同步 new AMap.Map 调用");
assert(appJs.includes("window.QYInitMainMap = initMainMapInstance"), "app.js 暴露受控地图初始化入口 QYInitMainMap");
assert(appJs.includes("window.QYTeardownMaps = teardownAllMaps"), "app.js 暴露隐私撤回地图销毁入口 QYTeardownMaps");
assert(appJs.includes("offerEmergencyFallbackCenter"), "应急定位失败时不再静默把地图中心冒充本人实时位置");
assert(appJs.includes("qyListCacheBanner"), "弱网回退缓存时显式展示缓存更新时间与重试按钮");
assert(appJs.includes('^(localhost|127\\.0\\.0\\.1)$'), "demo-data.js 严格限制仅 localhost/127.0.0.1 静态预览触发，禁止线上/App 静默切演示数据");

// 5.1 R2 桥接来源受限通道检查
const nativeBridgeJs = fs.readFileSync(path.join(WWW_DIR, "native-bridge.js"), "utf8");
assert(nativeBridgeJs.includes("QyBridgeHost") && nativeBridgeJs.includes("postMessage"), "native-bridge.js 通过来源受限 WebMessage 通道转发原生调用");
assert(indexHtml.includes('src="native-bridge.js'), "index.html 在其他脚本前挂载通信桥转发层");

// 5.2 R3 应急定位隐私检查：打开面板绝不自动定位，仅手动按钮触发
assert(indexHtml.includes('id="emergencyLocateBtn"'), "应急面板提供独立的「获取当前位置」按钮");
const openPanelBody = appJs.slice(appJs.indexOf("function openEmergencyPanel"), appJs.indexOf("emergencyButton.addEventListener"));
assert(openPanelBody.includes("function openEmergencyPanel") && !openPanelBody.includes("locateForEmergency()"), "打开应急面板不自动调用定位");
assert(appJs.includes("emergencyDebugEvent"), "应急定位具备可观察调试事件（不输出经纬度）");

// 6. Lumina 离线模块完整性与合成数据水印检查
assert(fs.existsSync(LUMINA_FILE), "存在集成版 Lumina 模块 assets/lumina/index.html");
const luminaHtml = fs.readFileSync(LUMINA_FILE, "utf8");
assert(luminaHtml.includes("演示数据") && luminaHtml.includes("合成"), "Lumina 模块保留诚实性水印声明");
assert(luminaHtml.includes("QyBridgeHost") && luminaHtml.includes("window.Android = api") && luminaHtml.includes("shareText"),
  "Lumina 模块经 R2 来源受限通道转发受控桥方法（含最小分享 shareText）");

// 7. 第三轮整改（R3-UI）静态回归断言
assert(luminaHtml.includes('class="mem-name"') && luminaHtml.includes('if(key==="name")'),
  "Lumina 同行人名字可编辑（mem-name 输入框 + setMember name 分支）");
assert(luminaHtml.includes(".toast{top:calc(14px + var(--qy-safe-top,0px));bottom:auto"), "Lumina toast 同时只定位 top，修复竖长条拉伸");
assert(luminaHtml.includes("com.tencent.mm") && luminaHtml.includes("com.tencent.mobileqq") && luminaHtml.includes("sharePkg"),
  "Lumina 出行规划可分享到外部应用（微信 / QQ / 更多应用）");
assert(luminaHtml.includes("openRouteOnMap") && luminaHtml.includes("drawCanvasMap") && luminaHtml.includes("planMiniRoute"),
  "Lumina 小地图给出路线并可投屏到首页实时地图");
assert(appJs.includes("window.QYPlanMap = { show: showPlanOnHomeMap") && appJs.includes("window.__qyPendingPlan"),
  "主站 app.js 暴露路线投屏入口 QYPlanMap 并支持首屏挂起补投");
assert(appJs.includes("openPrivateRouteOnHomeMap") && appJs.includes('window.QYShell.go("map")'),
  "私人地图「顺路规划」点击后立即切到实时地图并 fitView 放大路线");
assert(appJs.includes("if (state.myOnly) { state.myOnly = false; setMySpotsButton(false); }") && appJs.includes('const text = myOnly ? "返回" : "我的提交"'),
  "「我的提交」状态下 AI 推荐先退出我的提交再高亮，按钮文案为「返回」");
assert(appJs.includes("save-map-button") && appJs.includes("toggleLocalFavorite"), "热门地点卡片收藏按钮独立展示并支持本机口袋收藏");
assert(appJs.includes("QYRefreshPocket") && appJs.includes("readPocket") && appJs.includes("writePocket"), "主站与 Lumina 共用本机口袋（收藏 / 私人地图 / 出行计划）");
assert(nativeBridgeJs.includes('"shareTo"') && nativeBridgeJs.includes('"storeSet"') && nativeBridgeJs.includes('"openRouteOnMap"') && nativeBridgeJs.includes('"openLumina"'),
  "native-bridge.js 扩展第三轮桥操作（外部分享 / 口袋读写 / 路线投屏 / 打开 Lumina）");
assert(nativeBridgeJs.includes("__qyStoreCache"), "native-bridge.js 同步读取类桥方法改读原生注入缓存");
const shellCss = fs.readFileSync(path.join(WWW_DIR, "shell.css"), "utf8");
assert(shellCss.includes(".qy-plan-bar") && shellCss.includes(".save-map-button"), "shell.css 补充路线投屏条与卡片收藏按钮样式");
const themeCss = fs.readFileSync(path.join(WWW_DIR, "theme.css"), "utf8");
assert(themeCss.includes('html[data-qy-dark="1"] body[data-qy-view] .modal'), "深色主题下弹窗（modal / 遮罩）统一切换为深色玻璃");

// 8. 第四轮体验优化（R4-UI）静态回归断言
const themeJs = fs.readFileSync(path.join(WWW_DIR, "theme.js"), "utf8");
const shellJs = fs.readFileSync(path.join(WWW_DIR, "shell.js"), "utf8");
assert(indexHtml.includes('id="qyPzTextFollow"') && indexHtml.includes('id="qyPzTextColor"') && indexHtml.includes('id="qyPzTextPresets"'),
  "个性化设置新增「文字颜色」自由设置（跟随背景开关 / 取色器 / 色号 / 预设色）");
assert(themeJs.includes("data-qy-text") && themeJs.includes("--qy-ink") && themeJs.includes("TEXT_COLORS"),
  "theme.js 把自定义文字颜色写入 --qy-ink 系列变量并持久化");
assert(luminaHtml.includes('id="f_meet"') && luminaHtml.includes("matchMeetPoint") && luminaHtml.includes("AMap.PlaceSearch") && !luminaHtml.includes('<select id="f_meet">'),
  "Lumina 集合点改为用户填写 + 地图匹配（本地点位 + 高德检索，未匹配提示重填）");
assert(luminaHtml.includes("finishTrip") && luminaHtml.includes("结束同行") && luminaHtml.includes("T.finished"),
  "Lumina 同行页提供「结束同行」按钮与结束后的只读收尾状态");
assert(luminaHtml.includes("periodBefore") && luminaHtml.includes("hourFromClock") && !luminaHtml.includes("(+m[1]<8?(+m[1])+12:(+m[1]))"),
  "Lumina 时间解析按原文时段词推断，修复“7点出发”被误判为 19:00");
assert(appJs.includes("guidePanelVisible") && appJs.includes("QYGuideMapRefresh") && appJs.includes("ResizeObserver") && appJs.includes("if (!guidePanelVisible()) return;"),
  "Lumina 推荐小地图仅在可见容器内创建/重绘，修复切页后地图空白");
assert(shellJs.includes("QYGuideMapRefresh"), "shell.js 切到 Lumina 推荐视图时触发向导地图补绘");
assert(indexHtml.includes('id="qyClearRouteBtn"') && appJs.includes("clearAllHomeRoutes") && appJs.includes("#qyClearRouteBtn") && shellCss.includes(".qy-clear-route-btn"),
  "首页实时地图提供「清除路线」按钮，统一清除推荐/投屏/顺路规划遗留路线");

// 9. 第五轮体验修复（R5-UI）静态回归断言
assert(appJs.includes("async function renderMainRouteRoads") && appJs.includes("LEAST_DISTANCE") && appJs.includes("AMap.DrivingPolicy"),
  "顺路规划在主地图单独走驾车最短路程规划（非直线），失败段重试一次后再降级");
assert(appJs.includes("activeRoutePlan") && appJs.includes("renderMainRouteRoads(ordered)") && appJs.includes("await activeRoutePlan"),
  "私人地图顺路规划切到实时地图后等待贴路实线完成并重新 fitView 框住整条路线");
assert(appJs.includes("async function toggleSpotFavorite") && appJs.includes("mapsContainingSpot") && appJs.includes('method: "DELETE"') && appJs.includes("toggleSpotFavorite(button.dataset.mapSpotId)"),
  "卡片收藏按钮支持再次点击取消收藏（登录账号从私人地图移除 / 本机口袋同步移除）");
assert(indexHtml.includes('class="qy-map-side"') && indexHtml.indexOf('id="qyClearRouteBtn"') > indexHtml.indexOf('class="map-note"'),
  "首页地图「清除路线」按钮移到右上「社区实时地图」字样下方");
assert(shellCss.includes(".qy-map-side") && !/\.qy-clear-route-btn\s*\{[^}]*position:\s*fixed/.test(shellCss),
  "清除路线按钮改为地图工具栏内随「实时社区地图」下方排布（不再悬浮遮挡底部图例/应急按钮）");
assert(luminaHtml.includes("hardExcl") && luminaHtml.includes("最好不") && luminaHtml.includes("软偏好"),
  "Lumina 文本解析「最好不 X」仅识别为软偏好，不再同时误判为硬性禁忌");

// 10. v2.4 隐私合规回归：Lumina 不得在未授权前静态预加载高德地图脚本
assert(!/<script[^>]+src=["']https:\/\/webapi\.amap\.com/i.test(luminaHtml) && luminaHtml.includes("__qyEnsureLuminaAmap"),
  "Lumina 首屏未预加载高德地图脚本（按隐私授权懒加载）");
assert(appJs.includes("let mainLocateSeq = 0") && appJs.includes("emergencyLocateSeq += 1"),
  "隐私撤回 teardownAllMaps 同步取消在途地图定位与应急定位回调");

// 11. Lumina v3.0「只问一句」模块完整性与隐私守卫检查
const v3EngineFile = path.join(ASSETS_DIR, "lumina/lumina-v3-engine.js");
const v3UiFile = path.join(ASSETS_DIR, "lumina/lumina-v3-ui.js");
assert(fs.existsSync(v3EngineFile) && fs.existsSync(v3UiFile),
  "存在 Lumina v3.0「只问一句」独立算法与交互模块（lumina-v3-engine.js / lumina-v3-ui.js）");
const v3UiJs = fs.readFileSync(v3UiFile, "utf8");
assert(v3UiJs.includes("cloudOptIn: false") && !v3UiJs.includes("sk-") && luminaHtml.includes("lumina-v3-engine.js"),
  "Lumina v3.0 默认关闭云端上传且 APK 前端不含模型密钥");
assert(v3UiJs.includes("drawCompareCanvas") && v3UiJs.includes("triggerFight") && v3UiJs.includes("undoLastStep"),
  "Lumina v3.0 具备双方案同视野地图对比、公平争取一站与版本撤销能力");

console.log(`\n=== Web & Lumina 静态审计完成: ${passed} 通过, ${failed} 失败 ===`);
if (failed > 0) process.exit(1);
