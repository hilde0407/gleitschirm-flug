package de.gleitschirm.flugbuch;

/** Luftraumprüfung ohne Android-Abhängigkeiten – gleiche Regeln wie check() in js/airspace.js. */
public class AirCheck {
    public static class Space {
        public String name; public int sev;
        public double loM, hiM; public boolean loAgl, hiAgl;
        public double minLat, minLon, maxLat, maxLon;
        public double[] r; // lat0, lon0, lat1, lon1, ...
    }
    public static class Result { public int lvl; public Space s; public double dist; public String why = ""; }

    static final double M_LAT = 111320, NEAR_H = 500, NEAR_V = 100, LOW_TOL = 30;

    static boolean inside(double[] r, double lat, double lon) {
        boolean c = false; int n = r.length / 2;
        for (int i = 0, j = n - 1; i < n; j = i++) {
            double aLat = r[2 * i], aLon = r[2 * i + 1], bLat = r[2 * j], bLon = r[2 * j + 1];
            if ((aLon > lon) != (bLon > lon) && lat < (bLat - aLat) * (lon - aLon) / (bLon - aLon) + aLat) c = !c;
        }
        return c;
    }

    static double edgeDist(double[] r, double lat, double lon) {
        double kx = M_LAT * Math.cos(Math.toRadians(lat)), md = Double.MAX_VALUE; int n = r.length / 2;
        for (int i = 0, j = n - 1; i < n; j = i++) {
            double ax = (r[2 * j + 1] - lon) * kx, ay = (r[2 * j] - lat) * M_LAT, bx = (r[2 * i + 1] - lon) * kx, by = (r[2 * i] - lat) * M_LAT;
            double dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
            double t = L > 0 ? -(ax * dx + ay * dy) / L : 0; t = Math.max(0, Math.min(1, t));
            md = Math.min(md, Math.hypot(ax + t * dx, ay + t * dy));
        }
        return md;
    }

    public static Result check(Space[] list, double lat, double lon, double alt, double ground) {
        Result best = new Result();
        if (list == null) return best;
        for (Space s : list) {
            double m = 0.01;
            if (lat < s.minLat - m || lat > s.maxLat + m || lon < s.minLon - m || lon > s.maxLon + m) continue;
            double lo = (s.loAgl && s.loM == 0) ? -1e9 : (s.loAgl ? ground + s.loM : s.loM);
            double hi = s.hiAgl ? ground + s.hiM : s.hiM;
            boolean inn = inside(s.r, lat, lon);
            double dist = inn ? 0 : edgeDist(s.r, lat, lon);
            int lvl = 0; String why = "";
            if (inn && alt >= lo - LOW_TOL && alt <= hi) { lvl = 2; why = "im Luftraum"; }
            else if (inn && alt < lo - LOW_TOL && alt >= lo - NEAR_V) { lvl = 1; why = Math.round(lo - alt) + " m unter der Untergrenze"; }
            else if (!inn && dist <= NEAR_H && alt >= lo - NEAR_V && alt <= hi + NEAR_V) { lvl = 1; why = Math.round(dist) + " m vom Rand"; }
            if (lvl == 0) continue;
            if (best.s == null || lvl > best.lvl || (lvl == best.lvl && s.sev > best.s.sev) || (lvl == best.lvl && s.sev == best.s.sev && dist < best.dist)) {
                best.lvl = lvl; best.s = s; best.dist = dist; best.why = why;
            }
        }
        return best;
    }
}
