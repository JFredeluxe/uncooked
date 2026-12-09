package com.jfredeluxe.uncooked;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.net.HttpURLConnection;
import java.net.URLEncoder;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;

/**
 * Holds a request open to the user's server so the phone can ring the moment
 * Lyra calls, and buzz for reminders. No third-party push service is involved.
 */
public class CallService extends Service {
    private static final String POKE = "poke";
    private static final String TAG = "Uncooked";

    private final Object pause = new Object();
    private final Handler main = new Handler(Looper.getMainLooper());
    private volatile boolean running;
    private volatile boolean restart;
    private volatile HttpURLConnection inFlight;
    private Thread loop;
    private ConnectivityManager.NetworkCallback network;
    private static volatile CallService instance;
    /** The server's last word on what is ringing. Main thread only. */
    private JSONObject latest;

    /** The call currently ringing on this phone. Touched on the main thread only. */
    private String rungId;
    private String rungReason = "";
    private long rungAt;

    /** Starts or stops the service to match the user's choice. */
    static void sync(Context context) {
        Intent intent = new Intent(context, CallService.class);
        if (Server.ringing(context) && Server.url(context) != null) start(context, intent);
        else context.stopService(intent);
    }

    /** Asks the service to check with the server right now. */
    static void poke(Context context) {
        if (!Server.ringing(context) || Server.url(context) == null) return;
        start(context, new Intent(context, CallService.class).setAction(POKE));
    }

    /**
     * The app just came to the front or was put away, so decide again who rings.
     * Needs no network and no permission to start anything.
     */
    static void reconsider() {
        CallService service = instance;
        if (service != null) service.main.post(() -> service.apply(service.latest));
    }

    private static void start(Context context, Intent intent) {
        try {
            context.startForegroundService(intent);
        } catch (RuntimeException refused) {
            Log.w(TAG, "Android would not start the call service", refused);
        }
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        instance = this;
        Calls.createChannels(this);
        Notification note = listening("Lyra can ring and remind this phone");
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(Calls.NOTE_LISTENING, note, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        } else {
            startForeground(Calls.NOTE_LISTENING, note);
        }
        if (loop == null) {
            running = true;
            loop = new Thread(this::listen, "uncooked-calls");
            loop.start();
            watchNetwork();
        } else if (intent != null && POKE.equals(intent.getAction())) {
            wake();
        }
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        running = false;
        instance = null;
        if (network != null) getSystemService(ConnectivityManager.class).unregisterNetworkCallback(network);
        wake();
        if (rungId != null) Calls.stopRinging(this);
        super.onDestroy();
    }

