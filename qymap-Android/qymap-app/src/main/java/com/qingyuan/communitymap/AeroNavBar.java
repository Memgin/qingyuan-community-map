package com.qingyuan.communitymap;

import android.animation.ValueAnimator;
import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RectF;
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

    /** 控件总高（不含底部系统手势条）：精简轻盈，减少地图与内容遮挡 */
    public static final int DESIGN_HEIGHT_DP = 88;

    private static final int[] ICONS = {
            R.drawable.ic_nav_home,
            R.drawable.ic_nav_hot,
            R.drawable.ic_nav_lumina,
            R.drawable.ic_nav_guide,
            R.drawable.ic_nav_map
    };
    private static final String[] LABELS = {"首页", "热门", "同行", "推荐", "私人地图"};

    /** 浅色模式（暖石灰纸 + 北江松青） */
    private static final int LIGHT_DOCK_BG = 0xF5FAF9F5;
    private static final int LIGHT_DOCK_STROKE = 0x1A18201E;
    private static final int LIGHT_PILL_BG = 0x161B5E55;
    private static final int LIGHT_SELECTED = 0xFF1B5E55;
    private static final int LIGHT_NORMAL = 0xFF606D69;
    private static final int LIGHT_LUMINA_BG = 0xFF1B5E55;
    private static final int LIGHT_LUMINA_BG_IDLE = 0xFF276E64;
    private static final int LIGHT_LUMINA_RING = 0xFFFAF9F5;

    /** 深色模式（深山夜墨 + 柔玉青） */
    private static final int DARK_DOCK_BG = 0xF217201F;
    private static final int DARK_DOCK_STROKE = 0x22EEF2F0;
    private static final int DARK_PILL_BG = 0x244FB3A4;
    private static final int DARK_SELECTED = 0xFF5DC4B5;
    private static final int DARK_NORMAL = 0xFF97A6A2;
    private static final int DARK_LUMINA_BG = 0xFF3E9E90;
    private static final int DARK_LUMINA_BG_IDLE = 0xFF2B6F66;
    private static final int DARK_LUMINA_RING = 0xFF17201F;

    private static final float BAR_TOP_DP = 18f;
    private static final float BAR_BOTTOM_GAP_DP = 8f;
    private static final float BAR_SIDE_DP = 14f;

    private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint textPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final RectF barRect = new RectF();
    private final RectF shadowRect = new RectF();
    private final RectF pillRect = new RectF();
    private final Path barPath = new Path();
    private final Drawable[] icons = new Drawable[COUNT];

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
        barRect.set(side, dp(BAR_TOP_DP), w - side, h - bottomInset - dp(BAR_BOTTOM_GAP_DP));
    }

    private float centerX(int index) {
        float pad = dp(8);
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
        layoutGeom();
    }

    @Override
    protected void onDraw(Canvas canvas) {
        final float w = getWidth();
        final float h = getHeight();
        if (w <= 0 || h <= 0) return;
        layoutGeom();
        if (barRect.width() <= 0 || barRect.height() <= 0) return;

        final float barRadius = Math.min(barRect.height() * 0.5f, dp(28f));

        /* 1. 克制双层硬件环境投影（无软件离屏拷贝） */
        paint.setStyle(Paint.Style.FILL);
        shadowRect.set(barRect.left - dp(1f), barRect.top + dp(5f), barRect.right + dp(1f), barRect.bottom + dp(7f));
        paint.setColor(glassDark ? 0x36000000 : 0x0E18201E);
        canvas.drawRoundRect(shadowRect, barRadius, barRadius, paint);

        shadowRect.set(barRect.left, barRect.top + dp(2f), barRect.right, barRect.bottom + dp(3f));
        paint.setColor(glassDark ? 0x26000000 : 0x0F18201E);
        canvas.drawRoundRect(shadowRect, barRadius, barRadius, paint);

        /* 2. 建筑感悬浮 Dock 底板 */
        barPath.reset();
        barPath.addRoundRect(barRect, barRadius, barRadius, Path.Direction.CW);
        paint.setColor(glassDark ? DARK_DOCK_BG : LIGHT_DOCK_BG);
        canvas.drawPath(barPath, paint);

        /* 3. 1dp 细线边界 */
        paint.setStyle(Paint.Style.STROKE);
        paint.setStrokeWidth(dp(1f));
        paint.setColor(glassDark ? DARK_DOCK_STROKE : LIGHT_DOCK_STROKE);
        canvas.drawPath(barPath, paint);
        paint.setStyle(Paint.Style.FILL);

        final float countF = Math.max(4f, Math.min(5f, animCount));
        final float pad = dp(8);
        final float itemW = (barRect.width() - pad * 2f) / countF;
        final float iconSize = dp(21f);
        final float iconCy = barRect.top + barRect.height() * 0.38f;
        final float labelBase = barRect.bottom - dp(9.5f);
        final float lumSel = clamp01(luminaSel);

        /* 4. 选中项松青柔光药丸（普通 Tab） */
        if (selected != TAB_LUMINA) {
            float targetCx = centerX(selected);
            float cx = Float.isNaN(pillFrom) ? targetCx
                    : pillFrom + (targetCx - pillFrom) * clamp01(pillT);
            float halfW = Math.min(itemW * 0.45f, dp(40f));
            pillRect.set(cx - halfW, barRect.top + dp(5f), cx + halfW, barRect.bottom - dp(5f));
            float pr = dp(20f);
            paint.setColor(glassDark ? DARK_PILL_BG : LIGHT_PILL_BG);
            canvas.drawRoundRect(pillRect, pr, pr, paint);
        }

        /* 5. 普通 Tab 图标与标签 */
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

        /* 6. 中心「同行」松青圆章（克制微抬升，无霓虹辉光） */
        drawLuminaAnchor(canvas, itemW, labelBase, lumSel);
    }

    private void drawLuminaAnchor(Canvas canvas, float itemW, float labelBase, float t) {
        final float cx = centerX(TAB_LUMINA);
        final float baseCy = barRect.top + dp(14f);
        final float cy = baseCy - dp(2.5f) * t;
        final float radius = dp(19.5f) + dp(1.2f) * t;

        /* 轻柔投影 */
        paint.setStyle(Paint.Style.FILL);
        paint.setColor(glassDark ? 0x38000000 : 0x1E1B5E55);
        canvas.drawCircle(cx, cy + dp(3f), radius, paint);

        /* 与 Dock 衔接的纯净描边环 */
        paint.setColor(glassDark ? DARK_LUMINA_RING : LIGHT_LUMINA_RING);
        canvas.drawCircle(cx, cy, radius + dp(2.2f), paint);

        /* 松青主体圆章 */
        boolean sel = selected == TAB_LUMINA;
        boolean pressed = pressedIndex == TAB_LUMINA;
        int bg = glassDark
                ? (sel ? DARK_LUMINA_BG : DARK_LUMINA_BG_IDLE)
                : (sel ? LIGHT_LUMINA_BG : LIGHT_LUMINA_BG_IDLE);
        paint.setColor(bg);
        canvas.drawCircle(cx, cy, pressed ? radius * 0.94f : radius, paint);

        /* 细微暖陶指示点（仅选中时浮现于右上角，品牌记忆点） */
        if (t > 0.15f) {
            paint.setColor(0xFFC65D3B);
            paint.setAlpha(Math.round(255 * t));
            canvas.drawCircle(cx + radius * 0.62f, cy - radius * 0.62f, dp(3.2f), paint);
            paint.setAlpha(255);
        }

        /* 图标 */
        drawIcon(canvas, icons[TAB_LUMINA], cx, cy, dp(19.5f) + dp(1f) * t, 0xFFFAF9F5, 255);

        /* 下方标签 */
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
        float orbCy = barRect.top + dp(11f);
        float orbR = dp(24f) + dp(6f);
        float dx = x - orbCx, dy = y - orbCy;
        if (dx * dx + dy * dy <= orbR * orbR) return TAB_LUMINA;

        if (y < barRect.top || y > barRect.bottom) return -1;
        if (x < barRect.left || x > barRect.right) return -1;
        float pad = dp(8);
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
