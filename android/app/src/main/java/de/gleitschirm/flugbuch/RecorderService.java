package de.gleitschirm.flugbuch;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.os.IBinder;
import android.os.PowerManager;
import android.os.Vibrator;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.content.SharedPreferences;

import java.io.File;
import java.io.FileOutputStream;
import java.util.Locale;

/**
 * Zeichnet den Flug im Vordergrund-Dienst auf (läuft auch bei gesperrtem Bildschirm).
 * Jeder Punkt wird sofort an die Datei rec.csv angehängt: "ms,lat,lon,alt,speed" – übersteht Abstürze.
 */
public class RecorderService extends Service implements LocationListener, SensorEventListener {
    static volatile boolean running = false;
    static volatile int count = 0;
    static volatile long startMs = 0;
    static volatile double lat, lon, alt, speed, vario, acc;
    static volatile long lastFixMs = 0;
    static volatile double baroAlt = Double.NaN;   // Höhe aus dem Luftdruck (relativ zur Normalatmosphäre)
    static volatile boolean hasBaro = false;
    static volatile int alarmState = 0;
    static volatile AirCheck.Space[] air = null;           // Lufträume der Umgebung (von der App geliefert)
    static volatile int airLvl = 0; static volatile String airTxt = ""; static volatile double airDist = 0;
    static volatile String airMuted = "";                   // für diesen Luftraum Ton aus, bis ein anderer kommt
    private double groundRef = Double.NaN; private long lastAir = 0;
    static volatile long testUntil = 0; static volatile double testVal = 0;
    static VarioSound sound;
    private static final String CH = "rec2";

    private LocationManager lm;
    private FileOutputStream out;
    private PowerManager.WakeLock wl;
    private double lastAlt = Double.NaN, smooth = Double.NaN;
    private SensorManager sm;
    private double altLP = Double.NaN; private long lastLP = 0;
    private final double[] hist = new double[8]; private final long[] histT = new long[8]; private int hi = 0, hn = 0; private long lastPush = 0;
    private double bVario = 0; private boolean baroOk = false;
    private Thread tick; private long lastNote = 0;
    private long lastT = 0;


    /** Letzte bekannte Position als Text ("47.12345, 10.12345 (Höhe 1234 m, vor 2 min)") oder null */
    static String posText() {
        if (lastFixMs <= 0 || (lat == 0 && lon == 0)) return null;
        long min = Math.max(0, (System.currentTimeMillis() - lastFixMs) / 60000);
        return String.format(Locale.US, "%.5f, %.5f (Höhe %d m, %s)", lat, lon, Math.round(alt), min < 1 ? "gerade eben" : "vor " + min + " min");
    }
    static String posLink() { return String.format(Locale.US, "https://www.google.com/maps?q=%.5f,%.5f", lat, lon); }

    /** Pilotendaten für die Notfallkarte (von der App geliefert), null = nicht freigegeben */
    static org.json.JSONObject card(Context c) {
        try { String t = prefs(c).getString("card", null); if (t == null) return null; org.json.JSONObject o = new org.json.JSONObject(t); org.json.JSONArray l = o.optJSONArray("lines"); return l != null && l.length() > 0 ? o : null; } catch (Exception e) { return null; }
    }

    /** Dauerbenachrichtigung; mit Notfallkarte auch auf dem Sperrbildschirm lesbar (Tippen öffnet die Karte über dem Sperrbildschirm) */
    static Notification buildNote(Context c) {
        NotificationManager nm = (NotificationManager) c.getSystemService(NOTIFICATION_SERVICE);
        NotificationChannel ch = new NotificationChannel(CH, "Flugaufzeichnung", NotificationManager.IMPORTANCE_LOW);
        ch.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        nm.createNotificationChannel(ch);
        try { nm.deleteNotificationChannel("rec"); } catch (Exception ignored) { }
        org.json.JSONObject cd = card(c);
        Notification.Builder b = new Notification.Builder(c, CH).setSmallIcon(android.R.drawable.ic_menu_mylocation).setOngoing(true).setOnlyAlertOnce(true).setContentTitle("Flugbuch zeichnet auf");
        int fl = PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT;
        if (cd == null) {
            b.setContentText("Tippen zum Öffnen").setContentIntent(PendingIntent.getActivity(c, 0, new Intent(c, MainActivity.class), fl));
        } else {
            try {
                org.json.JSONArray l = cd.getJSONArray("lines"); StringBuilder sb = new StringBuilder();
                for (int i = 0; i < l.length(); i++) { if (i > 0) sb.append('\n'); sb.append(l.getString(i)); }
                String pt = posText();
                if (pt != null) { sb.append("\nLetzte Position: ").append(pt).append('\n').append(posLink()); }
                b.setContentText(l.getString(0) + " · Tippen: Notfallkarte").setStyle(new Notification.BigTextStyle().bigText(sb.toString()))
                        .setVisibility(Notification.VISIBILITY_PUBLIC)
                        .setContentIntent(PendingIntent.getActivity(c, 1, new Intent(c, EmergencyActivity.class), fl));
                org.json.JSONArray calls = cd.optJSONArray("calls");
                for (int i = 0; calls != null && i < calls.length() && i < 2; i++) {
                    org.json.JSONObject k = calls.getJSONObject(i);
                    Intent dial = new Intent(Intent.ACTION_DIAL, android.net.Uri.parse("tel:" + android.net.Uri.encode(k.optString("p"))));
                    b.addAction(android.R.drawable.sym_action_call, "Anrufen: " + k.optString("n"), PendingIntent.getActivity(c, 10 + i, dial, fl));
                }
            } catch (Exception e) { b.setContentText("Tippen zum Öffnen").setContentIntent(PendingIntent.getActivity(c, 0, new Intent(c, MainActivity.class), fl)); }
        }
        return b.build();
    }

