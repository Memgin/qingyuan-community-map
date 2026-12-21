package com.qingyuan.communitymap;

import android.animation.Animator;
import android.animation.AnimatorListenerAdapter;
import android.animation.ValueAnimator;
import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.RadialGradient;
import android.graphics.Shader;
import android.view.View;
import android.view.animation.AccelerateDecelerateInterpolator;

/**
 * 底部 Tab 切换过渡：两道白色斜细光线，一道自上而下、一道自下而上，
 * 在屏幕中线相向合拢（上下一合）后柔和淡出。
 *
 * 动画由 {@link #sweep()} 立即启动，与 Tab 内容加载同时进行、互不等待；
 * 该层全程不拦截触摸、不参与无障碍聚焦，动画结束自动停止绘制。
 */
public class LightSweepView extends View {

    /** 过渡时长（ms）：与 Tab 内容并行播放，不需要等页面加载完 */
    private static final long DURATION = 520L;
    /** 斜线纵向落差占屏高的比例（配合屏幕宽高约 20° 倾角） */
    private static final float SLOPE_K = 0.17f;
    /** 上光线起点（屏幕上方屏外）/ 下光线起点（屏幕下方屏外） */
    private static final float OFF_TOP = -0.22f;
    private static final float OFF_BOTTOM = 1.22f;
    /** 合拢中线（屏幕高度比例） */
    private static final float MID_K = 0.5f;

    private final Paint corePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint haloPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint sparkPaint = new Paint(Paint.ANTI_ALIAS_FLAG);

    private ValueAnimator animator;
    private boolean running = false;
    private float progress = 1f;

    public LightSweepView(Context context) {
        super(context);
        setClickable(false);
        setFocusable(false);
        setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
        setWillNotDraw(false);
        corePaint.setStyle(Paint.Style.STROKE);
        corePaint.setStrokeCap(Paint.Cap.ROUND);
        haloPaint.setStyle(Paint.Style.STROKE);
        haloPaint.setStrokeCap(Paint.Cap.ROUND);
        sparkPaint.setStyle(Paint.Style.FILL);
    }

    /** 启动一次「双斜光线上下一合」过渡（切换底部 Tab 时与内容加载同步调用） */
    public void sweep() {
        if (getWidth() <= 0 || getHeight() <= 0) return;
        if (animator != null) animator.cancel();
        running = true;
        progress = 0f;
        invalidate();
        animator = ValueAnimator.ofFloat(0f, 1f);
        animator.setDuration(DURATION);
        animator.setInterpolator(new AccelerateDecelerateInterpolator());
        animator.addUpdateListener(new ValueAnimator.AnimatorUpdateListener() {
            @Override public void onAnimationUpdate(ValueAnimator animation) {
                progress = (Float) animation.getAnimatedValue();
                invalidate();
            }
        });
        animator.addListener(new AnimatorListenerAdapter() {
            @Override public void onAnimationEnd(Animator animation) {
                if (animation != animator) return;
                running = false;
                progress = 1f;
                invalidate();
            }
        });
        animator.start();
    }

    @Override
    @android.annotation.SuppressLint("DrawAllocation")
    protected void onDraw(Canvas canvas) {
        // 渐变着色器随动画进度变化（每帧重建），仅在一次 520ms 过渡期间绘制，属有意为之
        if (!running || getWidth() <= 0 || getHeight() <= 0) return;
        final float w = getWidth();
        final float h = getHeight();
        final float t = Math.max(0f, Math.min(1f, progress));
        final float density = getResources().getDisplayMetrics().density;

        // 包络：快速淡入 → 保持 → 合拢后淡出
        final float alpha;
        if (t < 0.16f) alpha = t / 0.16f;
        else if (t > 0.72f) alpha = Math.max(0f, 1f - (t - 0.72f) / 0.28f);
        else alpha = 1f;
        if (alpha <= 0.004f) return;

        // 两条斜线的中心高度：上光线自屏外下扫到中线，下光线自屏外上扫到中线 → 在 t=1 合拢
        final float topY = h * (OFF_TOP + (MID_K - OFF_TOP) * t);
        final float bottomY = h * (OFF_BOTTOM - (OFF_BOTTOM - MID_K) * t);
        final float slope = h * SLOPE_K;
        final float coreW = 2.1f * density;
        final float coreHiW = 1.0f * density;
        final float haloW = 9.5f * density;

        // 合拢瞬间的中线柔光
        if (t > 0.60f) {
            final float k = (t - 0.60f) / 0.40f;
            final float radius = w * (0.10f + 0.16f * k);
            final int glow = (int) (Math.min(1f, k * 1.6f) * 62f * alpha);
            RadialGradient rg = new RadialGradient(w * 0.5f, h * MID_K, radius,
                    new int[]{ Color.argb(glow, 255, 255, 255), Color.argb(0, 255, 255, 255) },
                    new float[]{ 0f, 1f }, Shader.TileMode.CLAMP);
            sparkPaint.setShader(rg);
            canvas.drawCircle(w * 0.5f, h * MID_K, radius, sparkPaint);
        }

        drawBeam(canvas, w, topY, slope, alpha, coreW, coreHiW, haloW);
        drawBeam(canvas, w, bottomY, slope, alpha, coreW, coreHiW, haloW);
    }

    /** 画一道斜细光线：光晕 + 两端淡出中段最亮的光线本体 + 细线芯高光 */
    private void drawBeam(Canvas canvas, float w, float lineY, float slope,
                          float alpha, float coreW, float coreHiW, float haloW) {
        final float x0 = 0f, y0 = lineY - slope * 0.5f;
        final float x1 = w, y1 = lineY + slope * 0.5f;

        // 柔光晕
        haloPaint.setStrokeWidth(haloW);
        haloPaint.setShader(null);
        haloPaint.setColor(Color.argb((int) (44f * alpha), 255, 255, 255));
        canvas.drawLine(x0, y0, x1, y1, haloPaint);

        // 线体：沿斜线方向的线性渐变，中段最亮、两端淡出
        int c0 = Color.argb(0, 255, 255, 255);
        int cm = Color.argb((int) (252f * alpha), 255, 255, 255);
        int cs = Color.argb((int) (214f * alpha), 255, 255, 255);
        LinearGradient lg = new LinearGradient(x0, y0, x1, y1,
                new int[]{ c0, cs, cm, cs, c0 },
                new float[]{ 0f, 0.22f, 0.5f, 0.78f, 1f }, Shader.TileMode.CLAMP);
        corePaint.setStrokeWidth(coreW);
        corePaint.setShader(lg);
        canvas.drawLine(x0, y0, x1, y1, corePaint);

        // 线芯高光（更细更亮，贴近白）
        LinearGradient hi = new LinearGradient(x0, y0, x1, y1,
                new int[]{ c0, Color.argb((int) (230f * alpha), 255, 255, 255), c0 },
                new float[]{ 0.12f, 0.5f, 0.88f }, Shader.TileMode.CLAMP);
        corePaint.setStrokeWidth(coreHiW);
        corePaint.setShader(hi);
        canvas.drawLine(x0, y0, x1, y1, corePaint);
    }

    @Override
    protected void onDetachedFromWindow() {
        if (animator != null) {
            animator.cancel();
            animator = null;
        }
        running = false;
        super.onDetachedFromWindow();
    }
}
