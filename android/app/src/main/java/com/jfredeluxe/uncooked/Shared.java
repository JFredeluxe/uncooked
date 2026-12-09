package com.jfredeluxe.uncooked;

import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.ImageDecoder;
import android.net.Uri;
import android.os.Build;
import android.util.Base64;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;

/**
 * Turns something another app shared into what the web app takes in. It only
 * fills the message box: nothing is sent until the user presses send.
 */
final class Shared {
    private static final int MAX_IMAGES = 4;
    private static final int MAX_EDGE = 1568;
    private static final int MAX_TEXT = 8_000;
    private static final int MAX_RAW_BYTES = 6 * 1024 * 1024;

    private Shared() {}

    static boolean is(Intent intent) {
        String action = intent.getAction();
        return Intent.ACTION_SEND.equals(action) || Intent.ACTION_SEND_MULTIPLE.equals(action);
    }

    /** Everything usable in a share, or null. Slow, so call it off the main thread. */
    static JSONObject read(Context context, Intent intent) {
        try {
            JSONObject launch = new JSONObject();
            String text = text(intent);
            if (!text.isEmpty()) launch.put("text", text);
            JSONArray images = new JSONArray();
            for (Uri uri : streams(intent)) {
                if (images.length() == MAX_IMAGES) break;
                JSONObject image = image(context, uri);
                if (image != null) images.put(image);
            }
            if (images.length() > 0) launch.put("images", images);
            return launch.length() == 0 ? null : launch;
        } catch (Exception | OutOfMemoryError failure) {
            // Whatever another app sends must never take this one down.
            Log.w("Uncooked", "Could not read what was shared: " + failure.getClass().getSimpleName());
            return null;
        }
    }

    private static String text(Intent intent) {
        CharSequence body = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
        CharSequence subject = intent.getCharSequenceExtra(Intent.EXTRA_SUBJECT);
        String text = body == null ? "" : body.toString().trim();
        // Browsers put a page's title in the subject and its address in the text.
        String title = subject == null ? "" : subject.toString().trim();
        if (!title.isEmpty() && !text.isEmpty() && !text.contains(title)) text = title + "\n" + text;
        return text.length() > MAX_TEXT ? text.substring(0, MAX_TEXT) : text;
    }

    @SuppressWarnings("deprecation")
    private static List<Uri> streams(Intent intent) {
        List<Uri> found = new ArrayList<>();
        if (Intent.ACTION_SEND_MULTIPLE.equals(intent.getAction())) {
            ArrayList<Uri> many = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (many != null) found.addAll(many);
        } else {
            Uri one = intent.getParcelableExtra(Intent.EXTRA_STREAM);
            if (one != null) found.add(one);
        }
        return found;
    }

    private static JSONObject image(Context context, Uri uri) throws IOException, JSONException {
        // Only content from another app's provider. A file path could point at this app's own data.
        String authority = uri.getAuthority();
        if (!ContentResolver.SCHEME_CONTENT.equals(uri.getScheme()) || authority == null
                || authority.contains(context.getPackageName())) {
            return null;
        }
        ContentResolver resolver = context.getContentResolver();
        String type = resolver.getType(uri);
        if (type == null || !type.startsWith("image/")) return null;

        byte[] bytes;
        if (Build.VERSION.SDK_INT >= 28) {
            bytes = shrink(resolver, uri);
            type = "image/jpeg";
        } else {
            bytes = readAll(resolver, uri);
        }
        if (bytes == null) return null;
        return new JSONObject().put("type", type).put("data", Base64.encodeToString(bytes, Base64.NO_WRAP));
    }

    /** Photos off a phone are huge. This also turns them the right way up. */
    private static byte[] shrink(ContentResolver resolver, Uri uri) throws IOException {
        Bitmap bitmap = ImageDecoder.decodeBitmap(ImageDecoder.createSource(resolver, uri), (decoder, info, source) -> {
            decoder.setAllocator(ImageDecoder.ALLOCATOR_SOFTWARE);
            int width = info.getSize().getWidth();
            int height = info.getSize().getHeight();
            float scale = Math.min(1f, (float) MAX_EDGE / Math.max(width, height));
            decoder.setTargetSize(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
        });
        // JPEG has no transparency, so lay the picture on white first.
        Bitmap flat = Bitmap.createBitmap(bitmap.getWidth(), bitmap.getHeight(), Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(flat);
        canvas.drawColor(Color.WHITE);
        canvas.drawBitmap(bitmap, 0, 0, null);
        bitmap.recycle();
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        flat.compress(Bitmap.CompressFormat.JPEG, 90, out);
        flat.recycle();
        return out.toByteArray();
    }

    private static byte[] readAll(ContentResolver resolver, Uri uri) throws IOException {
        try (InputStream in = resolver.openInputStream(uri)) {
            if (in == null) return null;
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] chunk = new byte[16 * 1024];
            for (int read; (read = in.read(chunk)) > 0; ) {
                out.write(chunk, 0, read);
                if (out.size() > MAX_RAW_BYTES) return null;
            }
            return out.toByteArray();
        }
    }
}
