package com.jfredeluxe.uncooked;

import android.app.Activity;
import android.content.res.ColorStateList;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.WindowManager;
import android.widget.ImageButton;
import android.widget.LinearLayout;

import java.lang.ref.WeakReference;

/** The full-screen "Lyra is calling" screen, shown over the lock screen. */
public class IncomingCallActivity extends Activity {
    private static WeakReference<IncomingCallActivity> current = new WeakReference<>(null);
    private final Handler handler = new Handler(Looper.getMainLooper());

    static void dismiss() {
        IncomingCallActivity open = current.get();
        if (open != null) open.runOnUiThread(open::finishAndRemoveTask);
    }

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        current = new WeakReference<>(this);
        setShowWhenLocked(true);
        setTurnScreenOn(true);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        String id = Calls.cleanId(getIntent().getStringExtra(Calls.EXTRA_ID));
        String reason = getIntent().getStringExtra(Calls.EXTRA_REASON);
        if (id == null) {
            finish();
            return;
        }

        LinearLayout screen = Ui.column(this);
        screen.setBackground(Ui.backdrop(this));
        int side = Ui.dp(this, 24);
        screen.setPadding(side, Ui.dp(this, 72), side, Ui.dp(this, 56));
        screen.setOnApplyWindowInsetsListener((view, insets) -> {
            // Stay clear of the camera cutout and the navigation bar.
            view.setPadding(side, Ui.dp(this, 48) + insets.getSystemWindowInsetTop(),
                    side, Ui.dp(this, 32) + insets.getSystemWindowInsetBottom());
            return insets;
        });
        screen.addView(Ui.label(this, "Lyra", 44, Ui.text(this)));
        screen.addView(Ui.label(this, "is calling you", 17, Ui.muted(this)));
        screen.addView(Ui.mark(this), sized(232, 232, 36));
        screen.addView(Ui.label(this, reason == null || reason.isEmpty() ? "" : "About " + reason, 17, Ui.muted(this)), Ui.row(this, 24));
        screen.addView(new android.view.View(this), new LinearLayout.LayoutParams(1, 0, 1));

        LinearLayout buttons = new LinearLayout(this);
        buttons.setGravity(Gravity.CENTER);
        buttons.addView(round("Decline", 0xFFE5394F, 135, () -> {
            Calls.decline(this, id, null);
            finishAndRemoveTask();
        }));
        buttons.addView(round("Answer", 0xFF1FAE5B, 0, () -> {
            Calls.stopRinging(this);
            startActivity(Calls.answerIntent(this, id));
            finishAndRemoveTask();
        }));
        screen.addView(buttons, Ui.row(this, 0));
        setContentView(screen);

        handler.postDelayed(this::finishAndRemoveTask, Calls.RING_MS);
    }

    private LinearLayout.LayoutParams sized(int width, int height, int top) {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(Ui.dp(this, width), Ui.dp(this, height));
        params.topMargin = Ui.dp(this, top);
        return params;
    }

    private LinearLayout round(String label, int color, int turn, Runnable action) {
        ImageButton button = new ImageButton(this);
        button.setImageResource(R.drawable.ic_call);
        button.setRotation(turn);
        button.setContentDescription(label);
        GradientDrawable circle = new GradientDrawable();
        circle.setShape(GradientDrawable.OVAL);
        circle.setColor(color);
        button.setBackground(new RippleDrawable(ColorStateList.valueOf(0x55FFFFFF), circle, null));
        button.setOnClickListener(view -> action.run());

        LinearLayout holder = Ui.column(this);
        holder.addView(button, new LinearLayout.LayoutParams(Ui.dp(this, 72), Ui.dp(this, 72)));
        holder.addView(Ui.label(this, label, 14, Ui.text(this)), Ui.row(this, 8));
        holder.setLayoutParams(new LinearLayout.LayoutParams(0, -2, 1));
        return holder;
    }

    @Override
    protected void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        super.onDestroy();
    }
}
