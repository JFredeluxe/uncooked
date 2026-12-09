package com.jfredeluxe.uncooked;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.PowerManager;

/** The Decline button, and the alarms set for planned calls and reminders. */
public class CallReceiver extends BroadcastReceiver {
    static final String DECLINE = "com.jfredeluxe.uncooked.DECLINE";
    static final String DUE = "com.jfredeluxe.uncooked.DUE";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (DECLINE.equals(intent.getAction())) {
            PendingResult result = goAsync();
            Calls.decline(context, intent.getStringExtra(Calls.EXTRA_ID), result::finish);
        } else if (DUE.equals(intent.getAction()) && Server.ringing(context)) {
            // Stay awake long enough to ask the server and start ringing.
            context.getSystemService(PowerManager.class)
                    .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "uncooked:call")
                    .acquire(20_000);
            CallService.poke(context);
        }
    }
}
