package com.qingyuan.communitymap;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentValues;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.res.AssetManager;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.SystemClock;
import android.provider.MediaStore;
import android.util.Base64;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.GeolocationPermissions;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONObject;

import com.qingyuan.communitymap.security.WebSecurityPolicy;
import com.qingyuan.communitymap.security.WebSecurityPolicy.LocationGrantLevel;

import android.location.LocationManager;
import kotlin.Pair;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

import androidx.core.content.FileProvider;
import androidx.webkit.WebMessageCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

/**
 * 清远社区共享地图 · Android 应用（Aero 毛玻璃主界面 + 5 Tab）
 *
 * 底部 Aero 毛玻璃导航（AeroNavBar）：
 *   0 首页        —— 首页 hero 卡片（点击进入开屏地图）
 *   1 热门        —— 热门地点列表（站内 .recent-panel）
 *   2 Lumina 同行 —— 离线核心模块 assets/lumina/index.html
 *   3 Lumina 推荐 —— AI 向导（站内 .recommend-panel）
 *   4 私人地图    —— 登录后显示 / 必须登录才可使用（站内 .private-panel）
 *
 * 站点前端（index/all/recent/register/shared/admin 页面、app.js、样式、3D 模型、
 * vendor 库、shell.css / shell.js）随 APK 内置在 assets/www；WebView 访问
 * https://qymap.pages.dev/ 时由 shouldInterceptRequest 直接从 assets 返回，保持同源以
 * 继续调用 /api 业务接口；用户上传的图片等动态资源及 /api 走真实后端。
 *
 * 页面壳 shell.js 通过桥接回传登录态（setAuthState）与视图变化（onViewChange），
 * 原生导航据此显示/隐藏第 5 个 Tab 并与站点视图保持同步。
 */
public class MainActivity extends Activity {

    private static final String MAP_URL = WebSecurityPolicy.MAP_BASE_URL;
    private static final String LUMINA_URL = WebSecurityPolicy.LUMINA_HTTPS_URL;
    private static final int REQ_GEO = 41;
    private static final int REQ_FILE = 42;

    private static final int COLOR_PAGE_BG = 0xFFFFFFFF;
    private static final String PREF = "qy_theme";

    private static final int TAB_LUMINA = AeroNavBar.TAB_LUMINA;
    private static final int TAB_PRIVATE = AeroNavBar.TAB_PRIVATE;
    /** 原生 Tab 索引 → 站点壳视图名（Lumina 为离线 WebView，不在此表中） */
    private static final String[] TAB_VIEWS = {"home", "hot", "", "guide", "private"};

    private FrameLayout rootView;
    private WebView mapWeb;
    private WebView luminaWeb;
    private AeroNavBar navBar;
    /* 受控桥实例：WebMessage 通道分发与降级模式共用同一套实现，行为一致 */
    private final MapBridge mapBridge = new MapBridge();
    private final LuminaBridge luminaBridge = new LuminaBridge();
    /* 个性化主题（站点个性化面板 -> 原生 SharedPreferences；启动屏 / 导航 / 根背景读取） */
    private String prefStyle = "glass";
    private String prefActiveStyle = "glass";
    private boolean prefDark = false;
    private int prefBg = 0xFFF6F5F0;
    private int prefTile1 = 0xFF1B5E55;
    private int prefTile2 = 0xFFC65D3B;
    private boolean prefTileGrad = false;
    private String prefSplashMode = "solid";
    private int prefSplash1 = 0xFFF6F5F0;
    private int prefSplash2 = 0xFFF6F5F0;
    /** 切换款式后由 applyAndReload 触发重建：跳过 WebView 状态恢复，确保网页以新款式重新加载 */
    private boolean freshRestart = false;
    private int activeTab = 0;
    private boolean privateVisible = false;
    private boolean mapReady = false;
    private boolean luminaLoaded = false;
    private boolean luminaReady = false;
    private boolean mapPrivacyAccepted = false;
    private String pendingView = null;
    /* 跨 WebView 投屏 / 跳转：Lumina 路线投到首页地图、主站打开 Lumina 指定页面 */
    private String pendingPlanJson = null;
    private String pendingLuminaScreen = null;

    /** 两个 WebView 共用（收藏 / 私人地图 / 出行计划 / 首页点位）的本机存储文件名 */
    private static final String STORE_PREF = "qy_store";

    /** 底部 Tab 切换的双斜线合拢光扫层（与内容加载并行播放，不拦截触摸） */
    private LightSweepView sweepView;

    /** 开屏加载屏：盖住主界面，直到站点壳通知内容就绪（pageReady）或超时兜底 */
    private View splashView;
    private boolean splashHidden = false;
    private long splashShownAt = 0;
    private static final long SPLASH_MIN_MS = 420;
    private static final long SPLASH_MAX_MS = 4500;

    private GeolocationPermissions.Callback geoCb;
    private String geoOrigin;
    private String geoRequestPageUrl;
    private ValueCallback<Uri[]> fileCb;

    /* ---------------- v3.6.1 Lumina capture 原生桥（随手一发：选图 / OCR / 语音） ---------------- */
    private static final int REQ_LUMINA_PICK_IMAGE = 42001;
    private static final int REQ_LUMINA_RECORD_AUDIO = 42002;
    private static final int REQ_NIGHTLY_HEALTH_AND_FG_LOC = 42003;
    private static final int REQ_NIGHTLY_BG_LOC = 42004;
    private com.qingyuan.communitymap.capture.OcrServiceAdapter luminaOcrAdapter;
    private com.qingyuan.communitymap.capture.SpeechRecognitionAdapter luminaSpeechAdapter;
    private String luminaPickToken;               // 当前选图请求 token（一次一个，过期回调丢弃）
    private Uri luminaPickedImageUri;             // 会话内临时 URI：OCR 用后即弃，绝不持久化
    private String luminaOcrToken;                // 当前 OCR 请求 token
    private String luminaSpeechToken;             // 当前语音请求 token
    private String luminaPendingSpeechToken;      // 录音权限授予后待启动的语音 token
    private long luminaPendingSpeechTimeoutMs;

    /** 全面屏安全区（px）：状态栏 / 系统导航条 */
    private int insetTopPx = 0;
    private int insetBottomPx = 0;

    /** 内置站点资源索引：相对 assets/www 的路径集合。 */
    private final Set<String> wwwAssets = new HashSet<String>();

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        loadPrefs();
        setupEdgeToEdge();
        loadAssetIndex();

        /* 根布局：两个 WebView 铺满整屏（原生导航悬浮在其上方，玻璃条透出页面内容） */
        FrameLayout root = new FrameLayout(this);
        rootView = root;
        root.setBackgroundColor(prefBg);