    /** Benachrichtigung neu aufbauen, wenn sich die Notfallkarte ändert */
    static void refreshNote(Context c) {
        if (!running) return;
        try { ((NotificationManager) c.getSystemService(NOTIFICATION_SERVICE)).notify(1, buildNote(c)); } catch (Exception ignored) { }
    }

    static File file(Context c) { return new File(c.getFilesDir(), "rec.csv"); }

    @Override
    public int onStartCommand(Intent in, int flags, int id) {
        ctx = getApplicationContext();
        if (running) return START_STICKY;
        Notification n = buildNote(this);
        if (Build.VERSION.SDK_INT >= 29) startForeground(1, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
        else startForeground(1, n);
        try {
            out = new FileOutputStream(file(this), true); // anhängen: nach einem Absturz geht es weiter
            lm = (LocationManager) getSystemService(LOCATION_SERVICE);
            lm.requestLocationUpdates(LocationManager.GPS_PROVIDER, 1000, 0, this);
            PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
            wl = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "flugbuch:rec");
            wl.acquire(12 * 60 * 60 * 1000L);
        } catch (SecurityException | java.io.IOException e) {
            stopSelf();
            return START_NOT_STICKY;
        }
        running = true; startMs = System.currentTimeMillis(); lastFixMs = 0;
        sound = new VarioSound(); applyOpts(sound); sound.start();
        sm = (SensorManager) getSystemService(SENSOR_SERVICE);
        Sensor ps = sm.getDefaultSensor(Sensor.TYPE_PRESSURE);
        hasBaro = ps != null;
        if (ps != null) sm.registerListener(this, ps, SensorManager.SENSOR_DELAY_GAME);
        tick = new Thread(new Runnable() { @Override public void run() { while (running) { try { Thread.sleep(250); } catch (InterruptedException e) { return; } update(); long nw = System.currentTimeMillis(); if (nw - lastNote > 60000) { lastNote = nw; if (card(RecorderService.this) != null) refreshNote(RecorderService.this); } } } });
        tick.setDaemon(true); tick.start();
        count = 0;
        try (java.io.BufferedReader r = new java.io.BufferedReader(new java.io.FileReader(file(this)))) { while (r.readLine() != null) count++; } catch (Exception ignored) { }
        return START_STICKY;
    }

    static SharedPreferences prefs(Context c) { return c.getSharedPreferences("fb_rec", MODE_PRIVATE); }

    static void applyOpts(VarioSound v) {
        if (v == null || ctx == null) return;
        SharedPreferences p = prefs(ctx);
        v.enabled = p.getBoolean("snd", true);
        v.volume = p.getInt("vol", 80) / 100.0;
        v.climbMin = p.getFloat("climb", 0.3f);
        v.sinkAlarm = p.getFloat("sink", -2.5f);
    }
    static Context ctx;

    @Override
    public void onSensorChanged(SensorEvent e) {
        double p = e.values[0];
        double a = 44330.0 * (1.0 - Math.pow(p / 1013.25, 1.0 / 5.255));
        long now = System.currentTimeMillis();
        if (Double.isNaN(altLP)) { altLP = a; lastLP = now; }
        double dt = Math.max(0.001, (now - lastLP) / 1000.0); lastLP = now;
        altLP += (a - altLP) * (dt / (0.35 + dt));
        baroAlt = altLP; baroOk = true;
    }
    @Override public void onAccuracyChanged(Sensor s, int a) { }

