package com.jfredeluxe.uncooked;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.KeyguardManager;
import android.app.NotificationManager;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.PowerManager;
import android.os.SystemClock;
import android.provider.MediaStore;
import android.provider.Settings;
import android.text.InputType;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.view.WindowInsets;
import android.view.inputmethod.EditorInfo;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONObject;

import java.net.HttpURLConnection;
import java.net.UnknownHostException;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicReference;

/** The app: a setup screen, then Uncooked as served by the user's own server. */
public class MainActivity extends Activity {
    private static final int ASK_MIC = 1;
    private static final int ASK_NOTIFICATIONS = 2;
    private static final int PICK_FILE = 3;
    private static final int UNLOCK = 4;
    /** How long the app can be away before it asks for the phone's screen lock again. */
    private static final long LOCK_GRACE_MS = 2 * 60_000;

    /** True while the app is in front, so the call service stays quiet. */
    static volatile boolean onScreen;
    /** Set by ShortcutActivity. Other apps cannot reach this, unlike an intent extra. */
    static volatile String shortcut;

    /** A share or shortcut waiting for the page to collect it. */
    private final AtomicReference<String> pending = new AtomicReference<>();

    private FrameLayout root;
    private WebView web;
    private View cover;
    private boolean loaded;
    private boolean resumed;
    private PermissionRequest micRequest;
    private ValueCallback<Uri[]> fileCallback;
    private Uri cameraUri;
    /** Light or dark, as this screen was drawn. */
    private int night;
    /** The app lock's cover, while the app is locked. It always sits above everything else. */
    private View lockView;
    /** The phone's screen lock prompt is up. */
    private boolean unlocking;
    /** The person backed out of that prompt; do not throw it straight back at them. */
    private boolean declined;
    /** When the app last went out of sight, or 0 if it has not since it was unlocked. */
    private long leftAt;
    /** A call was answered from the lock screen, so lock again as soon as the app is left. */
    private boolean lockSoon;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        night = getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK;
        Calls.createChannels(this);
        root = new FrameLayout(this);
        root.setBackgroundColor(Ui.bg(this));
        root.setOnApplyWindowInsetsListener(this::pad);
        setContentView(root);
        applyTestSetup(getIntent());
        // Not again when Android rebuilds the screen from the recents list.
        if (saved == null) takeShare(getIntent());

