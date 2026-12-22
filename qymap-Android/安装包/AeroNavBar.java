package com.qingyuan.communitymap;

import android.animation.ValueAnimator;
import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RadialGradient;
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
 * 底部导航（5 个 Tab：首页 / 热门 / Lumina 同行 / Lumina 推荐 / 私人地图）
 *  - 黑色 Vista 任务栏质感：通栏贴底黑色玻璃底（上亮下深的黑曜渐变 + 上半部高光反射带 +
 *    顶部亮边描线），文字与图标统一为亮色（选中纯白、未选亮银灰），在亮色背景上也清晰可见
 *  - 第 3 项「Lumina 同行」为核心功能，做成向上凸出的蓝色玻璃球：渐变球体 + 光晕 + 顶部反光，
 *    选中时上浮放大，切换有 ValueAnimator 平滑过渡
 *  - 选中项有玻璃高亮块，切换时高亮块滑动；按压缩放/光斑反馈
 *  - 第 5 项「私人地图」仅登录后显示（setPrivateVisible），出现/隐藏时布局平滑重排
 *  - 全面屏：底部预留系统导航条高度（setBottomInset）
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

    /** 控件总高（不含底部系统导航条）：上方留出凸出球体与光晕的空间 */
    public static final int DESIGN_HEIGHT_DP = 104;

    private static final int[] ICONS = {
            R.drawable.ic_nav_home,
            R.drawable.ic_nav_hot,
            R.drawable.ic_nav_lumina,
            R.drawable.ic_nav_guide,
            R.drawable.ic_nav_map
    };
    private static final String[] LABELS = {"首页", "热门", "Lumina 同行", "Lumina 推荐", "私人地图"};

    /** 亮色文字：选中纯白、未选亮银灰（黑色任务栏上清晰可读） */
    private static final int COLOR_SELECTED = 0xFFFFFFFF;
    private static final int COLOR_NORMAL = 0xFFD2DEEC;

    private static final float BAR_TOP_DP = 36f;
    private static final float BAR_BOTTOM_GAP_DP = 0f;
    private static final float BAR_SIDE_DP = 0f;

    private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint textPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final RectF barRect = new RectF();
    private final RectF pillRect = new RectF();
    private final Path barPath = new Path();
    private final Path pillPath = new Path();
    private final Drawable[] icons = new Drawable[COUNT];

    private boolean privateVisible = false;
    private int selected = TAB_HOME;
    private int pressedIndex = -1;
    private int downIndex = -1;
    private int bottomInset = 0;
    private Listener listener;

    /** 背景深浅状态（保留接口；黑色任务栏固定使用亮色文字） */
    private boolean glassDark = false;
    private int glassSelInk = COLOR_SELECTED;
    private int glassNormInk = COLOR_NORMAL;

    /** 可见 Tab 数的动画值：4（未登录）↔ 5（登录后） */
    private float animCount = 4f;
    /** 选中药丸：滑动动画（pillFrom → 当前选中项中心，pillT 0..1） */
    private float pillFrom = Float.NaN;
    private float pillT = 1f;
    /** Lumina 球选中动画：0 未选中 → 1 选中 */
    private float luminaSel = 0f;

    private ValueAnimator countAnimator;
    private ValueAnimator pillAnimator;
    private ValueAnimator luminaAnimator;

    public AeroNavBar(Context context) {
        super(context);
        init();
    }

    private void init() {
        // 软件层：Paint.setShadowLayer 仅软件层生效
        setLayerType(View.LAYER_TYPE_SOFTWARE, null);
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

    /** 系统导航条高度（px）：玻璃条整体上移，避免被手势条遮挡 */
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
        countAnimator.setDuration(480);
        countAnimator.setInterpolator(new DecelerateInterpolator(1.5f));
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

    /** 磁贴（Metro）款式已下线：保留空实现兼容旧调用，导航固定为黑色 Vista 任务栏质感 */
    public void setTileTheme(boolean tile, int c1, int c2, boolean gradient) {
        invalidate();
    }

    /** 黑色任务栏固定使用亮色文字，深浅背景都保持高对比可读 */
    public void setGlassDark(boolean dark) {
        if (glassDark == dark) return;
        glassDark = dark;
        invalidate();
    }

    private static int alphaColor(int color, int alpha) {
        return (color & 0x00FFFFFF) | ((alpha & 0xFF) << 24);
    }

    /** 当前可见 Tab 数（4 或 5）。 */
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

    /** 第 i 个 Tab 的中心 x（依据 animCount 当前值，布局动画期间自然滑动）。 */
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
        pillAnimator.setDuration(320);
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
        luminaAnimator.setDuration(target > 0.5f ? 380 : 300);
        luminaAnimator.setInterpolator(target > 0.5f
                ? new OvershootInterpolator(1.35f) : new DecelerateInterpolator(1.6f));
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
        /* 黑色 Vista 任务栏：通栏贴底，直角无圆角 */
        barPath.reset();
        barPath.addRect(barRect, Path.Direction.CW);

        paint.setStyle(Paint.Style.FILL);
        paint.setShader(null);
        paint.clearShadowLayer();

        /* 1. 任务栏上方柔和投影：让黑色任务栏从页面内容中「浮」出来 */
        paint.setShader(new LinearGradient(0, barRect.top - dp(8f), 0, barRect.top,
                new int[]{0x00000000, 0x44000000}, null, Shader.TileMode.CLAMP));
        canvas.drawRect(barRect.left, barRect.top - dp(8f), barRect.right, barRect.top, paint);
        paint.setShader(null);

        /* 2. 黑曜玻璃底：上亮下深的黑色玻璃渐变（微透，保留质感同时保证文字对比度） */
        paint.setShader(new LinearGradient(
                barRect.left, barRect.top, barRect.left, barRect.bottom,
                new int[]{0xF22A3038, 0xF0181C22, 0xEE0C0F14, 0xEA07090C},
                new float[]{0f, 0.22f, 0.62f, 1f},
                Shader.TileMode.CLAMP));
        canvas.drawPath(barPath, paint);
        paint.setShader(null);

        /* 3. Vista 玻璃高光反射带：任务栏上半部的一道横向柔光 */
        canvas.save();
        canvas.clipRect(barRect.left, barRect.top, barRect.right, barRect.top + barRect.height() * 0.52f);
        paint.setShader(new LinearGradient(0, barRect.top, 0, barRect.top + barRect.height() * 0.52f,
                new int[]{0x52FFFFFF, 0x24FFFFFF, 0x08FFFFFF, 0x00FFFFFF},
                new float[]{0f, 0.28f, 0.72f, 1f},
                Shader.TileMode.CLAMP));
        canvas.drawRect(barRect, paint);
        paint.setShader(null);
        canvas.restore();

        /* 4. 顶部亮边 + 紧贴亮边的冷色柔光（Vista 任务栏标志性的亮顶边） */
        paint.setShader(new LinearGradient(0, barRect.top, 0, barRect.top + dp(6f),
                new int[]{0x66C4DCFF, 0x1FC4DCFF, 0x00C4DCFF},
                new float[]{0f, 0.45f, 1f}, Shader.TileMode.CLAMP));
        canvas.drawRect(barRect.left, barRect.top, barRect.right, barRect.top + dp(6f), paint);
        paint.setShader(null);
        paint.setColor(0xDDE9F1FF);
        canvas.drawRect(barRect.left, barRect.top, barRect.right, barRect.top + dp(1.1f), paint);
        /* 底边压一条极细暗线，收住整条任务栏 */
        paint.setColor(0x99000000);
        canvas.drawRect(barRect.left, barRect.bottom - dp(1f), barRect.right, barRect.bottom, paint);

        final float countF = Math.max(4f, Math.min(5f, animCount));
        final float pad = dp(6);
        final float itemW = (barRect.width() - pad * 2f) / countF;
        final float iconSize = dp(22);
        final float iconCy = barRect.top + barRect.height() * 0.40f;
        final float labelBase = barRect.bottom - dp(11.5f);
        final float lumSel = clamp01(luminaSel);

        /* 5. 选中项：Vista 玻璃高亮块（Lumina 同行选中时由球体表达，不画高亮块） */
        if (selected != TAB_LUMINA) {
            float targetCx = centerX(selected);
            float cx = Float.isNaN(pillFrom) ? targetCx
                    : pillFrom + (targetCx - pillFrom) * clamp01(pillT);
            float halfW = Math.min(itemW * 0.46f, dp(36));
            pillRect.set(cx - halfW, barRect.top + dp(7), cx + halfW, barRect.bottom - dp(7));
            float pr = dp(10f);
            pillPath.reset();
            pillPath.addRoundRect(pillRect, pr, pr, Path.Direction.CW);

            /* 高亮块底部暗影 */
            canvas.save();
            canvas.translate(0, dp(1.4f));
            paint.setColor(0x66000000);
            canvas.drawPath(pillPath, paint);
            canvas.restore();

            /* 高亮块：半透明玻璃亮面 */
            paint.setShader(new LinearGradient(
                    pillRect.left, pillRect.top, pillRect.left, pillRect.bottom,
                    new int[]{0x4DFFFFFF, 0x22FFFFFF, 0x12FFFFFF},
                    new float[]{0f, 0.5f, 1f}, Shader.TileMode.CLAMP));
            canvas.drawPath(pillPath, paint);
            paint.setShader(null);

            /* 高亮块描边 + 顶部内高光 */
            paint.setStyle(Paint.Style.STROKE);
            paint.setStrokeWidth(dp(1f));
            paint.setColor(0x66FFFFFF);
            canvas.drawPath(pillPath, paint);
            paint.setStyle(Paint.Style.FILL);
            canvas.save();
            canvas.clipRect(pillRect.left, pillRect.top, pillRect.right, pillRect.top + dp(1.4f));
            paint.setStyle(Paint.Style.STROKE);
            paint.setStrokeWidth(dp(1.2f));
            paint.setColor(0xCCFFFFFF);
            canvas.drawPath(pillPath, paint);
            canvas.restore();
            paint.setStyle(Paint.Style.FILL);
        }

        /* 6. 普通 Tab（图标 + 亮色文案）；Lumina 同行在球体处单独绘制 */
        for (int i = 0; i < COUNT; i++) {
            if (i == TAB_LUMINA) continue;
            float tabAlpha = 1f;
            if (i == TAB_PRIVATE) tabAlpha = clamp01(countF - 4f);
            if (tabAlpha <= 0.01f) continue;

            float cx = centerX(i);
            boolean sel = i == selected;
            boolean active = sel || pressedIndex == i;
            int color = active ? glassSelInk : glassNormInk;

            int save = -1;
            if (tabAlpha < 0.999f) {
                save = canvas.saveLayerAlpha(0, 0, w, h, Math.round(tabAlpha * 255f));
            }
            // 按压光斑反馈
            if (pressedIndex == i) {
                paint.setStyle(Paint.Style.FILL);
                paint.setColor(0x38FFFFFF);
                canvas.drawCircle(cx, iconCy, dp(20), paint);
            }
            drawIcon(canvas, icons[i], cx, iconCy, iconSize, color, 255);
            drawLabel(canvas, LABELS[i], cx, labelBase, itemW, color, sel);
            if (save >= 0) canvas.restoreToCount(save);
        }

        /* 7. Lumina 同行：突出的玻璃球 */
        drawLuminaOrb(canvas, itemW, labelBase, lumSel);

        paint.setShader(null);
        paint.setStyle(Paint.Style.FILL);
        paint.setAlpha(255);
    }

    private void drawLuminaOrb(Canvas canvas, float itemW, float labelBase, float t) {
        final float cx = centerX(TAB_LUMINA);
        final float baseCy = barRect.top + dp(3f);
        // 过冲动画允许 t 略大于 1，做出轻微弹起
        final float tt = Math.max(0f, Math.min(1.12f, luminaSel));
        final float cy = baseCy - dp(2.2f) * t;
        final float R = dp(25f) + dp(2.6f) * t + dp(1.2f) * Math.max(0f, tt - 1f);

        paint.setStyle(Paint.Style.FILL);

        /* 光晕：选中时更强的蓝色辉光 */
        int a0 = Math.round(0x3C + 0x4C * t);
        int a1 = Math.round(0x1E + 0x24 * t);
        paint.setShader(new RadialGradient(cx, cy, R + dp(17f),
                new int[]{(a0 << 24) | 0x5AA8FF, (a1 << 24) | 0x5AA8FF, 0x005AA8FF},
                new float[]{0.54f, 0.80f, 1f}, Shader.TileMode.CLAMP));
        canvas.drawCircle(cx, cy, R + dp(17f), paint);
        paint.setShader(null);

        /* 球体投影 */
        paint.setColor(0xFF2E86E0);
        paint.setShadowLayer(dp(9f), 0, dp(5f), 0x661F5FA8);
        canvas.drawCircle(cx, cy, R, paint);
        paint.clearShadowLayer();

        /* 球体渐变（左上亮 → 右下深） */
        paint.setShader(new LinearGradient(cx - R * 0.55f, cy - R, cx + R * 0.75f, cy + R,
                new int[]{0xFF9BE2FF, 0xFF3FA5F2, 0xFF1B62C4, 0xFF134C9E},
                new float[]{0f, 0.36f, 0.76f, 1f}, Shader.TileMode.CLAMP));
        canvas.drawCircle(cx, cy, R, paint);
        paint.setShader(null);

        /* 未选中时罩一层淡白，让球体稍微「退后」 */
        float dim = 1f - t;
        if (dim > 0.01f) {
            paint.setColor((Math.round(0x4A * dim) << 24) | 0xFFFFFF);
            canvas.drawCircle(cx, cy, R, paint);
        }

        /* 玻璃反光：左上方柔和高光 */
        paint.setShader(new RadialGradient(cx - R * 0.34f, cy - R * 0.50f, R * 0.95f,
                new int[]{0x88FFFFFF, 0x26FFFFFF, 0x00FFFFFF},
                new float[]{0f, 0.5f, 1f}, Shader.TileMode.CLAMP));
        canvas.drawCircle(cx, cy, R, paint);
        paint.setShader(null);

        /* 玻璃描边 */
        paint.setStyle(Paint.Style.STROKE);
        paint.setStrokeWidth(dp(1.2f));
        int strokeA = Math.round(0x70 + 0x46 * t);
        paint.setColor((strokeA << 24) | 0xFFFFFF);
        canvas.drawCircle(cx, cy, R - dp(0.6f), paint);
        paint.setStyle(Paint.Style.FILL);

        /* 球内图标 */
        drawIcon(canvas, icons[TAB_LUMINA], cx, cy, dp(23f) + dp(2f) * t, 0xFFFFFFFF,
                Math.round(255 * (0.86f + 0.14f * t)));

        /* 球下标签 */
        boolean sel = selected == TAB_LUMINA;
        int labelColor = (sel || pressedIndex == TAB_LUMINA) ? glassSelInk : glassNormInk;
        drawLabel(canvas, LABELS[TAB_LUMINA], cx, labelBase, itemW, labelColor, sel);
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

    private void drawLabel(Canvas canvas, String label, float cx, float baseY, float itemW, int color, boolean bold) {
        textPaint.setColor(color);
        textPaint.setTypeface(bold ? Typeface.DEFAULT_BOLD : Typeface.DEFAULT);
        float ts = sp(9.4f);
        textPaint.setTextSize(ts);
        float maxW = itemW - dp(3);
        float tw = textPaint.measureText(label);
        if (tw > maxW && tw > 0) {
            textPaint.setTextSize(ts * maxW / tw);
        }
        canvas.drawText(label, cx, baseY, textPaint);
    }

    /* ---------------- 触摸：球体优先、按压反馈 ---------------- */

    private int hitIndex(float x, float y) {
        if (getWidth() <= 0) return -1;
        layoutGeom();
        if (barRect.width() <= 0) return -1;
        /* 凸出球体优先（位于导航条上方，半径外扩提升可点范围） */
        float orbCx = centerX(TAB_LUMINA);
        float orbCy = barRect.top + dp(3f);
        float orbR = dp(25f) + dp(10f);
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
