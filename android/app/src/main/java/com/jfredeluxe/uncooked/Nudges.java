package com.jfredeluxe.uncooked;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.HashSet;
import java.util.Set;

/** The buzz for something coming due. */
final class Nudges {
    private static final int NOTE = 4;

    private Nudges() {}

    /**
     * Shows each reminder not seen before. With the app on screen the chat
     * already says it, so those are only marked as seen.
     */
    static void show(Context context, JSONArray nudges, boolean onScreen) {
        SharedPreferences prefs = Server.prefs(context);
        Set<String> seen = prefs.getStringSet("nudges", null);
        Set<String> current = new HashSet<>();
        // The server lists the newest first; post oldest first so the newest ends up on top.
        for (int i = nudges.length() - 1; i >= 0; i--) {
            JSONObject nudge = nudges.optJSONObject(i);
            String id = nudge == null ? null : Calls.cleanId(nudge.optString("id"));
            if (id == null) continue;
            current.add(id);
            // The very first look only takes note, so turning this on does not replay the day.
            if (seen == null || seen.contains(id) || onScreen) continue;
            post(context, id, nudge.optString("title"), nudge.optString("body"));
        }
        prefs.edit().putStringSet("nudges", current).apply();
    }

    private static void post(Context context, String id, String title, String body) {
        Calls.createChannels(context);
        PendingIntent open = PendingIntent.getActivity(context, 24, new Intent(context, MainActivity.class),
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification note = new Notification.Builder(context, Calls.CHANNEL_REMINDERS)
                .setSmallIcon(R.drawable.ic_stat)
                .setColor(0xFF7C4DFF)
                .setContentTitle(title)
                .setContentText(body)
                .setCategory(Notification.CATEGORY_REMINDER)
                .setAutoCancel(true)
                .setContentIntent(open)
                .build();
        context.getSystemService(NotificationManager.class).notify(id, NOTE, note);
    }
}
