package com.jfredeluxe.uncooked;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;
import android.webkit.CookieManager;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Locale;

/** Where the user's own Uncooked server is, and how to talk to it. */
final class Server {
    private Server() {}

    static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences("uncooked", Context.MODE_PRIVATE);
    }

    /** The server's origin, such as https://pc.example.ts.net, or null before setup. */
    static String url(Context context) {
        return prefs(context).getString("server", null);
    }

    static boolean ringing(Context context) {
        return prefs(context).getBoolean("ringing", false);
    }

    /** Turns whatever was typed or pasted into an origin, or null if it is not an address. */
    static String origin(String typed) {
        String text = typed.trim();
        if (text.isEmpty() || text.contains(" ")) return null;
        if (!text.contains("://")) text = "https://" + text;
        Uri uri = Uri.parse(text);
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
        if (!scheme.equals("https") && !scheme.equals("http")) return null;
        String host = uri.getHost();
        if (host == null || host.isEmpty() || uri.getUserInfo() != null) return null;
        int port = uri.getPort();
        // Browsers leave the usual port off an origin, so do the same.
        if (port == (scheme.equals("https") ? 443 : 80)) port = -1;
        return scheme + "://" + host.toLowerCase(Locale.ROOT) + (port == -1 ? "" : ":" + port);
    }

    static boolean sameOrigin(Context context, Uri other) {
        String mine = url(context);
        return mine != null && other != null && mine.equals(origin(other.toString().split("[?#]")[0]));
    }

    /** The session cookie the web view got when this phone was paired. */
    static String cookie(Context context) {
        String url = url(context);
        if (url == null) return null;
        String cookie = CookieManager.getInstance().getCookie(url);
        return cookie != null && cookie.contains("lyra_session=") ? cookie : null;
    }

    static final class Reply {
        final int status;
        final String body;

        Reply(int status, String body) {
            this.status = status;
            this.body = body;
        }
    }

    static HttpURLConnection open(String address, String method, String cookie, int readTimeoutMs) throws IOException {
        HttpURLConnection connection = (HttpURLConnection) new URL(address).openConnection();
        connection.setRequestMethod(method);
        connection.setConnectTimeout(10_000);
        connection.setReadTimeout(readTimeoutMs);
        // Never carry the session to some other host.
        connection.setInstanceFollowRedirects(false);
        if (cookie != null) connection.setRequestProperty("Cookie", cookie);
        return connection;
    }

    static Reply read(HttpURLConnection connection) throws IOException {
        try {
            int status = connection.getResponseCode();
            InputStream stream = status < 400 ? connection.getInputStream() : connection.getErrorStream();
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            if (stream != null) {
                try (InputStream in = stream) {
                    byte[] buffer = new byte[4096];
                    for (int n = in.read(buffer); n != -1 && out.size() < 262_144; n = in.read(buffer)) out.write(buffer, 0, n);
                }
            }
            return new Reply(status, new String(out.toByteArray(), StandardCharsets.UTF_8));
        } finally {
            connection.disconnect();
        }
    }
}