        String answer = takeAnswer(getIntent());
        applySecure();
        if (Server.url(this) == null) showSetup(null);
        else showApp(answer == null ? "/" : "/#answer=" + answer);
        // A call being answered gets through; everything else waits for the screen lock.
        if (answer == null && lockOn()) lock();
    }

    /** The phone switched between light and dark. Redraw, unless that would cut off something in progress. */
    @Override
    public void onConfigurationChanged(Configuration now) {
        super.onConfigurationChanged(now);
        if ((now.uiMode & Configuration.UI_MODE_NIGHT_MASK) == night) return;
        if (web == null || !loaded || cover != null) {
            recreate();
            return;
        }
        web.evaluateJavascript("!!(document.querySelector('dialog.call-layer')"
                + "||document.querySelector('textarea[aria-label=\"Message Lyra\"]')?.value)", busy -> {
            if (!"true".equals(busy) && !isFinishing() && !isDestroyed()) recreate();
        });
    }

    /** Keeps the app clear of the status bar, camera cutout and keyboard. */
    @SuppressWarnings("deprecation")
    private WindowInsets pad(View view, WindowInsets insets) {
        if (Build.VERSION.SDK_INT >= 30) {
            Insets used = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
            view.setPadding(used.left, used.top, used.right, used.bottom);
            return WindowInsets.CONSUMED;
        }
        view.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
        return insets.consumeSystemWindowInsets();
    }

    /** Lets automated tests skip typing. Ignored by release builds. */
    private void applyTestSetup(Intent intent) {
        if ((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) == 0) return;
        String server = intent.getStringExtra("server");
        if (server == null) return;
        String origin = Server.origin(server);
        if (origin == null) return;
        Server.prefs(this).edit()
                .putString("server", origin)
                .putBoolean("ringing", intent.getBooleanExtra("ringing", false))
                .putBoolean("offered", true)
                .commit();
        String token = intent.getStringExtra("token");
        if (token != null) {
            CookieManager.getInstance().setCookie(origin, "lyra_session=" + token + "; Max-Age=86400; Path=/");
            CookieManager.getInstance().flush();
        }
    }

    private String takeAnswer(Intent intent) {
        String id = Calls.cleanId(intent.getStringExtra(Calls.EXTRA_ID));
        intent.removeExtra(Calls.EXTRA_ID);
        if (id != null) {
            Calls.stopRinging(this);
            // Picking up from the lock screen should not ask for the PIN first.
            setShowWhenLocked(true);
            setTurnScreenOn(true);
            KeyguardManager keys = getSystemService(KeyguardManager.class);
            if (keys != null && keys.isKeyguardLocked() && lockOn()) lockSoon = true;
        }
        return id;
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        takeShare(intent);
        String id = takeAnswer(intent);
        // Picking up a call is allowed through the lock; it locks again once the app is left (see takeAnswer).
        if (id != null && lockView != null) unlockNow();
        if (id == null || web == null) return;
        if (loaded) web.evaluateJavascript("window.dispatchEvent(new CustomEvent('uncooked:answer',{detail:'" + id + "'}))", null);
        else web.loadUrl(Server.url(this) + "/#answer=" + id);
    }

    // --- shares and shortcuts ---

    private void takeShare(Intent intent) {
        if (!Shared.is(intent) || (intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return;
        Intent share = new Intent(intent);
        intent.setAction(null); // taken
        Context app = getApplicationContext();
        new Thread(() -> {
            JSONObject launch = Shared.read(app, share);
            runOnUiThread(() -> {
                if (isDestroyed()) return;
                if (launch != null) deliver(launch.toString());
                else Toast.makeText(this, "Lyra can only take text and photos", Toast.LENGTH_LONG).show();
            });
        }).start();
    }

    private void takeShortcut() {
        if (lockView != null) return; // waits until the app is unlocked
        String action = shortcut;
        shortcut = null;
        if (action != null) deliver("{\"do\":\"" + action + "\"}");
    }

    /** The page collects this itself once it is up; the event is for when it already is. */
    private void deliver(String launch) {
        pending.set(launch);
        if (web != null) web.evaluateJavascript("window.dispatchEvent(new Event('uncooked:launch'))", null);
    }

    // --- setup ---

    private void showSetup(String message) {
        closeWeb();
        LinearLayout form = Ui.column(this);
        form.setPadding(Ui.dp(this, 28), Ui.dp(this, 48), Ui.dp(this, 28), Ui.dp(this, 32));
        form.addView(Ui.mark(this), new LinearLayout.LayoutParams(Ui.dp(this, 132), Ui.dp(this, 132)));
        form.addView(Ui.label(this, "Uncooked", 40, Ui.text(this)), Ui.row(this, 14));
        form.addView(Ui.label(this, "Type your server's address. It's the one you open in a browser to text Lyra.", 15, Ui.muted(this)),
                Ui.row(this, 8));

        LinearLayout card = Ui.column(this);
        card.setBackground(Ui.glass(this, 28));
        card.setPadding(Ui.dp(this, 18), Ui.dp(this, 14), Ui.dp(this, 18), Ui.dp(this, 18));

        EditText address = new EditText(this);
        address.setHint("your-app.code.run");
        address.setSingleLine();
        address.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        address.setImeOptions(EditorInfo.IME_ACTION_GO);
        address.setTextColor(Ui.text(this));
        address.setHintTextColor(Ui.muted(this) & 0x99FFFFFF);
        String known = Server.url(this);
        if (known != null) address.setText(known);
        card.addView(address, Ui.row(this, 0));

        TextView status = Ui.label(this, message == null ? "" : message, 14, getColor(R.color.error));
        card.addView(status, Ui.row(this, 8));
        Button connect = Ui.button(this, "Connect", true);
        card.addView(connect, Ui.row(this, 8));
        form.addView(card, Ui.row(this, 28));
        form.addView(Ui.label(this, "A pairing link works too. Voice calls need an https address.", 13, Ui.muted(this)), Ui.row(this, 16));

        Runnable go = () -> connect(address.getText().toString(), connect, status);
        connect.setOnClickListener(view -> go.run());
        address.setOnEditorActionListener((view, action, event) -> {
            go.run();
            return true;
        });

        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setBackground(Ui.backdrop(this));
        scroll.addView(form);
        showCover(scroll);
    }

    private void connect(String typed, Button button, TextView status) {
        String origin = Server.origin(typed);
        if (origin == null) {
            status.setText("That doesn't look like an address.");
            return;
        }
        String wrong = wrongPlace(origin);
        if (wrong != null) {
            status.setText(wrong);
            return;
        }
        int hash = typed.indexOf("#pair=");
        String pair = hash < 0 ? "" : typed.substring(hash + 6).trim().replaceAll("[^A-Za-z0-9-]", "");
        button.setEnabled(false);
        // A free cloud server sleeps when unused and takes about a minute to wake.
        boolean sleeper = origin.endsWith(".onrender.com");
        status.setText(sleeper ? "Waking Lyra up… this can take a minute." : "Looking for your server…");
        long giveUp = SystemClock.elapsedRealtime() + (sleeper ? 120_000 : 0);
        new Thread(() -> {
            boolean found = false;
            String why = "Can't reach Uncooked there. Check the address, and that the server is running.";
            do {
                try {
                    HttpURLConnection check = Server.open(origin + "/api/health", "GET", null, sleeper ? 60_000 : 10_000);
                    Server.Reply reply = Server.read(check);
                    found = reply.status == 200 && reply.body.contains("\"ok\"");
                    if (!found) why = explain(reply);
                } catch (UnknownHostException e) {
                    why = "No server has that address. Check the spelling.";
                } catch (Exception ignored) {
                    // tried again while there is time, then reported below
                }
                if (!found && sleeper) SystemClock.sleep(3_000);
            } while (!found && SystemClock.elapsedRealtime() < giveUp);
            boolean ok = found;
            String problem = why;
            runOnUiThread(() -> {
                if (isFinishing() || isDestroyed()) return;
                button.setEnabled(true);
                if (!ok) {
                    status.setText(problem);
                    return;
                }
                Server.prefs(this).edit().putString("server", origin).apply();
                showApp(pair.isEmpty() ? "/" : "/#pair=" + pair);
            });
        }).start();
    }

    /** Catches the easy mix-up of typing a dashboard's address instead of the app's. */
    private static String wrongPlace(String origin) {
        String host = Uri.parse(origin).getHost();
        if (host == null) return null;
        if (host.endsWith("supabase.co") || host.endsWith("supabase.com")) {
            return "That's your Supabase address. It goes into your server's settings, not here. "
                    + "Type your app's own address (on Northflank it ends in .code.run).";
        }
        if (host.equals("northflank.com") || host.equals("app.northflank.com")
                || host.equals("dashboard.render.com") || host.equals("github.com")) {
            return "That's a website's own page. Type your app's address (on Northflank it ends in .code.run).";
        }
        return null;
    }

    private static String explain(Server.Reply reply) {
        try {
            String problem = new JSONObject(reply.body).optString("problem");
            if (!problem.isEmpty()) return "Your server says: " + problem;
        } catch (Exception ignored) {
            // not JSON, so not a message from Uncooked
        }
        if (reply.status == 200) return "That's a website, but not your Uncooked server.";
        return "That address answered with error " + reply.status + ". Is the deploy finished?";
    }

    private void showCover(View view) {
        if (cover != null) root.removeView(cover);
        cover = view;
        root.addView(view, new FrameLayout.LayoutParams(-1, -1));
        raiseLock();
        onScreen = false; // the page cannot ring from behind this
    }

    private void hideCover() {
        if (cover != null) root.removeView(cover);
        cover = null;
        onScreen = resumed && lockView == null;
    }

    private void showUnreachable() {
        LinearLayout box = Ui.column(this);
        box.setBackground(Ui.backdrop(this));
        box.setPadding(Ui.dp(this, 28), Ui.dp(this, 96), Ui.dp(this, 28), Ui.dp(this, 32));
        box.addView(Ui.mark(this), new LinearLayout.LayoutParams(Ui.dp(this, 132), Ui.dp(this, 132)));
        box.addView(Ui.label(this, "Can't reach your server", 24, Ui.text(this)), Ui.row(this, 14));
        box.addView(Ui.label(this, "Make sure Uncooked is running and this phone can see it.\n" + Server.url(this), 14, Ui.muted(this)),
                Ui.row(this, 8));
        Button retry = Ui.button(this, "Try again", true);
        retry.setOnClickListener(view -> showApp("/"));
        box.addView(retry, Ui.row(this, 28));
        Button change = Ui.button(this, "Change server", false);
        change.setOnClickListener(view -> showSetup(null));
        box.addView(change, Ui.row(this, 12));
        showCover(box);
    }

    // --- the app ---

    private void closeWeb() {
        loaded = false;
        if (web == null) return;
        root.removeView(web);
        web.destroy();
        web = null;
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void showApp(String path) {
        closeWeb();
        hideCover();
        web = new WebView(this);
        web.setBackgroundColor(Ui.bg(this));
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setSupportMultipleWindows(false);
        settings.setUserAgentString(settings.getUserAgentString() + " UncookedAndroid/" + version());
        CookieManager.getInstance().setAcceptCookie(true);
        web.addJavascriptInterface(new Bridge(), "UncookedAndroid");
        web.setWebViewClient(new Client());
        web.setWebChromeClient(new Chrome());
        root.addView(web, new FrameLayout.LayoutParams(-1, -1));
        if (lockView != null) web.setVisibility(View.INVISIBLE);
        raiseLock();
        web.loadUrl(Server.url(this) + path);
    }

    private String version() {
        try {
            return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
        } catch (PackageManager.NameNotFoundException impossible) {
            return "?";
        }
    }

    private final class Client extends WebViewClient {
        private boolean failed;

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri to = request.getUrl();
            if (Server.sameOrigin(MainActivity.this, to)) return false;
            // Anything else opens in the browser, never inside the app.
            String scheme = to.getScheme();
            if ("https".equals(scheme) || "http".equals(scheme) || "mailto".equals(scheme)) {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, to));
                } catch (ActivityNotFoundException ignored) {
                    // nothing can open it
                }
            }
            return true;
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (request.isForMainFrame()) {
                failed = true;
                showUnreachable();
            }
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            loaded = !failed;
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            closeWeb();
            showApp("/");
            return true;
        }
    }

    private final class Chrome extends WebChromeClient {
        @Override
        public void onPermissionRequest(PermissionRequest request) {
            boolean mic = false;
            for (String resource : request.getResources()) {
                mic |= PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource);
            }
            if (!mic || !Server.sameOrigin(MainActivity.this, request.getOrigin())) {
                request.deny();
            } else if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                request.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
            } else {
                micRequest = request;
                requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, ASK_MIC);
            }
        }

        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (fileCallback != null) fileCallback.onReceiveValue(null);
            fileCallback = callback;
            cameraUri = null;
            try {
                Intent intent;
                if (params.isCaptureEnabled() && Build.VERSION.SDK_INT >= 29) {
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.Images.Media.DISPLAY_NAME, "uncooked-" + System.currentTimeMillis() + ".jpg");
                    values.put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg");
                    cameraUri = getContentResolver().insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
                }
                if (cameraUri != null) {
                    intent = new Intent(MediaStore.ACTION_IMAGE_CAPTURE)
                            .putExtra(MediaStore.EXTRA_OUTPUT, cameraUri)
                            .addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
                } else {
                    intent = params.createIntent();
                    if (params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                }
                startActivityForResult(intent, PICK_FILE);
            } catch (RuntimeException failure) {
                finishPicking(null);
            }
            return true;
        }
    }

    private void finishPicking(Uri[] chosen) {
        if (fileCallback != null) fileCallback.onReceiveValue(chosen);
        fileCallback = null;
        cameraUri = null;
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request == UNLOCK) {
            unlocking = false;
            if (result == RESULT_OK) unlockNow();
            else declined = true;
            return;
        }
        if (request != PICK_FILE) return;
        if (cameraUri != null) {
            if (result == RESULT_OK) {
                finishPicking(new Uri[]{cameraUri});
            } else {
                getContentResolver().delete(cameraUri, null, null);
                finishPicking(null);
            }
            return;
        }
        List<Uri> chosen = new ArrayList<>();
        if (result == RESULT_OK && data != null) {
            ClipData many = data.getClipData();
            if (many != null) {
                for (int i = 0; i < many.getItemCount(); i++) chosen.add(many.getItemAt(i).getUri());
            } else if (data.getData() != null) {
                chosen.add(data.getData());
            }
        }
        finishPicking(chosen.isEmpty() ? null : chosen.toArray(new Uri[0]));
    }

    @Override
    public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        boolean granted = results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED;
        if (request == ASK_MIC && micRequest != null) {
            if (granted) micRequest.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
            else micRequest.deny();
            micRequest = null;
        } else if (request == ASK_NOTIFICATIONS) {
            if (granted) finishRingSetup();
            else notifyPage();
        }
    }

    // --- ringing ---

    private boolean notificationsAllowed() {
        return getSystemService(NotificationManager.class).areNotificationsEnabled();
    }

    private boolean fullScreenAllowed() {
        return Build.VERSION.SDK_INT < 34 || getSystemService(NotificationManager.class).canUseFullScreenIntent();
    }

    private boolean batteryExempt() {
        return getSystemService(PowerManager.class).isIgnoringBatteryOptimizations(getPackageName());
    }

    /** "off", "on", or what is still missing for a call to get through reliably. */
    private String ringState() {
        if (!Server.ringing(this)) return "off";
        if (!notificationsAllowed()) return "notifications";
        if (!fullScreenAllowed()) return "fullscreen";
        if (!batteryExempt()) return "battery";
        return "on";
    }

    private void offerRinging() {
        if (Server.prefs(this).getBoolean("offered", false) || isFinishing()) return;
        Server.prefs(this).edit().putBoolean("offered", true).apply();
        new AlertDialog.Builder(this)
                .setTitle("Let Lyra call this phone?")
                .setMessage("It rings like a real call and buzzes your reminders, even when the app is closed. "
                        + "Android will ask you to allow notifications and background use.")
                .setPositiveButton("Turn on", (dialog, which) -> enableRinging())
                .setNegativeButton("Not now", null)
                .show();
    }

    private void enableRinging() {
        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
                && !Server.prefs(this).getBoolean("askedNotifications", false)) {
            Server.prefs(this).edit().putBoolean("askedNotifications", true).apply();
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, ASK_NOTIFICATIONS);
            return;
        }
        finishRingSetup();
    }

    /** Opens the one Android setting still in the way, if any. Each tap fixes the next. */
    @SuppressLint("BatteryLife")
    private void finishRingSetup() {
        Server.prefs(this).edit().putBoolean("ringing", true).apply();
        CallService.sync(this);
        Uri me = Uri.parse("package:" + getPackageName());
        try {
            if (!notificationsAllowed()) {
                startActivity(new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                        .putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName()));
            } else if (!fullScreenAllowed() && Build.VERSION.SDK_INT >= 34) {
                startActivity(new Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, me));
            } else if (!batteryExempt()) {
                startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, me));
            }
        } catch (ActivityNotFoundException missing) {
            startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, me));
        }
        notifyPage();
    }

    private void notifyPage() {
        if (web != null && loaded) web.evaluateJavascript("window.dispatchEvent(new Event('uncooked:ringing'))", null);
    }

    /** What the web app may ask the phone to do. Only the user's server can load here. */
    private final class Bridge {
        @JavascriptInterface
        public void ready() {
            runOnUiThread(() -> {
                CookieManager.getInstance().flush();
                offerRinging();
                CallService.sync(MainActivity.this);
            });
        }

        @JavascriptInterface
        public String takeLaunch() {
            String launch = pending.getAndSet(null);
            return launch == null ? "" : launch;
        }

        @JavascriptInterface
        public String ringState() {
            return MainActivity.this.ringState();
        }

        @JavascriptInterface
        public void enableRinging() {
            runOnUiThread(MainActivity.this::enableRinging);
        }

        @JavascriptInterface
        public void disableRinging() {
            runOnUiThread(() -> {
                Server.prefs(MainActivity.this).edit().putBoolean("ringing", false).apply();
                CallService.sync(MainActivity.this);
                notifyPage();
            });
        }

        @JavascriptInterface
        public void changeServer() {
            runOnUiThread(() -> showSetup(null));
        }

        /** "unavailable" (the phone has no screen lock), "off" or "on". */
        @JavascriptInterface
        public String lockState() {
            if (!secure()) return "unavailable";
            return Server.prefs(MainActivity.this).getBoolean("lock", false) ? "on" : "off";
        }

        @JavascriptInterface
        public void setLock(boolean on) {
            runOnUiThread(() -> {
                Server.prefs(MainActivity.this).edit().putBoolean("lock", on && secure()).apply();
                applySecure();
                leftAt = 0;
                if (!on && lockView != null) unlockNow();
                tell("uncooked:lock");
            });
        }

        /** JSON of what the last update check found, or "" if it has not run. */
        @JavascriptInterface
        public String updateState() {
            return Updates.state(MainActivity.this, version());
        }

        @JavascriptInterface
        public void checkUpdate() {
            Context app = getApplicationContext();
            String current = version();
            new Thread(() -> {
                Updates.check(app, current);
                runOnUiThread(() -> tell("uncooked:update"));
            }).start();
        }

        /** Opens the release page in the browser. The person installs it themselves. */
        @JavascriptInterface
        public void openUpdate() {
            runOnUiThread(() -> {
                String page = Updates.page(MainActivity.this, version());
                if (page == null) return;
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(page)));
                } catch (ActivityNotFoundException ignored) {
                    // no browser
                }
            });
        }
    }

    private void tell(String event) {
        if (web != null && loaded) web.evaluateJavascript("window.dispatchEvent(new Event('" + event + "'))", null);
    }

    // --- app lock ---

    private boolean secure() {
        KeyguardManager keys = getSystemService(KeyguardManager.class);
        return keys != null && keys.isDeviceSecure();
    }

    /** The lock is switched on and the phone still has a screen lock to check against. */
    private boolean lockOn() {
        return Server.prefs(this).getBoolean("lock", false) && secure();
    }

    /** While the lock is on, the app stays out of screenshots and the recent apps picture. */
    private void applySecure() {
        if (Server.prefs(this).getBoolean("lock", false)) getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
    }

    private void raiseLock() {
        if (lockView != null) root.bringChildToFront(lockView);
    }

    private void lock() {
        if (lockView != null) return;
        LinearLayout box = Ui.column(this);
        box.setBackground(Ui.backdrop(this));
        box.setClickable(true); // taps must not reach anything underneath
        box.setPadding(Ui.dp(this, 28), Ui.dp(this, 96), Ui.dp(this, 28), Ui.dp(this, 32));
        box.addView(Ui.mark(this), new LinearLayout.LayoutParams(Ui.dp(this, 132), Ui.dp(this, 132)));
        box.addView(Ui.label(this, "Uncooked is locked", 24, Ui.text(this)), Ui.row(this, 14));
        box.addView(Ui.label(this, "Use your phone's screen lock to open it.", 14, Ui.muted(this)), Ui.row(this, 8));
        Button unlock = Ui.button(this, "Unlock", true);
        unlock.setOnClickListener(view -> askUnlock());
        box.addView(unlock, Ui.row(this, 28));
        lockView = box;
        root.addView(box, new FrameLayout.LayoutParams(-1, -1));
        if (web != null) web.setVisibility(View.INVISIBLE);
        onScreen = false; // the page cannot ring from behind this
    }

    private void askUnlock() {
        if (unlocking || lockView == null) return;
        declined = false;
        KeyguardManager keys = getSystemService(KeyguardManager.class);
        Intent ask = keys == null ? null
                : keys.createConfirmDeviceCredentialIntent("Uncooked", "Unlock to open your chat with Lyra.");
        if (ask == null) {
            unlockNow(); // the phone has no screen lock any more, so there is nothing to check
            return;
        }
        unlocking = true;
        try {
            startActivityForResult(ask, UNLOCK);
        } catch (RuntimeException failure) {
            unlocking = false;
        }
    }

    private void unlockNow() {
        if (lockView == null) return;
        root.removeView(lockView);
        lockView = null;
        leftAt = 0;
        declined = false;
        if (web != null) web.setVisibility(View.VISIBLE);
        onScreen = resumed && cover == null;
        takeShortcut();
    }

    // --- lifecycle ---

    @Override
    protected void onResume() {
        super.onResume();
        resumed = true;
        onScreen = cover == null && lockView == null;
        if (web != null) web.onResume();
        if (lockView == null && !unlocking && leftAt != 0 && lockOn()
                && SystemClock.elapsedRealtime() - leftAt > LOCK_GRACE_MS) lock();
        if (lockView != null && !unlocking && !declined) askUnlock();
        CallService.reconsider();
        CallService.poke(this);
        notifyPage();
        takeShortcut();
    }

    @Override
    protected void onPause() {
        super.onPause();
        resumed = false;
        onScreen = false;
        if (!unlocking) {
            // Going away for real (not just to the screen lock prompt).
            leftAt = lockSoon ? SystemClock.elapsedRealtime() - LOCK_GRACE_MS - 1 : SystemClock.elapsedRealtime();
            lockSoon = false;
            declined = false;
        }
        CookieManager.getInstance().flush();
        // If a call is still ringing when the app is put away, the phone takes over.
        root.postDelayed(CallService::reconsider, 800);
    }

    @Override
    protected void onStop() {
        super.onStop();
        setShowWhenLocked(false);
        setTurnScreenOn(false);
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        if (web == null || !loaded || cover != null) {
            moveTaskToBack(true);
            return;
        }
        // The page closes whatever is on top; leave the app only when it has nothing left to close.
        web.evaluateJavascript("window.uncookedBack?window.uncookedBack():(()=>{const open=[...document.querySelectorAll('dialog[open]')].pop();"
                + "if(!open)return false;if(!open.classList.contains('call-layer'))open.close();return true})()", closed -> {
            if (!"true".equals(closed)) moveTaskToBack(true);
        });
    }

    @Override
    protected void onDestroy() {
        if (web != null) {
            ((ViewGroup) web.getParent()).removeView(web);
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }
}
