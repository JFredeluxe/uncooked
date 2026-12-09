package com.jfredeluxe.uncooked;

import android.content.Context;
import android.content.res.ColorStateList;
import android.graphics.Canvas;
import android.graphics.ColorFilter;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.PixelFormat;
import android.graphics.RadialGradient;
import android.graphics.Rect;
import android.graphics.Shader;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

/** The few native screens, drawn to match the app: a black-and-white sky, glass, and the Lyra constellation. */
final class Ui {
    // Lyra's stars (x, y, radius) on a 100 x 100 grid, the same as the web app.
    private static final float[][] STARS = {
            {63, 17, 6.2f}, {81, 27, 3f}, {57, 40, 3.4f}, {38, 49, 3.2f}, {24, 83, 3.8f}, {44, 75, 3.4f}};

    private Ui() {}

    static int dp(Context context, float value) {
        return Math.round(value * context.getResources().getDisplayMetrics().density);
    }

    static int bg(Context context) {
        return context.getColor(R.color.bg);
    }

    static int text(Context context) {
        return context.getColor(R.color.text);
    }

    static int muted(Context context) {
        return context.getColor(R.color.muted);
    }

    private static void constellation(Canvas canvas, Paint paint, float left, float top, float size, int color, float starScale) {
        float k = size / 100f;
        Path lines = new Path();
        float[][] s = STARS;
        lines.moveTo(left + s[0][0] * k, top + s[0][1] * k);
        for (int i : new int[]{1, 2, 0}) lines.lineTo(left + s[i][0] * k, top + s[i][1] * k);
        lines.moveTo(left + s[2][0] * k, top + s[2][1] * k);
        for (int i : new int[]{3, 4, 5, 2}) lines.lineTo(left + s[i][0] * k, top + s[i][1] * k);
        paint.setShader(null);
        paint.setColor(color);
        int alpha = paint.getAlpha();
        paint.setStyle(Paint.Style.STROKE);
        paint.setStrokeWidth(1.4f * k);
        paint.setAlpha(Math.round(alpha * 0.6f));
        canvas.drawPath(lines, paint);
        paint.setStyle(Paint.Style.FILL);
        paint.setAlpha(alpha);
        for (float[] star : s) canvas.drawCircle(left + star[0] * k, top + star[1] * k, star[2] * k * starScale, paint);
    }

    /** The wallpaper behind every native screen. */
    static Drawable backdrop(Context context) {
        final int top = context.getColor(R.color.sky_top);
        final int middle = context.getColor(R.color.sky_middle);
        final int low = context.getColor(R.color.sky_low);
        final int base = bg(context);
        final int star = context.getColor(R.color.star);
        return new Drawable() {
            private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);

            @Override
            public void draw(Canvas canvas) {
                Rect box = getBounds();
                float w = box.width();
                float h = box.height();
                paint.setStyle(Paint.Style.FILL);
                paint.setColor(0xFF000000);
                // The very edges stay the plain colour, so the status and navigation bars blend in.
                paint.setShader(new LinearGradient(0, 0, 0, h, new int[]{base, middle, middle, base},
                        new float[]{0f, 0.22f, 0.82f, 1f}, Shader.TileMode.CLAMP));
                canvas.drawRect(box, paint);
                paint.setShader(new RadialGradient(w, h * 0.1f, Math.max(w, h) * 0.55f, top, top & 0x00FFFFFF, Shader.TileMode.CLAMP));
                canvas.drawRect(box, paint);
                paint.setShader(new RadialGradient(0, h * 0.84f, Math.max(w, h) * 0.5f, low, low & 0x00FFFFFF, Shader.TileMode.CLAMP));
                canvas.drawRect(box, paint);
                float size = Math.min(w, h) * 0.62f;
                constellation(canvas, paint, w - size * 0.86f, h * 0.04f, size, star, 0.55f);
            }

            @Override
            public void setAlpha(int alpha) {}

            @Override
            public void setColorFilter(ColorFilter filter) {}

            @Override
            public int getOpacity() {
                return PixelFormat.OPAQUE;
            }
        };
    }

    static LinearLayout column(Context context) {
        LinearLayout column = new LinearLayout(context);
        column.setOrientation(LinearLayout.VERTICAL);
        column.setGravity(Gravity.CENTER_HORIZONTAL);
        return column;
    }

    /** A rounded pane that looks like a sheet of glass. */
    static GradientDrawable glass(Context context, float radiusDp) {
        GradientDrawable shape = new GradientDrawable();
        shape.setCornerRadius(dp(context, radiusDp));
        shape.setColor(context.getColor(R.color.glass));
        shape.setStroke(dp(context, 1), context.getColor(R.color.glass_edge));
        return shape;
    }

    static TextView label(Context context, String value, float size, int color) {
        TextView view = new TextView(context);
        view.setText(value);
        view.setTextSize(size);
        view.setTextColor(color);
        view.setGravity(Gravity.CENTER);
        return view;
    }

    static Button button(Context context, String label, boolean primary) {
        Button button = new Button(context);
        button.setText(label);
        button.setAllCaps(false);
        button.setTextSize(16);
        button.setTextColor(primary ? context.getColor(R.color.on_accent) : text(context));
        button.setStateListAnimator(null);
        GradientDrawable shape = glass(context, 27);
        if (primary) shape.setColor(context.getColor(R.color.accent));
        button.setBackground(new RippleDrawable(ColorStateList.valueOf(context.getColor(R.color.ripple)), shape, null));
        button.setMinHeight(dp(context, 54));
        return button;
    }

    static LinearLayout.LayoutParams row(Context context, int topDp) {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(-1, -2);
        params.topMargin = dp(context, topDp);
        return params;
    }

    /** Lyra's picture: her constellation on a black disc (white in dark mode). */
    static View mark(Context context) {
        return new View(context) {
            private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);

            @Override
            protected void onDraw(Canvas canvas) {
                float size = Math.min(getWidth(), getHeight());
                float x = getWidth() / 2f;
                float y = getHeight() / 2f;
                float r = size * 0.4f;
                paint.setStyle(Paint.Style.FILL);
                paint.setColor(0xFF000000);
                int glow = getContext().getColor(R.color.mark_glow);
                paint.setShader(new RadialGradient(x, y, size / 2f,
                        new int[]{glow, glow & 0x00FFFFFF}, new float[]{0.7f, 1f}, Shader.TileMode.CLAMP));
                canvas.drawCircle(x, y, size / 2f, paint);
                paint.setShader(new RadialGradient(x - r * 0.36f, y - r * 0.48f, r * 1.75f,
                        new int[]{getContext().getColor(R.color.mark_a), getContext().getColor(R.color.mark_b), getContext().getColor(R.color.mark_c)}, new float[]{0f, 0.56f, 1f}, Shader.TileMode.CLAMP));
                canvas.drawCircle(x, y, r, paint);
                float art = r * 1.52f;
                constellation(canvas, paint, x - art * 0.53f, y - art / 2f, art, getContext().getColor(R.color.mark_glyph), 1f);
            }
        };
    }
}
