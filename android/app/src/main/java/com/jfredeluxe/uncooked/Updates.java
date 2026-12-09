package com.jfredeluxe.uncooked;

import android.content.Context;
import android.net.Uri;

import org.json.JSONObject;

import java.net.HttpURLConnection;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Asks GitHub whether a newer release of the app exists. It only ever tells the person:
 * nothing is downloaded or installed, and nothing is asked until they tap Check.
 */
final class Updates {
    private Updates() {}

    private static final String KEY = "update";
    private static final AtomicBoolean checking = new AtomicBoolean();

    /** What was found last time, as JSON for the page, or "" before the first check. */
    static String state(Context context, String current) {
        String saved = Server.prefs(context).getString(KEY, null);
        if (saved == null) return "";
        try {
            JSONObject found = new JSONObject(saved);
            return found.put("current", current)
                    .put("newer", Versions.newer(found.optString("latest"), current) && !found.optString("url").isEmpty())
                    .toString();
        } catch (Exception broken) {
            return "";
        }
    }

    /** The release page to send the person to, or null when there is nothing newer. */
    static String page(Context context, String current) {
        try {
            JSONObject saved = new JSONObject(state(context, current));
            String url = saved.optString("url");
            return Versions.newer(saved.optString("latest"), current) && url.startsWith(base(context)) ? url : null;
        } catch (Exception none) {
            return null;
        }
    }

    private static String base(Context context) {
        return "https://github.com/" + context.getString(R.string.update_repo) + "/releases";
    }

    /** Blocks. Call off the main thread. Returns false if a check was already running. */
    static boolean check(Context context, String current) {
        if (!checking.compareAndSet(false, true)) return false;
        String note = "";
        String latest = "";
        String url = "";
        try {
            String repo = context.getString(R.string.update_repo);
            HttpURLConnection call = Server.open("https://api.github.com/repos/" + repo + "/releases/latest", "GET", null, 15_000);
            call.setRequestProperty("Accept", "application/vnd.github+json");
            call.setRequestProperty("User-Agent", "Uncooked-Android/" + current);
            Server.Reply reply = Server.read(call);
            if (reply.status == 200) {
                JSONObject release = new JSONObject(reply.body);
                latest = release.optString("tag_name");
                String page = release.optString("html_url");
                // Only ever offer a page on this project's own release list.
                if (page.startsWith(base(context)) && Uri.parse(page).getHost() != null) url = page;
                if (Versions.parts(latest) == null) note = "none";
            } else if (reply.status == 403 || reply.status == 429) {
                note = "limit";
            } else {
                note = "none"; // 404 is "no releases yet"; a moved repo answers 301
            }
        } catch (Exception offline) {
            note = "offline";
        } finally {
            checking.set(false);
        }
        try {
            Server.prefs(context).edit().putString(KEY, new JSONObject()
                    .put("latest", latest).put("url", url).put("note", note)
                    .put("checkedAt", System.currentTimeMillis()).toString()).apply();
        } catch (Exception ignored) {
            // nothing to save
        }
        return true;
    }
}
