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

import java.io.File;
import java.io.FileOutputStream;
import java.util.Locale;

/**
 * Zeichnet den Flug im Vordergrund-Dienst auf (läuft auch bei gesperrtem Bildschirm).
 * Jeder Punkt wird sofort an die Datei rec.csv angehängt: "ms,lat,lon,alt,speed" – übersteht Abstürze.
 */
public class RecorderService extends Service implements LocationListener {
    static volatile boolean running = false;
    static volatile int count = 0;
    static volatile long startMs = 0;
    static volatile double lat, lon, alt, speed, vario, acc;
    static volatile long lastFixMs = 0;
    private static final String CH = "rec";

    private LocationManager lm;
    private FileOutputStream out;
    private PowerManager.WakeLock wl;
    private double lastAlt = Double.NaN, smooth = Double.NaN;
    private long lastT = 0;

    static File file(Context c) { return new File(c.getFilesDir(), "rec.csv"); }

    @Override
    public int onStartCommand(Intent in, int flags, int id) {
        if (running) return START_STICKY;
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= 26) nm.createNotificationChannel(new NotificationChannel(CH, "Flugaufzeichnung", NotificationManager.IMPORTANCE_LOW));
        PendingIntent pi = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification n = (Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, CH) : new Notification.Builder(this))
                .setContentTitle("Flugbuch zeichnet auf").setContentText("Tippen zum Öffnen")
                .setSmallIcon(android.R.drawable.ic_menu_mylocation).setContentIntent(pi).setOngoing(true).build();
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
        count = 0;
        try (java.io.BufferedReader r = new java.io.BufferedReader(new java.io.FileReader(file(this)))) { while (r.readLine() != null) count++; } catch (Exception ignored) { }
        return START_STICKY;
    }

    @Override
    public void onLocationChanged(Location l) {
        if (!l.hasAltitude()) return;
        long t = l.getTime();
        double a = l.getAltitude(), sp = l.hasSpeed() ? l.getSpeed() : 0;
        // Vario aus geglätteter GPS-Höhe
        smooth = Double.isNaN(smooth) ? a : smooth + 0.3 * (a - smooth);
        if (!Double.isNaN(lastAlt) && t > lastT) vario = (smooth - lastAlt) / ((t - lastT) / 1000.0);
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
        running = false;
        try { if (lm != null) lm.removeUpdates(this); } catch (Exception ignored) { }
        try { if (out != null) out.close(); } catch (Exception ignored) { }
        if (wl != null && wl.isHeld()) wl.release();
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent i) { return null; }
}
