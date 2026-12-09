package com.jfredeluxe.uncooked;

import android.app.PendingIntent;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.service.quicksettings.Tile;
import android.service.quicksettings.TileService;

/** A "Call Lyra" tile for the quick settings panel. It does what the home screen shortcut does. */
public class CallTile extends TileService {
    @Override
    public void onStartListening() {
        Tile tile = getQsTile();
        if (tile == null) return;
        tile.setState(Server.url(this) == null ? Tile.STATE_UNAVAILABLE : Tile.STATE_INACTIVE);
        tile.updateTile();
    }

    @Override
    public void onClick() {
        if (Server.url(this) == null) return;
        unlockAndRun(this::open);
    }

    @SuppressWarnings("deprecation")
    private void open() {
        Intent go = new Intent(Intent.ACTION_VIEW, Uri.parse("uncooked://do/call"))
                .setClass(this, ShortcutActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        if (Build.VERSION.SDK_INT >= 34) {
            startActivityAndCollapse(PendingIntent.getActivity(this, 0, go, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT));
        } else {
            startActivityAndCollapse(go);
        }
    }
}
