package de.gleitschirm.flugbuch;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Notfallkarte: zeigt die Pilotendaten auch über dem Sperrbildschirm (nur solange eine Aufzeichnung läuft
 * und der Pilot es erlaubt hat). Rein native Ansicht, die restliche App bleibt gesperrt.
 */
public class EmergencyActivity extends Activity {
    private Runnable updater; private android.os.Handler handler;
    @Override protected void onDestroy() { if (handler != null && updater != null) handler.removeCallbacks(updater); super.onDestroy(); }

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        if (android.os.Build.VERSION.SDK_INT >= 27) setShowWhenLocked(true);
        else getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED);
        getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        float d = getResources().getDisplayMetrics().density;
        int p = (int) (20 * d);

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL); root.setBackgroundColor(Color.parseColor("#0b1a2e")); root.setPadding(p, p * 2, p, p);
        TextView h = new TextView(this);
        h.setText("Notfallkarte Pilot"); h.setTextColor(Color.parseColor("#ffb703")); h.setTextSize(24); h.setTypeface(Typeface.DEFAULT_BOLD);
        root.addView(h);
        TextView sub = new TextView(this);
        sub.setText("Flugbuch zeichnet gerade einen Flug auf"); sub.setTextColor(Color.parseColor("#9fb3c8")); sub.setTextSize(14);
        sub.setPadding(0, 0, 0, p / 2);
        root.addView(sub);

        final TextView pos = new TextView(this);
        pos.setTextColor(Color.parseColor("#7ee0a3")); pos.setTextSize(17); pos.setPadding(0, 0, 0, p / 2);
        root.addView(pos);
        final android.os.Handler hd = new android.os.Handler();
        final Runnable upd = new Runnable() { @Override public void run() {
            String t = RecorderService.posText();
            pos.setText(t == null ? "Letzte Position: noch kein GPS" : "Letzte Position: " + t);
            hd.postDelayed(this, 5000);
        } };
        upd.run();
        this.updater = upd; this.handler = hd;

        ScrollView sv = new ScrollView(this);
        LinearLayout box = new LinearLayout(this); box.setOrientation(LinearLayout.VERTICAL);
        sv.addView(box);
        root.addView(sv, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        JSONObject card = RecorderService.card(this);
        try {
            if (card == null) { TextView t = new TextView(this); t.setText("Keine Pilotdaten freigegeben."); t.setTextColor(Color.WHITE); t.setTextSize(18); box.addView(t); }
            else {
                JSONArray lines = card.optJSONArray("lines");
                for (int i = 0; lines != null && i < lines.length(); i++) {
                    TextView t = new TextView(this);
                    t.setText(lines.getString(i)); t.setTextColor(Color.WHITE); t.setTextSize(i == 0 ? 24 : 18); t.setPadding(0, p / 3, 0, p / 3);
                    if (i == 0) t.setTypeface(Typeface.DEFAULT_BOLD);
                    box.addView(t);
                }
                JSONArray calls = card.optJSONArray("calls");
                for (int i = 0; calls != null && i < calls.length(); i++) {
                    final JSONObject c = calls.getJSONObject(i);
                    Button bt = new Button(this);
                    bt.setText("Anrufen: " + c.optString("n") + "  " + c.optString("p")); bt.setAllCaps(false); bt.setTextSize(18);
                    bt.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) {
                        startActivity(new Intent(Intent.ACTION_DIAL, Uri.parse("tel:" + Uri.encode(c.optString("p")))));
                    } });
                    LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                    lp.topMargin = p / 2; box.addView(bt, lp);
                }
            }
        } catch (Exception ignored) { }

        Button mp = new Button(this);
        mp.setText("Position in Karte öffnen"); mp.setAllCaps(false); mp.setTextSize(17);
        mp.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) {
            if (RecorderService.posText() == null) return;
            try { startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(RecorderService.posLink()))); } catch (Exception ignored) { }
        } });
        Button sh = new Button(this);
        sh.setText("Position teilen"); sh.setAllCaps(false); sh.setTextSize(17);
        sh.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) {
            String t = RecorderService.posText(); if (t == null) return;
            Intent i = new Intent(Intent.ACTION_SEND); i.setType("text/plain");
            i.putExtra(Intent.EXTRA_TEXT, "Notfall, meine letzte Position: " + t + "\n" + RecorderService.posLink());
            startActivity(Intent.createChooser(i, "Position teilen"));
        } });
        LinearLayout.LayoutParams lq = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lq.topMargin = p / 2; root.addView(mp, lq); root.addView(sh, lq);
        Button x = new Button(this);
        x.setText("Schließen"); x.setAllCaps(false);
        x.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) { finish(); } });
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = p / 2; root.addView(x, lp);
        setContentView(root);
    }
}
