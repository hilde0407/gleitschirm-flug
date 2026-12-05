package de.gleitschirm.flugbuch;

import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioTrack;

/** Erzeugt Vario-Töne (Steigen: Pieptöne, Sinken: Dauerton) und die Höhenwarnung selbst – keine Tondateien, keine Lizenzen. */
public class VarioSound implements Runnable {
    static final int RATE = 22050;
    volatile boolean on = true;
    volatile double vario = 0;          // m/s
    volatile boolean enabled = true;
    volatile double volume = 0.8;       // 0..1
    volatile double climbMin = 0.3;     // ab hier piept es
    volatile double sinkAlarm = -2.5;   // darunter Dauerton
    volatile int alarm = 0;             // 0 keiner, 1 Obergrenze, 2 Untergrenze

    private Thread th;

    void start() { th = new Thread(this, "vario"); th.setDaemon(true); th.start(); }
    void stop() { on = false; }

    @Override
    public void run() {
        int min = AudioTrack.getMinBufferSize(RATE, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT);
        AudioTrack at;
        try {
            at = new AudioTrack(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build(),
                    new AudioFormat.Builder().setSampleRate(RATE).setEncoding(AudioFormat.ENCODING_PCM_16BIT).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build(),
                    Math.max(min, 4096), AudioTrack.MODE_STREAM, android.media.AudioManager.AUDIO_SESSION_ID_GENERATE);
        } catch (Throwable t) { return; }
        at.play();
        final int N = 441; // 20 ms
        short[] buf = new short[N];
        double phase = 0, t = 0;      // Phase der Schwingung, Zeit im aktuellen Ton
        double toneT = 0;             // Zeit seit Beginn der aktuellen Pieppause/-periode
        double lfo = 0;
        while (on) {
            double v = vario, vol = enabled ? volume : 0;
            int al = alarm;
            for (int i = 0; i < N; i++) {
                double s = 0, dt = 1.0 / RATE;
                if (vol > 0) {
                    if (al != 0) { // Höhenwarnung: schneller Zweiklang; 3 = Luftraum erreicht (Sirene), 4 = Luftraum nah (Pieptakt)
                        double f = ((int) (toneT * 6) % 2 == 0) ? 1000 : 1400;
                        if (al == 2) f = ((int) (toneT * 4) % 2 == 0) ? 300 : 450;
                        if (al == 3) f = ((int) (toneT * 3) % 2 == 0) ? 650 : 1150;
                        if (al == 4) f = ((int) (toneT * 4) % 4 == 0) ? 880 : 0;
                        phase += 2 * Math.PI * f * dt;
                        s = f > 0 ? Math.sin(phase) * 0.9 : 0;
                    } else if (v <= sinkAlarm) { // Sinkalarm: tiefer, pulsierender Ton
                        lfo += 2 * Math.PI * 8 * dt;
                        phase += 2 * Math.PI * (230 + 20 * Math.sin(lfo)) * dt;
                        double sq = Math.sin(phase); s = (sq + 0.5 * Math.sin(2 * phase)) * 0.55;
                    } else if (v >= climbMin) { // Steigen: Piep, Höhe und Takt steigen mit dem Steigen
                        double f = Math.min(1500, 520 + 130 * v);
                        double period = Math.max(0.16, Math.min(0.85, 0.8 / (1 + 0.55 * v)));
                        double pos = toneT % period, len = period * 0.5;
                        if (pos < len) {
                            double env = Math.min(1, pos / 0.008) * Math.min(1, (len - pos) / 0.012);
                            phase += 2 * Math.PI * f * dt;
                            s = Math.sin(phase) * env * 0.8;
                        }
                    }
                }
                toneT += dt;
                if (toneT > 1000) toneT = 0;
                buf[i] = (short) (s * vol * 30000);
            }
            at.write(buf, 0, N);
        }
        try { at.stop(); at.release(); } catch (Throwable ignored) { }
    }
}