        mapWeb = buildWebView(false);
        root.addView(mapWeb, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        luminaWeb = buildWebView(true);
        luminaWeb.setVisibility(View.GONE);
        setupLuminaCaptureBridge();
        luminaWeb.setOnTouchListener(new View.OnTouchListener() {
            @Override public boolean onTouch(View v, android.view.MotionEvent event) {
                if (event != null && event.getAction() == android.view.MotionEvent.ACTION_UP) {
                    v.postDelayed(new Runnable() {
                        @Override public void run() { syncLuminaFullscreenChrome(); }
                    }, 120);
                }
                return false;
            }
        });
        root.addView(luminaWeb, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        navBar = new AeroNavBar(this);
        navBar.setTileTheme("tile".equals(prefStyle), prefTile1, prefTile2, prefTileGrad);
        navBar.setGlassDark(prefDark);
        navBar.setListener(new AeroNavBar.Listener() {
            @Override public void onTabTap(int index) { onNavTap(index); }
        });
        FrameLayout.LayoutParams navLp = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(AeroNavBar.DESIGN_HEIGHT_DP), Gravity.BOTTOM);
        root.addView(navBar, navLp);

        /* 切换 Tab 的双斜线合拢光扫：盖在页面与导航之上、启动屏之下；不拦截任何触摸 */
        sweepView = new LightSweepView(this);
        root.addView(sweepView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        /* 开屏加载屏盖在最上层：等站点壳把新首页渲染完再淡出，避免启动时闪出旧版首页 */
        splashView = buildSplash();
        root.addView(splashView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        setContentView(root);
        applySystemBars(isLight(prefBg));
        splashShownAt = SystemClock.uptimeMillis();
        root.postDelayed(new Runnable() {
            @Override public void run() { hideSplash(); }
        }, SPLASH_MAX_MS);

        /* 全面屏：系统栏尺寸变化时同步导航条与网页安全区变量 */
        root.setOnApplyWindowInsetsListener(new View.OnApplyWindowInsetsListener() {
            @Override public WindowInsets onApplyWindowInsets(View v, WindowInsets insets) {
                int top = insets.getSystemWindowInsetTop();
                int bottom = insets.getSystemWindowInsetBottom();
                applyInsets(top, bottom);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    return WindowInsets.CONSUMED;
                }
                return insets.consumeSystemWindowInsets();
            }
        });
        root.requestApplyInsets();

        if (savedInstanceState != null && savedInstanceState.getBoolean("qyFresh", false)) {
            savedInstanceState = null; // 切换款式：整页重新加载，应用新款式（回到首页并重新走启动屏）
        }
        if (savedInstanceState != null) {
            activeTab = savedInstanceState.getInt("tab", 0);
            privateVisible = savedInstanceState.getBoolean("auth", false);
            navBar.setPrivateVisible(privateVisible);
            if (mapWeb.restoreState(savedInstanceState) == null) mapWeb.loadUrl(MAP_URL);
            if (luminaWeb.restoreState(savedInstanceState) != null) luminaLoaded = true;
            if (activeTab > 0 && activeTab != TAB_LUMINA) pendingView = TAB_VIEWS[activeTab];
        } else {
            mapWeb.loadUrl(MAP_URL);
            /* Lumina 离线模块按需加载（首次切到该 Tab 时再加载），启动更快 */
        }
        selectTab(activeTab);
    }

    /* ---------------- 全面屏：内容延伸到状态栏与系统导航条之下 ---------------- */

    private void setupEdgeToEdge() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                WindowManager.LayoutParams lp = getWindow().getAttributes();
                lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
                getWindow().setAttributes(lp);
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                getWindow().setDecorFitsSystemWindows(false);
            } else {
                getWindow().getDecorView().setSystemUiVisibility(
                        View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                                | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                                | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                                | View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR
                                | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
            }
            getWindow().setStatusBarColor(Color.TRANSPARENT);
            getWindow().setNavigationBarColor(Color.TRANSPARENT);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                getWindow().setNavigationBarContrastEnforced(false);
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                WindowInsetsController c = getWindow().getInsetsController();
                if (c != null) {
                    int mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                            | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                    c.setSystemBarsAppearance(mask, mask);
                }
            }
        } catch (Exception ignored) { }
    }

    private void applyInsets(int topPx, int bottomPx) {
        boolean changed = topPx != insetTopPx || bottomPx != insetBottomPx;
        insetTopPx = topPx;
        insetBottomPx = bottomPx;
        if (navBar != null) {
            navBar.setBottomInset(bottomPx);
            ViewGroup.LayoutParams lp = navBar.getLayoutParams();
            if (lp != null) {
                int want = dp(AeroNavBar.DESIGN_HEIGHT_DP) + bottomPx;
                if (lp.height != want) {
                    lp.height = want;
                    navBar.setLayoutParams(lp);
                }
            }
        }
        if (changed) {
            injectSafeArea(mapWeb);
            injectSafeArea(luminaWeb);
        }
    }

    /** 把状态栏 / 导航条高度以 CSS 变量注入网页，页面据此让出安全区（背景仍铺满全屏）。 */
    private void injectSafeArea(WebView wv) {
        if (wv == null) return;
        float d = getResources().getDisplayMetrics().density;
        if (d <= 0f) d = 1f;
        String top = String.format(Locale.US, "%.1f", insetTopPx / d) + "px";
        String bot = String.format(Locale.US, "%.1f", insetBottomPx / d) + "px";
        String js = "(function(){var r=document.documentElement;if(!r)return;"
                + "r.style.setProperty('--qy-safe-top','" + top + "');"
                + "r.style.setProperty('--qy-safe-bottom','" + bot + "');})()";
        try { wv.evaluateJavascript(js, null); } catch (Exception ignored) { }
    }

    private int dp(int v) {
        return (int) TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v,
                getResources().getDisplayMetrics());
    }

    /* ---------------- 主题偏好：读取 / 颜色工具 / 系统栏 / Lumina 注入 ---------------- */

    private void loadPrefs() {
        try {
            SharedPreferences sp = getSharedPreferences(PREF, MODE_PRIVATE);
            /* 磁贴（Metro）款式已下线：始终使用毛玻璃 Aero 款式 */
            prefStyle = "glass";
            prefActiveStyle = "glass";
            prefDark = sp.getInt("dark", 0) == 1;
            prefBg = parseColor(sp.getString("bg", "#f6f5f0"), 0xFFF6F5F0);
            prefTile1 = parseColor(sp.getString("tile1", "#1b5e55"), 0xFF1B5E55);
            prefTile2 = parseColor(sp.getString("tile2", "#c65d3b"), 0xFFC65D3B);
            prefTileGrad = sp.getInt("tileGrad", 0) == 1;
            prefSplashMode = sp.getString("splashMode", "solid");
            prefSplash1 = parseColor(sp.getString("splash1", "#f6f5f0"), 0xFFF6F5F0);
            prefSplash2 = parseColor(sp.getString("splash2", "#f6f5f0"), 0xFFF6F5F0);
            mapPrivacyAccepted = sp.getBoolean("mapPrivacyAccepted", false);
        } catch (Exception ignored) { }
    }

    private static int parseColor(String v, int fallback) {
        try {
            if (v == null) return fallback;
            return Color.parseColor(v.trim());
        } catch (Exception e) {
            return fallback;
        }
    }

    private static double luminance(int c) {
        return (0.2126 * Color.red(c) + 0.7152 * Color.green(c) + 0.0722 * Color.blue(c)) / 255.0;
    }

    private static boolean isLight(int c) { return luminance(c) >= 0.5; }

    private static int blendColor(int a, int b) {
        return Color.rgb((Color.red(a) + Color.red(b)) / 2,
                (Color.green(a) + Color.green(b)) / 2,
                (Color.blue(a) + Color.blue(b)) / 2);
    }

    private int splashAvgColor() {
        return "gradient".equals(prefSplashMode) ? blendColor(prefSplash1, prefSplash2) : prefSplash1;
    }

    private static String hex(int c) {
        return String.format("#%06X", 0xFFFFFF & c);
    }

    /** 系统状态栏 / 导航条图标深浅：darkIcons = true 使用深色图标（浅色背景） */
    private void applySystemBars(boolean darkIcons) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                WindowInsetsController c = getWindow().getInsetsController();
                if (c != null) {
                    int mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                            | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                    c.setSystemBarsAppearance(darkIcons ? mask : 0, mask);
                }
            } else {
                View d = getWindow().getDecorView();
                int flags = d.getSystemUiVisibility();
                if (darkIcons) {
                    flags |= (View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
                } else {
                    flags &= ~(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
                }
                d.setSystemUiVisibility(flags);
            }
        } catch (Exception ignored) { }
    }

    /** 把当前个性化主题注入离线 Lumina 同行模块（背景 / 毛玻璃 / 磁贴皮肤） */
    private void injectLuminaTheme() {
        if (luminaWeb == null) return;
        final boolean tile = false; // 磁贴款式已下线，Lumina 模块固定毛玻璃皮肤
        String t1 = hex(prefTile1), t2 = hex(prefTile2);
        String tbg = prefTileGrad
                ? "linear-gradient(135deg," + t1 + " 0%," + t2 + " 100%)" : t1;
        String alt = prefTileGrad ? t2 : hex(Color.rgb(
                Math.max(0, (int) (Color.red(prefTile1) * 0.88)),
                Math.max(0, (int) (Color.green(prefTile1) * 0.88)),
                Math.max(0, (int) (Color.blue(prefTile1) * 0.88))));
        String tileInk = luminance(blendColor(prefTile1, prefTile2)) < 0.62 ? "#ffffff" : "#14181f";
        String ink = prefDark ? "#f4f8ff" : "#16202e";
        String js = "(function(){var r=document.documentElement;if(!r)return;"
                + "r.setAttribute('data-qy-style','" + (tile ? "tile" : "glass") + "');"
                + "r.setAttribute('data-qy-dark','" + (prefDark ? "1" : "0") + "');"
                + "var s=r.style;"
                + "s.setProperty('--qy-lbg','" + hex(prefBg) + "');"
                + "s.setProperty('--qy-lbg-layer','none');"
                + "s.setProperty('--qy-tile-1','" + t1 + "');"
                + "s.setProperty('--qy-tile-2','" + t2 + "');"
                + "s.setProperty('--qy-tile-bg','" + tbg + "');"
                + "s.setProperty('--qy-tile-alt','" + alt + "');"
                + "s.setProperty('--qy-tile-ink','" + tileInk + "');"
                + "s.setProperty('--qy-ink','" + ink + "');"
                + "})()";
        try { luminaWeb.evaluateJavascript(js, null); } catch (Exception ignored) { }
    }

    /* ---------------- 开屏加载屏：默认纯白，毛玻璃 / 磁贴两种款式，区分渲染 ---------------- */

    /** 启动屏：统一采用「北江青岚」纸感底色 + 真实应用图标，不再提供繁琐自定义开屏 */
    private View buildSplash() {
        FrameLayout wrap = new FrameLayout(this);
        boolean lightBg = isLight(prefBg);
        wrap.setBackgroundColor(lightBg ? 0xFFF6F5F0 : 0xFF101615);
        wrap.setClickable(true); // 盖住期间吃掉触摸，避免误触下方 WebView

        int ink = lightBg ? 0xFF18201E : 0xFFEEF2F0;
        int subInk = lightBg ? 0xFF66736F : 0xFF9EB0AB;

        buildGlassSplash(wrap, ink, subInk, lightBg);
        return wrap;
    }

    /** v3.8.0 启动页：直接使用应用图标 + 衬线城市标题 + 细腻暖灰副文 */
    private void buildGlassSplash(FrameLayout wrap, int ink, int subInk, boolean lightBg) {
        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setGravity(Gravity.CENTER_HORIZONTAL);
        FrameLayout.LayoutParams clp = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER);
        clp.bottomMargin = dp(28);
        wrap.addView(col, clp);

        // 直接展示应用图标（圆角裁切 + 克制投影）
        android.widget.ImageView iconView = new android.widget.ImageView(this);
        iconView.setImageResource(R.mipmap.ic_launcher);
        iconView.setScaleType(android.widget.ImageView.ScaleType.CENTER_CROP);
        iconView.setContentDescription(getString(R.string.app_name));
        final float radiusPx = dp(22);
        iconView.setOutlineProvider(new android.view.ViewOutlineProvider() {
            @Override
            public void getOutline(View view, android.graphics.Outline outline) {
                outline.setRoundRect(0, 0, view.getWidth(), view.getHeight(), radiusPx);
            }
        });
        iconView.setClipToOutline(true);
        iconView.setElevation(dp(4));
        col.addView(iconView, new LinearLayout.LayoutParams(dp(84), dp(84)));

        TextView title = new TextView(this);
        title.setText("清远社区共享地图");
        title.setTextColor(ink);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 23);
        title.setTypeface(Typeface.create(Typeface.SERIF, Typeface.BOLD));
        title.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams tlp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        tlp.topMargin = dp(22);
        col.addView(title, tlp);

        TextView sub = new TextView(this);
        sub.setText("把清远的好地方，交给大家");
        sub.setTextColor(subInk);
        sub.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        sub.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        slp.topMargin = dp(8);
        col.addView(sub, slp);

        LinearLayout loadingRow = new LinearLayout(this);
        loadingRow.setOrientation(LinearLayout.HORIZONTAL);
        loadingRow.setGravity(Gravity.CENTER_VERTICAL);
        ProgressBar bar = new ProgressBar(this);
        try { bar.setIndeterminateTintList(android.content.res.ColorStateList.valueOf(
                lightBg ? 0xFF1B5E55 : 0xFF5DC4B5)); } catch (Exception ignored) { }
        loadingRow.addView(bar, new LinearLayout.LayoutParams(dp(18), dp(18)));
        TextView loadingText = new TextView(this);
        loadingText.setText("正在准备地图与同行助手…");
        loadingText.setTextColor(subInk);
        loadingText.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        LinearLayout.LayoutParams ltlp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        ltlp.leftMargin = dp(8);
        loadingRow.addView(loadingText, ltlp);
        LinearLayout.LayoutParams rowLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        rowLp.topMargin = dp(28);
        col.addView(loadingRow, rowLp);

        col.setAlpha(0f);
        col.animate().alpha(1f).setDuration(260).start();
    }

    /** 磁贴（Metro）开屏：左对齐、直角方块、无衬线粗标题、磁贴色块点缀，与毛玻璃版式明显区分 */
    private void buildTileSplash(FrameLayout wrap, int ink, int subInk, boolean lightBg) {
        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setGravity(Gravity.START);
        FrameLayout.LayoutParams clp = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER_VERTICAL);
        clp.leftMargin = dp(30);
        clp.rightMargin = dp(30);
        wrap.addView(col, clp);

        /* 磁贴色块行：三块直角磁贴（呼应 Windows 8.1 开始界面） */
        LinearLayout tiles = new LinearLayout(this);
        tiles.setOrientation(LinearLayout.HORIZONTAL);
        tiles.setGravity(Gravity.BOTTOM);
        int stroke = lightBg ? 0x33000000 : 0x44FFFFFF;
        tiles.addView(squareTile(prefTile1, 22, stroke), tileLp(22));
        tiles.addView(squareTile(prefTile2, 30, stroke), tileLp(30));
        tiles.addView(squareTile(lightBg ? 0xFF16202E : 0xFFFFFFFF, 14, stroke), tileLp(14));
        LinearLayout.LayoutParams tilesLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        tilesLp.bottomMargin = dp(20);
        col.addView(tiles, tilesLp);

        /* 方形 QY 磁贴徽章 */
        TextView badge = new TextView(this);
        badge.setText(R.string.brand_badge_qy);
        badge.setTextColor(0xFFFFFFFF);
        badge.setTextSize(TypedValue.COMPLEX_UNIT_SP, 22);
        badge.setTypeface(Typeface.create(Typeface.SANS_SERIF, Typeface.BOLD));
        badge.setGravity(Gravity.CENTER);
        GradientDrawable badgeBg;
        if (prefTileGrad) {
            badgeBg = new GradientDrawable(GradientDrawable.Orientation.TL_BR,
                    new int[]{ prefTile1, prefTile2 });
        } else {
            badgeBg = new GradientDrawable();
            badgeBg.setColor(prefTile1);
        }
        badgeBg.setShape(GradientDrawable.RECTANGLE);
        badge.setBackground(badgeBg);
        LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(dp(54), dp(54));
        blp.bottomMargin = dp(16);
        col.addView(badge, blp);

        TextView title = new TextView(this);
        title.setText("清远社区共享地图");
        title.setTextColor(ink);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 28);
        title.setTypeface(Typeface.create(Typeface.SANS_SERIF, Typeface.BOLD));
        col.addView(title, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        TextView sub = new TextView(this);
        sub.setText("把清远的好地方，交给大家。");
        sub.setTextColor(subInk);
        sub.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        slp.topMargin = dp(8);
        col.addView(sub, slp);

        LinearLayout loadingRow = new LinearLayout(this);
        loadingRow.setOrientation(LinearLayout.HORIZONTAL);
        loadingRow.setGravity(Gravity.CENTER_VERTICAL);
        View cursor = new View(this);
        GradientDrawable cd = new GradientDrawable();
        cd.setColor(prefTile1);
        cursor.setBackground(cd);
        loadingRow.addView(cursor, new LinearLayout.LayoutParams(dp(10), dp(10)));
        TextView loadingText = new TextView(this);
        loadingText.setText("正在加载实时地图…");
        loadingText.setTextColor(subInk);
        loadingText.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        LinearLayout.LayoutParams ltlp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        ltlp.leftMargin = dp(8);
        loadingRow.addView(loadingText, ltlp);
        LinearLayout.LayoutParams rowLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        rowLp.topMargin = dp(24);
        col.addView(loadingRow, rowLp);

        col.setAlpha(0f);
        col.animate().alpha(1f).setDuration(300).start();
    }

    private LinearLayout.LayoutParams tileLp(int sizeDp) {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(dp(sizeDp), dp(sizeDp));
        lp.rightMargin = dp(6);
        return lp;
    }

    private View squareTile(int color, int sizeDp, int strokeColor) {
        View v = new View(this);
        GradientDrawable g = new GradientDrawable();
        g.setShape(GradientDrawable.RECTANGLE);
        g.setColor(color);
        if (strokeColor != 0) g.setStroke(dp(1), strokeColor);
        v.setBackground(g);
        return v;
    }

    /** 站点壳通知内容就绪（或离线页出现 / 超时兜底）后淡出启动屏；至少展示 SPLASH_MIN_MS。 */
    private void hideSplash() {
        if (splashHidden || splashView == null) return;
        long elapsed = SystemClock.uptimeMillis() - splashShownAt;
        if (elapsed < SPLASH_MIN_MS) {
            splashView.postDelayed(new Runnable() {
                @Override public void run() { hideSplash(); }
            }, SPLASH_MIN_MS - elapsed);
            return;
        }
        splashHidden = true;
        final View v = splashView;
        v.animate().alpha(0f).setDuration(260).withEndAction(new Runnable() {
            @Override public void run() {
                v.setVisibility(View.GONE);
                applySystemBars(!prefDark); // 进入主界面后按当前背景深浅设置状态栏图标
            }
        }).start();
    }

    /* ---------------- 底部导航与视图路由 ---------------- */

    private void onNavTap(int index) {
        if (index == TAB_LUMINA) { selectTab(TAB_LUMINA); return; }
        if (index == TAB_PRIVATE && !privateVisible) return;
        selectTab(index);
    }

    private void selectTab(int idx) {
        if (idx < 0 || idx >= AeroNavBar.COUNT) idx = 0;
        if (idx == TAB_PRIVATE && !privateVisible) idx = 0;
        final boolean changed = idx != activeTab;
        if (changed) {
            cancelPendingGeolocation();
        }
        activeTab = idx;
        navBar.setSelectedIndex(idx);
        /* 光扫与 Tab 切换同时开始：动画不等待页面加载，两者并行完成 */
        if (changed && sweepView != null && splashHidden) sweepView.sweep();
        if (idx == TAB_LUMINA) {
            if (!luminaLoaded) {
                luminaLoaded = true;
                luminaWeb.loadUrl(LUMINA_URL);
            }
            mapWeb.setVisibility(View.GONE);
            if (luminaWeb.getVisibility() != View.VISIBLE) {
                luminaWeb.setVisibility(View.VISIBLE);
                luminaWeb.setAlpha(0f);
                luminaWeb.animate().alpha(1f).setDuration(180).start();
            }
            /* 切回 Lumina：重新读取主站同步过来的收藏 / 出行计划，并刷新当前页面（首页 / 私人地图） */
            evalLumina("(function(){try{if(window.QYLuminaOnShow){window.QYLuminaOnShow();}}catch(e){}})()");
            syncLuminaFullscreenChrome();
        } else {
            if (navBar != null) navBar.setVisibility(View.VISIBLE);
            luminaWeb.setVisibility(View.GONE);
            if (mapWeb.getVisibility() != View.VISIBLE) {
                mapWeb.setVisibility(View.VISIBLE);
                mapWeb.setAlpha(0f);
                mapWeb.animate().alpha(1f).setDuration(180).start();
            }
            routeSite(TAB_VIEWS[idx]);
        }
    }

    /**
     * 原生管理 Lumina 全屏实验页的底栏可见性（不扩大 Lumina WebMessage 桥权限）：
     * 仅在当前处于 Lumina Tab 且 #v3Root 全屏打开时隐藏 AeroNavBar，退出/切页/异常时立即恢复。
     */
    private void syncLuminaFullscreenChrome() {
        if (navBar == null) return;
        if (activeTab != TAB_LUMINA || luminaWeb == null || !luminaReady) {
            navBar.setVisibility(View.VISIBLE);
            return;
        }
        try {
            luminaWeb.evaluateJavascript(
                    "(function(){try{var v3=!!(window.LuminaV3UI&&window.LuminaV3UI.getState&&window.LuminaV3UI.getState().open);var ext=!!(window.Lumina36Boot&&window.Lumina36Boot.isOverlayOpen&&window.Lumina36Boot.isOverlayOpen());return (v3||ext)?'1':'0';}catch(e){return '0';}})()",
                    new ValueCallback<String>() {
                        @Override public void onReceiveValue(String value) {
                            boolean overlayOpen = activeTab == TAB_LUMINA && value != null && value.contains("1");
                            if (navBar != null) navBar.setVisibility(overlayOpen ? View.GONE : View.VISIBLE);
                        }
                    });
        } catch (Exception ignored) {
            navBar.setVisibility(View.VISIBLE);
        }
    }

    /** 让站点壳切到指定视图；若当前页面不是主界面壳（如 all.html），则回到主界面再切。 */
    private void routeSite(final String viewName) {
        final String safeView = WebSecurityPolicy.sanitizeShellView(viewName);
        if (mapWeb == null || safeView == null) return;
        if (!mapReady) { pendingView = safeView; return; }
        String js = "(function(){try{if(window.QYShell&&window.QYShell.go){return window.QYShell.go('"
                + safeView + "');}}catch(e){}return 'none';})()";
        mapWeb.evaluateJavascript(js, new ValueCallback<String>() {
            @Override public void onReceiveValue(String value) {
                if (value != null && (value.contains("ok") || value.contains("denied"))) return;
                pendingView = safeView;
                mapWeb.loadUrl(MAP_URL);
            }
        });
    }

    private WebView buildWebView(boolean lumina) {
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG);
        WebView wv = new WebView(this);
        wv.setBackgroundColor(prefBg);
        WebSettings s = wv.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setGeolocationEnabled(!lumina);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(!lumina); // 主站需读取相册 Content URI 上传图片；Lumina 离线模块无需访问
        s.setAllowFileAccessFromFileURLs(false);
        s.setAllowUniversalAccessFromFileURLs(false);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        s.setSupportMultipleWindows(false);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        // minSdk 26，SafeBrowsing API 恒可用（原 SDK_INT>=O 判断恒真，已按 Lint 建议移除）
        s.setSafeBrowsingEnabled(true);
        /* 流畅度优化：禁用双指/双击缩放与滚动条，关闭过卷光晕，避免 WebView 像浏览器 */
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setTextZoom(100);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        wv.setVerticalScrollBarEnabled(false);
        wv.setHorizontalScrollBarEnabled(false);
        wv.setOverScrollMode(View.OVER_SCROLL_NEVER);
        wv.setWebViewClient(new ShellClient(lumina));
        wv.setWebChromeClient(new ShellChrome(lumina));
        installBridge(wv, lumina);
        return wv;
    }

    /* ---------------- 通信桥安装：优先 AndroidX WebKit 来源受限 WebMessage 通道 ---------------- */

    /**
     * 桥接安装策略（v2.4 安全加固）：
     * 1) WebView 支持 WEB_MESSAGE_LISTENER 时，通过 WebViewCompat.addWebMessageListener 注入
     *    名称 QyBridgeHost 的来源受限通道：内核层面只对匹配 allowedOriginRules 的 frame 暴露对象；
     *    onPostMessage 严格校验主框架标识（isMainFrame）、调用方 WebView 实例、sourceOrigin、
     *    当前页面完整 URL、载荷类型/体积及按 WebView 隔离的操作白名单。
     *    仅保留只含 reloadMap 的最小离线重试桥 OfflineReloadBridge（供 about:blank 断网页调用）。
     * 2) WebMessage 不可用或注入异常时，采用最小权限降级：
     *    - 主站 WebView 仅注册 DegradedMapBridge（仅保留基础展示/导航/隐私状态/断网重载），
     *      关闭外部分享、跨 WebView 存储、主题写入与登录态控制等高权限能力；
     *    - Lumina WebView 不注册任何 addJavascriptInterface（依靠 localStorage 保持离线可用）。
     */
    @android.annotation.SuppressLint("RequiresFeature")
    private void installBridge(WebView wv, boolean lumina) {
        boolean supported;
        try {
            supported = WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER);
        } catch (Exception e) {
            supported = false;
        }
        if (supported) {
            Set<String> rules = lumina
                    ? new HashSet<String>(Arrays.asList("https://qymap.pages.dev", "file://"))
                    : Collections.singleton("https://qymap.pages.dev");
            final boolean luminaFlag = lumina;
            try {
                /* 调用前已通过 WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)
                   做运行时守卫；Lint 的静态 RequiresFeature 检查识别不了该守卫，故按官方建议标注。 */
                WebViewCompat.addWebMessageListener(wv, "QyBridgeHost", rules, new WebViewCompat.WebMessageListener() {
                    @Override
                    public void onPostMessage(WebView view, WebMessageCompat message,
                                              android.net.Uri sourceOrigin, boolean isMainFrame,
                                              androidx.webkit.JavaScriptReplyProxy replyProxy) {
                        handleBridgeMessage(view, luminaFlag, message, sourceOrigin, isMainFrame);
                    }
                });
                if (!lumina) {
                    wv.addJavascriptInterface(new OfflineReloadBridge(), "Android");
                }
                return;
            } catch (Exception e) {
                android.util.Log.w("QyMapBridge", lumina
                        ? "WebMessage listener registration failed for Lumina; high-privilege bridge disabled"
                        : "WebMessage listener registration failed for Map; using minimal degraded bridge");
            }
        } else {
            android.util.Log.w("QyMapBridge", lumina
                    ? "WebMessage channel unavailable; Lumina native bridge disabled (localStorage fallback active)"
                    : "WebMessage channel unavailable; Map bridge downgraded to minimal display-only interface");
        }
        if (!lumina) {
            wv.addJavascriptInterface(new DegradedMapBridge(), "Android");
        }
    }

    /**
     * WebMessage 消息入口：严格校验主框架身份、调用方 WebView 实例、载荷类型/体积、
     * 按 WebView 隔离的操作白名单、sourceOrigin 与当前页面完整 URL。
     * 只记录被拒绝的类别，不记录消息正文或敏感信息。
     */
    private void handleBridgeMessage(
            final WebView callerView,
            final boolean lumina,
            WebMessageCompat message,
            android.net.Uri sourceOrigin,
            final boolean isMainFrame) {
        if (message == null) return;
        if (!isMainFrame) {
            android.util.Log.i("QyMapBridge", "bridge message rejected: non-main-frame");
            return;
        }
        WebView expectedOwner = lumina ? luminaWeb : mapWeb;
        if (callerView == null || expectedOwner == null || callerView != expectedOwner) {
            android.util.Log.i("QyMapBridge", "bridge message rejected: webview-mismatch");
            return;
        }
        if (message.getType() != WebMessageCompat.TYPE_STRING) {
            android.util.Log.i("QyMapBridge", "bridge message rejected: type");
            return;
        }
        String data = message.getData();
        if (data == null || data.isEmpty() || data.length() > WebSecurityPolicy.MAX_SHARE_IMAGE_PAYLOAD_LENGTH) {
            android.util.Log.i("QyMapBridge", "bridge message rejected: payload-size");
            return;
        }
        final String origin = sourceOrigin != null ? sourceOrigin.toString() : null;
        String currentUrl = expectedOwner.getUrl();
        String op;
        String a;
        String b;
        String c;
        try {
            JSONObject obj = new JSONObject(data);
            op = WebSecurityPolicy.sanitizeBridgeOpForWebView(lumina, obj.optString("op"));
            a = obj.optString("a");
            b = obj.optString("b");
            c = obj.optString("c");
        } catch (Exception e) {
            android.util.Log.i("QyMapBridge", "bridge message rejected: parse");
            return;
        }
        if (op == null) {
            android.util.Log.i("QyMapBridge", "bridge message rejected: op");
            return;
        }
        if (!WebSecurityPolicy.isValidBridgePayloadSizeForOp(data, op)) {
            android.util.Log.i("QyMapBridge", "bridge message rejected: payload-size");
            return;
        }
        if (!WebSecurityPolicy.isAuthorizedWebMessage(lumina, isMainFrame, origin, currentUrl, op)) {
            android.util.Log.i("QyMapBridge", "bridge message rejected: origin");
            return;
        }
        final String fOp = op;
        final String fA = a;
        final String fB = b;
        final String fC = c;
        runOnUiThread(new Runnable() {
            @Override public void run() {
                dispatchBridgeOp(callerView, lumina, fOp, fA, fB, fC, origin, isMainFrame);
            }
        });
    }

    /** 分发白名单内的桥操作到既有受控实现（UI 线程二次核验 WebView 实例、来源、主框架与操作权限） */
    private void dispatchBridgeOp(
            WebView callerView,
            boolean lumina,
            String op,
            String a,
            String b,
            String c,
            String sourceOrigin,
            boolean isMainFrame) {
        WebView owner = lumina ? luminaWeb : mapWeb;
        if (callerView == null || owner == null || callerView != owner) return;
        String currentUrl = owner.getUrl();
        if (!WebSecurityPolicy.isAuthorizedWebMessage(lumina, isMainFrame, sourceOrigin, currentUrl, op)) {
            return;
        }
        switch (op) {
            case "shareText":
                if (lumina) luminaBridge.shareText(a, b); else mapBridge.shareText(a, b);
                break;
            case "shareTo":
                shareExternal(a, b, c);
                break;
            case "shareImage":
                shareImageExternal(a, b, c);
                break;
            case "saveImage":
                saveImageToGallery(a, b);
                break;
            case "storeSet":
                storeWrite(a, b, lumina);
                break;
            case "setHomeSpots":
                homeSpotsWrite(a);
                break;
            case "openRouteOnMap":
                openPlanOnMap(a);
                break;
            case "openLumina":
                if (!lumina) openLuminaScreen(a);
                break;
            case "setChromeHidden":
                if (!lumina) mapBridge.setChromeHidden(Boolean.parseBoolean(a));
                break;
            case "setMapPrivacyAccepted":
                if (!lumina) mapBridge.setMapPrivacyAccepted(Boolean.parseBoolean(a));
                break;
            case "saveTheme":
                if (!lumina) mapBridge.saveTheme(a);
                break;
            case "applyAndReload":
                if (!lumina) mapBridge.applyAndReload(a);
                break;
            case "pageReady":
                if (!lumina) mapBridge.pageReady();
                break;
            case "setAuthState":
                if (!lumina) mapBridge.setAuthState(a, b);
                break;
            case "onViewChange":
                if (!lumina) mapBridge.onViewChange(a, b);
                break;
            case "reloadMap":
                if (!lumina) mapBridge.reloadMap();
                break;
            default:
                break;
        }
    }

    /* ---------------- v3.6.1 Lumina capture 原生桥 ----------------
     * JS 侧 window.QYLumina36Native（v31/capture.js 期望的四个方法）。
     * 结果经 CustomEvent('lumina36-native') 回传，token 一次消费；
     * 仅注入到受信 Lumina WebView；OCR SDK 未接入时如实降级为手动文本，绝不伪造识别结果。
     */
    private void setupLuminaCaptureBridge() {
        // v3.6.1-rc2：接入端侧中文 ML Kit OCR（本地推理，不上传原图）；运行环境异常时安全降级为 UnavailableOcrAdapter
        try {
            luminaOcrAdapter = new com.qingyuan.communitymap.capture.MlKitChineseOcrAdapter();
        } catch (Throwable t) {
            luminaOcrAdapter = new com.qingyuan.communitymap.capture.UnavailableOcrAdapter();
        }
        // 语音：系统 SpeechRecognizer 真实实现（需设备支持 + RECORD_AUDIO 运行时授权）
        luminaSpeechAdapter = new com.qingyuan.communitymap.capture.SystemSpeechAdapter(
                getApplicationContext(), new android.os.Handler(android.os.Looper.getMainLooper()));
        luminaWeb.addJavascriptInterface(new Lumina36NativeBridge(), "QYLumina36Native");
    }

    /** 把 capture 事件回传给 Lumina 页面（仅限受信 Lumina URL，主框架派发自定义事件） */
    private void postCaptureEventToLumina(final JSONObject payload) {
        if (payload == null) return;
        runOnUiThread(new Runnable() {
            @Override public void run() {
                WebView w = luminaWeb;
                if (w == null) return;
                String url = w.getUrl();
                if (url == null || !WebSecurityPolicy.isTrustedLuminaUrl(url)) return;
                try {
                    String js = "(function(){try{window.dispatchEvent(new CustomEvent('lumina36-native',{detail:"
                            + payload.toString() + "}));}catch(e){}})();";
                    w.evaluateJavascript(js, null);
                } catch (Exception ignored) { }
            }
        });
    }

    private void luminaCaptureError(String kind, String token, String code) {
        try {
            JSONObject o = new JSONObject();
            o.put("kind", kind);
            o.put("token", token == null ? "" : token);
            o.put("error", code);
            postCaptureEventToLumina(o);
        } catch (Exception ignored) { }
    }

    private void luminaCaptureText(String kind, String token, String text) {
        try {
            JSONObject o = new JSONObject();
            o.put("kind", kind);
            o.put("token", token == null ? "" : token);
            o.put("text", text == null ? "" : text);
            postCaptureEventToLumina(o);
        } catch (Exception ignored) { }
    }

    private static final java.util.Set<String> LUMINA_IMAGE_MIME = new java.util.HashSet<String>(java.util.Arrays.asList(
            "image/jpeg", "image/png", "image/webp", "image/heic"));
    private static final long LUMINA_IMAGE_MAX_BYTES = 12L * 1024 * 1024;

    /** 系统选择器（ACTION_OPEN_DOCUMENT，单张，白名单类型与大小），结果走 onActivityResult */
    private void launchLuminaImagePicker(String token) {
        try {
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType("image/*");
            intent.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"image/jpeg", "image/png", "image/webp", "image/heic"});
            luminaPickToken = token;
            startActivityForResult(intent, REQ_LUMINA_PICK_IMAGE);
        } catch (Exception e) {
            luminaPickToken = null;
            luminaCaptureError("pick", token, "picker_unavailable");
        }
    }

    /** 本地 OCR：读取已选图片 → 降采样+EXIF方向修正 → 端侧中文识别；只回传文本/错误码，图片用后即弃 */
    private void runLuminaOcr(String token) {
        Uri uri = luminaPickedImageUri;
        luminaPickedImageUri = null; // 立即清空临时引用，绝不跨次残留
        if (uri == null) {
            luminaCaptureError("ocr", token, "no_image");
            return;
        }
        byte[] bytes;
        try {
            java.io.InputStream is = getContentResolver().openInputStream(uri);
            if (is == null) {
                luminaCaptureError("ocr", token, "read_denied");
                return;
            }
            java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = is.read(buf)) > 0) {
                bos.write(buf, 0, n);
                if (bos.size() > LUMINA_IMAGE_MAX_BYTES) {
                    is.close();
                    luminaCaptureError("ocr", token, "too_large");
                    return;
                }
            }
            is.close();
            bytes = bos.toByteArray();
        } catch (Exception e) {
            luminaCaptureError("ocr", token, "read_denied");
            return;
        }
        if (bytes.length == 0 || bytes.length > LUMINA_IMAGE_MAX_BYTES) {
            luminaCaptureError("ocr", token, "too_large");
            return;
        }
        android.graphics.Bitmap bmp = com.qingyuan.communitymap.capture.OcrInputPreparer.prepare(
                bytes, com.qingyuan.communitymap.capture.MediaPickerContract.OCR_MAX_DIMENSION);
        if (bmp == null) {
            luminaCaptureError("ocr", token, "decode_failed");
            return;
        }
        final String fToken = token == null ? "" : token;
        luminaOcrToken = fToken;
        luminaOcrAdapter.recognizeLinesWithComplete(bmp, fToken,
                new com.qingyuan.communitymap.capture.OcrServiceAdapter.LineCallback() {
                    @Override public void onLine(int lineIndex, String text) {
                        if (fToken.equals(luminaOcrToken) && text != null && !text.isEmpty()) {
                            luminaCaptureText("ocr_line", fToken, text);
                        }
                    }
                },
                new com.qingyuan.communitymap.capture.OcrServiceAdapter.CompleteCallback() {
                    @Override public void onComplete(java.util.List<String> lines) {
                        if (!fToken.equals(luminaOcrToken)) return;
                        luminaOcrToken = null;
                        try {
                            JSONObject o = new JSONObject();
                            o.put("kind", "ocr_done");
                            o.put("token", fToken);
                            org.json.JSONArray arr = new org.json.JSONArray();
                            StringBuilder sb = new StringBuilder();
                            for (int i = 0; i < lines.size(); i++) {
                                String ln = lines.get(i);
                                arr.put(ln);
                                if (i > 0) sb.append('\n');
                                sb.append(ln);
                            }
                            o.put("lines", arr);
                            o.put("text", sb.toString());
                            postCaptureEventToLumina(o);
                        } catch (Exception ignored) { }
                    }
                },
                new com.qingyuan.communitymap.capture.OcrServiceAdapter.ErrorCallback() {
                    @Override public void onError(String code) {
                        if (!fToken.equals(luminaOcrToken)) return;
                        luminaOcrToken = null;
                        luminaCaptureError("ocr", fToken, code);
                    }
                });
    }

    /** 语音：先核 RECORD_AUDIO 授权，未授予先请求（授予后由 onRequestPermissionsResult 续启） */
    private void startLuminaSpeech(String token, long timeoutMs) {
        if (checkSelfPermission(android.Manifest.permission.RECORD_AUDIO)
                != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            luminaPendingSpeechToken = token;
            luminaPendingSpeechTimeoutMs = timeoutMs;
            requestPermissions(new String[]{android.Manifest.permission.RECORD_AUDIO}, REQ_LUMINA_RECORD_AUDIO);
            return;
        }
        beginLuminaSpeech(token, timeoutMs);
    }

    private void beginLuminaSpeech(final String token, long timeoutMs) {
        if (luminaSpeechAdapter == null) {
            luminaCaptureError("speech", token, "capability_unconfigured");
            return;
        }
        luminaSpeechToken = token;
        boolean started = luminaSpeechAdapter.startOnce(token, timeoutMs,
                new com.qingyuan.communitymap.capture.SpeechRecognitionAdapter.PartialCallback() {
                    @Override public void onPartial(String text) {
                        luminaCaptureText("speech_partial", token, text);
                    }
                },
                new com.qingyuan.communitymap.capture.SpeechRecognitionAdapter.FinalCallback() {
                    @Override public void onFinal(String text) {
                        luminaCaptureText("speech_final", token, text);
                    }
                },
                new com.qingyuan.communitymap.capture.SpeechRecognitionAdapter.ErrorCallback() {
                    @Override public void onError(String code) {
                        luminaCaptureError("speech", token, code);
                    }
                });
        if (!started) {
            // startOnce 内部已通过 onError 上报安全码；此处仅清理 token
            luminaSpeechToken = null;
        }
    }

    /** JS 注入对象：方法名与 v31/capture.js getCapabilities 期望完全一致 */
    private class Lumina36NativeBridge {
        @android.webkit.JavascriptInterface
        public void pickImage(final String token) {
            runOnUiThread(new Runnable() {
                @Override public void run() { launchLuminaImagePicker(token); }
            });
        }

        @android.webkit.JavascriptInterface
        public void recognizeText(final String token) {
            runOnUiThread(new Runnable() {
                @Override public void run() { runLuminaOcr(token); }
            });
        }

        @android.webkit.JavascriptInterface
        public void cancelOcr(final String token) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (luminaOcrAdapter != null && token != null) {
                        luminaOcrAdapter.cancel(token);
                    }
                    if (token == null || token.equals(luminaOcrToken)) {
                        luminaOcrToken = null;
                    }
                }
            });
        }

        @android.webkit.JavascriptInterface
        public void startSpeech(final String token, final long timeoutMs) {
            runOnUiThread(new Runnable() {
                @Override public void run() { startLuminaSpeech(token, timeoutMs > 0 && timeoutMs <= 120000 ? timeoutMs : 60000); }
            });
        }

        @android.webkit.JavascriptInterface
        public void cancelSpeech() {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (luminaSpeechAdapter != null && luminaSpeechToken != null) {
                        luminaSpeechAdapter.cancel(luminaSpeechToken);
                        luminaSpeechToken = null;
                    }
                }
            });
        }

        /* ---- 每晚 23:00 运动健康与后台定位本地分析桥 ---- */
        @android.webkit.JavascriptInterface
        public String getNightlyInsightStatus() {
            return com.qingyuan.communitymap.insight.NightlyInsightManager
                    .buildStatusJson(MainActivity.this).toString();
        }

        @android.webkit.JavascriptInterface
        public void setNightlyInsightEnabled(final boolean enabled) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    JSONObject st = com.qingyuan.communitymap.insight.NightlyInsightManager
                            .setEnabled(MainActivity.this, enabled);
                    postNightlyInsightStatus(st);
                }
            });
        }

        @android.webkit.JavascriptInterface
        public void requestNightlyPermissions() {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    requestNightlyInsightPermissionsFlow();
                }
            });
        }

        @android.webkit.JavascriptInterface
        public void runNightlyAnalysisNow() {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    com.qingyuan.communitymap.insight.NightlyInsightManager.runAnalysisNow(
                            MainActivity.this,
                            new kotlin.jvm.functions.Function1<JSONObject, kotlin.Unit>() {
                                @Override public kotlin.Unit invoke(JSONObject st) {
                                    postNightlyInsightStatus(st);
                                    return kotlin.Unit.INSTANCE;
                                }
                            });
                }
            });
        }

        @android.webkit.JavascriptInterface
        public void clearNightlyInsightData() {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    JSONObject st = com.qingyuan.communitymap.insight.NightlyInsightManager
                            .clearAllData(MainActivity.this);
                    postNightlyInsightStatus(st);
                }
            });
        }
    }

    private void postNightlyInsightStatus(JSONObject statusObj) {
        try {
            JSONObject ev = new JSONObject();
            ev.put("kind", "nightly_insight_status");
            ev.put("status", statusObj != null
                    ? statusObj
                    : com.qingyuan.communitymap.insight.NightlyInsightManager.buildStatusJson(this));
            postCaptureEventToLumina(ev);
        } catch (Exception ignored) { }
    }

    /** Android 10+ 合规两步授权：先请求运动健康 + 前台定位，再在具备前台定位后请求后台定位 */
    private void requestNightlyInsightPermissionsFlow() {
        java.util.List<String> step1 = new java.util.ArrayList<String>();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                && checkSelfPermission(Manifest.permission.ACTIVITY_RECOGNITION) != PackageManager.PERMISSION_GRANTED) {
            step1.add(Manifest.permission.ACTIVITY_RECOGNITION);
        }
        if (!com.qingyuan.communitymap.insight.NightlyInsightManager.hasForegroundLocationPermission(this)) {
            step1.add(Manifest.permission.ACCESS_FINE_LOCATION);
            step1.add(Manifest.permission.ACCESS_COARSE_LOCATION);
        }
        if (!step1.isEmpty()) {
            requestPermissions(step1.toArray(new String[0]), REQ_NIGHTLY_HEALTH_AND_FG_LOC);
            return;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                && !com.qingyuan.communitymap.insight.NightlyInsightManager.hasBackgroundLocationPermission(this)) {
            Toast.makeText(this, "请选择「始终允许」以支持每晚 23:00 自动分析常去片区（仅本地处理）", Toast.LENGTH_LONG).show();
            requestPermissions(new String[]{Manifest.permission.ACCESS_BACKGROUND_LOCATION}, REQ_NIGHTLY_BG_LOC);
            return;
        }
        com.qingyuan.communitymap.insight.NightlyInsightManager.startBackgroundLocationUpdatesIfPermitted(this);
        postNightlyInsightStatus(null);
    }

    /* ---------------- 内置站点资源：从 APK assets 提供页面/脚本/样式/模型 ---------------- */

    private void loadAssetIndex() {
        try {
            collectAssets(getAssets(), "www", wwwAssets);
        } catch (Exception ignored) { }
    }

    private void collectAssets(AssetManager am, String dir, Set<String> out) {
        try {
            String[] list = am.list(dir);
            if (list == null) return;
            for (String name : list) {
                String path = dir + "/" + name;
                String[] sub = am.list(path);
                if (sub != null && sub.length > 0) {
                    collectAssets(am, path, out);
                } else {
                    out.add(path.substring("www/".length()));
                }
            }
        } catch (Exception ignored) { }
    }

    private static String guessMime(String key) {
        String k = key.toLowerCase(Locale.ROOT);
        if (k.endsWith(".html") || k.endsWith(".htm")) return "text/html";
        if (k.endsWith(".js") || k.endsWith(".mjs")) return "text/javascript";
        if (k.endsWith(".css")) return "text/css";
        if (k.endsWith(".json")) return "application/json";
        if (k.endsWith(".svg")) return "image/svg+xml";
        if (k.endsWith(".png")) return "image/png";
        if (k.endsWith(".jpg") || k.endsWith(".jpeg")) return "image/jpeg";
        if (k.endsWith(".webp")) return "image/webp";
        if (k.endsWith(".gif")) return "image/gif";
        if (k.endsWith(".ico")) return "image/x-icon";
        if (k.endsWith(".glb")) return "model/gltf-binary";
        if (k.endsWith(".gltf")) return "model/gltf+json";
        if (k.endsWith(".woff2")) return "font/woff2";
        if (k.endsWith(".woff")) return "font/woff";
        if (k.endsWith(".ttf")) return "font/ttf";
        if (k.endsWith(".mp3")) return "audio/mpeg";
        if (k.endsWith(".mp4")) return "video/mp4";
        if (k.endsWith(".txt")) return "text/plain";
        return "application/octet-stream";
    }

    private WebResourceResponse serveRawAsset(String assetFullPath, boolean noCache) {
        try {
            InputStream is = getAssets().open(assetFullPath);
            String mime = guessMime(assetFullPath);
            String enc = (mime.startsWith("text/") || mime.contains("javascript")
                    || mime.contains("json") || mime.contains("svg")) ? "utf-8" : null;
            Map<String, String> headers = new HashMap<String, String>();
            headers.put("Cache-Control", noCache ? "no-cache" : "public, max-age=3600");
            headers.put("Access-Control-Allow-Origin", "https://qymap.pages.dev");
            headers.put("X-Content-Type-Options", "nosniff");
            return new WebResourceResponse(mime, enc, 200, "OK", headers, is);
        } catch (Exception e) {
            return null;
        }
    }

    private WebResourceResponse serveAsset(String key) {
        return serveRawAsset("www/" + key, key.endsWith(".html"));
    }

    /** Lumina 同源请求未命中白名单或资源缺失时返回 404，绝不回落到网络。 */
    private WebResourceResponse notFoundResponse() {
        return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", null, null);
    }

    /* ---------------- WebViewClient：内置资源拦截、导航与失败兜底 ---------------- */

    private class ShellClient extends WebViewClient {
        private final boolean lumina;
        ShellClient(boolean lumina) { this.lumina = lumina; }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (uri == null) return null;
            String rawUrl = uri.toString();
            if (!WebSecurityPolicy.isTrustedHttpsOrigin(rawUrl)) {
                return null;
            }
            String path = uri.getPath();
            if (lumina) {
                if ("/__lumina__/index.html".equals(path) || "/__lumina__/".equals(path)) {
                    return serveRawAsset("lumina/index.html", true);
                }
                if ("/__lumina__/lumina-v3-engine.js".equals(path)) {
                    return serveRawAsset("lumina/lumina-v3-engine.js", true);
                }
                if ("/__lumina__/lumina-v3-ui.js".equals(path)) {
                    return serveRawAsset("lumina/lumina-v3-ui.js", true);
                }
                // v3.6.1：扩展层资源（/__lumina__/extensions/ 下 JS/CSS）经策略层校验后
                // 映射到 APK assets/lumina/extensions/；数量跟随 HTML 实际引用，无固定上限。
                String extKey = WebSecurityPolicy.resolveSafeLuminaExtensionAssetKey(path);
                if (extKey != null) {
                    WebResourceResponse extResp = serveRawAsset("lumina/" + extKey, true);
                    // 资源缺失时不回落到网络：同源受信路径必须全部由本机提供
                    return extResp != null ? extResp : notFoundResponse();
                }
                // v3.6.1：同行房间 API 按精确路径 + 方法白名单放行至网络栈（认证头与正文原样携带）
                if (WebSecurityPolicy.isAllowedLuminaApiRequest(path, request.getMethod())) {
                    return null;
                }
                return notFoundResponse();
            }
            String key = WebSecurityPolicy.resolveSafeAssetKey(path);
            if (key != null && wwwAssets.contains(key)) {
                return serveAsset(key);
            }
            return null;
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (uri == null) return false;
            String rawUrl = uri.toString();
            String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);

            if (!request.isForMainFrame()) {
                // 子框架（如注册页 Turnstile 人机验证）仅允许 HTTPS，严禁加载非 HTTPS 或唤醒外部协议
                return !"https".equals(scheme);
            }

            if (lumina) {
                if (WebSecurityPolicy.isTrustedLuminaUrl(rawUrl)) {
                    return false;
                }
                if (WebSecurityPolicy.isAllowedExternalScheme(rawUrl)) {
                    openExternal(uri);
                }
                return true;
            }

            if (WebSecurityPolicy.isTrustedHttpsOrigin(rawUrl)) {
                return false; // 站点内受信任 HTTPS 导航留在应用内
            }
            if ("about".equals(scheme)) {
                return false;
            }
            if (WebSecurityPolicy.isAllowedExternalScheme(rawUrl)) {
                openExternal(uri);
            } else {
                Toast.makeText(MainActivity.this, "已拦截不受信任的跳转协议", Toast.LENGTH_SHORT).show();
            }
            return true;
        }

        @Override
        public void onPageStarted(WebView view, String url, Bitmap favicon) {
            if (!lumina) {
                mapReady = false;
                cancelPendingGeolocation();
                /* 页面重新加载会重置网页内状态：确保底部导航恢复显示 */
                if (navBar != null && navBar.getVisibility() != View.VISIBLE) navBar.setVisibility(View.VISIBLE);
            } else {
                luminaReady = false;
            }
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            injectSafeArea(view);
            if (lumina) {
                luminaReady = true;
                injectLuminaTheme();
                injectStoreCache(view);
                deliverPendingLumina();
                /* 页面脚本首次执行时缓存尚未注入：页就绪后按最新口袋数据重绘一次首页 / 私人地图 */
                evalLumina("(function(){try{if(window.QYLuminaOnShow){window.QYLuminaOnShow();}}catch(e){}})()");
                return;
            }
            mapReady = true;
            injectStoreCache(view);
            final String pv = WebSecurityPolicy.sanitizeShellView(pendingView);
            pendingView = null;
            if (pv != null) {
                view.evaluateJavascript("(function(){try{if(window.QYShell){window.QYShell.go('"
                        + pv + "');}}catch(e){}})()", null);
            }
            /* 首屏脚本可能在缓存注入前已渲染过列表：补一次刷新，保证收藏 / 私人地图状态一致 */
            refreshMainPocket();
            deliverPendingPlan();
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (!lumina && request.isForMainFrame()) {
                showOffline(view);
            } else if (lumina && request.isForMainFrame() && !WebSecurityPolicy.LUMINA_LEGACY_ASSET_URL.equals(view.getUrl())) {
                // 兼容回退：极端机型若拦截器未命中，回退到本地受控 asset 页面
                view.loadUrl(WebSecurityPolicy.LUMINA_LEGACY_ASSET_URL);
            }
        }
    }

    private void openExternal(Uri uri) {
        if (uri == null || !WebSecurityPolicy.isAllowedExternalScheme(uri.toString())) {
            Toast.makeText(this, "不支持打开该链接", Toast.LENGTH_SHORT).show();
            return;
        }
        try {
            Intent i = new Intent(Intent.ACTION_VIEW, uri);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(i);
        } catch (ActivityNotFoundException e) {
            Toast.makeText(this, "未安装可处理该链接的应用", Toast.LENGTH_SHORT).show();
        } catch (Exception e) {
            Toast.makeText(this, "无法打开链接", Toast.LENGTH_SHORT).show();
        }
    }

    private void showOffline(WebView view) {
        String html = "<!doctype html><html><head><meta charset='utf-8'>"
                + "<meta name='viewport' content='width=device-width,initial-scale=1'>"
                + "<style>html,body{height:100%;margin:0;font-family:-apple-system,'Noto Sans SC',sans-serif;"
                + "background:linear-gradient(165deg,#d9eafd,#eff6ff 42%,#c6dcf9);color:#122b48}"
                + ".box{height:100%;display:flex;flex-direction:column;align-items:center;"
                + "justify-content:center;gap:10px;padding:24px 24px 100px;text-align:center}"
                + "h2{font-size:18px;margin:6px 0 0}p{color:#5f7b99;font-size:13px;margin:0}"
                + "button{margin-top:18px;border:none;border-radius:18px;padding:13px 30px;font-size:15px;font-weight:700;"
                + "color:#fff;background:linear-gradient(135deg,#57b3ff,#2b7bd4 55%,#1d63bd);"
                + "box-shadow:0 12px 26px rgba(31,111,208,.36)}"
                + ".tip{margin-top:6px;font-size:12px;color:#5f7b99}"
                + "</style></head><body><div class='box'>"
                + "<div style='font-size:46px'>\uD83D\uDCE1</div>"
                + "<h2>暂时无法加载共享地图</h2>"
                + "<p>请检查网络连接后重试</p>"
                + "<button onclick='Android.reloadMap()'>重新加载</button>"
                + "<div class='tip'>底部「Lumina 同行」离线也能用</div>"
                + "</div></body></html>";
        view.loadDataWithBaseURL("about:blank", html, "text/html", "utf-8", null);
        hideSplash();
    }

    /* ---------------- 定位权限与文件选择生命周期管理 ---------------- */

    private void cancelPendingGeolocation() {
        if (geoCb != null) {
            try {
                geoCb.invoke(geoOrigin == null ? "" : geoOrigin, false, false);
            } catch (Exception ignored) { }
            geoCb = null;
            geoOrigin = null;
            geoRequestPageUrl = null;
        }
    }

    private void cancelPendingFileChooser() {
        if (fileCb != null) {
            try {
                fileCb.onReceiveValue(null);
            } catch (Exception ignored) { }
            fileCb = null;
        }
    }

    private boolean isSystemLocationEnabled() {
        try {
            LocationManager lm = (LocationManager) getSystemService(LOCATION_SERVICE);
            if (lm == null) return false;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                return lm.isLocationEnabled();
            }
            return lm.isProviderEnabled(LocationManager.GPS_PROVIDER)
                    || lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER);
        } catch (Exception e) {
            return true;
        }
    }

    private LocationGrantLevel currentLocationGrantLevel() {
        boolean fine = checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        boolean coarse = checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        if (fine) return LocationGrantLevel.PRECISE;
        if (coarse) return LocationGrantLevel.APPROXIMATE;
        return LocationGrantLevel.DENIED;
    }

    private class ShellChrome extends WebChromeClient {
        private final boolean lumina;
        ShellChrome(boolean lumina) { this.lumina = lumina; }

        @Override
        public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback callback) {
            if (callback == null) return;
            String currentUrl = mapWeb != null ? mapWeb.getUrl() : null;
            boolean mapVisible = !lumina && activeTab != TAB_LUMINA && mapWeb != null && mapWeb.getVisibility() == View.VISIBLE;
            if (!mapPrivacyAccepted || !WebSecurityPolicy.shouldAllowGeolocationOrigin(origin, currentUrl, mapVisible)) {
                callback.invoke(origin, false, false);
                return;
            }
            if (!isSystemLocationEnabled()) {
                Toast.makeText(MainActivity.this, "手机系统定位服务未开启，请开启 GPS 后重试或手动在地图浏览", Toast.LENGTH_LONG).show();
                callback.invoke(origin, false, false);
                return;
            }
            LocationGrantLevel existing = currentLocationGrantLevel();
            if (existing != LocationGrantLevel.DENIED) {
                if (existing == LocationGrantLevel.APPROXIMATE) {
                    Toast.makeText(MainActivity.this, "当前仅授予大致位置权限，定位结果可能存在偏差", Toast.LENGTH_SHORT).show();
                }
                callback.invoke(origin, true, false);
                return;
            }
            // 清理上一次尚未完成的并发请求，保证每个回调只被 invoke 一次
            cancelPendingGeolocation();
            geoCb = callback;
            geoOrigin = origin;
            geoRequestPageUrl = currentUrl;
            requestPermissions(new String[]{
                    Manifest.permission.ACCESS_FINE_LOCATION,
                    Manifest.permission.ACCESS_COARSE_LOCATION}, REQ_GEO);
        }

        @Override
        public void onGeolocationPermissionsHidePrompt() {
            cancelPendingGeolocation();
        }

        @Override
        public boolean onShowFileChooser(WebView webView, ValueCallback<Uri[]> callback,
                                         FileChooserParams params) {
            if (lumina) {
                if (callback != null) callback.onReceiveValue(null);
                return false;
            }
            cancelPendingFileChooser();
            fileCb = callback;
            try {
                Intent intent = params != null ? params.createIntent() : null;
                if (intent == null) {
                    intent = new Intent(Intent.ACTION_GET_CONTENT);
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    intent.setType("image/*");
                }
                if (params != null && params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) {
                    intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                }
                startActivityForResult(Intent.createChooser(intent, "选择图片"), REQ_FILE);
                return true;
            } catch (Exception e) {
                fileCb = null;
                if (callback != null) callback.onReceiveValue(null);
                return false;
            }
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_GEO) {
            GeolocationPermissions.Callback cb = geoCb;
            String origin = geoOrigin;
            String reqUrl = geoRequestPageUrl;
            geoCb = null;
            geoOrigin = null;
            geoRequestPageUrl = null;
            if (cb == null) return;

            String nowUrl = mapWeb != null ? mapWeb.getUrl() : null;
            boolean stillOnSameTrustedPage = activeTab != TAB_LUMINA
                    && mapPrivacyAccepted
                    && WebSecurityPolicy.isTrustedHttpsOrigin(nowUrl)
                    && (reqUrl == null || reqUrl.equals(nowUrl));
            if (!stillOnSameTrustedPage) {
                cb.invoke(origin == null ? "" : origin, false, false);
                return;
            }

            LocationGrantLevel level = WebSecurityPolicy.evaluateLocationPermissions(
                    permissions, grantResults, PackageManager.PERMISSION_GRANTED);
            if (level == LocationGrantLevel.PRECISE) {
                cb.invoke(origin, true, false);
            } else if (level == LocationGrantLevel.APPROXIMATE) {
                Toast.makeText(this, "您授予了大致位置权限，定位结果为近似范围，可手动拖动地图微调", Toast.LENGTH_LONG).show();
                cb.invoke(origin, true, false);
            } else {
                boolean permanentlyDenied = !shouldShowRequestPermissionRationale(Manifest.permission.ACCESS_FINE_LOCATION)
                        && !shouldShowRequestPermissionRationale(Manifest.permission.ACCESS_COARSE_LOCATION);
                if (permanentlyDenied) {
                    Toast.makeText(this, "定位权限已被拒绝，可在系统设置中重新开启；您仍可正常浏览地图与列表", Toast.LENGTH_LONG).show();
                } else {
                    Toast.makeText(this, "未授予定位权限，您仍可手动浏览和选择地点", Toast.LENGTH_SHORT).show();
                }
                cb.invoke(origin, false, false);
            }
        } else if (requestCode == REQ_LUMINA_RECORD_AUDIO) {
            // v3.6 capture：录音授权结果 → 续启或如实报权限拒绝
            String token = luminaPendingSpeechToken;
            long timeoutMs = luminaPendingSpeechTimeoutMs;
            luminaPendingSpeechToken = null;
            luminaPendingSpeechTimeoutMs = 0;
            if (token == null) return;
            boolean granted = grantResults != null && grantResults.length > 0
                    && grantResults[0] == PackageManager.PERMISSION_GRANTED;
            if (granted) {
                beginLuminaSpeech(token, timeoutMs);
            } else {
                luminaCaptureError("speech", token, "permission_denied");
            }
        } else if (requestCode == REQ_NIGHTLY_HEALTH_AND_FG_LOC) {
            // 第一步完成后，如已获得前台定位且为 Android 10+，继续请求后台定位
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                    && com.qingyuan.communitymap.insight.NightlyInsightManager.hasForegroundLocationPermission(this)
                    && !com.qingyuan.communitymap.insight.NightlyInsightManager.hasBackgroundLocationPermission(this)) {
                Toast.makeText(this, "请在系统权限中选择「始终允许」以启用后台定位本地分析", Toast.LENGTH_LONG).show();
                requestPermissions(new String[]{Manifest.permission.ACCESS_BACKGROUND_LOCATION}, REQ_NIGHTLY_BG_LOC);
            } else {
                com.qingyuan.communitymap.insight.NightlyInsightManager.startBackgroundLocationUpdatesIfPermitted(this);
                postNightlyInsightStatus(null);
            }
        } else if (requestCode == REQ_NIGHTLY_BG_LOC) {
            com.qingyuan.communitymap.insight.NightlyInsightManager.startBackgroundLocationUpdatesIfPermitted(this);
            com.qingyuan.communitymap.insight.NightlyInsightManager.refreshForegroundSamples(this, null);
            postNightlyInsightStatus(null);
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQ_FILE && fileCb != null) {
            ValueCallback<Uri[]> cb = fileCb;
            fileCb = null;
            Uri[] result = null;
            if (resultCode == RESULT_OK && data != null) {
                ClipData clip = data.getClipData();
                if (clip != null && clip.getItemCount() > 0) {
                    int count = Math.min(clip.getItemCount(), 10);
                    result = new Uri[count];
                    for (int i = 0; i < count; i++) {
                        result[i] = clip.getItemAt(i).getUri();
                    }
                } else if (data.getData() != null) {
                    result = new Uri[]{ data.getData() };
                }
            }
            cb.onReceiveValue(result);
        } else if (requestCode == REQ_LUMINA_PICK_IMAGE) {
            // v3.6 capture：单张图片选取结果；取消/失败如实回错误码，URI 仅本会话使用
            String token = luminaPickToken;
            luminaPickToken = null;
            if (token == null) return;
            if (resultCode == RESULT_OK && data != null && data.getData() != null) {
                luminaPickedImageUri = data.getData();
                luminaCaptureText("pick_done", token, null);
            } else {
                luminaPickedImageUri = null;
                luminaCaptureError("pick", token, "cancelled");
            }
        } else {
            super.onActivityResult(requestCode, resultCode, data);
        }
    }

    /* ---------------- 主题同步：写入偏好并应用 ---------------- */

    private void applyThemeJson(String json, final boolean reload) {
        if (!WebSecurityPolicy.isValidThemePayloadSize(json)) return;
        JSONObject o;
        try { o = new JSONObject(json); }
        catch (Exception e) { return; }
        final String savedStyle = "glass";
        final String activeStyle = "glass";
        final boolean dark = o.optInt("dark", 0) == 1;
        final int bg = parseColor(o.optString("bg", "#ffffff"), 0xFFFFFFFF);
        final int t1 = parseColor(o.optString("tile1", "#0078d7"), 0xFF0078D7);
        final int t2 = parseColor(o.optString("tile2", "#00b7c3"), 0xFF00B7C3);
        final boolean tileGrad = o.optInt("tileGrad", 0) == 1;
        final String splashMode = "gradient".equals(o.optString("splashMode", "solid")) ? "gradient" : "solid";
        final int s1 = parseColor(o.optString("splash1", "#ffffff"), 0xFFFFFFFF);
        final int s2 = parseColor(o.optString("splash2", "#ffffff"), 0xFFFFFFFF);
        try {
            SharedPreferences sp = getSharedPreferences(PREF, MODE_PRIVATE);
            sp.edit()
                    .putString("style", savedStyle)
                    .putInt("dark", dark ? 1 : 0)
                    .putString("bg", hex(bg))
                    .putString("tile1", hex(t1))
                    .putString("tile2", hex(t2))
                    .putInt("tileGrad", tileGrad ? 1 : 0)
                    .putString("splashMode", splashMode)
                    .putString("splash1", hex(s1))
                    .putString("splash2", hex(s2))
                    .apply();
        } catch (Exception ignored) { }
        runOnUiThread(new Runnable() {
            @Override public void run() {
                prefStyle = savedStyle;
                prefActiveStyle = activeStyle;
                prefDark = dark;
                prefBg = bg;
                prefTile1 = t1;
                prefTile2 = t2;
                prefTileGrad = tileGrad;
                prefSplashMode = splashMode;
                prefSplash1 = s1;
                prefSplash2 = s2;
                if (navBar != null) {
                    navBar.setTileTheme("tile".equals(activeStyle), t1, t2, tileGrad);
                    navBar.setGlassDark(dark);
                }
                if (rootView != null) rootView.setBackgroundColor(bg);
                if (mapWeb != null) mapWeb.setBackgroundColor(bg);
                if (luminaWeb != null) luminaWeb.setBackgroundColor(bg);
                injectLuminaTheme();
                if (activeStyle.equals(savedStyle)) applySystemBars(!dark);
                if (reload) {
                    freshRestart = true;
                    try { recreate(); } catch (Exception ignored) { }
                }
            }
        });
    }

    private void invokeSystemShare(final String title, final String text) {
        final Pair<String, String> payload = WebSecurityPolicy.sanitizeSharePayload(title, text);
        if (payload == null) return;
        try {
            Intent i = new Intent(Intent.ACTION_SEND);
            i.setType("text/plain");
            i.putExtra(Intent.EXTRA_SUBJECT, payload.getFirst());
            i.putExtra(Intent.EXTRA_TEXT, payload.getSecond());
            startActivity(Intent.createChooser(i, "分享到"));
        } catch (Exception e) {
            Toast.makeText(MainActivity.this, "无法调用系统分享", Toast.LENGTH_SHORT).show();
        }
    }

    /* ---------------- 第三轮扩展：外部分享 / 路线投屏 / 本机口袋读写 / Lumina 跳转 ---------------- */

    /** 允许「直达分享」的外部应用（微信 / QQ / TIM）；其余包名一律回退系统分享面板 */
    private static final Set<String> DIRECT_SHARE_PACKAGES = new HashSet<String>(Arrays.asList(
            "com.tencent.mm", "com.tencent.mobileqq", "com.tencent.tim"));

    /**
     * 分享到外部应用：pkg 为已知分享目标时优先直达（微信 / QQ），未安装或失败回退系统分享面板，
     * 仍失败则把文本写入剪贴板并提示，保证分享一定可用。仅在 UI 线程调用。
     */
    private void shareExternal(final String pkg, final String title, final String text) {
        final Pair<String, String> payload = WebSecurityPolicy.sanitizeSharePayload(title, text);
        if (payload == null) return;
        final String safeTitle = payload.getFirst();
        final String safeText = payload.getSecond();
        final String safePkg = (pkg != null && DIRECT_SHARE_PACKAGES.contains(pkg)) ? pkg : null;
        try {
            Intent send = new Intent(Intent.ACTION_SEND);
            send.setType("text/plain");
            send.putExtra(Intent.EXTRA_SUBJECT, safeTitle);
            send.putExtra(Intent.EXTRA_TEXT, safeText);
            if (safePkg != null) {
                try {
                    Intent targeted = new Intent(send);
                    targeted.setPackage(safePkg);
                    startActivity(targeted);
                    return;
                } catch (Exception ignored) {
                    /* 未安装该应用或无法直达 → 回退系统分享面板 */
                }
            }
            startActivity(Intent.createChooser(send, "分享到"));
        } catch (Exception e) {
            try {
                ClipboardManager cm = (ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
                if (cm != null) cm.setPrimaryClip(ClipData.newPlainText(safeTitle, safeText));
                Toast.makeText(MainActivity.this, "已复制分享内容，可粘贴发送给好友", Toast.LENGTH_SHORT).show();
            } catch (Exception ignored) {
                Toast.makeText(MainActivity.this, "无法调用分享，请稍后重试", Toast.LENGTH_SHORT).show();
            }
        }
    }

    /**
     * 分享本地 Canvas 渲染的高清卡片图片（PNG/JPEG DataURL → 私有缓存 FileProvider → ACTION_SEND image/*）。
     * pkg 为已知目标（微信/QQ/TIM）时优先直达，未安装或失败自动回退系统分享面板。
     */
    private void shareImageExternal(final String pkg, final String title, final String dataUrl) {
        final Pair<String, String> parsed = WebSecurityPolicy.sanitizeShareImageDataUrl(dataUrl);
        if (parsed == null) {
            Toast.makeText(MainActivity.this, "分享卡片数据无效", Toast.LENGTH_SHORT).show();
            return;
        }
        final String mime = parsed.getFirst();
        final String base64 = parsed.getSecond();
        final String ext = "image/jpeg".equals(mime) ? ".jpg" : ".png";
        final String safeTitle = (title != null && !title.trim().isEmpty())
                ? title.trim().substring(0, Math.min(title.trim().length(), WebSecurityPolicy.MAX_SHARE_TITLE_LENGTH))
                : "清远社区共享地图";
        final String safePkg = (pkg != null && DIRECT_SHARE_PACKAGES.contains(pkg)) ? pkg : null;

        new Thread(new Runnable() {
            @Override public void run() {
                try {
                    byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
                    if (bytes == null || bytes.length < 64 || bytes.length > 1200 * 1024) {
                        runOnUiThread(new Runnable() {
                            @Override public void run() {
                                Toast.makeText(MainActivity.this, "卡片图片体积超出限制", Toast.LENGTH_SHORT).show();
                            }
                        });
                        return;
                    }
                    File dir = new File(getCacheDir(), "shared_cards");
                    if (!dir.exists() && !dir.mkdirs()) {
                        throw new IllegalStateException("无法创建缓存目录");
                    }
                    // 仅保留最近生成的 5 张临时卡片，防止占用缓存空间
                    File[] oldFiles = dir.listFiles();
                    if (oldFiles != null && oldFiles.length > 5) {
                        Arrays.sort(oldFiles);
                        for (int idx = 0; idx < oldFiles.length - 4; idx++) {
                            //noinspection ResultOfMethodCallIgnored
                            oldFiles[idx].delete();
                        }
                    }
                    File outFile = new File(dir, "qymap_card_" + System.currentTimeMillis() + ext);
                    try (FileOutputStream fos = new FileOutputStream(outFile)) {
                        fos.write(bytes);
                        fos.flush();
                    }
                    final Uri uri = FileProvider.getUriForFile(
                            MainActivity.this,
                            getPackageName() + ".fileprovider",
                            outFile);
                    runOnUiThread(new Runnable() {
                        @Override public void run() {
                            try {
                                Intent send = new Intent(Intent.ACTION_SEND);
                                send.setType(mime);
                                send.putExtra(Intent.EXTRA_SUBJECT, safeTitle);
                                send.putExtra(Intent.EXTRA_STREAM, uri);
                                send.setClipData(ClipData.newRawUri(safeTitle, uri));
                                send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                                if (safePkg != null) {
                                    try {
                                        Intent targeted = new Intent(send);
                                        targeted.setPackage(safePkg);
                                        startActivity(targeted);
                                        return;
                                    } catch (Exception ignored) {
                                        /* 未安装目标应用，回退系统分享 */
                                    }
                                }
                                startActivity(Intent.createChooser(send, "分享卡片到"));
                            } catch (Exception e) {
                                Toast.makeText(MainActivity.this, "无法调起图片分享", Toast.LENGTH_SHORT).show();
                            }
                        }
                    });
                } catch (Exception e) {
                    runOnUiThread(new Runnable() {
                        @Override public void run() {
                            Toast.makeText(MainActivity.this, "生成分享卡片失败，请稍后重试", Toast.LENGTH_SHORT).show();
                        }
                    });
                }
            }
        }).start();
    }

    /**
     * 将分享卡片保存到系统相册（Pictures/QingyuanMap）。
     * Android 10+ 走 MediaStore Scoped Storage，无需额外存储权限；Android 8/9 保存至应用图片目录。
     */
    private void saveImageToGallery(final String title, final String dataUrl) {
        final Pair<String, String> parsed = WebSecurityPolicy.sanitizeShareImageDataUrl(dataUrl);
        if (parsed == null) {
            Toast.makeText(MainActivity.this, "卡片数据无效，保存失败", Toast.LENGTH_SHORT).show();
            return;
        }
        final String mime = parsed.getFirst();
        final String base64 = parsed.getSecond();
        final String ext = "image/jpeg".equals(mime) ? ".jpg" : ".png";
        final String fileName = "QYMap_" + System.currentTimeMillis() + ext;
        final String safeTitle = (title != null && !title.trim().isEmpty())
                ? title.trim().substring(0, Math.min(title.trim().length(), WebSecurityPolicy.MAX_SHARE_TITLE_LENGTH))
                : "清远社区共享地图";

        new Thread(new Runnable() {
            @Override public void run() {
                try {
                    byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
                    if (bytes == null || bytes.length < 64 || bytes.length > 1200 * 1024) {
                        throw new IllegalArgumentException("size");
                    }
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        ContentValues values = new ContentValues();
                        values.put(MediaStore.Images.Media.DISPLAY_NAME, fileName);
                        values.put(MediaStore.Images.Media.TITLE, safeTitle);
                        values.put(MediaStore.Images.Media.MIME_TYPE, mime);
                        values.put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/QingyuanMap");
                        values.put(MediaStore.Images.Media.IS_PENDING, 1);
                        Uri uri = getContentResolver().insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
                        if (uri == null) throw new IllegalStateException("MediaStore insert failed");
                        try (OutputStream os = getContentResolver().openOutputStream(uri)) {
                            if (os == null) throw new IllegalStateException("OutputStream null");
                            os.write(bytes);
                            os.flush();
                        }
                        values.clear();
                        values.put(MediaStore.Images.Media.IS_PENDING, 0);
                        getContentResolver().update(uri, values, null, null);
                    } else {
                        File picDir = getExternalFilesDir(Environment.DIRECTORY_PICTURES);
                        if (picDir == null) picDir = new File(getCacheDir(), "shared_cards");
                        if (!picDir.exists() && !picDir.mkdirs()) throw new IllegalStateException("mkdirs");
                        File out = new File(picDir, fileName);
                        try (FileOutputStream fos = new FileOutputStream(out)) {
                            fos.write(bytes);
                            fos.flush();
                        }
                    }
                    runOnUiThread(new Runnable() {
                        @Override public void run() {
                            Toast.makeText(MainActivity.this, "已保存卡片到系统相册", Toast.LENGTH_SHORT).show();
                        }
                    });
                } catch (Exception e) {
                    runOnUiThread(new Runnable() {
                        @Override public void run() {
                            Toast.makeText(MainActivity.this, "保存图片失败，请稍后重试", Toast.LENGTH_SHORT).show();
                        }
                    });
                }
            }
        }).start();
    }

    /**
     * 切到首页实时地图并投屏出行路线（Lumina 同行 → 主站 QYPlanMap.show）。
     * 路线 JSON 先经 JSONObject 重新序列化再拼入 JS，避免字符串越界成脚本。仅在 UI 线程调用。
     */
    private void openPlanOnMap(String json) {
        if (json == null) return;
        String safe;
        try {
            JSONObject obj = new JSONObject(json.trim());
            if (obj.optJSONArray("stations") == null) return;
            safe = obj.toString().replace("\u2028", "\\u2028").replace("\u2029", "\\u2029");
        } catch (Exception e) {
            return;
        }
        pendingPlanJson = safe;
        if (luminaWeb != null) luminaWeb.setVisibility(View.GONE);
        if (mapWeb != null) {
            if (mapWeb.getVisibility() != View.VISIBLE) {
                mapWeb.setVisibility(View.VISIBLE);
                mapWeb.setAlpha(0f);
                mapWeb.animate().alpha(1f).setDuration(180).start();
            } else if (mapWeb.getAlpha() < 1f) {
                mapWeb.animate().alpha(1f).setDuration(180).start();
            }
        }
        final boolean changed = activeTab != AeroNavBar.TAB_HOME;
        activeTab = AeroNavBar.TAB_HOME;
        if (navBar != null) navBar.setSelectedIndex(AeroNavBar.TAB_HOME);
        if (changed && sweepView != null && splashHidden) sweepView.sweep();
        if (mapReady) {
            deliverPendingPlan();
        } else {
            pendingView = "map";
        }
    }

    /** 把待投屏的路线交给主站（页面未就绪时挂到 window.__qyPendingPlan，由首屏脚本补投） */
    private void deliverPendingPlan() {
        if (pendingPlanJson == null || mapWeb == null || !mapReady) return;
        final String json = pendingPlanJson;
        pendingPlanJson = null;
        String js = "(function(){try{if(window.QYPlanMap&&typeof window.QYPlanMap.show==='function'){"
                + "window.QYPlanMap.show(" + json + ");return 'ok';}"
                + "window.__qyPendingPlan=" + json + ";}catch(e){}return 'none';})()";
        try {
            mapWeb.evaluateJavascript(js, new ValueCallback<String>() {
                @Override public void onReceiveValue(String value) {
                    if (value == null || !value.contains("none")) return;
                    /* 当前主站页面不是主界面壳（如「全部地点」页）：回到主界面后再投屏；
                       已在内置主界面 / 离线兜底页时不重载，避免离线循环刷新 */
                    String cur = mapWeb != null ? mapWeb.getUrl() : null;
                    boolean shellSubPage = cur != null && cur.startsWith(MAP_URL)
                            && !cur.equals(MAP_URL) && !cur.startsWith(MAP_URL + "index.html")
                            && !cur.startsWith(MAP_URL + "?");
                    if (!shellSubPage) return;
                    pendingPlanJson = json;
                    pendingView = "map";
                    if (mapWeb != null) mapWeb.loadUrl(MAP_URL);
                }
            });
        } catch (Exception ignored) { }
    }

    /** 主站请求打开 Lumina 同行的指定页面（如 pocket / route / plans）；Lumina 未加载时挂起等就绪 */
    private void openLuminaScreen(String screen) {
        pendingLuminaScreen = screen == null ? "" : screen;
        selectTab(TAB_LUMINA);
        deliverPendingLumina();
    }

    private void deliverPendingLumina() {
        if (pendingLuminaScreen == null || luminaWeb == null || !luminaReady) return;
        final String screen = pendingLuminaScreen.replaceAll("[^a-zA-Z]", "");
        pendingLuminaScreen = null;
        String js = "(function(){try{if(typeof window.QYLuminaGo==='function'){window.QYLuminaGo('"
                + screen + "');return 'ok';}}catch(e){}return 'none';})()";
        try { luminaWeb.evaluateJavascript(js, null); } catch (Exception ignored) { }
    }

    /** 在 Lumina WebView 中执行一段 JS（Lumina 尚未加载完成时忽略，等 onPageFinished 再补） */
    private void evalLumina(final String js) {
        if (luminaWeb == null || !luminaLoaded || !luminaReady || js == null) return;
        try { luminaWeb.evaluateJavascript(js, null); } catch (Exception ignored) { }
    }

    /**
     * 把本机口袋（qy_pocket_v1）与首页点位（home_spots）同步进页面缓存 window.__qyStoreCache。
     * 来源受限 WebMessage 通道是异步的，页面里的 storeGet / getHomeSpots 是同步调用，
     * 因此由原生在页面就绪与数据变更时注入同一份缓存，保持既有同步接口不变。
     */
    /** 读取本机口袋键值（供降级桥同步返回，以及页面缓存注入） */
    private String storeRead(String key, String fallback) {
        try {
            return getSharedPreferences(STORE_PREF, MODE_PRIVATE).getString(key == null ? "" : key, fallback);
        } catch (Exception e) {
            return fallback;
        }
    }

    private void injectStoreCache(WebView wv) {
        if (wv == null) return;
        final String pocket = storeRead("qy_pocket_v1", "");
        final String spots = storeRead("home_spots", "[]");
        String js = "(function(){var c=window.__qyStoreCache;if(!c||typeof c!=='object')c={};"
                + "c['qy_pocket_v1']=" + JSONObject.quote(pocket) + ";"
                + "c['home_spots']=" + JSONObject.quote(spots) + ";"
                + "window.__qyStoreCache=c;})()";
        try { wv.evaluateJavascript(js, null); } catch (Exception ignored) { }
    }

    /** 写入本机口袋键值：校验键名白名单，落盘后刷新两个 WebView 的缓存，并通知另一端重读 */
    private void storeWrite(String key, String value, boolean fromLumina) {
        final String k = key == null ? "" : key.trim();
        final String v = value == null ? "" : value;
        if (!WebSecurityPolicy.isAllowedStoreKey(k)) return;
        if (v.length() > WebSecurityPolicy.MAX_BRIDGE_PAYLOAD_LENGTH) return;
        try {
            getSharedPreferences(STORE_PREF, MODE_PRIVATE).edit().putString(k, v).apply();
        } catch (Exception ignored) { }
        injectStoreCache(mapWeb);
        injectStoreCache(luminaWeb);
        if ("qy_pocket_v1".equals(k)) {
            if (fromLumina) refreshMainPocket(); else refreshLuminaData();
        }
    }

    /** 主站把实时地图的社区点位同步给原生，供 Lumina 同行的「收藏地点」使用 */
    private void homeSpotsWrite(String json) {
        final String v = (json == null || json.isEmpty()) ? "[]" : json;
        if (v.length() > WebSecurityPolicy.MAX_BRIDGE_PAYLOAD_LENGTH) return;
        try {
            getSharedPreferences(STORE_PREF, MODE_PRIVATE).edit().putString("home_spots", v).apply();
        } catch (Exception ignored) { }
        injectStoreCache(mapWeb);
        injectStoreCache(luminaWeb);
        refreshLuminaData();
    }

    /** 主站口袋数据有更新：刷新 Lumina 缓存并让它静默重读（不重绘页面，避免打断正在输入的内容） */
    private void refreshLuminaData() {
        runOnUiThread(new Runnable() {
            @Override public void run() {
                injectStoreCache(luminaWeb);
                evalLumina("(function(){try{if(window.QYLuminaRefresh){window.QYLuminaRefresh();}}catch(e){}})()");
            }
        });
    }

    /** Lumina 改了收藏 / 出行计划：让主站重绘列表，使「已收藏」状态与私人地图保持同步 */
    private void refreshMainPocket() {
        if (mapWeb == null || !mapReady) return;
        try {
            mapWeb.evaluateJavascript("(function(){try{if(window.QYRefreshPocket){window.QYRefreshPocket();}}catch(e){}})()", null);
        } catch (Exception ignored) { }
    }

    /* ---------------- 通信桥隔离：Lumina 最小桥 vs 主站受控桥 ---------------- */

    /**
     * 断网兜底专用最小桥：兜底页基址为 about:blank，无法进入 WebMessage 来源规则，
     * 因此仅暴露 reloadMap（触发重新加载主站），无其他能力。
     */
    private class OfflineReloadBridge {
        @JavascriptInterface
        public void reloadMap() {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    String currentUrl = mapWeb != null ? mapWeb.getUrl() : null;
                    if (!WebSecurityPolicy.canInvokeReloadMap(false, currentUrl)) return;
                    if (mapWeb != null) mapWeb.loadUrl(MAP_URL);
                }
            });
        }
    }

    /**
     * 旧版 WebView（不支持 WEB_MESSAGE_LISTENER）最小权限降级桥：
     * 仅保留基础页面展示、断网重载、隐私授权状态同步与底栏显隐/页签同步，
     * 严禁暴露外部分享、跨 WebView 存储、主题写入、登录态控制等高权限能力。
     */
    private class DegradedMapBridge {
        @JavascriptInterface
        public void reloadMap() {
            mapBridge.reloadMap();
        }

        @JavascriptInterface
        public void pageReady() {
            mapBridge.pageReady();
        }

        @JavascriptInterface
        public void setChromeHidden(final boolean hidden) {
            mapBridge.setChromeHidden(hidden);
        }

        @JavascriptInterface
        public void setMapPrivacyAccepted(final boolean accepted) {
            mapBridge.setMapPrivacyAccepted(accepted);
        }

        @JavascriptInterface
        public void onViewChange(final String view, final String unused) {
            mapBridge.onViewChange(view, unused);
        }
    }

    /** Lumina 离线模块专用最小桥：仅暴露文本分享与本机口袋读写，无权修改主站登录态或导航 */
    private class LuminaBridge {
        private boolean isTrustedLuminaCaller() {
            String currentUrl = luminaWeb != null ? luminaWeb.getUrl() : null;
            return WebSecurityPolicy.isTrustedBridgeCaller(true, currentUrl);
        }

        @JavascriptInterface
        public void shareText(final String title, final String text) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (!isTrustedLuminaCaller()) return;
                    invokeSystemShare(title, text);
                }
            });
        }

        @JavascriptInterface
        public void shareTo(final String pkg, final String title, final String text) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (!isTrustedLuminaCaller()) return;
                    shareExternal(pkg, title, text);
                }
            });
        }

        @JavascriptInterface
        public String storeGet(final String key) {
            if (!isTrustedLuminaCaller()) return "";
            return storeRead(key, "");
        }

        @JavascriptInterface
        public String getHomeSpots() {
            if (!isTrustedLuminaCaller()) return "[]";
            return storeRead("home_spots", "[]");
        }

        @JavascriptInterface
        public void storeSet(final String key, final String value) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (!isTrustedLuminaCaller()) return;
                    storeWrite(key, value, true);
                }
            });
        }

        @JavascriptInterface
        public void setHomeSpots(final String json) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (!isTrustedLuminaCaller()) return;
                    homeSpotsWrite(json);
                }
            });
        }

        @JavascriptInterface
        public void openRouteOnMap(final String json) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (!isTrustedLuminaCaller()) return;
                    openPlanOnMap(json);
                }
            });
        }
    }

    /** 主站受控桥：所有入口在 UI 线程校验当前可见主框架 URL 属于 https://qymap.pages.dev */
    private class MapBridge {
        private boolean isTrustedMainCaller() {
            String currentUrl = mapWeb != null ? mapWeb.getUrl() : null;
            return WebSecurityPolicy.isTrustedBridgeCaller(false, currentUrl);
        }

        @JavascriptInterface
        public void shareText(final String title, final String text) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (!isTrustedMainCaller()) return;
                    invokeSystemShare(title, text);
                }
            });
        }

        @JavascriptInterface
        public void shareTo(final String pkg, final String title, final String text) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (!isTrustedMainCaller()) return;
                    shareExternal(pkg, title, text);
                }
            });
        }

        @JavascriptInterface
        public String storeGet(final String key) {
            if (!isTrustedMainCaller()) return "";
            return storeRead(key, "");
        }

        @JavascriptInterface
        public String getHomeSpots() {
            if (!isTrustedMainCaller()) return "[]";
            return storeRead("home_spots", "[]");
        }

        @JavascriptInterface
        public void storeSet(final String key, final String value) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (!isTrustedMainCaller()) return;
                    storeWrite(key, value, false);
                }
            });
        }

        @JavascriptInterface
        public void setHomeSpots(final String json) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (!isTrustedMainCaller()) return;
                    homeSpotsWrite(json);
                }
            });
        }

        @JavascriptInterface
        public void openRouteOnMap(final String json) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (!isTrustedMainCaller()) return;
                    openPlanOnMap(json);
                }
            });
        }

        @JavascriptInterface
        public void openLumina(final String screen) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (!isTrustedMainCaller()) return;
                    openLuminaScreen(screen);
                }
            });
        }

        @JavascriptInterface
        public void setChromeHidden(final boolean hidden) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (!isTrustedMainCaller()) return;
                    if (navBar != null) navBar.setVisibility(hidden ? View.GONE : View.VISIBLE);
                }
            });
        }

        @JavascriptInterface
        public void setMapPrivacyAccepted(final boolean accepted) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (!isTrustedMainCaller()) return;
                    mapPrivacyAccepted = accepted;
                    if (!accepted) {
                        cancelPendingGeolocation();
                        try { GeolocationPermissions.getInstance().clearAll(); } catch (Exception ignored) { }
                    }
                    try {
                        getSharedPreferences(PREF, MODE_PRIVATE)
                                .edit()
                                .putBoolean("mapPrivacyAccepted", accepted)
                                .apply();
                    } catch (Exception ignored) { }
                }
            });
        }

        @JavascriptInterface
        public void saveTheme(final String json) {
            if (!WebSecurityPolicy.isValidThemePayloadSize(json)) return;
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (!isTrustedMainCaller()) return;
                    applyThemeJson(json, false);
                }
            });
        }

        @JavascriptInterface
        public void applyAndReload(final String json) {
            if (!WebSecurityPolicy.isValidThemePayloadSize(json)) return;
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (!isTrustedMainCaller()) return;
                    applyThemeJson(json, true);
                }
            });
        }

        @JavascriptInterface
        public void reloadMap() {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    String currentUrl = mapWeb != null ? mapWeb.getUrl() : null;
                    if (!WebSecurityPolicy.canInvokeReloadMap(false, currentUrl)) return;
                    if (mapWeb != null) mapWeb.loadUrl(MAP_URL);
                }
            });
        }

        @JavascriptInterface
        public void pageReady() {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (!isTrustedMainCaller()) return;
                    hideSplash();
                }
            });
        }

        @JavascriptInterface
        public void setAuthState(final String loggedIn, final String name) {
            final boolean on = "1".equals(loggedIn);
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (!isTrustedMainCaller()) return;
                    privateVisible = on;
                    if (navBar != null) navBar.setPrivateVisible(on);
                    if (!on && activeTab == TAB_PRIVATE) {
                        selectTab(0);
                    }
                }
            });
        }

        @JavascriptInterface
        public void onViewChange(final String view, final String unused) {
            final String safeView = WebSecurityPolicy.sanitizeShellView(view);
            if (safeView == null) return;
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (!isTrustedMainCaller()) return;
                    if (activeTab == TAB_LUMINA) return;
                    int idx = activeTab;
                    if ("home".equals(safeView) || "map".equals(safeView)) idx = 0;
                    else if ("hot".equals(safeView) || "recent".equals(safeView) || "all".equals(safeView)) idx = 1;
                    else if ("guide".equals(safeView)) idx = 3;
                    else if ("private".equals(safeView)) idx = 4;
                    if (idx != activeTab) {
                        activeTab = idx;
                        if (navBar != null) navBar.setSelectedIndex(idx);
                    }
                }
            });
        }
    }

    /* ---------------- 生命周期与返回 ---------------- */

    @Override
    public void onBackPressed() {
        if (activeTab == TAB_LUMINA) {
            if (luminaWeb != null && luminaReady) {
                luminaWeb.evaluateJavascript(
                        "(function(){try{if(window.Lumina36Boot&&window.Lumina36Boot.isModalOpen&&window.Lumina36Boot.isModalOpen()){window.Lumina36Boot.closeInfoModal();var keepH=!!((window.Lumina36Boot.isOverlayOpen&&window.Lumina36Boot.isOverlayOpen())||(window.LuminaV3UI&&window.LuminaV3UI.getState&&window.LuminaV3UI.getState().open));return keepH?'closed_keep_hidden':'closed';}if(window.Lumina36Boot&&window.Lumina36Boot.isOverlayOpen&&window.Lumina36Boot.isOverlayOpen()){window.Lumina36Boot.closeOverlay();var v3Still=!!(window.LuminaV3UI&&window.LuminaV3UI.getState&&window.LuminaV3UI.getState().open);return v3Still?'closed_keep_hidden':'closed';}if(window.LuminaV3UI&&window.LuminaV3UI.getState&&window.LuminaV3UI.getState().open){window.LuminaV3UI.close();return 'closed';}}catch(e){}return '0';})()",
                        new ValueCallback<String>() {
                            @Override public void onReceiveValue(String value) {
                                boolean keepHidden = value != null && value.contains("closed_keep_hidden");
                                if (navBar != null) navBar.setVisibility(keepHidden ? View.GONE : View.VISIBLE);
                                if (value != null && value.contains("closed")) return;
                                if (luminaWeb != null && luminaWeb.canGoBack()) {
                                    luminaWeb.goBack();
                                    return;
                                }
                                selectTab(0);
                            }
                        });
                return;
            }
            if (navBar != null) navBar.setVisibility(View.VISIBLE);
            if (luminaWeb != null && luminaWeb.canGoBack()) {
                luminaWeb.goBack();
                return;
            }
            selectTab(0);
            return;
        }
        if (mapWeb == null) { super.onBackPressed(); return; }
        if (!mapReady) { super.onBackPressed(); return; }
        mapWeb.evaluateJavascript(
                "(function(){try{if(window.QYShell&&window.QYShell.handleBack){return window.QYShell.handleBack()?'1':'0';}}catch(e){return 'x';}return '0';})()",
                new ValueCallback<String>() {
                    @Override public void onReceiveValue(String value) {
                        if (value != null && value.contains("1")) return;
                        if (value != null && value.contains("x")) {
                            if (mapWeb != null && mapWeb.canGoBack()) { mapWeb.goBack(); return; }
                            selectTab(0);
                            return;
                        }
                        if (mapWeb != null && mapWeb.canGoBack()) { mapWeb.goBack(); return; }
                        if (activeTab != 0) { selectTab(0); return; }
                        MainActivity.super.onBackPressed();
                    }
                });
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        outState.putInt("tab", activeTab);
        outState.putBoolean("auth", privateVisible);
        outState.putBoolean("qyFresh", freshRestart);
        if (mapWeb != null) mapWeb.saveState(outState);
        if (luminaWeb != null) luminaWeb.saveState(outState);
    }

    @Override
    protected void onPause() {
        super.onPause();
        if (mapWeb != null) mapWeb.onPause();
        if (luminaWeb != null) luminaWeb.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (mapWeb != null) mapWeb.onResume();
        if (luminaWeb != null) luminaWeb.onResume();
        if (com.qingyuan.communitymap.insight.NightlyInsightManager.isEnabled(this)) {
            com.qingyuan.communitymap.insight.NightlyInsightManager.scheduleNextNightlyRun(this);
            com.qingyuan.communitymap.insight.NightlyInsightManager.refreshForegroundSamples(this, null);
        }
    }

    @Override
    protected void onDestroy() {
        if (luminaOcrAdapter != null) {
            if (luminaOcrToken != null) luminaOcrAdapter.cancel(luminaOcrToken);
            luminaOcrAdapter.close();
            luminaOcrToken = null;
        }
        if (luminaSpeechAdapter != null && luminaSpeechToken != null) {
            luminaSpeechAdapter.cancel(luminaSpeechToken);
            luminaSpeechToken = null;
        }
        cancelPendingGeolocation();
        cancelPendingFileChooser();
        if (mapWeb != null) { mapWeb.destroy(); mapWeb = null; }
        if (luminaWeb != null) { luminaWeb.destroy(); luminaWeb = null; }
        super.onDestroy();
    }
}
