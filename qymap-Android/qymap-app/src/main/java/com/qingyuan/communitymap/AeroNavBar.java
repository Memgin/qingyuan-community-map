package com.qingyuan.communitymap;

import android.animation.ValueAnimator;
import android.content.Context;
import android.graphics.Canvas;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.RectF;
import android.graphics.Shader;
import android.graphics.Typeface;
import android.graphics.drawable.Drawable;
import android.util.TypedValue;
import android.view.MotionEvent;
import android.view.View;
import android.view.animation.DecelerateInterpolator;
import android.view.animation.OvershootInterpolator;

/**
 * 底部导航栏（v3.8.0「北江青岚」极简建筑悬浮 Dock）
 * 5 个 Tab：首页 / 热门 / 同行 / 推荐 / 私人地图（未登录显示前 4 项）
 * - 去除高成本软件模糊、塑料高光与霓虹光晕，采用纯硬件加速绘制，60/120fps 流畅渲染
 * - 暖石灰纸浅色底（0xF5FAF9F5）与深山夜墨暗色底（0xF2161F1E）自动跟随主题
 * - 选中态为柔和北江松青胶囊，中心「Lumina 同行」采用克制微抬升松青圆章
 */
public class AeroNavBar extends View {

    public interface Listener {
        void onTabTap(int index);
    }

    public static final int COUNT = 5;
    public static final int TAB_HOME = 0;
    public static final int TAB_HOT = 1;
    public static final int TAB_LUMINA = 2;
    public static final int TAB_GUIDE = 3;
    public static final int TAB_PRIVATE = 4;

    /** 控件总高（不含底部系统手势条）：顶部留出松青圆章抬升与羽化渐隐空间 */
    public static final int DESIGN_HEIGHT_DP = 90;

    private static final int[] ICONS = {
            R.drawable.ic_nav_home,
            R.drawable.ic_nav_hot,
            R.drawable.ic_nav_lumina,
            R.drawable.ic_nav_guide,
            R.drawable.ic_nav_map
    };
    private static final String[] LABELS = {"首页", "热门", "同行", "推荐", "私人地图"};

    /** 浅色模式（纯白浮岛 + 暖纸镂空环 + 北江松青） */
    private static final int LIGHT_DOCK_BG = 0xFAFFFFFF;
    private static final int LIGHT_DOCK_STROKE = 0x1418201E;
    private static final int LIGHT_DOCK_SHADOW = 0x1D14201D;
    private static final int LIGHT_PILL_BG = 0x1C1B5E55;
    private static final int LIGHT_SELECTED = 0xFF1B5E55;
    private static final int LIGHT_NORMAL = 0xFF74817D;
    private static final int LIGHT_LUMINA_BG = 0xFF1B5E55;
    private static final int LIGHT_LUMINA_BG_IDLE = 0xFF1B5E55;
    private static final int LIGHT_LUMINA_RING = 0xFFF6F5F0;
    private static final int LIGHT_LUMINA_SHADOW = 0x521B5E55;
    private static final int LIGHT_FADE_SOLID = 0xF0F6F5F0;

    /** 深色模式（深山夜墨浮岛 + 暗底镂空环 + 柔玉青） */
    private static final int DARK_DOCK_BG = 0xF5182120;
    private static final int DARK_DOCK_STROKE = 0x1CEEF2F0;
    private static final int DARK_DOCK_SHADOW = 0x5A000000;
    private static final int DARK_PILL_BG = 0x294FB3A4;
    private static final int DARK_SELECTED = 0xFF6AD0C0;
    private static final int DARK_NORMAL = 0xFF83918D;
    private static final int DARK_LUMINA_BG = 0xFF2E7D71;
    private static final int DARK_LUMINA_BG_IDLE = 0xFF2E7D71;
    private static final int DARK_LUMINA_RING = 0xFF101615;
    private static final int DARK_LUMINA_SHADOW = 0x66000000;
    private static final int DARK_FADE_SOLID = 0xEB101615;

    private static final float BAR_BOTTOM_GAP_DP = 10f;
    private static final float BAR_SIDE_DP = 14f;

