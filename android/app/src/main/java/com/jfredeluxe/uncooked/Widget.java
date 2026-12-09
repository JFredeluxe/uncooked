package com.jfredeluxe.uncooked;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.widget.RemoteViews;

/** A home screen widget with three buttons: call Lyra, lock in, open the list. No data, so nothing to leak or go stale. */
public class Widget extends AppWidgetProvider {
    @Override
    public void onUpdate(Context context, AppWidgetManager manager, int[] ids) {
        for (int id : ids) {
            RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.widget);
            views.setOnClickPendingIntent(R.id.widget_call, to(context, "call"));
            views.setOnClickPendingIntent(R.id.widget_focus, to(context, "focus"));
            views.setOnClickPendingIntent(R.id.widget_list, to(context, "list"));
            manager.updateAppWidget(id, views);
        }
    }

    /** The same private door the home screen shortcuts use. */
    private static PendingIntent to(Context context, String what) {
        Intent go = new Intent(Intent.ACTION_VIEW, Uri.parse("uncooked://do/" + what))
                .setClass(context, ShortcutActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        return PendingIntent.getActivity(context, 0, go, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }
}
