package com.jfredeluxe.uncooked;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.RadialGradient;
import android.graphics.Shader;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.content.res.ColorStateList;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

/** The few native screens, drawn to match the app's purple glass. */
final class Ui {
    static final int INK = 0xFF121020;
    static final int TEXT = 0xFFF4F1FF;
    static final int MUTED = 0xFFB8AEDC;
    static final int VIOLET = 0xFF7C4DFF;

    private Ui() {}

    static int dp(Context context, float value) {
        return Math.round(value * context.getResources().getDisplayMetrics().density);
    }

    static GradientDrawable backdrop() {
        return new GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM, new int[]{0xFF2C1D55, 0xFF1D1638, INK});
    }

    static LinearLayout column(Context context) {
        LinearLayout column = new LinearLayout(context);
        column.setOrientation(LinearLayout.VERTICAL);
        column.setGravity(Gravity.CENTER_HORIZONTAL);
        return column;
    }

    static TextView text(Context context, String value, float size, int color) {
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
        button.setTextColor(TEXT);
        button.setStateListAnimator(null);
        GradientDrawable shape = new GradientDrawable();
        shape.setCornerRadius(dp(context, 16));
        shape.setColor(primary ? VIOLET : 0x1FFFFFFF);
        button.setBackground(new RippleDrawable(ColorStateList.valueOf(0x40FFFFFF), shape, null));
        button.setMinHeight(dp(context, 52));
        return button;
    }

    static LinearLayout.LayoutParams row(Context context, int topDp) {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(-1, -2);
        params.topMargin = dp(context, topDp);
        return params;
    }

    static View orb(Context context) {
        return new View(context) {
            private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);

            @Override
            protected void onDraw(Canvas canvas) {
                float size = Math.min(getWidth(), getHeight());
                float x = getWidth() / 2f;
                float y = getHeight() / 2f;
                float r = size * 0.4f;
                paint.setShader(new RadialGradient(x, y, size / 2f,
                        new int[]{0xC08C5AFF, 0x008C5AFF}, new float[]{0.6f, 1f}, Shader.TileMode.CLAMP));
                canvas.drawCircle(x, y, size / 2f, paint);
                paint.setShader(new RadialGradient(x - r * 0.36f, y - r * 0.44f, r * 1.64f,
                        new int[]{0xFFE9DDFF, 0xFF9A6BFF, 0xFF2A1663, 0xFF6D3BEA, 0xFFC4A5FF},
                        new float[]{0f, 0.22f, 0.56f, 0.82f, 1f}, Shader.TileMode.CLAMP));
                canvas.drawCircle(x, y, r, paint);
                paint.setShader(null);
                paint.setColor(Color.TRANSPARENT);
            }
        };
    }
}
