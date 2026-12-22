package com.qingyuan.communitymap;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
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
import android.os.SystemClock;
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

import java.io.InputStream;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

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

    private static final String MAP_URL = "https://qymap.pages.dev/";
    private static final String LUMINA_URL = "file:///android_asset/lumina/index.html";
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
    /* 个性化主题（站点个性化面板 -> 原生 SharedPreferences；启动屏 / 导航 / 根背景读取） */
    private String prefStyle = "glass";
    private String prefActiveStyle = "glass";
    private boolean prefDark = false;
    private int prefBg = 0xFFFFFFFF;
    private int prefTile1 = 0xFF0078D7;
    private int prefTile2 = 0xFF00B7C3;
    private boolean prefTileGrad = false;
    private String prefSplashMode = "solid";
    private int prefSplash1 = 0xFFFFFFFF;
    private int prefSplash2 = 0xFFFFFFFF;
    /** 切换款式后由 applyAndReload 触发重建：跳过 WebView 状态恢复，确保网页以新款式重新加载 */
    private boolean freshRestart = false;
    private int activeTab = 0;
    private boolean privateVisible = false;
    private boolean mapReady = false;
    private boolean luminaLoaded = false;
    private String pendingView = null;

    /** 开屏加载屏：盖住主界面，直到站点壳通知内容就绪（pageReady）或超时兜底 */
    private View splashView;
    private boolean splashHidden = false;
    private long splashShownAt = 0;
    private static final long SPLASH_MIN_MS = 420;
    private static final long SPLASH_MAX_MS = 4500;

    private GeolocationPermissions.Callback geoCb;
    private String geoOrigin;
    private ValueCallback<Uri[]> fileCb;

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

        /* 开屏加载屏盖在最上层：等站点壳把新首页渲染完再淡出，避免启动时闪出旧版首页 */
        splashView = buildSplash();
        root.addView(splashView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        setContentView(root);
        applySystemBars(isLight(splashAvgColor()));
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
            prefBg = parseColor(sp.getString("bg", "#ffffff"), 0xFFFFFFFF);
            prefTile1 = parseColor(sp.getString("tile1", "#0078d7"), 0xFF0078D7);
            prefTile2 = parseColor(sp.getString("tile2", "#00b7c3"), 0xFF00B7C3);
            prefTileGrad = sp.getInt("tileGrad", 0) == 1;
            prefSplashMode = sp.getString("splashMode", "solid");
            prefSplash1 = parseColor(sp.getString("splash1", "#ffffff"), 0xFFFFFFFF);
            prefSplash2 = parseColor(sp.getString("splash2", "#ffffff"), 0xFFFFFFFF);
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

    /** 启动屏：读取用户开屏设置（纯色 / 渐变 / 跟随背景），按当前款式渲染 Aero 或 Metro 版式。 */
    private View buildSplash() {
        FrameLayout wrap = new FrameLayout(this);
        boolean grad = "gradient".equals(prefSplashMode);
        if (grad && prefSplash1 != prefSplash2) {
            GradientDrawable bg = new GradientDrawable(GradientDrawable.Orientation.TL_BR,
                    new int[]{ prefSplash1, prefSplash2 });
            wrap.setBackground(bg);
        } else {
            wrap.setBackgroundColor(prefSplash1);
        }
        wrap.setClickable(true); // 盖住期间吃掉触摸，避免误触下方 WebView

        int avg = splashAvgColor();
        boolean lightBg = isLight(avg);
        int ink = lightBg ? 0xFF122B48 : 0xFFF4F8FF;
        int subInk = lightBg ? 0xFF5F7B99 : 0xFFC6D5E8;

        /* 磁贴款式已下线：开屏固定毛玻璃（Aero）版式 */
        buildGlassSplash(wrap, ink, subInk, lightBg);
        return wrap;
    }

    /** 毛玻璃（Aero）开屏：居中玻璃圆章 + 衬线标题 + 副标题 + 加载指示 */
    private void buildGlassSplash(FrameLayout wrap, int ink, int subInk, boolean lightBg) {
        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setGravity(Gravity.CENTER_HORIZONTAL);
        FrameLayout.LayoutParams clp = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER);
        clp.bottomMargin = dp(34);
        wrap.addView(col, clp);

        // 品牌圆章 QY：蓝玻璃渐变 + 白色描边
        TextView badge = new TextView(this);
        badge.setText("QY");
        badge.setTextColor(0xFFFFFFFF);
        badge.setTextSize(TypedValue.COMPLEX_UNIT_SP, 30);
        badge.setTypeface(Typeface.create(Typeface.SERIF, Typeface.BOLD));
        badge.setGravity(Gravity.CENTER);
        GradientDrawable badgeBg = new GradientDrawable(GradientDrawable.Orientation.TL_BR,
                new int[]{ 0xFF63B8F8, 0xFF1F6FD0 });
        badgeBg.setShape(GradientDrawable.OVAL);
        badgeBg.setStroke(dp(3), 0xFFFFFFFF);
        badge.setBackground(badgeBg);
        badge.setElevation(dp(10));
        col.addView(badge, new LinearLayout.LayoutParams(dp(84), dp(84)));

        TextView title = new TextView(this);
        title.setText("清远社区共享地图");
        title.setTextColor(ink);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 24);
        title.setTypeface(Typeface.create(Typeface.SERIF, Typeface.BOLD));
        title.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams tlp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        tlp.topMargin = dp(24);
        col.addView(title, tlp);

        TextView sub = new TextView(this);
        sub.setText("把清远的好地方，交给大家。");
        sub.setTextColor(subInk);
        sub.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        sub.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        slp.topMargin = dp(9);
        col.addView(sub, slp);

        LinearLayout loadingRow = new LinearLayout(this);
        loadingRow.setOrientation(LinearLayout.HORIZONTAL);
        loadingRow.setGravity(Gravity.CENTER_VERTICAL);
        ProgressBar bar = new ProgressBar(this);
        try { bar.setIndeterminateTintList(android.content.res.ColorStateList.valueOf(
                lightBg ? 0xFF2B7BD4 : 0xFF8FC7FF)); } catch (Exception ignored) { }
        loadingRow.addView(bar, new LinearLayout.LayoutParams(dp(20), dp(20)));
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
        rowLp.topMargin = dp(30);
        col.addView(loadingRow, rowLp);

        col.setAlpha(0f);
        col.animate().alpha(1f).setDuration(300).start();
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
        badge.setText("QY");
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
        activeTab = idx;
        navBar.setSelectedIndex(idx);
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
        } else {
            luminaWeb.setVisibility(View.GONE);
            if (mapWeb.getVisibility() != View.VISIBLE) {
                mapWeb.setVisibility(View.VISIBLE);
                mapWeb.setAlpha(0f);
                mapWeb.animate().alpha(1f).setDuration(180).start();
            }
            routeSite(TAB_VIEWS[idx]);
        }
    }

    /** 让站点壳切到指定视图；若当前页面不是主界面壳（如 all.html），则回到主界面再切。 */
    private void routeSite(final String viewName) {
        if (mapWeb == null || viewName == null || viewName.isEmpty()) return;
        if (!mapReady) { pendingView = viewName; return; }
        String js = "(function(){try{if(window.QYShell&&window.QYShell.go){return window.QYShell.go('"
                + viewName + "');}}catch(e){}return 'none';})()";
        mapWeb.evaluateJavascript(js, new ValueCallback<String>() {
            @Override public void onReceiveValue(String value) {
                if (value != null && (value.contains("ok") || value.contains("denied"))) return;
                pendingView = viewName;
                mapWeb.loadUrl(MAP_URL);
            }
        });
    }

    private WebView buildWebView(boolean lumina) {
        WebView wv = new WebView(this);
        wv.setBackgroundColor(prefBg);
        WebSettings s = wv.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setGeolocationEnabled(true);
        s.setAllowFileAccess(true);
        s.setAllowContentAccess(true);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setJavaScriptCanOpenWindowsAutomatically(true);
        s.setSupportMultipleWindows(false);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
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
        wv.setWebChromeClient(new ShellChrome());
        wv.addJavascriptInterface(new Bridge(), "Android");
        return wv;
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
        String k = key.toLowerCase();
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

    private WebResourceResponse serveAsset(String key) {
        try {
            InputStream is = getAssets().open("www/" + key);
            String mime = guessMime(key);
            String enc = (mime.startsWith("text/") || mime.contains("javascript")
                    || mime.contains("json") || mime.contains("svg")) ? "utf-8" : null;
            Map<String, String> headers = new HashMap<String, String>();
            headers.put("Cache-Control", key.endsWith(".html") ? "no-cache" : "public, max-age=3600");
            headers.put("Access-Control-Allow-Origin", "*");
            return new WebResourceResponse(mime, enc, 200, "OK", headers, is);
        } catch (Exception e) {
            return null;
        }
    }

    /* ---------------- WebViewClient：内置资源拦截、导航与失败兜底 ---------------- */

    private class ShellClient extends WebViewClient {
        private final boolean lumina;
        ShellClient(boolean lumina) { this.lumina = lumina; }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            if (lumina) return null;
            Uri uri = request.getUrl();
            if (uri == null) return null;
            String host = uri.getHost() == null ? "" : uri.getHost().toLowerCase();
            if (!(host.equals("qymap.pages.dev") || host.endsWith(".qymap.pages.dev"))) return null;
            String path = uri.getPath();
            if (path == null || path.isEmpty() || path.equals("/")) path = "/index.html";
            if (path.equals("/api") || path.startsWith("/api/")) return null; // 业务接口走网络
            String key = path.startsWith("/") ? path.substring(1) : path;
            if (wwwAssets.contains(key)) return serveAsset(key);
            return null;
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (uri == null) return false;
            String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase();
            String host = uri.getHost() == null ? "" : uri.getHost().toLowerCase();

            if (scheme.equals("http") || scheme.equals("https")) {
                if (lumina) return false;
                if (host.equals("qymap.pages.dev") || host.endsWith(".qymap.pages.dev")) {
                    return false; // 站点内导航留在应用内
                }
                openExternal(uri); // 其它网站交给系统浏览器
                return true;
            }
            if (scheme.equals("file") || scheme.equals("about") || scheme.equals("data")
                    || scheme.equals("javascript") || scheme.equals("blob")) {
                return false;
            }
            openExternal(uri);
            return true;
        }

        @Override
        public void onPageStarted(WebView view, String url, Bitmap favicon) {
            if (!lumina) {
                mapReady = false;
                /* 页面重新加载会重置网页内状态：确保底部导航恢复显示 */
                if (navBar != null && navBar.getVisibility() != View.VISIBLE) navBar.setVisibility(View.VISIBLE);
            }
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            injectSafeArea(view);
            if (lumina) { injectLuminaTheme(); return; }
            mapReady = true;
            final String pv = pendingView;
            pendingView = null;
            if (pv != null) {
                view.evaluateJavascript("(function(){try{if(window.QYShell){window.QYShell.go('"
                        + pv + "');}}catch(e){}})()", null);
            }
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (!lumina && request.isForMainFrame()) {
                showOffline(view);
            }
        }
    }

    private void openExternal(Uri uri) {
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
        view.loadDataWithBaseURL(null, html, "text/html", "utf-8", null);
        hideSplash();
    }

    /* ---------------- WebChromeClient：定位、文件选择 ---------------- */

    private class ShellChrome extends WebChromeClient {
        @Override
        public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback callback) {
            if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED) {
                callback.invoke(origin, true, false);
                return;
            }
            geoCb = callback;
            geoOrigin = origin;
            requestPermissions(new String[]{
                    Manifest.permission.ACCESS_FINE_LOCATION,
                    Manifest.permission.ACCESS_COARSE_LOCATION}, REQ_GEO);
        }

        @Override
        public boolean onShowFileChooser(WebView webView, ValueCallback<Uri[]> callback,
                                         FileChooserParams params) {
            if (fileCb != null) {
                fileCb.onReceiveValue(null);
            }
            fileCb = callback;
            try {
                Intent intent = params.createIntent();
                if (intent == null) {
                    intent = new Intent(Intent.ACTION_GET_CONTENT);
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    intent.setType("*/*");
                }
                startActivityForResult(Intent.createChooser(intent, "选择文件"), REQ_FILE);
                return true;
            } catch (Exception e) {
                fileCb = null;
                callback.onReceiveValue(null);
                return false;
            }
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_GEO && geoCb != null) {
            boolean granted = grantResults.length > 0
                    && grantResults[0] == PackageManager.PERMISSION_GRANTED;
            geoCb.invoke(geoOrigin, granted, false);
            geoCb = null;
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQ_FILE && fileCb != null) {
            Uri[] result = null;
            if (resultCode == RESULT_OK && data != null) {
                ClipData clip = data.getClipData();
                if (clip != null && clip.getItemCount() > 0) {
                    result = new Uri[clip.getItemCount()];
                    for (int i = 0; i < clip.getItemCount(); i++) {
                        result[i] = clip.getItemAt(i).getUri();
                    }
                } else if (data.getData() != null) {
                    result = new Uri[]{ data.getData() };
                }
            }
            fileCb.onReceiveValue(result);
            fileCb = null;
        } else {
            super.onActivityResult(requestCode, resultCode, data);
        }
    }

    /* ---------------- 主题同步：写入偏好并应用 ---------------- */

    private void applyThemeJson(String json, final boolean reload) {
        JSONObject o;
        try { o = new JSONObject(json == null ? "{}" : json); }
        catch (Exception e) { o = new JSONObject(); }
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

    /* ---------------- 页面桥：系统分享 / 重新加载 / 登录态 / 视图同步 ---------------- */

    private class Bridge {
        @JavascriptInterface
        public void shareText(final String title, final String text) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    try {
                        Intent i = new Intent(Intent.ACTION_SEND);
                        i.setType("text/plain");
                        i.putExtra(Intent.EXTRA_SUBJECT, title);
                        i.putExtra(Intent.EXTRA_TEXT, text);
                        startActivity(Intent.createChooser(i, "分享到"));
                    } catch (Exception e) {
                        Toast.makeText(MainActivity.this, "无法调用系统分享", Toast.LENGTH_SHORT).show();
                    }
                }
            });
        }

        /** 个性化面板打开时隐藏原生底部导航（否则会盖住面板底部按钮并拦截点击），关闭时恢复 */
        @JavascriptInterface
        public void setChromeHidden(final boolean hidden) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (navBar != null) navBar.setVisibility(hidden ? View.GONE : View.VISIBLE);
                }
            });
        }

        /** 保存个性化主题（启动屏 / 导航 / 根背景 / Lumina 皮肤），并即时应用当前会话可见部分 */
        @JavascriptInterface
        public void saveTheme(final String json) {
            applyThemeJson(json, false);
        }

        /** 保存个性化主题并重建界面（切换款式后重新进入生效） */
        @JavascriptInterface
        public void applyAndReload(final String json) {
            applyThemeJson(json, true);
        }

        @JavascriptInterface
        public void reloadMap() {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (mapWeb != null) mapWeb.loadUrl(MAP_URL);
                }
            });
        }

        /** 站点壳首屏渲染完成（新首页 + 首批数据）→ 淡出开屏加载屏，避免露出旧版首页闪屏 */
        @JavascriptInterface
        public void pageReady() {
            runOnUiThread(new Runnable() {
                @Override public void run() { hideSplash(); }
            });
        }

        /** 站点壳同步登录态：loggedIn = "1"/"0"，第 5 个 Tab「私人地图」仅登录后出现 */
        @JavascriptInterface
        public void setAuthState(final String loggedIn, final String name) {
            final boolean on = "1".equals(loggedIn);
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    privateVisible = on;
                    if (navBar != null) navBar.setPrivateVisible(on);
                    if (!on && activeTab == TAB_PRIVATE) {
                        selectTab(0);
                    }
                }
            });
        }

        /** 站点壳视图变化（首页/地图/热门/推荐/私人地图）→ 原生导航选中态同步 */
        @JavascriptInterface
        public void onViewChange(final String view, final String unused) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (activeTab == TAB_LUMINA) return;
                    int idx = activeTab;
                    if ("home".equals(view) || "map".equals(view)) idx = 0;
                    else if ("hot".equals(view)) idx = 1;
                    else if ("guide".equals(view)) idx = 3;
                    else if ("private".equals(view)) idx = 4;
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
                        if (value != null && value.contains("1")) return; // 页面壳已处理（关闭弹层 / 返回首页）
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
    }

    @Override
    protected void onDestroy() {
        if (mapWeb != null) { mapWeb.destroy(); mapWeb = null; }
        if (luminaWeb != null) { luminaWeb.destroy(); luminaWeb = null; }
        super.onDestroy();
    }
}
