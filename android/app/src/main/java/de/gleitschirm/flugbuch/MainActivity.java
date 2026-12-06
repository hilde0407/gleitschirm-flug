package de.gleitschirm.flugbuch;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import androidx.webkit.WebViewAssetLoader;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Iterator;
import java.util.Map;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.List;

/**
 * Hülle um die Web-Oberfläche (assets/www). Die App besteht aus HTML/JavaScript;
 * Java liefert nur: Dateiauswahl, Dateien aus „Öffnen mit“ und „Teilen“, Speichern von Dateien, Zurück-Taste.
 */
public class MainActivity extends Activity {
    private static final String HOME = "https://appassets.androidplatform.net/assets/www/index.html";
    private static final int REQ_PICK = 1;
    private static final int REQ_SAVE = 2;
    private static final long MAX_BYTES = 60L * 1024 * 1024;

    private WebView web;
    private ValueCallback<Uri[]> chooser;
    private boolean pageReady = false;
    private final List<String[]> queue = new ArrayList<>(); // {Name, Base64} von außen geöffneter Dateien
    private byte[] saveBytes;
    private static final int REQ_PERM = 3;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        web = new WebView(this);
        setContentView(web);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(true);
        s.setMediaPlaybackRequiresUserGesture(false);

        final WebViewAssetLoader loader = new WebViewAssetLoader.Builder()
                .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this))
                .build();

        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return loader.shouldInterceptRequest(request.getUrl());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri u = request.getUrl();
                if ("appassets.androidplatform.net".equals(u.getHost())) return false;
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, u));
                } catch (ActivityNotFoundException e) {
                    // kein Browser: ignorieren
                }
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                pageReady = true;
                deliverQueue();
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> cb, FileChooserParams params) {
                if (chooser != null) chooser.onReceiveValue(null);
                chooser = cb;
                try {
                    startActivityForResult(params.createIntent(), REQ_PICK);
                } catch (ActivityNotFoundException e) {
                    chooser = null;
                    return false;
                }
                return true;
            }
        });

        web.addJavascriptInterface(new Bridge(), "Android");
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        web.loadUrl(HOME);
        handleIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        handleIntent(intent);
    }

    private void handleIntent(Intent in) {
        if (in == null) return;
        String a = in.getAction();
        List<Uri> uris = new ArrayList<>();
        if (Intent.ACTION_VIEW.equals(a) && in.getData() != null) {
            uris.add(in.getData());
        } else if (Intent.ACTION_SEND.equals(a)) {
            Uri u = in.getParcelableExtra(Intent.EXTRA_STREAM);
            if (u != null) uris.add(u);
        } else if (Intent.ACTION_SEND_MULTIPLE.equals(a)) {
            ArrayList<Uri> l = in.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (l != null) uris.addAll(l);
        }
        for (Uri u : uris) {
            try {
                byte[] b = readAll(u);
                queue.add(new String[]{nameOf(u), Base64.encodeToString(b, Base64.NO_WRAP)});
            } catch (Exception e) {
                Toast.makeText(this, "Datei nicht lesbar", Toast.LENGTH_LONG).show();
            }
        }
        in.setAction(null);
        deliverQueue();
    }

    private void deliverQueue() {
        if (!pageReady) return;
        for (String[] f : queue) {
            String js = "window.nativeFile&&window.nativeFile(" + quote(f[0]) + "," + quote(f[1]) + ")";
            web.evaluateJavascript(js, null);
        }
        queue.clear();
    }

    private static String quote(String s) {
        StringBuilder b = new StringBuilder("\"");
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '"' || c == '\\') b.append('\\').append(c);
            else if (c == '\n') b.append("\\n");
            else if (c == '\r') b.append("\\r");
            else if (c < 0x20) b.append(' ');
            else b.append(c);
        }
        return b.append('"').toString();
    }

    private String nameOf(Uri u) {
        String n = null;
        if ("content".equals(u.getScheme())) {
            try (Cursor c = getContentResolver().query(u, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
                if (c != null && c.moveToFirst()) n = c.getString(0);
            } catch (Exception ignored) {
            }
        }
        if (n == null) n = u.getLastPathSegment();
        return n == null ? "datei" : n;
    }

    private static byte[] readFile(java.io.File f) throws Exception {
        try (java.io.FileInputStream in = new java.io.FileInputStream(f)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[16384]; int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            return out.toByteArray();
        }
    }

    private byte[] readAll(Uri u) throws Exception {
        try (InputStream in = getContentResolver().openInputStream(u)) {
            if (in == null) throw new Exception("leer");
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            int n;
            while ((n = in.read(buf)) > 0) {
                out.write(buf, 0, n);
                if (out.size() > MAX_BYTES) throw new Exception("zu groß");
            }
            return out.toByteArray();
        }
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        super.onActivityResult(req, res, data);
        if (req == REQ_PICK) {
            if (chooser != null) {
                chooser.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(res, data));
                chooser = null;
            }
        } else if (req == REQ_SAVE) {
            if (res == RESULT_OK && data != null && data.getData() != null && saveBytes != null) {
                try (OutputStream o = getContentResolver().openOutputStream(data.getData())) {
                    o.write(saveBytes);
                    Toast.makeText(this, "Gespeichert", Toast.LENGTH_SHORT).show();
                } catch (Exception e) {
                    Toast.makeText(this, "Speichern fehlgeschlagen", Toast.LENGTH_LONG).show();
                }
            }
            saveBytes = null;
        }
    }

    private boolean wantLocate = false;

    /** Einmalige Standortbestimmung für die Karte: Ergebnis kommt als window.nativeLoc(lat, lon, genauigkeit) bzw. nativeLoc(null). */
    private void doLocate() {
        final android.location.LocationManager lm = (android.location.LocationManager) getSystemService(LOCATION_SERVICE);
        android.location.Location best = null;
        try {
            for (String p : new String[]{android.location.LocationManager.GPS_PROVIDER, android.location.LocationManager.NETWORK_PROVIDER}) {
                android.location.Location l = lm.getLastKnownLocation(p);
                if (l != null && (best == null || l.getTime() > best.getTime())) best = l;
            }
        } catch (SecurityException e) { best = null; }
        if (best != null && System.currentTimeMillis() - best.getTime() < 120000) { sendLoc(best); return; }
        final android.location.Location old = best;
        final android.location.LocationListener[] li = new android.location.LocationListener[1];
        final android.os.Handler h = new android.os.Handler(android.os.Looper.getMainLooper());
        li[0] = new android.location.LocationListener() {
            boolean done = false;
            @Override public void onLocationChanged(android.location.Location l) { if (done) return; done = true; try { lm.removeUpdates(this); } catch (Exception ignored) { } sendLoc(l); }
            @Override public void onProviderEnabled(String p) { }
            @Override public void onProviderDisabled(String p) { }
            @Override public void onStatusChanged(String p, int s, Bundle b) { }
        };
        try {
            boolean any = false;
            if (lm.isProviderEnabled(android.location.LocationManager.GPS_PROVIDER)) { lm.requestLocationUpdates(android.location.LocationManager.GPS_PROVIDER, 0, 0, li[0]); any = true; }
            if (lm.isProviderEnabled(android.location.LocationManager.NETWORK_PROVIDER)) { lm.requestLocationUpdates(android.location.LocationManager.NETWORK_PROVIDER, 0, 0, li[0]); any = true; }
            if (!any) { sendLoc(old); return; }
        } catch (SecurityException e) { sendLoc(old); return; }
        h.postDelayed(new Runnable() { @Override public void run() { try { lm.removeUpdates(li[0]); } catch (Exception ignored) { } sendLoc(old); } }, 15000);
    }

    private void sendLoc(android.location.Location l) {
        final String js = l == null ? "window.nativeLoc&&window.nativeLoc(null)"
                : "window.nativeLoc&&window.nativeLoc(" + l.getLatitude() + "," + l.getLongitude() + "," + (l.hasAccuracy() ? l.getAccuracy() : 0) + ")";
        runOnUiThread(new Runnable() { @Override public void run() { web.evaluateJavascript(js, null); } });
    }

    private void startRec() {
        Intent i = new Intent(this, RecorderService.class);
        if (android.os.Build.VERSION.SDK_INT >= 26) startForegroundService(i); else startService(i);
    }

    @Override
    public void onRequestPermissionsResult(int req, String[] perms, int[] res) {
        super.onRequestPermissionsResult(req, perms, res);
        if (req == 5) {
            if (checkSelfPermission(android.Manifest.permission.ACCESS_FINE_LOCATION) == android.content.pm.PackageManager.PERMISSION_GRANTED) doLocate();
            else { Toast.makeText(this, "Ohne Standortfreigabe keine Anzeige", Toast.LENGTH_LONG).show(); sendLoc(null); }
            return;
        }
        if (req != REQ_PERM) return;
        boolean ok = checkSelfPermission(android.Manifest.permission.ACCESS_FINE_LOCATION) == android.content.pm.PackageManager.PERMISSION_GRANTED;
        if (ok) startRec();
        else {
            Toast.makeText(this, "Ohne Standortfreigabe keine Aufzeichnung", Toast.LENGTH_LONG).show();
            web.evaluateJavascript("window.recDenied&&window.recDenied()", null);
        }
    }

    @Override
    public void onBackPressed() {
        web.evaluateJavascript("(window.onBack&&window.onBack())?'1':'0'", new ValueCallback<String>() {
            @Override
            public void onReceiveValue(String v) {
                if (v == null || !v.contains("1")) finish();
            }
        });
    }

    /** Von JavaScript aufrufbar als window.Android.* */
    private class Bridge {
        @JavascriptInterface
        public String version() {
            return "0.1.0";
        }


        /** HTTP-Aufruf für „Meine Touren“. req = JSON {url, method, headers, body}; Antwort kommt später als window.nativeHttp(id, JSON {status, headers, body}). */
        @JavascriptInterface
        public void http(final String id, final String req) {
            new Thread(new Runnable() {
                @Override
                public void run() {
                    JSONObject out = new JSONObject();
                    try {
                        JSONObject q = new JSONObject(req);
                        HttpURLConnection c = (HttpURLConnection) new URL(q.getString("url")).openConnection();
                        c.setConnectTimeout(15000);
                        c.setReadTimeout(60000);
                        c.setRequestMethod(q.optString("method", "GET"));
                        JSONObject h = q.optJSONObject("headers");
                        if (h != null) for (Iterator<String> it = h.keys(); it.hasNext(); ) { String k = it.next(); c.setRequestProperty(k, h.getString(k)); }
                        String body = q.optString("body", null);
                        if (body != null) {
                            c.setDoOutput(true);
                            try (OutputStream o = c.getOutputStream()) { o.write(body.getBytes("UTF-8")); }
                        }
                        int code = c.getResponseCode();
                        InputStream in = code >= 400 ? c.getErrorStream() : c.getInputStream();
                        ByteArrayOutputStream bo = new ByteArrayOutputStream();
                        if (in != null) {
                            byte[] buf = new byte[16384];
                            int n;
                            while ((n = in.read(buf)) > 0) { bo.write(buf, 0, n); if (bo.size() > MAX_BYTES) throw new Exception("zu groß"); }
                            in.close();
                        }
                        JSONObject hs = new JSONObject();
                        for (Map.Entry<String, java.util.List<String>> e : c.getHeaderFields().entrySet()) {
                            if (e.getKey() != null) hs.put(e.getKey().toLowerCase(), android.text.TextUtils.join(", ", e.getValue()));
                        }
                        out.put("status", code);
                        out.put("headers", hs);
                        out.put("body", bo.toString("UTF-8"));
                    } catch (Exception e) {
                        try { out.put("error", String.valueOf(e.getMessage())); } catch (Exception ignored) { }
                    }
                    final String js = "window.nativeHttp&&window.nativeHttp(" + quote(id) + "," + quote(out.toString()) + ")";
                    runOnUiThread(new Runnable() { @Override public void run() { web.evaluateJavascript(js, null); } });
                }
            }).start();
        }

        /** Hintergrund-Download: Dienst starten/stoppen und Fortschritt melden. */
        @JavascriptInterface
        public void dlStart() {
            runOnUiThread(new Runnable() { @Override public void run() {
                if (android.os.Build.VERSION.SDK_INT >= 33 && checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED)
                    requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS}, 4);
                Intent i = new Intent(MainActivity.this, DownloadService.class);
                if (android.os.Build.VERSION.SDK_INT >= 26) startForegroundService(i); else startService(i);
            } });
        }

        @JavascriptInterface
        public void dlProgress(final String text, final int pct) {
            runOnUiThread(new Runnable() { @Override public void run() { DownloadService.update(MainActivity.this, text, pct); } });
        }

        @JavascriptInterface
        public void dlStop() {
            runOnUiThread(new Runnable() { @Override public void run() { stopService(new Intent(MainActivity.this, DownloadService.class)); } });
        }

        /** Aktuellen Standort holen (fragt bei Bedarf nach der Freigabe). Antwort: window.nativeLoc. */
        @JavascriptInterface
        public void locate() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (checkSelfPermission(android.Manifest.permission.ACCESS_FINE_LOCATION) != android.content.pm.PackageManager.PERMISSION_GRANTED)
                        requestPermissions(new String[]{android.Manifest.permission.ACCESS_FINE_LOCATION}, 5);
                    else doLocate();
                }
            });
        }

        /** Aufzeichnung starten (fragt bei Bedarf nach der Standortfreigabe). */
        @JavascriptInterface
        public void recStart() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (checkSelfPermission(android.Manifest.permission.ACCESS_FINE_LOCATION) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
                        String[] p = android.os.Build.VERSION.SDK_INT >= 33
                                ? new String[]{android.Manifest.permission.ACCESS_FINE_LOCATION, android.Manifest.permission.POST_NOTIFICATIONS}
                                : new String[]{android.Manifest.permission.ACCESS_FINE_LOCATION};
                        requestPermissions(p, REQ_PERM);
                    } else {
                        if (android.os.Build.VERSION.SDK_INT >= 33 && checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED)
                            requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS}, 4);
                        startRec();
                    }
                }
            });
        }

        /** Aufzeichnung beenden (Datei bleibt, bis recDiscard). */
        @JavascriptInterface
        public void recStop() {
            runOnUiThread(new Runnable() { @Override public void run() { stopService(new Intent(MainActivity.this, RecorderService.class)); } });
        }

        /** Einstellungen für Töne und Höhenwarnung: JSON {snd, vol, climb, sink, ceil, floor, vibe} */
        @JavascriptInterface
        public void recOpts(String json) {
            try {
                JSONObject o = new JSONObject(json);
                android.content.SharedPreferences.Editor e = RecorderService.prefs(MainActivity.this).edit();
                if (o.has("snd")) e.putBoolean("snd", o.getBoolean("snd"));
                if (o.has("vol")) e.putInt("vol", o.getInt("vol"));
                if (o.has("climb")) e.putFloat("climb", (float) o.getDouble("climb"));
                if (o.has("sink")) e.putFloat("sink", (float) o.getDouble("sink"));
                if (o.has("ceil")) e.putFloat("ceil", (float) o.getDouble("ceil"));
                if (o.has("floor")) e.putFloat("floor", (float) o.getDouble("floor"));
                if (o.has("vibe")) e.putBoolean("vibe", o.getBoolean("vibe"));
                if (o.has("airOn")) e.putBoolean("airOn", o.getBoolean("airOn"));
                if (o.has("card")) { if (o.isNull("card")) e.remove("card"); else e.putString("card", o.get("card").toString()); }
                e.apply();
                RecorderService.refreshNote(getApplicationContext());
                RecorderService.ctx = getApplicationContext();
                RecorderService.applyOpts(RecorderService.sound);
            } catch (Exception ignored) { }
        }

        /** Versionsname der installierten App */
        @JavascriptInterface
        public String appVersion() {
            try { return getPackageManager().getPackageInfo(getPackageName(), 0).versionName; } catch (Exception e) { return ""; }
        }

        /** Lufträume der Umgebung für die Warnung: JSON-Liste [{n, sev, lo:[m,agl], hi:[m,agl], b:[lat0,lon0,lat1,lon1], r:[lat,lon,...]}] */
        @JavascriptInterface
        public int airSet(String json) {
            try {
                org.json.JSONArray a = new org.json.JSONArray(json);
                AirCheck.Space[] out = new AirCheck.Space[a.length()];
                for (int i = 0; i < out.length; i++) {
                    JSONObject o = a.getJSONObject(i); AirCheck.Space s = new AirCheck.Space();
                    s.name = o.getString("n"); s.sev = o.getInt("sev");
                    org.json.JSONArray lo = o.getJSONArray("lo"), hi = o.getJSONArray("hi"), b = o.getJSONArray("b"), r = o.getJSONArray("r");
                    s.loM = lo.getDouble(0); s.loAgl = lo.getInt(1) == 1; s.hiM = hi.getDouble(0); s.hiAgl = hi.getInt(1) == 1;
                    s.minLat = b.getDouble(0); s.minLon = b.getDouble(1); s.maxLat = b.getDouble(2); s.maxLon = b.getDouble(3);
                    s.r = new double[r.length()]; for (int k = 0; k < s.r.length; k++) s.r[k] = r.getDouble(k);
                    out[i] = s;
                }
                RecorderService.air = out; return out.length;
            } catch (Exception e) { return -1; }
        }

        /** Luftraumwarnung für den aktuellen Luftraum stummschalten (bis ein anderer kommt) */
        @JavascriptInterface
        public void airMute() { RecorderService.airMuted = RecorderService.airTxt.split("\\|")[0]; }

        /** Tonprobe: simuliert ein paar Sekunden Steigen (v>0) oder Sinken (v<0). Läuft nur während einer Aufzeichnung; sonst kurz ein eigener Ton. */
        @JavascriptInterface
        public void recTest(double v) {
            RecorderService.testVal = v; RecorderService.testUntil = System.currentTimeMillis() + 4000;
            if (!RecorderService.running) {
                final VarioSound t = new VarioSound(); RecorderService.ctx = getApplicationContext(); RecorderService.applyOpts(t); t.vario = v; t.start();
                new android.os.Handler(android.os.Looper.getMainLooper()).postDelayed(new Runnable() { @Override public void run() { t.stop(); } }, 4000);
            }
        }

        @JavascriptInterface
        public String recStatus() {
            try {
                JSONObject o = new JSONObject();
                o.put("on", RecorderService.running);
                o.put("n", RecorderService.count);
                o.put("start", RecorderService.startMs);
                o.put("lat", RecorderService.lat); o.put("lon", RecorderService.lon);
                o.put("alt", RecorderService.alt); o.put("speed", RecorderService.speed);
                o.put("vario", RecorderService.vario); o.put("acc", RecorderService.acc);
                o.put("baro", RecorderService.hasBaro); o.put("alarm", RecorderService.alarmState);
                o.put("airLvl", RecorderService.airLvl); o.put("air", RecorderService.airTxt); o.put("airD", RecorderService.airDist); o.put("airN", RecorderService.air == null ? 0 : RecorderService.air.length);
                o.put("age", RecorderService.lastFixMs == 0 ? -1 : System.currentTimeMillis() - RecorderService.lastFixMs);
                o.put("file", RecorderService.file(MainActivity.this).length());
                return o.toString();
            } catch (Exception e) { return "{}"; }
        }

        /** Inhalt der Aufzeichnung (CSV) oder leer. */
        @JavascriptInterface
        public String recRead() {
            try { return new String(readFile(RecorderService.file(MainActivity.this)), "UTF-8"); } catch (Exception e) { return ""; }
        }

        @JavascriptInterface
        public void recDiscard() {
            RecorderService.file(MainActivity.this).delete();
            RecorderService.count = 0; RecorderService.vario = 0;
        }

        /** Erinnerung zu einem Zeitpunkt (ms seit 1970) ansetzen; gleiche id überschreibt. at <= 0 löscht. */
        @JavascriptInterface
        public void remind(int id, String title, String text, double at) {
            try {
                android.app.AlarmManager am = (android.app.AlarmManager) getSystemService(ALARM_SERVICE);
                Intent i = new Intent(MainActivity.this, ReminderReceiver.class);
                i.putExtra("id", id); i.putExtra("title", title); i.putExtra("text", text);
                android.app.PendingIntent pi = android.app.PendingIntent.getBroadcast(MainActivity.this, id, i, android.app.PendingIntent.FLAG_UPDATE_CURRENT | (android.os.Build.VERSION.SDK_INT >= 23 ? android.app.PendingIntent.FLAG_IMMUTABLE : 0));
                am.cancel(pi);
                if (at > System.currentTimeMillis()) {
                    if (android.os.Build.VERSION.SDK_INT >= 23) am.setAndAllowWhileIdle(android.app.AlarmManager.RTC_WAKEUP, (long) at, pi); else am.set(android.app.AlarmManager.RTC_WAKEUP, (long) at, pi);
                    if (android.os.Build.VERSION.SDK_INT >= 33 && checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED)
                        requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS}, 4);
                }
            } catch (Exception ignored) { }
        }

        /** Datei über das Teilen-Menü weitergeben (WhatsApp, Mail, Cloud …). */
        @JavascriptInterface
        public void shareFile(final String name, final String mime, final String base64) {
            try {
                byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
                java.io.File dir = new java.io.File(getCacheDir(), "share"); dir.mkdirs();
                final java.io.File f = new java.io.File(dir, name.replaceAll("[^A-Za-z0-9._-]", "_"));
                try (java.io.FileOutputStream o = new java.io.FileOutputStream(f)) { o.write(bytes); }
                final String type = mime == null || mime.isEmpty() ? "application/octet-stream" : mime;
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        try {
                            android.net.Uri u = androidx.core.content.FileProvider.getUriForFile(MainActivity.this, getPackageName() + ".files", f);
                            Intent i = new Intent(Intent.ACTION_SEND);
                            i.setType(type); i.putExtra(Intent.EXTRA_STREAM, u); i.putExtra(Intent.EXTRA_SUBJECT, f.getName());
                            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                            startActivity(Intent.createChooser(i, "Teilen"));
                        } catch (Exception e) { Toast.makeText(MainActivity.this, "Teilen nicht möglich", Toast.LENGTH_LONG).show(); }
                    }
                });
            } catch (Exception e) { runOnUiThread(new Runnable() { @Override public void run() { Toast.makeText(MainActivity.this, "Teilen nicht möglich", Toast.LENGTH_LONG).show(); } }); }
        }

        /** Datei speichern: der Benutzer wählt Ort und Namen (Systemdialog). */
        @JavascriptInterface
        public void saveFile(final String name, final String mime, final String base64) {
            final byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    saveBytes = bytes;
                    Intent i = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                    i.addCategory(Intent.CATEGORY_OPENABLE);
                    i.setType(mime == null || mime.isEmpty() ? "application/octet-stream" : mime);
                    i.putExtra(Intent.EXTRA_TITLE, name);
                    try {
                        startActivityForResult(i, REQ_SAVE);
                    } catch (ActivityNotFoundException e) {
                        Toast.makeText(MainActivity.this, "Kein Dateimanager gefunden", Toast.LENGTH_LONG).show();
                    }
                }
            });
        }
    }
}