    /** alle 250 ms: Vario aus Luftdruck (sonst GPS), Töne und Höhenwarnung nachführen */
    private void update() {
        long now = System.currentTimeMillis();
        double v = vario;
        if (baroOk && !Double.isNaN(altLP)) {
            hist[hi] = altLP; histT[hi] = now; hi = (hi + 1) % hist.length; if (hn < hist.length) hn++;
            // Höhe von vor etwa 1,5 s
            int k = -1; for (int i = 0; i < hn; i++) { double age = (now - histT[i]) / 1000.0; if (age >= 1.0 && (k < 0 || age < (now - histT[k]) / 1000.0)) k = i; }
            if (k >= 0) { double age = (now - histT[k]) / 1000.0; double raw = (altLP - hist[k]) / age; bVario += (raw - bVario) * 0.45; }
            v = bVario; vario = v;
        }
        VarioSound sd = sound; if (sd == null) return;
        if (now < testUntil) v = testVal;
        sd.vario = v;
        // Höhenwarnung (GPS-Höhe in m MSL)
        SharedPreferences p = prefs(this);
        double ceil = p.getFloat("ceil", 0), floor = p.getFloat("floor", 0), a = alt;
        int al = 0;
        if (lastFixMs > 0 && now - lastFixMs < 10000) {
            if (ceil > 0 && a >= ceil) al = 1; else if (floor > 0 && a <= floor && a > 0) al = 2;
        }
        // Luftraum (1 Hz): Geländehöhe = GPS-Höhe des ersten Punkts der Aufzeichnung
        if (now - lastAir >= 1000) {
            lastAir = now;
            if (Double.isNaN(groundRef) && lastFixMs > 0) groundRef = alt;
            if (air != null && lastFixMs > 0 && now - lastFixMs < 10000 && p.getBoolean("airOn", true)) {
                AirCheck.Result r = AirCheck.check(air, lat, lon, alt, Double.isNaN(groundRef) ? alt : groundRef);
                airLvl = r.lvl; airDist = r.dist; airTxt = r.s == null ? "" : r.s.name + "|" + (r.s.loAgl ? (r.s.loM == 0 ? "GND" : Math.round(r.s.loM) + " m AGL") : Math.round(r.s.loM) + " m") + "|" + (r.s.hiAgl ? Math.round(r.s.hiM) + " m AGL" : Math.round(r.s.hiM) + " m") + "|" + r.why;
            } else { airLvl = 0; airTxt = ""; }
        }
        if (airLvl > 0 && !airMuted.equals(airTxt.split("\\|")[0])) { al = airLvl == 2 ? 3 : (al == 0 ? 4 : al); }
        if (airLvl == 0) airMuted = "";
        if (al != alarmState) {
            alarmState = al; sd.alarm = al;
            if (al != 0 && p.getBoolean("vibe", true)) { try { ((Vibrator) getSystemService(VIBRATOR_SERVICE)).vibrate(new long[]{0, 400, 200, 400, 200, 400}, -1); } catch (Exception ignored) { } }
        }
    }

    @Override
    public void onLocationChanged(Location l) {
        if (!l.hasAltitude()) return;
        long t = l.getTime();
        double a = l.getAltitude(), sp = l.hasSpeed() ? l.getSpeed() : 0;
        // Vario aus geglätteter GPS-Höhe
        smooth = Double.isNaN(smooth) ? a : smooth + 0.3 * (a - smooth);
        if (!baroOk && !Double.isNaN(lastAlt) && t > lastT) vario = (smooth - lastAlt) / ((t - lastT) / 1000.0);
        lastAlt = smooth; lastT = t;
        lat = l.getLatitude(); lon = l.getLongitude(); alt = a; speed = sp; acc = l.hasAccuracy() ? l.getAccuracy() : 0; lastFixMs = System.currentTimeMillis();
        try {
            out.write(String.format(Locale.US, "%d,%.6f,%.6f,%.1f,%.1f\n", t, lat, lon, a, sp).getBytes("UTF-8"));
            out.flush();
            count++;
        } catch (Exception ignored) { }
    }

    @Override public void onProviderEnabled(String p) { }
    @Override public void onProviderDisabled(String p) { }
    @Override public void onStatusChanged(String p, int s, Bundle b) { }

    @Override
    public void onDestroy() {
        running = false; alarmState = 0; airLvl = 0; airTxt = ""; airMuted = "";
        if (sound != null) { sound.stop(); sound = null; }
        try { if (sm != null) sm.unregisterListener(this); } catch (Exception ignored) { }
        try { if (lm != null) lm.removeUpdates(this); } catch (Exception ignored) { }
        try { if (out != null) out.close(); } catch (Exception ignored) { }
        if (wl != null && wl.isHeld()) wl.release();
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent i) { return null; }
}
