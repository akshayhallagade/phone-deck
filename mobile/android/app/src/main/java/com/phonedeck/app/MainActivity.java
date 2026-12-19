package com.phonedeck.app;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ActivityInfo;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.app.DownloadManager;
import android.os.Environment;
import android.webkit.JavascriptInterface;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import android.net.ConnectivityManager;
import android.content.BroadcastReceiver;
import android.content.IntentFilter;
import android.provider.Settings;
import android.net.Network;
import android.net.NetworkCapabilities;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.ConnectException;
import java.net.SocketTimeoutException;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.util.Collections;

import com.google.android.gms.common.moduleinstall.InstallStatusListener;
import com.google.android.gms.common.moduleinstall.ModuleInstall;
import com.google.android.gms.common.moduleinstall.ModuleInstallClient;
import com.google.android.gms.common.moduleinstall.ModuleInstallRequest;
import com.google.android.gms.common.moduleinstall.ModuleInstallStatusUpdate;
import com.google.mlkit.vision.codescanner.GmsBarcodeScanner;
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Phone Deck for Android: a full-screen WebView that shows the deck served by
 * the Phone Deck agent on your PC, plus a small native bridge (window.PhoneDeck)
 * for QR scanning, haptics, keep-awake and switching PCs.
 */
public class MainActivity extends Activity {
    private static final String SETUP_URL = "file:///android_asset/setup.html";
    private static final int DEFAULT_PORT = 8765;