    private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint shadowPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint fadePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint textPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final RectF barRect = new RectF();
    private final RectF pillRect = new RectF();
    private final Drawable[] icons = new Drawable[COUNT];
    private float lastFadeHeight = -1f;
    private boolean lastFadeDark = false;

    private boolean privateVisible = false;
    private int selected = TAB_HOME;
    private int pressedIndex = -1;
    private int downIndex = -1;
    private int bottomInset = 0;
    private Listener listener;

    private boolean glassDark = false;
    private int glassSelInk = LIGHT_SELECTED;
    private int glassNormInk = LIGHT_NORMAL;

    /** 可见 Tab 数动画值：4 ↔ 5 */
    private float animCount = 4f;
    /** 选中胶囊滑动动画 */
    private float pillFrom = Float.NaN;
    private float pillT = 1f;
    /** Lumina 中心按钮选中微动效 */
    private float luminaSel = 0f;

    private ValueAnimator countAnimator;
    private ValueAnimator pillAnimator;
    private ValueAnimator luminaAnimator;

    public AeroNavBar(Context context) {
        super(context);
        init();
    }

    private void init() {
        textPaint.setTextAlign(Paint.Align.CENTER);
        for (int i = 0; i < COUNT; i++) {
            try {
                Drawable d = getResources().getDrawable(ICONS[i], null);
                icons[i] = d == null ? null : d.mutate();
            } catch (Exception ignored) {
                icons[i] = null;
            }
        }
    }

