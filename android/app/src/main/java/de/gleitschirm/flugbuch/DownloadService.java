package de.gleitschirm.flugbuch;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;

/**
 * Hält die App während des Platz-Downloads am Leben (Vordergrunddienst mit Fortschritts-Benachrichtigung),
 * damit der Download weiterläuft, wenn die App nicht im Vordergrund ist. Die Arbeit selbst macht die Web-Oberfläche.
 */
public class DownloadService extends Service {
    static volatile boolean running = false;
    private static final String CH = "dl";
    private PowerManager.WakeLock wl;

    static Notification build(Context c, String text, int pct) {
        PendingIntent pi = PendingIntent.getActivity(c, 0, new Intent(c, MainActivity.class), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(c, CH) : new Notification.Builder(c);
        b.setContentTitle("Flugbuch lädt Plätze").setContentText(text).setSmallIcon(android.R.drawable.stat_sys_download).setContentIntent(pi).setOngoing(true).setOnlyAlertOnce(true);
        if (pct >= 0) b.setProgress(100, pct, false); else b.setProgress(0, 0, true);
        return b.build();
    }

    static void update(Context c, String text, int pct) {
        if (!running) return;
        ((NotificationManager) c.getSystemService(NOTIFICATION_SERVICE)).notify(2, build(c, text, pct));
    }

    @Override
    public int onStartCommand(Intent in, int flags, int id) {
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= 26) nm.createNotificationChannel(new NotificationChannel(CH, "Platz-Download", NotificationManager.IMPORTANCE_LOW));
        Notification n = build(this, "Start …", -1);
        if (Build.VERSION.SDK_INT >= 29) startForeground(2, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        else startForeground(2, n);
        PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
        if (wl == null) { wl = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "flugbuch:dl"); wl.acquire(60 * 60 * 1000L); }
        running = true;
        return START_NOT_STICKY;
    }

    @Override
    public void onDestroy() {
        running = false;
        if (wl != null && wl.isHeld()) wl.release();
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent i) { return null; }
}
