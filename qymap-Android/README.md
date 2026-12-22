# 清远社区共享地图 Android 客户端（v2.3 标准化 Gradle 工程）

本工程为「清远社区共享地图」Android 客户端主工程，基于 **Android Studio + Gradle Kotlin DSL + Java/Kotlin 混合编译** 标准结构构建。当前版本 **v2.3（versionCode 22）**，在 v1.9 基线工程上完成了多轮安全、界面、交互与体验整改；完整保留黑色 Vista 任务栏底部五栏导航（`AeroNavBar`）、毛玻璃（Aero Glass）界面、内置 Web 前端资源、真实后端 API 联通及离线「Lumina 同行」核心模块。

---

## 1. 工程结构说明

```text
qymap-Android/
├── settings.gradle.kts                 # Gradle 工程设置（唯一构建模块 :qymap-app）
├── build.gradle.kts                    # 根构建脚本
├── gradle.properties                   # JVM 与 AndroidX 配置（无机器硬编码路径）
├── gradlew / gradlew.bat               # Gradle 9.6.0 Wrapper（含 SHA-256 完整性校验）
├── gradle/
│   ├── libs.versions.toml              # 版本目录（AGP 9.5.0、AndroidX WebKit、JUnit 等）
│   └── wrapper/                        # Gradle Wrapper JAR 与配置
├── keystore.properties.example         # 正式签名配置模板（真实配置与密钥严禁入库）
├── qymap-app/                          # 主应用模块（com.qingyuan.communitymap）
│   ├── build.gradle.kts                # 模块构建配置（Java + 内置 Kotlin 混编）
│   ├── proguard-rules.pro              # R8 / WebView JavascriptInterface 保留规则
│   └── src/
│       ├── main/
│       │   ├── AndroidManifest.xml     # 应用清单（minSdk 26 / targetSdk 34）
│       │   ├── java/.../               # MainActivity.java、AeroNavBar.java、LightSweepView.java
│       │   ├── kotlin/.../             # WebSecurityPolicy.kt、SpotDataNormalizer.kt
│       │   ├── res/                    # 图标、矢量导航资源与启动主题
│       │   └── assets/
│       │       ├── www/                # 内置站点前端（含 privacy-map.js 隐私懒加载）
│       │       └── lumina/             # 内置离线 Lumina 同行模块
│       ├── test/kotlin/.../            # JVM 单元测试（权限、来源、坐标、契约去重）
│       └── androidTest/kotlin/.../     # 设备/模拟器 Instrumentation 测试
├── lumina-app/                         # 早期独立 Lumina 原型备份（仅作历史参考，不参与构建）
├── 安装包/                              # v1.9 原始交付 APK 快照备份（仅本地保留，不随源码包分发）
├── scripts/
│   └── verify-web-assets.mjs           # Web 与 Lumina 静态资源及隐私合规自动化审计脚本
└── docs/acceptance/                    # 阶段 A–E 整改与 M0 验收文档全集
```

---

## 2. 环境要求

| 组件 | 要求版本 | 说明 |
|---|---|---|
| Android Studio | 2026.2+（或兼容 AGP 9.5.0 版本） | 直接打开 `qymap-Android` 目录即可自动 Sync |
| JDK | JDK 17+（推荐 Android Studio 内置 JBR） | 编译目标统一锁定为 Java / Kotlin JVM 17 |
| Gradle | 9.6.0（通过 `./gradlew` 自动拉取并校验 SHA-256） | 无需全局安装 Gradle |
| Android SDK | `compileSdk = 37`（或本机已安装平台）、`build-tools 36.0.0` | `minSdk = 26`（Android 8.0），`targetSdk = 34` |
| Node.js（可选） | Node 18+ | 用于运行 `scripts/verify-web-assets.mjs` 静态回归校验 |

---

## 3. 快速构建与测试命令（PowerShell）

在 `qymap-Android` 根目录下执行（如系统默认 `JAVA_HOME` 指向其他版本，可先在当前终端指向 Android Studio 内置 JBR）：

```powershell
# 1. 查看 Gradle Wrapper 版本
.\gradlew.bat --version

# 2. 干净编译生成 Debug APK（使用独立 Android Debug 调试签名，无需正式私钥）
.\gradlew.bat clean :qymap-app:assembleDebug --console=plain

# 3. 运行 JVM 单元测试与 Android Lint 静态检查
.\gradlew.bat :qymap-app:testDebugUnitTest :qymap-app:lintDebug --console=plain

# 4. 运行内置 Web 与 Lumina 资源合规审计
node scripts/verify-web-assets.mjs

# 5. 连接已授权 Android 真机后运行设备测试
adb devices -l
.\gradlew.bat :qymap-app:connectedDebugAndroidTest --console=plain
```

构建产物输出路径：
- Debug APK：`qymap-app/build/outputs/apk/debug/qymap-app-debug.apk`
- Lint 报告：`qymap-app/build/reports/lint-results-debug.html`
- 单测报告：`qymap-app/build/reports/tests/testDebugUnitTest/index.html`

---

## 4. 签名与隐私安全约定

1. **Debug 构建**：开箱即用，使用本机标准 Android Debug 签名，不依赖任何正式私钥。
2. **Release 构建**：不在仓库中硬编码任何签名路径或密码。正式打包时请将正式密钥存放在仓库目录之外，复制 `keystore.properties.example` 为 `keystore.properties`（已被 `.gitignore` 忽略）或注入环境变量 `QYMAP_KEYSTORE_*`。
3. **地图隐私合规**：首次进入应用会弹出高德地图隐私告知；用户点击「同意」前绝不加载 `webapi.amap.com` 脚本、不初始化地图、不申请定位权限；拒绝后仍可正常浏览公开地点列表、搜索、查看详情及使用离线 Lumina 模块，且可随时在「个性化」面板底部开启或撤回授权。

---

## 5. 验收与整改文档索引

详见 [`docs/acceptance/`](./docs/acceptance/)：
- [`00-基线与源码差异.md`](./docs/acceptance/00-基线与源码差异.md)
- [`01-环境与复建说明.md`](./docs/acceptance/01-环境与复建说明.md)
- [`02-Web功能迁移矩阵.md`](./docs/acceptance/02-Web功能迁移矩阵.md)
- [`03-隐私权限与通信桥.md`](./docs/acceptance/03-隐私权限与通信桥.md)
- [`04-测试记录与证据索引.md`](./docs/acceptance/04-测试记录与证据索引.md)
- [`05-已知问题与回退方案.md`](./docs/acceptance/05-已知问题与回退方案.md)
- [`06-M0验收结论.md`](./docs/acceptance/06-M0验收结论.md)

### 后续整改轮次记录

- [`round-2/`](./docs/acceptance/round-2/)：第二轮安全与工程质量整改（R1~R6）及真机陪测方案
- [`round-3/01-整改差异与构建记录.md`](./docs/acceptance/round-3/01-整改差异与构建记录.md)：v2.1 八项体验整改
- [`round-4/01-整改差异与构建记录.md`](./docs/acceptance/round-4/01-整改差异与构建记录.md)：v2.2 六项体验优化
- [`round-5/01-整改差异与构建记录.md`](./docs/acceptance/round-5/01-整改差异与构建记录.md)：v2.3 顺路规划、收藏取消、按钮移位与反逻辑巡检