    private WebView web;
    private SharedPreferences prefs;
    private String baseUrl;
    /** The page asked for files (an upload): where to send the ones picked. */
    private ValueCallback<Uri[]> pickCb;
    private static final int PICK = 41;
    /** A link shared from another app, waiting for the page to send it to the PC. */
    private volatile String sharedLink;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        prefs = getSharedPreferences("phonedeck", MODE_PRIVATE);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        if (Build.VERSION.SDK_INT >= 28) {
            // Draw the green status bar behind the camera notch too (the page pads it with safe-area insets).
            WindowManager.LayoutParams lp = getWindow().getAttributes();
            lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            getWindow().setAttributes(lp);
        }

        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#0B0E0C"));
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        s.setTextZoom(100);
        s.setAllowFileAccess(true);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        web.addJavascriptInterface(new Bridge(), "PhoneDeck");
        web.setWebViewClient(new Client());
        // Files page, upload: the page's "choose files" opens the phone's file picker.
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams params) {
                if (pickCb != null) pickCb.onReceiveValue(null);
                pickCb = cb;
                Intent i = new Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")
                    .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
                try { startActivityForResult(Intent.createChooser(i, "Send to PC"), PICK); } catch (Exception e) { pickCb = null; return false; }
                return true;
            }
        });
        // Files page, download: a PC file comes to the phone's Downloads folder (shows in the notification bar).
        web.setDownloadListener((url, ua, disposition, mime, length) -> {
            try {
                // Files page links are /api/file/<real name>: use that name as is (Android's guess turns "a.txt" into "a.bin").
                Uri u0 = Uri.parse(url);
                String name = u0.getPath() != null && u0.getPath().startsWith("/api/file/") && u0.getLastPathSegment() != null
                    ? u0.getLastPathSegment().replaceAll("[\\\\/:*?\"<>|]", "_")
                    : URLUtil.guessFileName(url, disposition, mime);
                DownloadManager.Request r = new DownloadManager.Request(Uri.parse(url))
                    .setTitle(name).setDescription("from your PC")
                    .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                    .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, "Phone Deck/" + name);
                ((DownloadManager) getSystemService(DOWNLOAD_SERVICE)).enqueue(r);
                Toast.makeText(this, "Downloading " + name, Toast.LENGTH_SHORT).show();
            } catch (Exception e) {
                Toast.makeText(this, "Couldn't download: " + e.getMessage(), Toast.LENGTH_LONG).show();
            }
        });
        if (Build.VERSION.SDK_INT < 31 && savedInstanceState == null) showLaunch(); else setContentView(web);
        hideSystemUi();
        applyOrientation(prefs.getString("orientation", "auto"));

        takeShare(getIntent());
        baseUrl = prefs.getString("url", null);
        if (savedInstanceState != null) {
            web.restoreState(savedInstanceState);
            if (baseUrl != null && !isSetupShowing()) startWatchdog();
        } else if (baseUrl == null) {
            showSetup(null);
        } else {
            load(baseUrl);
        }
    }

    /**
     * Android 12+ plays the launch animation (res/drawable/splash_launch.xml) as its own splash screen.
     * Older phones get the same animation here: on top of the page while it loads underneath, then it fades away.
     */
    private void showLaunch() {
        android.widget.FrameLayout root = new android.widget.FrameLayout(this);
        android.widget.FrameLayout cover = new android.widget.FrameLayout(this);
        cover.setBackgroundColor(getColor(R.color.splash_background));
        cover.setClickable(true); // a tap during the animation doesn't land on the page underneath
        android.widget.ImageView logo = new android.widget.ImageView(this);
        logo.setImageResource(R.drawable.splash_launch);
        int size = Math.round(192 * getResources().getDisplayMetrics().density);
        cover.addView(logo, new android.widget.FrameLayout.LayoutParams(size, size, android.view.Gravity.CENTER));
        root.addView(web);
        root.addView(cover);
        setContentView(root);
        ((android.graphics.drawable.Animatable) logo.getDrawable()).start();
        // the drawing takes ~0.8 s; hold it a moment, then fade
        cover.postDelayed(() -> cover.animate().alpha(0f).setDuration(250).withEndAction(() -> root.removeView(cover)), 1100);
    }

    @Override
    protected void onActivityResult(int req, int result, Intent data) {
        super.onActivityResult(req, result, data);
        if (req != PICK || pickCb == null) return;
        Uri[] picked = null;
        if (result == RESULT_OK && data != null) {
            if (data.getClipData() != null) {
                picked = new Uri[data.getClipData().getItemCount()];
                for (int i = 0; i < picked.length; i++) picked[i] = data.getClipData().getItemAt(i).getUri();
            } else if (data.getData() != null) picked = new Uri[] { data.getData() };
        }
        pickCb.onReceiveValue(picked);
        pickCb = null;
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (takeShare(intent)) callJs("phoneDeckShared", "");
    }

    /** Keep the first web link from a "share" so the page can open it on the PC. */
    private boolean takeShare(Intent i) {
        if (i == null || !Intent.ACTION_SEND.equals(i.getAction())) return false;
        String t = i.getStringExtra(Intent.EXTRA_TEXT);
        if (t == null) return false;
        java.util.regex.Matcher m = java.util.regex.Pattern.compile("https?://\\S+").matcher(t);
        sharedLink = m.find() ? m.group() : t.trim();
        return true;
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        web.saveState(outState);
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) hideSystemUi();
    }

    @SuppressWarnings("deprecation")
    private void applyOrientation(String mode) {
        if ("landscape".equals(mode)) setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
        else if ("portrait".equals(mode)) setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT);
        else setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
    }

    /** Rotating brings the system bars back, so hide them again. */
    @Override
    public void onConfigurationChanged(android.content.res.Configuration c) {
        super.onConfigurationChanged(c);
        hideSystemUi();
    }

    private void hideSystemUi() {
        // Android 11 (30) uses the older flags too: with the newer call some phones cover the app with an
        // invisible window that swallows the first tap after launch.
        if (Build.VERSION.SDK_INT >= 31) {
            getWindow().setDecorFitsSystemWindows(false);
            WindowInsetsController c = getWindow().getInsetsController();
            if (c != null) {
                c.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                c.hide(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
            }
        } else {
            getWindow().getDecorView().setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                    | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
        }
    }

    @SuppressWarnings("deprecation")
    @Override
    public void onBackPressed() {
        // Let the web app close its sheets/editor first.
        web.evaluateJavascript("window.phoneDeckBack ? String(window.phoneDeckBack()) : 'false'", value -> {
            if (value != null && value.contains("true")) return;
            if (isSetupShowing() && baseUrl != null) { load(baseUrl); return; }
            moveTaskToBack(true);
        });
    }

    private boolean isSetupShowing() {
        String u = web.getUrl();
        return u != null && u.startsWith("file:");
    }

    /** A home Wi-Fi address hangs for minutes on mobile data (black screen) instead of failing, so give up early. */
    private final Runnable watchdog = () -> showSetup("can't reach " + Uri.parse(baseUrl).getAuthority() + " · no answer");

    private void startWatchdog() {
        web.removeCallbacks(watchdog);
        web.postDelayed(watchdog, 8000);
    }

    private void load(String url) {
        web.loadUrl(url);
        startWatchdog();
    }

    private void showSetup(String error) {
        web.removeCallbacks(watchdog);
        web.stopLoading();
        String url = SETUP_URL;
        if (error != null) url += "?error=" + Uri.encode(error);
        web.loadUrl(url);
    }

    /** "192.168.1.5" -> "http://192.168.1.5:8765/" */
    static String normalize(String input) {
        String s = input.trim();
        if (s.isEmpty()) return null;
        if (!s.matches("(?i)^https?://.*")) s = "http://" + s;
        Uri u = Uri.parse(s);
        if (u.getHost() == null || u.getHost().isEmpty()) return null;
        int port = u.getPort() > 0 ? u.getPort() : DEFAULT_PORT;
        return u.getScheme().toLowerCase() + "://" + u.getHost() + ":" + port + "/";
    }

    private void connectTo(String url) { connectTo(url, ""); }

    private void connectTo(String url, String fragment) {
        baseUrl = url;
        try {
            JSONArray recent = new JSONArray(prefs.getString("recent", "[]"));
            JSONArray next = new JSONArray().put(url);
            for (int i = 0; i < recent.length() && next.length() < 5; i++) {
                if (!url.equals(recent.getString(i))) next.put(recent.getString(i));
            }
            prefs.edit().putString("url", url).putString("recent", next.toString()).apply();
        } catch (Exception e) {
            prefs.edit().putString("url", url).apply();
        }
        load(url + fragment);
    }

    private void callJs(String fn, String arg) {
        web.post(() -> web.evaluateJavascript("window." + fn + " && window." + fn + "(" + JSONObject.quote(arg) + ")", null));
    }

    /**
     * The scanner is a Google Play services module. Play Store installs fetch it automatically, but an APK
     * installed by hand does not, so ask for it first. Does nothing when it is already on the phone.
     */
    private void prepareScan() {
        GmsBarcodeScanner scanner = GmsBarcodeScanning.getClient(this);
        ModuleInstallClient modules = ModuleInstall.getClient(this);
        InstallStatusListener listener = new InstallStatusListener() {
            @Override
            public void onInstallStatusUpdated(ModuleInstallStatusUpdate u) {
                int st = u.getInstallState();
                if (st == ModuleInstallStatusUpdate.InstallState.STATE_COMPLETED) {
                    modules.unregisterListener(this);
                    runOnUiThread(() -> startScan(scanner));
                } else if (st == ModuleInstallStatusUpdate.InstallState.STATE_FAILED
                        || st == ModuleInstallStatusUpdate.InstallState.STATE_CANCELED) {
                    modules.unregisterListener(this);
                    callJs("onQrError", "could not download the scanner (" + u.getErrorCode() + "), use the pin");
                }
            }
        };
        modules.installModules(ModuleInstallRequest.newBuilder().addApi(scanner).setListener(listener).build())
            .addOnSuccessListener(r -> {
                if (r.areModulesAlreadyInstalled()) startScan(scanner);
                else Toast.makeText(this, "Getting the QR scanner, one moment…", Toast.LENGTH_LONG).show();
            })
            .addOnFailureListener(e -> callJs("onQrError", String.valueOf(e.getMessage())));
    }

    private void startScan(GmsBarcodeScanner scanner) {
        scanner.startScan()
            .addOnSuccessListener(code -> callJs("onQr", code.getRawValue() == null ? "" : code.getRawValue()))
            .addOnCanceledListener(() -> callJs("onQrError", "cancelled"))
            .addOnFailureListener(e -> callJs("onQrError", String.valueOf(e.getMessage())));
    }

    private class Client extends WebViewClient {
        @Override
        public void onPageCommitVisible(WebView view, String url) {
            if (url.startsWith("http")) view.removeCallbacks(watchdog);
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri u = request.getUrl();
            if ("file".equals(u.getScheme())) return false;
            if (baseUrl != null) {
                Uri b = Uri.parse(baseUrl);
                if (b.getHost() != null && b.getHost().equals(u.getHost()) && b.getPort() == u.getPort()) return false;
            }
            // Anything else opens in the normal browser.
            try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (Exception ignored) { }
            return true;
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (!request.isForMainFrame() || isSetupShowing()) return;
            String host = request.getUrl().getHost() + ":" + request.getUrl().getPort();
            showSetup("can't reach " + host + " · " + error.getDescription());
        }
    }

    /** Exposed to the page as window.PhoneDeck. */
    private class Bridge {
        @JavascriptInterface public boolean isApp() { return true; }

        /** Update the app from the PC: download its PhoneDeck.apk, then open Android's installer (you tap Update). */
        @JavascriptInterface
        public void installUpdate(String url) {
            runOnUiThread(() -> {
                if (Build.VERSION.SDK_INT >= 26 && !getPackageManager().canRequestPackageInstalls()) {
                    Toast.makeText(MainActivity.this, "Allow Phone Deck to install updates, then go back and tap update again", Toast.LENGTH_LONG).show();
                    startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getPackageName())));
                    return;
                }
                try {
                    DownloadManager dm = (DownloadManager) getSystemService(DOWNLOAD_SERVICE);
                    DownloadManager.Request r = new DownloadManager.Request(Uri.parse(url))
                        .setTitle("Phone Deck update").setMimeType("application/vnd.android.package-archive")
                        .setDestinationInExternalFilesDir(MainActivity.this, null, "update-" + System.currentTimeMillis() + ".apk");
                    long id = dm.enqueue(r);
                    BroadcastReceiver done = new BroadcastReceiver() {
                        @Override public void onReceive(Context c, Intent i) {
                            if (i.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1) != id) return;
                            try { unregisterReceiver(this); } catch (Exception ignored) { }
                            Uri apk = dm.getUriForDownloadedFile(id);
                            if (apk == null) { callJs("onUpdate", "download failed"); return; }
                            Intent in = new Intent(Intent.ACTION_VIEW).setDataAndType(apk, "application/vnd.android.package-archive")
                                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                            startActivity(in);
                            callJs("onUpdate", "ready");
                        }
                    };
                    IntentFilter f = new IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE);
                    if (Build.VERSION.SDK_INT >= 33) registerReceiver(done, f, Context.RECEIVER_EXPORTED); else registerReceiver(done, f);
                    callJs("onUpdate", "downloading");
                } catch (Exception e) { callJs("onUpdate", "error: " + e.getMessage()); }
            });
        }

        /** The PC tells the phone its network card address once logged in, so the phone can wake it later. */
        @JavascriptInterface
        public void savePc(String host, String mac) {
            if (host == null || mac == null || !mac.matches("(?i)([0-9a-f]{2}[:-]){5}[0-9a-f]{2}")) return;
            prefs.edit().putString("mac:" + host, mac).putString("lastPc", host).apply();
        }
        /** "pikachu|44:a3:..." for the last PC used, or "". */
        @JavascriptInterface
        public String lastPc() {
            String h = prefs.getString("lastPc", "");
            String m = prefs.getString("mac:" + h, "");
            return h.isEmpty() || m.isEmpty() ? "" : h + "|" + m;
        }
        /** Wake-on-LAN: the "magic packet" (6 x FF, then the address 16 times), broadcast on this Wi-Fi. */
        @JavascriptInterface
        public void wake(String mac) {
            new Thread(() -> {
                try {
                    String[] hex = mac.split("[:-]");
                    byte[] p = new byte[102];
                    for (int i = 0; i < 6; i++) p[i] = (byte) 0xff;
                    for (int i = 6; i < 102; i++) p[i] = (byte) Integer.parseInt(hex[(i - 6) % 6], 16);
                    String ip = localIp();
                    try (DatagramSocket sock = new DatagramSocket()) {
                        sock.setBroadcast(true);
                        for (int round = 0; round < 3; round++) {
                            for (String to : new String[] { "255.255.255.255", ip.isEmpty() ? null : ip.substring(0, ip.lastIndexOf('.')) + ".255" }) {
                                if (to == null) continue;
                                for (int port : new int[] { 9, 7 }) sock.send(new DatagramPacket(p, p.length, InetAddress.getByName(to), port));
                            }
                            Thread.sleep(300);
                        }
                    }
                    callJs("onWake", "ok");
                } catch (Exception e) { callJs("onWake", "error: " + e.getMessage()); }
            }).start();
        }
        /** What the phone is connected to: {"wifi":true,"cell":false,"vpn":true,"internet":true} */
        @JavascriptInterface
        public String netState() {
            JSONObject o = new JSONObject();
            try {
                ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
                boolean wifi = false, cell = false, vpn = false, internet = false;
                for (Network n : cm.getAllNetworks()) {
                    NetworkCapabilities c = cm.getNetworkCapabilities(n);
                    if (c == null) continue;
                    if (c.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) { vpn = true; continue; }
                    if (c.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) wifi = true;
                    if (c.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)) cell = true;
                    if (c.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)) internet = true;
                }
                o.put("wifi", wifi).put("cell", cell).put("vpn", vpn).put("internet", internet);
            } catch (Exception e) { /* leave empty */ }
            return o.toString();
        }
        /** Try each "host:port": ok / refused (PC on, nothing listening) / timeout (asleep, off or blocked). Answers via onProbe. */
        @JavascriptInterface
        public void probe(String addrsJson) {
            new Thread(() -> {
                JSONObject out = new JSONObject();
                try {
                    JSONArray a = new JSONArray(addrsJson);
                    Thread[] ts = new Thread[a.length()];
                    for (int i = 0; i < a.length(); i++) {
                        String addr = a.getString(i);
                        ts[i] = new Thread(() -> {
                            String res;
                            try (Socket so = new Socket()) {
                                int c = addr.lastIndexOf(':');
                                so.connect(new InetSocketAddress(addr.substring(0, c), Integer.parseInt(addr.substring(c + 1))), 3000);
                                res = "ok";
                            } catch (ConnectException e) { res = String.valueOf(e.getMessage()).contains("ECONNREFUSED") ? "refused" : "unreachable"; }
                            catch (SocketTimeoutException e) { res = "timeout"; }
                            catch (Exception e) { res = "unreachable"; }
                            synchronized (out) { try { out.put(addr, res); } catch (Exception ignored) { } }
                        });
                        ts[i].start();
                    }
                    for (Thread t : ts) t.join(4000);
                } catch (Exception e) { /* bad list */ }
                synchronized (out) { callJs("onProbe", out.toString()); }
            }).start();
        }

        @JavascriptInterface public String version() { return BuildConfig.VERSION_NAME; }

        @JavascriptInterface public String takeShared() { String s = sharedLink; sharedLink = null; return s == null ? "" : s; }

        @JavascriptInterface public String current() { return baseUrl == null ? "" : baseUrl; }

        // ponytail: keyed by the PC's name, so a device on the same Wi-Fi/tailnet faking that name could get the
        // token. Both networks are private; tie it to a PC key the server proves if that ever matters.
        /** One login per PC, shared by all its addresses (home Wi-Fi and Tailscale). */
        @JavascriptInterface public String sharedToken(String host) { return prefs.getString("token:" + host, ""); }

        @JavascriptInterface
        public void saveToken(String host, String token) { prefs.edit().putString("token:" + host, token).apply(); }

        @JavascriptInterface public String recent() { return prefs.getString("recent", "[]"); }

        @JavascriptInterface
        @SuppressWarnings("deprecation")
        public void vibrate(long ms) {
            Vibrator v = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
            if (v == null || !v.hasVibrator()) return;
            long d = Math.max(5, Math.min(ms, 1000));
            if (Build.VERSION.SDK_INT >= 26) v.vibrate(VibrationEffect.createOneShot(d, VibrationEffect.DEFAULT_AMPLITUDE));
            else v.vibrate(d);
        }

        @JavascriptInterface
        public void keepScreenOn(boolean on) {
            runOnUiThread(() -> {
                if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            });
        }

        @JavascriptInterface
        public void copy(String text) {
            ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
            if (cm != null) cm.setPrimaryClip(ClipData.newPlainText("Phone Deck", text));
        }

        @JavascriptInterface public void changePc() { runOnUiThread(() -> showSetup(null)); }

        @JavascriptInterface
        public boolean connect(String input) {
            String url = normalize(input);
            if (url == null) return false;
            // Keep "#pin=123456" from a scanned QR code so the app pairs in one step.
            int hash = input.indexOf("#pin=");
            String pin = hash >= 0 ? input.substring(hash) : "";
            runOnUiThread(() -> connectTo(url, pin));
            return true;
        }

        /** "landscape" (either side), "portrait" or "auto". Remembered for the next launch. */
        @JavascriptInterface
        public void setOrientation(String mode) {
            prefs.edit().putString("orientation", mode).apply();
            runOnUiThread(() -> applyOrientation(mode));
        }

        /** This phone's Wi-Fi IPv4 address, used to look for PCs on the same network. */
        @JavascriptInterface
        public String localIp() {
            try {
                for (NetworkInterface ni : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                    if (!ni.isUp() || ni.isLoopback()) continue;
                    for (InetAddress a : Collections.list(ni.getInetAddresses())) {
                        if (a instanceof Inet4Address && a.isSiteLocalAddress()) return a.getHostAddress();
                    }
                }
            } catch (Exception ignored) { }
            return "";
        }

        @JavascriptInterface
        public void scanQr() {
            runOnUiThread(MainActivity.this::prepareScan);
        }
    }
}
