package com.jfredeluxe.uncooked;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Person;
import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.os.Build;
import android.util.Log;

import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.nio.charset.StandardCharsets;

/** The notifications that make a phone ring, and the buttons on them. */
final class Calls {
    static final String CHANNEL_CALLS = "calls";
    static final String CHANNEL_LISTENING = "listening";
    static final String CHANNEL_MISSED = "missed";
    static final String CHANNEL_REMINDERS = "reminders";
    static final String EXTRA_ID = "answer";
    static final String EXTRA_REASON = "reason";
    static final int NOTE_LISTENING = 1;
    static final int NOTE_CALL = 2;
    static final int NOTE_MISSED = 3;
    static final long RING_MS = 46_000;

    private Calls() {}

    static void createChannels(Context context) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        NotificationChannel calls = new NotificationChannel(CHANNEL_CALLS, "Calls from Lyra", NotificationManager.IMPORTANCE_HIGH);
        calls.setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE), new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build());
        calls.enableVibration(true);
        calls.setVibrationPattern(new long[]{0, 900, 700, 900, 700});
        calls.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        manager.createNotificationChannel(calls);

        NotificationChannel listening = new NotificationChannel(CHANNEL_LISTENING, "Waiting for calls", NotificationManager.IMPORTANCE_MIN);
        listening.setShowBadge(false);
        manager.createNotificationChannel(listening);

        manager.createNotificationChannel(new NotificationChannel(CHANNEL_MISSED, "Missed calls", NotificationManager.IMPORTANCE_DEFAULT));
        manager.createNotificationChannel(new NotificationChannel(CHANNEL_REMINDERS, "Reminders", NotificationManager.IMPORTANCE_HIGH));
    }

    /** Only ids the server could have made are passed on to the page or the address. */
    static String cleanId(String id) {
        return id != null && id.matches("[A-Za-z0-9_-]{1,64}") ? id : null;
    }

    private static PendingIntent activity(Context context, int code, Intent intent) {
        return PendingIntent.getActivity(context, code, intent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    static Intent answerIntent(Context context, String id) {
        return new Intent(context, MainActivity.class)
                .putExtra(EXTRA_ID, id)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
    }

    private static PendingIntent declineIntent(Context context, String id) {
        Intent intent = new Intent(context, CallReceiver.class).setAction(CallReceiver.DECLINE).putExtra(EXTRA_ID, id);
        return PendingIntent.getBroadcast(context, 20, intent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    static void ring(Context context, String id, String reason) {
        createChannels(context);
        Intent full = new Intent(context, IncomingCallActivity.class)
                .putExtra(EXTRA_ID, id)
                .putExtra(EXTRA_REASON, reason)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_NO_USER_ACTION);
        PendingIntent screen = activity(context, 21, full);
        PendingIntent answer = activity(context, 22, answerIntent(context, id));
        PendingIntent decline = declineIntent(context, id);
        NotificationManager manager = context.getSystemService(NotificationManager.class);

        Notification.Builder builder = base(context, reason, screen);
        if (Build.VERSION.SDK_INT >= 31) {
            builder.setStyle(Notification.CallStyle.forIncomingCall(
                    new Person.Builder().setName("Lyra").setImportant(true).build(), decline, answer));
        } else {
            addButtons(builder, decline, answer);
        }
        try {
            post(manager, builder.build());
        } catch (RuntimeException refused) {
            // Some phones refuse the call style; plain buttons still ring.
            Log.w("Uncooked", "Call style refused", refused);
            Notification.Builder plain = base(context, reason, screen);
            addButtons(plain, decline, answer);
            post(manager, plain.build());
        }
    }

    private static Notification.Builder base(Context context, String reason, PendingIntent screen) {
        return new Notification.Builder(context, CHANNEL_CALLS)
                .setSmallIcon(R.drawable.ic_stat)
                .setColor(0xFF7C4DFF)
                .setContentTitle("Lyra is calling")
                .setContentText(reason.isEmpty() ? "Tap to pick up" : "About " + reason)
                .setCategory(Notification.CATEGORY_CALL)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setOngoing(true)
                .setTimeoutAfter(RING_MS)
                .setContentIntent(screen)
                .setFullScreenIntent(screen, true);
    }

    private static void addButtons(Notification.Builder builder, PendingIntent decline, PendingIntent answer) {
        builder.addAction(new Notification.Action.Builder(null, "Decline", decline).build());
        builder.addAction(new Notification.Action.Builder(null, "Answer", answer).build());
    }

    private static void post(NotificationManager manager, Notification note) {
        note.flags |= Notification.FLAG_INSISTENT; // keep ringing until dealt with
        manager.notify(NOTE_CALL, note);
    }

    static void stopRinging(Context context) {
        context.getSystemService(NotificationManager.class).cancel(NOTE_CALL);
        IncomingCallActivity.dismiss();
    }

    static void missed(Context context, String reason) {
        createChannels(context);
        Notification note = new Notification.Builder(context, CHANNEL_MISSED)
                .setSmallIcon(R.drawable.ic_stat)
                .setColor(0xFF7C4DFF)
                .setContentTitle("Missed call from Lyra")
                .setContentText(reason.isEmpty() ? "Tap to open" : "About " + reason)
                .setCategory(Notification.CATEGORY_MISSED_CALL)
                .setAutoCancel(true)
                .setContentIntent(activity(context, 23, new Intent(context, MainActivity.class)))
                .build();
        context.getSystemService(NotificationManager.class).notify(NOTE_MISSED, note);
    }

    /** Tells the server the call was turned down. Runs off the main thread. */
    static void decline(Context context, String id, Runnable done) {
        stopRinging(context);
        Context app = context.getApplicationContext();
        String url = Server.url(app);
        String cookie = Server.cookie(app);
        new Thread(() -> {
            try {
                if (url != null && cleanId(id) != null) {
                    HttpURLConnection connection = Server.open(url + "/api/calls/" + id + "/decline", "POST", cookie, 10_000);
                    // Without this Android labels an empty POST as a web form, which the server refuses.
                    connection.setRequestProperty("Content-Type", "application/json");
                    connection.setDoOutput(true);
                    try (OutputStream body = connection.getOutputStream()) {
                        body.write("{}".getBytes(StandardCharsets.UTF_8));
                    }
                    int status = Server.read(connection).status;
                    if (status != 200) Log.w("Uncooked", "Decline was refused: " + status);
                }
            } catch (Exception failure) {
                Log.w("Uncooked", "Could not decline", failure);
            } finally {
                if (done != null) done.run();
            }
        }).start();
    }
}