    private Notification listening(String text) {
        PendingIntent open = PendingIntent.getActivity(this, 1, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Builder(this, Calls.CHANNEL_LISTENING)
                .setSmallIcon(R.drawable.ic_stat)
                .setContentTitle("Uncooked")
                .setContentText(text)
                .setOngoing(true)
                .setContentIntent(open)
                .build();
    }

    private void watchNetwork() {
        network = new ConnectivityManager.NetworkCallback() {
            @Override
            public void onAvailable(Network available) {
                wake();
            }
        };
        getSystemService(ConnectivityManager.class).registerDefaultNetworkCallback(network);
    }

    /** Drops whatever the loop is waiting on so it asks again from scratch. */
    private void wake() {
        restart = true;
        HttpURLConnection current = inFlight;
        // disconnect() can block on a socket, so keep it off the main thread.
        if (current != null) new Thread(current::disconnect).start();
        synchronized (pause) {
            pause.notifyAll();
        }
    }

    private void sleep(long ms) {
        synchronized (pause) {
            if (!running || restart) return;
            try {
                pause.wait(ms);
            } catch (InterruptedException stop) {
                running = false;
            }
        }
    }

    private void listen() {
        String seen = "";
        long backoff = 2_000;
        while (running) {
            if (restart) {
                restart = false;
                seen = "";
                backoff = 2_000;
            }
            String url = Server.url(this);
            String cookie = Server.cookie(this);
            if (url == null || cookie == null) {
                sleep(5_000);
                continue;
            }
            try {
                HttpURLConnection connection = Server.open(
                        url + "/api/calls?wait=50&seen=" + URLEncoder.encode(seen, "UTF-8"), "GET", cookie, 70_000);
                inFlight = connection;
                Server.Reply reply = Server.read(connection);
                inFlight = null;
                if (reply.status == 200) {
                    JSONObject state = new JSONObject(reply.body);
                    seen = state.getString("sig");
                    backoff = 2_000;
                    JSONObject ringing = state.optJSONObject("ringing");
                    JSONArray upcoming = state.getJSONArray("upcoming");
                    // A server older than the app has no reminders to give.
                    JSONArray nudges = state.optJSONArray("nudges");
                    JSONArray reminders = state.optJSONArray("reminders");
                    main.post(() -> {
                        apply(ringing);
                        if (running && nudges != null) Nudges.show(this, nudges, MainActivity.onScreen);
                    });
                    setCallAlarms(upcoming);
                    setReminderAlarms(reminders);
                } else {
                    if (reply.status == 401) show("Open Uncooked to pair this phone again");
                    sleep(reply.status == 401 ? 60_000 : backoff);
                    backoff = Math.min(backoff * 2, 60_000);
                }
            } catch (Exception failure) {
                inFlight = null;
                if (!restart) {
                    Log.d(TAG, "Server not reachable: " + failure.getClass().getSimpleName());
                    sleep(backoff);
                    backoff = Math.min(backoff * 2, 60_000);
                }
            }
        }
    }

    private void show(String text) {
        main.post(() -> getSystemService(android.app.NotificationManager.class).notify(Calls.NOTE_LISTENING, listening(text)));
    }

    private void apply(JSONObject call) {
        if (!running) return;
        latest = call;
        String id = call == null ? null : Calls.cleanId(call.optString("id"));
        if (id != null) {
            Log.i(TAG, "A call is ringing; app on screen: " + MainActivity.onScreen);
            // The app draws its own call screen while it is open.
            if (MainActivity.onScreen) {
                if (rungId != null) Calls.stopRinging(this);
                rungId = null;
            } else if (!id.equals(rungId)) {
                rungId = id;
                rungReason = call.optString("reason", "");
                rungAt = System.currentTimeMillis();
                Calls.ring(this, id, rungReason);
            }
        } else if (rungId != null) {
            boolean unanswered = System.currentTimeMillis() - rungAt > 40_000;
            Calls.stopRinging(this);
            rungId = null;
            if (unanswered) Calls.missed(this, rungReason);
        }
    }

    /** A planned call also gets an alarm, which fires even if the phone is dozing. */
    private void setCallAlarms(JSONArray upcoming) {
        Map<String, Long> wanted = new HashMap<>();
        for (int i = 0; i < Math.min(upcoming.length(), 10); i++) {
            JSONObject call = upcoming.optJSONObject(i);
            String id = call == null ? null : Calls.cleanId(call.optString("id"));
            if (id != null) wanted.put(id, call.optLong("at") + 1_500);
        }
        setAlarms("alarms", wanted);
    }

    /** The server checks for reminders every few seconds, so wake just after each is due. */
    private void setReminderAlarms(JSONArray times) {
        Map<String, Long> wanted = new HashMap<>();
        for (int i = 0; times != null && i < Math.min(times.length(), 10); i++) {
            long at = times.optLong(i);
            if (at > 0) wanted.put("reminder-" + at, at + 3_000);
        }
        setAlarms("reminderAlarms", wanted);
    }

    private void setAlarms(String name, Map<String, Long> wanted) {
        AlarmManager alarms = getSystemService(AlarmManager.class);
        boolean exact = Build.VERSION.SDK_INT < 31 || alarms.canScheduleExactAlarms();
        for (Map.Entry<String, Long> entry : wanted.entrySet()) {
            if (exact) alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, entry.getValue(), alarm(entry.getKey()));
            else alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, entry.getValue(), alarm(entry.getKey()));
        }
        for (String id : Server.prefs(this).getStringSet(name, new HashSet<>())) {
            // One that just went off has left the list; its alarm already fired.
            if (!wanted.containsKey(id)) alarms.cancel(alarm(id));
        }
        Server.prefs(this).edit().putStringSet(name, new HashSet<>(wanted.keySet())).apply();
    }

    private PendingIntent alarm(String id) {
        Intent intent = new Intent(this, CallReceiver.class).setAction(CallReceiver.DUE).setData(Uri.parse("uncooked:" + id));
        return PendingIntent.getBroadcast(this, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }
}
