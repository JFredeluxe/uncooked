package com.jfredeluxe.uncooked;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;

/**
 * Where the home screen shortcuts land. It is not exported, so another app
 * cannot use it to start a call behind the user's back.
 */
public class ShortcutActivity extends Activity {
    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        Uri data = getIntent().getData();
        String action = data == null ? null : data.getLastPathSegment();
        if ("call".equals(action) || "focus".equals(action) || "list".equals(action)) {
            MainActivity.shortcut = action;
        }
        startActivity(new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        finish();
    }
}