    private float dp(float v) {
        return TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics());
    }

    private float sp(float v) {
        return TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, v, getResources().getDisplayMetrics());
    }

    private static float clamp01(float v) {
        return v < 0f ? 0f : (v > 1f ? 1f : v);
    }

    public void setListener(Listener l) {
        this.listener = l;
    }

    public void setBottomInset(int px) {
        if (bottomInset == px) return;
        bottomInset = px;
        layoutGeom();
        invalidate();
    }

    public void setSelectedIndex(int index) {
        if (index < 0 || index >= COUNT) return;
        if (selected == index) return;
        int old = selected;
        selected = index;
        animatePill(old);
        animateLumina(index == TAB_LUMINA ? 1f : 0f);
        invalidate();
    }

    public int getSelectedIndex() {
        return selected;
    }

    public void setPrivateVisible(boolean visible) {
        if (privateVisible == visible) return;
        privateVisible = visible;
        if (!visible && selected == TAB_PRIVATE) {
            int old = selected;
            selected = TAB_HOME;
            animatePill(old);
            animateLumina(0f);
        }
        float target = visible ? 5f : 4f;
        if (countAnimator != null) countAnimator.cancel();
        countAnimator = ValueAnimator.ofFloat(animCount, target);
        countAnimator.setDuration(320);
        countAnimator.setInterpolator(new DecelerateInterpolator(1.6f));
        countAnimator.addUpdateListener(new ValueAnimator.AnimatorUpdateListener() {
            @Override public void onAnimationUpdate(ValueAnimator a) {
                animCount = (float) a.getAnimatedValue();
                invalidate();
            }
        });
        countAnimator.start();
    }

    public boolean isPrivateVisible() {
        return privateVisible;
    }

    public void setTileTheme(boolean tile, int c1, int c2, boolean gradient) {
        invalidate();
    }

    public void setGlassDark(boolean dark) {
        if (glassDark == dark) return;
        glassDark = dark;
        glassSelInk = dark ? DARK_SELECTED : LIGHT_SELECTED;
        glassNormInk = dark ? DARK_NORMAL : LIGHT_NORMAL;
        invalidate();
    }

    private int visibleCount() {
        return privateVisible ? COUNT : COUNT - 1;
    }

    private void layoutGeom() {
        float w = getWidth();
        float h = getHeight();
        if (w <= 0 || h <= 0) return;
        float side = dp(BAR_SIDE_DP);
        float barBottom = h - bottomInset - dp(BAR_BOTTOM_GAP_DP);
        float barH = dp(60f);
        barRect.set(side, barBottom - barH, w - side, barBottom);
    }

    private float centerX(int index) {
        float pad = dp(6);
        float countF = Math.max(4f, Math.min(5f, animCount));
        float itemW = (barRect.width() - pad * 2f) / countF;
        return barRect.left + pad + itemW * (index + 0.5f);
    }

    private void animatePill(int fromIndex) {
        float w = getWidth();
        if (w <= 0) { pillT = 1f; pillFrom = Float.NaN; return; }
        layoutGeom();
        pillFrom = centerX(fromIndex);
        pillT = 0f;
        if (pillAnimator != null) pillAnimator.cancel();
        pillAnimator = ValueAnimator.ofFloat(0f, 1f);
        pillAnimator.setDuration(240);
        pillAnimator.setInterpolator(new DecelerateInterpolator(1.8f));
        pillAnimator.addUpdateListener(new ValueAnimator.AnimatorUpdateListener() {
            @Override public void onAnimationUpdate(ValueAnimator a) {
                pillT = (float) a.getAnimatedValue();
                invalidate();
            }
        });
        pillAnimator.start();
    }

    private void animateLumina(float target) {
        if (luminaAnimator != null) luminaAnimator.cancel();
        luminaAnimator = ValueAnimator.ofFloat(luminaSel, target);
        luminaAnimator.setDuration(target > 0.5f ? 260 : 210);
        luminaAnimator.setInterpolator(target > 0.5f
                ? new OvershootInterpolator(1.15f) : new DecelerateInterpolator(1.6f));
        luminaAnimator.addUpdateListener(new ValueAnimator.AnimatorUpdateListener() {
            @Override public void onAnimationUpdate(ValueAnimator a) {
                luminaSel = (float) a.getAnimatedValue();
                invalidate();
            }
        });
        luminaAnimator.start();
    }

    @Override
    protected void onSizeChanged(int w, int h, int oldw, int oldh) {
        super.onSizeChanged(w, h, oldw, oldh);
        lastFadeHeight = -1f;
        layoutGeom();
    }

    private void ensureFadeShader(float h) {
        if (lastFadeHeight == h && lastFadeDark == glassDark && fadePaint.getShader() != null) return;
        lastFadeHeight = h;
        lastFadeDark = glassDark;
        int solid = glassDark ? DARK_FADE_SOLID : LIGHT_FADE_SOLID;
        int clear = solid & 0x00FFFFFF;
        fadePaint.setShader(new LinearGradient(
                0f, 0f, 0f, h,
                new int[]{clear, (solid & 0x00FFFFFF) | 0x99000000, solid},
                new float[]{0f, 0.52f, 1f},
                Shader.TileMode.CLAMP
        ));
    }

    @Override
    protected void onDraw(Canvas canvas) {
        final float w = getWidth();
        final float h = getHeight();
        if (w <= 0 || h <= 0) return;
        layoutGeom();
        if (barRect.width() <= 0 || barRect.height() <= 0) return;

        /* 0. 底部柔和羽化衬底（让上方滚动列表自然融入浮岛后方） */
        ensureFadeShader(h);
        canvas.drawRect(0f, 0f, w, h, fadePaint);

        final float barRadius = barRect.height() * 0.5f;

        /* 1. 柔和高斯环境投影 + 纯白/夜墨全胶囊悬浮 Dock */
        shadowPaint.setStyle(Paint.Style.FILL);
        shadowPaint.setColor(glassDark ? DARK_DOCK_BG : LIGHT_DOCK_BG);
        shadowPaint.setShadowLayer(dp(14f), 0f, dp(5f), glassDark ? DARK_DOCK_SHADOW : LIGHT_DOCK_SHADOW);
        canvas.drawRoundRect(barRect, barRadius, barRadius, shadowPaint);

        /* 2. 1dp 克制细线边界 */
        paint.setStyle(Paint.Style.STROKE);
        paint.setStrokeWidth(dp(1f));
        paint.setColor(glassDark ? DARK_DOCK_STROKE : LIGHT_DOCK_STROKE);
        canvas.drawRoundRect(barRect, barRadius, barRadius, paint);
        paint.setStyle(Paint.Style.FILL);

        final float countF = Math.max(4f, Math.min(5f, animCount));
        final float pad = dp(6);
        final float itemW = (barRect.width() - pad * 2f) / countF;
        final float iconSize = dp(20f);
        final float iconCy = barRect.top + barRect.height() * 0.37f;
        final float labelBase = barRect.bottom - dp(9.5f);
        final float lumSel = clamp01(luminaSel);

        /* 3. 选中项全圆角松青淡底胶囊（精确 48dp 高全圆角椭圆） */
        if (selected != TAB_LUMINA) {
            float targetCx = centerX(selected);
            float cx = Float.isNaN(pillFrom) ? targetCx
                    : pillFrom + (targetCx - pillFrom) * clamp01(pillT);
            float halfW = itemW * 0.485f;
            float insetV = dp(6f);
            pillRect.set(cx - halfW, barRect.top + insetV, cx + halfW, barRect.bottom - insetV);
            float pr = pillRect.height() * 0.5f;
            paint.setColor(glassDark ? DARK_PILL_BG : LIGHT_PILL_BG);
            canvas.drawRoundRect(pillRect, pr, pr, paint);
        }

        /* 4. 普通 Tab 图标与标签 */
        for (int i = 0; i < COUNT; i++) {
            if (i == TAB_LUMINA) continue;
            float tabAlpha = 1f;
            if (i == TAB_PRIVATE) tabAlpha = clamp01(countF - 4f);
            if (tabAlpha <= 0.01f) continue;

            float cx = centerX(i);
            boolean sel = i == selected;
            boolean active = sel || pressedIndex == i;
            int color = active ? glassSelInk : glassNormInk;
            int alpha = Math.round(tabAlpha * 255f);

            if (pressedIndex == i) {
                paint.setColor(glassDark ? 0x1AFFFFFF : 0x101B5E55);
                canvas.drawCircle(cx, iconCy, dp(18f), paint);
            }
            drawIcon(canvas, icons[i], cx, iconCy, iconSize, color, alpha);
            drawLabel(canvas, LABELS[i], cx, labelBase, itemW, color, sel, alpha);
        }

        /* 5. 中心「同行」松青圆章（44dp 直径 + 暖纸镂空描边环 + 柔光松青阴影） */
        drawLuminaAnchor(canvas, itemW, labelBase, lumSel);
    }

    private void drawLuminaAnchor(Canvas canvas, float itemW, float labelBase, float t) {
        final float cx = centerX(TAB_LUMINA);
        final float radius = dp(22f) + dp(1.0f) * t;
        final float baseCy = barRect.top + dp(10f);
        final float cy = baseCy - dp(2f) * t;

        boolean sel = selected == TAB_LUMINA;
        boolean pressed = pressedIndex == TAB_LUMINA;
        float drawR = pressed ? radius * 0.94f : radius;

        /* 与暖纸背景一致的 2.5dp 镂空外环 + 柔和松青投影 */
        shadowPaint.setStyle(Paint.Style.FILL);
        shadowPaint.setColor(glassDark ? DARK_LUMINA_RING : LIGHT_LUMINA_RING);
        shadowPaint.setShadowLayer(dp(10f), 0f, dp(4f), glassDark ? DARK_LUMINA_SHADOW : LIGHT_LUMINA_SHADOW);
        canvas.drawCircle(cx, cy, drawR + dp(2.5f), shadowPaint);

        /* 松青实心主体圆章 */
        paint.setStyle(Paint.Style.FILL);
        int bg = glassDark
                ? (sel ? DARK_LUMINA_BG : DARK_LUMINA_BG_IDLE)
                : (sel ? LIGHT_LUMINA_BG : LIGHT_LUMINA_BG_IDLE);
        paint.setColor(bg);
        canvas.drawCircle(cx, cy, drawR, paint);

        /* 单颗平衡四角星图标 */
        drawIcon(canvas, icons[TAB_LUMINA], cx, cy, dp(20.5f) + dp(0.8f) * t, 0xFFFAF9F5, 255);

        /* 下方「同行」标签，与其余 4 项基线齐平 */
        int labelColor = (sel || pressed) ? glassSelInk : glassNormInk;
        drawLabel(canvas, LABELS[TAB_LUMINA], cx, labelBase, itemW, labelColor, sel, 255);
    }

    private void drawIcon(Canvas canvas, Drawable d, float cx, float cy, float size, int color, int alpha) {
        if (d == null) return;
        try {
            d.setTint(color);
            d.setAlpha(alpha);
            int sz = Math.round(size);
            int l = Math.round(cx - sz / 2f);
            int t = Math.round(cy - sz / 2f);
            d.setBounds(l, t, l + sz, t + sz);
            d.draw(canvas);
        } catch (Exception ignored) { }
    }

    private void drawLabel(Canvas canvas, String label, float cx, float baseY, float itemW, int color, boolean bold, int alpha) {
        textPaint.setColor(color);
        textPaint.setAlpha(alpha);
        textPaint.setTypeface(bold ? Typeface.DEFAULT_BOLD : Typeface.DEFAULT);
        float ts = sp(10f);
        textPaint.setTextSize(ts);
        float maxW = itemW - dp(4);
        float tw = textPaint.measureText(label);
        if (tw > maxW && tw > 0) {
            textPaint.setTextSize(ts * maxW / tw);
        }
        canvas.drawText(label, cx, baseY, textPaint);
        textPaint.setAlpha(255);
    }

    private int hitIndex(float x, float y) {
        if (getWidth() <= 0) return -1;
        layoutGeom();
        if (barRect.width() <= 0) return -1;
        float orbCx = centerX(TAB_LUMINA);
        float orbCy = barRect.top + dp(10f);
        float orbR = dp(24.5f) + dp(6f);
        float dx = x - orbCx, dy = y - orbCy;
        if (dx * dx + dy * dy <= orbR * orbR) return TAB_LUMINA;

        if (y < barRect.top || y > barRect.bottom) return -1;
        if (x < barRect.left || x > barRect.right) return -1;
        float pad = dp(6);
        float countF = Math.max(4f, Math.min(5f, animCount));
        float itemW = (barRect.width() - pad * 2f) / countF;
        int i = (int) Math.floor((x - barRect.left - pad) / itemW);
        if (i < 0 || i >= visibleCount()) return -1;
        return i;
    }

    @Override
    public boolean onTouchEvent(MotionEvent event) {
        switch (event.getActionMasked()) {
            case MotionEvent.ACTION_DOWN: {
                int idx = hitIndex(event.getX(), event.getY());
                if (idx < 0) return false;
                downIndex = idx;
                pressedIndex = idx;
                invalidate();
                return true;
            }
            case MotionEvent.ACTION_MOVE: {
                int idx = hitIndex(event.getX(), event.getY());
                int cur = (idx == downIndex) ? idx : -1;
                if (cur != pressedIndex) {
                    pressedIndex = cur;
                    invalidate();
                }
                return true;
            }
            case MotionEvent.ACTION_UP: {
                int up = hitIndex(event.getX(), event.getY());
                int down = downIndex;
                downIndex = -1;
                pressedIndex = -1;
                invalidate();
                if (up >= 0 && up == down) {
                    performClick();
                    if (listener != null) listener.onTabTap(up);
                }
                return true;
            }
            case MotionEvent.ACTION_CANCEL:
                downIndex = -1;
                pressedIndex = -1;
                invalidate();
                return true;
        }
        return super.onTouchEvent(event);
    }

    @Override
    public boolean performClick() {
        return super.performClick();
    }

    @Override
    protected void onDetachedFromWindow() {
        if (countAnimator != null) countAnimator.cancel();
        if (pillAnimator != null) pillAnimator.cancel();
        if (luminaAnimator != null) luminaAnimator.cancel();
        super.onDetachedFromWindow();
    }
}
