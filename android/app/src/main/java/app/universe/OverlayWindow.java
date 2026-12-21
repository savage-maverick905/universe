package app.universe;

import android.content.Context;
import android.content.Intent;
import android.graphics.PixelFormat;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.util.DisplayMetrics;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * The floating popup for one bank alert, drawn with WindowManager (TYPE_APPLICATION_OVERLAY on Android 8+) in Universe's dark style.
 * It shows the app, the amount it could read and a snippet of the alert, and lets you say what it was in one tap: a regular transaction,
 * a loan / debt, spending from a Set Aside (picked by NAME; no balance is ever shown), dismiss it, or "Remind me later".
 * Everything runs on the main thread. If Android took the "display over other apps" permission away, nothing is drawn and nothing crashes.
 */
final class OverlayWindow {
    private OverlayWindow() {}

    private static final int BG = 0xFF131316, STROKE = 0xFF2C2C33, TEXT = 0xFFF4F4F5, DIM = 0xFFA0A0AA, ORANGE = 0xFFFF6B1A, BTN = 0xFF222228, DANGER = 0xFFF87171, OK = 0xFF34D399;
    private static final long IDLE_MS = 60_000L, SAFETY_MS = 10 * 60_000L;
    private static final Pattern AMOUNT = Pattern.compile("(?i)(?:\\u20A6|ngn|\\bn(?=\\s?\\d))\\s?([0-9][0-9,]*(?:\\.[0-9]{1,2})?)");
    private static final Pattern IN = Pattern.compile("(?i)(credited|received|has sent you|sent you|incoming|credit alert|deposit)");
    private static final Pattern OUT = Pattern.compile("(?i)(debited|you have sent|you sent|transfer of|payment of|purchase|withdraw|paid|debit alert)");

    private static final Handler H = new Handler(Looper.getMainLooper());
    private static WindowManager wm;
    private static LinearLayout card;
    private static String showingId;
    private static JSONObject item;
    private static Runnable closeHook, idle;

    static boolean visible() { return card != null; }
    static void onClose(Runnable r) { closeHook = r; }

    // ------------------------------------------------------------------ show / hide
    static void show(final Context ctx, final String id) {
        final Context app = ctx.getApplicationContext();
        H.post(new Runnable() {
            @Override public void run() {
                try {
                    if (!Overlay.granted(app)) return; // permission taken away: nothing to draw
                    if (card != null) {
                        // one popup at a time: a second alert waits a few seconds; the same one is already up
                        Overlay.schedule(app, id, System.currentTimeMillis() + (id.equals(showingId) ? SAFETY_MS : 5000L));
                        return;
                    }
                    JSONObject it = Capture.find(app, id);
                    if (it == null) return;
                    item = it; showingId = id;
                    wm = (WindowManager) app.getSystemService(Context.WINDOW_SERVICE);
                    card = new LinearLayout(app);
                    card.setOrientation(LinearLayout.VERTICAL);
                    card.setBackground(rounded(BG, 20, STROKE, app));
                    int pad = dp(app, 16);
                    card.setPadding(pad, pad, pad, pad);
                    card.setElevation(dp(app, 12));
                    main(app);
                    wm.addView(card, params(app));
                    // If the process is killed under an untouched popup, this brings it back instead of losing the alert.
                    Overlay.schedule(app, id, System.currentTimeMillis() + SAFETY_MS);
                } catch (Exception e) {
                    hide(false); // BadTokenException / SecurityException: the permission was revoked while drawing
                }
            }
        });
    }

    /** Removes the popup. notifyClose: let the service stop itself. */
    static void hide(boolean notifyClose) {
        try {
            if (idle != null) H.removeCallbacks(idle);
            idle = null;
            if (wm != null && card != null) wm.removeViewImmediate(card);
        } catch (Exception ignored) {
            // already gone
        }
        card = null; showingId = null; item = null;
        if (notifyClose && closeHook != null) closeHook.run();
    }

    private static WindowManager.LayoutParams params(Context app) {
        DisplayMetrics dm = app.getResources().getDisplayMetrics();
        int width = Math.min(dm.widthPixels - dp(app, 24), dp(app, 420));
        int type = Build.VERSION.SDK_INT >= 26 ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY : WindowManager.LayoutParams.TYPE_PHONE;
        WindowManager.LayoutParams lp = new WindowManager.LayoutParams(width, ViewGroup.LayoutParams.WRAP_CONTENT, type,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN, PixelFormat.TRANSLUCENT);
        lp.gravity = Gravity.TOP | Gravity.CENTER_HORIZONTAL;
        lp.y = dp(app, 44);
        return lp;
    }

    /** Every screen change counts as use: the popup is only left alone if you do nothing for a minute. */
    private static void touch(final Context app) {
        if (idle != null) H.removeCallbacks(idle);
        final String id = showingId;
        idle = new Runnable() {
            @Override public void run() {
                if (id != null && id.equals(showingId)) { hide(true); Overlay.ignored(app, id); }
            }
        };
        H.postDelayed(idle, IDLE_MS);
    }

    // ------------------------------------------------------------------ screens
    private static void main(final Context app) {
        card.removeAllViews(); touch(app);
        final String id = showingId;
        String[] d = describe(item);
        LinearLayout head = row(app);
        head.setGravity(Gravity.CENTER_VERTICAL);
        View dot = new View(app); dot.setBackground(rounded(ORANGE, 8, 0, app));
        LinearLayout.LayoutParams dl = new LinearLayout.LayoutParams(dp(app, 8), dp(app, 8)); dl.rightMargin = dp(app, 8);
        head.addView(dot, dl);
        head.addView(text(app, d[0], 13, DIM, true));
        card.addView(head);
        TextView amount = text(app, d[1], 28, TEXT, true);
        amount.setPadding(0, dp(app, 6), 0, 0);
        card.addView(amount);
        if (d[2].length() > 0) card.addView(text(app, d[2], 13, d[2].startsWith("Money in") ? OK : DIM, true));
        TextView snip = text(app, d[3], 13, DIM, false);
        snip.setMaxLines(3); snip.setEllipsize(android.text.TextUtils.TruncateAt.END); snip.setPadding(0, dp(app, 6), 0, dp(app, 10));
        card.addView(snip);

        card.addView(label(app, "Regular transaction"));
        LinearLayout a = row(app);
        a.addView(btn(app, "Income", false, new View.OnClickListener() { @Override public void onClick(View v) { confirm(app, "regular", "income", null, null, "Income"); } }), weight(app));
        a.addView(btn(app, "Expense", false, new View.OnClickListener() { @Override public void onClick(View v) { confirm(app, "regular", "expense", null, null, "Expense"); } }), weight(app));
        a.addView(btn(app, "Transfer", false, new View.OnClickListener() { @Override public void onClick(View v) { confirm(app, "regular", "transfer", null, null, "Transfer between my accounts"); } }), weight(app));
        card.addView(a);

        card.addView(label(app, "Loan / debt"));
        LinearLayout b = row(app);
        b.addView(btn(app, "I borrowed", false, new View.OnClickListener() { @Override public void onClick(View v) { confirm(app, "loan", "borrowed", null, null, "Money I borrowed"); } }), weight(app));
        b.addView(btn(app, "I lent", false, new View.OnClickListener() { @Override public void onClick(View v) { confirm(app, "loan", "lent", null, null, "Money I lent"); } }), weight(app));
        b.addView(btn(app, "Repayment", false, new View.OnClickListener() { @Override public void onClick(View v) { confirm(app, "loan", "repayment", null, null, "A loan repayment"); } }), weight(app));
        card.addView(b);

        JSONArray labels = Overlay.labels(app);
        card.addView(label(app, "Set Aside"));
        if (labels.length() > 0) {
            card.addView(btn(app, "Spent from a Set Aside…", false, new View.OnClickListener() { @Override public void onClick(View v) { setAsides(app); } }), fill(app));
        } else {
            TextView hint = text(app, "Open Orbit once to list your Set Asides here.", 12, DIM, false);
            card.addView(hint);
        }

        LinearLayout c = row(app);
        c.setPadding(0, dp(app, 10), 0, 0);
        c.addView(btn(app, "Remind me later", false, new View.OnClickListener() { @Override public void onClick(View v) { snoozes(app); } }), weight(app));
        c.addView(btn(app, "Dismiss", false, new View.OnClickListener() {
            @Override public void onClick(View v) {
                Capture.drop(app, new JSONArray().put(id).toString()); // gone for good: it will not come back from the notification shade
                hide(true);
            }
        }, DANGER), weight(app));
        card.addView(c);
    }

    private static void setAsides(final Context app) {
        card.removeAllViews(); touch(app);
        card.addView(text(app, "Which Set Aside?", 17, TEXT, true));
        card.addView(text(app, "Names only. Orbit checks what is left when you review.", 12, DIM, false));
        LinearLayout list = new LinearLayout(app);
        list.setOrientation(LinearLayout.VERTICAL);
        JSONArray labels = Overlay.labels(app);
        for (int i = 0; i < labels.length(); i++) {
            final JSONObject o = labels.optJSONObject(i);
            if (o == null) continue;
            final String name = o.optString("name"), parent = o.optString("parentName");
            final String sid = o.optString("id");
            list.addView(btn(app, parent.length() > 0 ? name + "  ·  " + parent : name, false, new View.OnClickListener() {
                @Override public void onClick(View v) { confirm(app, "set_aside", "expense", sid, name, "Spent from \"" + name + "\""); }
            }), fill(app));
        }
        ScrollView sv = new ScrollView(app);
        sv.addView(list);
        card.addView(sv, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, labels.length() > 4 ? dp(app, 240) : ViewGroup.LayoutParams.WRAP_CONTENT)); // a long list scrolls inside a fixed height
        card.addView(btn(app, "Back", false, new View.OnClickListener() { @Override public void onClick(View v) { main(app); } }), fill(app));
    }

    private static void snoozes(final Context app) {
        card.removeAllViews(); touch(app);
        final String id = showingId;
        card.addView(text(app, "Remind me later", 17, TEXT, true));
        card.addView(text(app, "This popup closes now and comes back after:", 12, DIM, false));
        LinearLayout r1 = row(app), r2 = row(app);
        r1.addView(snoozeBtn(app, id, 5, "5 min"), weight(app)); r1.addView(snoozeBtn(app, id, 15, "15 min"), weight(app)); r1.addView(snoozeBtn(app, id, 30, "30 min"), weight(app));
        r2.addView(snoozeBtn(app, id, 60, "1 hr"), weight(app));
        int def = Overlay.snooze(app);
        r2.addView(snoozeBtn(app, id, def, "Usual (" + (def % 60 == 0 && def >= 60 ? (def / 60) + " hr" : def + " min") + ")"), weight(app));
        card.addView(r1); card.addView(r2);
        card.addView(btn(app, "Back", false, new View.OnClickListener() { @Override public void onClick(View v) { main(app); } }), fill(app));
    }

    private static View snoozeBtn(final Context app, final String id, final int minutes, String label) {
        return btn(app, label, false, new View.OnClickListener() {
            @Override public void onClick(View v) {
                hide(true);                       // closes straight away...
                Overlay.snooze(app, id, minutes); // ...and is put back on the clock, surviving the process being suspended
                try { Toast.makeText(app, "Reminder set", Toast.LENGTH_SHORT).show(); } catch (Exception ignored) { /* no toast */ }
            }
        });
    }

    /** Step 2 after picking what it was: keep it for later, or open Orbit now to confirm it (the Finance PIN is asked there, never here). */
    private static void confirm(final Context app, final String group, final String type, final String setAsideId, String setAsideName, String label) {
        card.removeAllViews(); touch(app);
        final String id = showingId;
        card.addView(text(app, label, 17, TEXT, true));
        card.addView(text(app, "Nothing is saved to Orbit from this popup. Your answer waits for you in Orbit, behind your PIN.", 12, DIM, false));
        card.addView(btn(app, "Save for later", true, new View.OnClickListener() {
            @Override public void onClick(View v) {
                if (Overlay.record(app, id, group, type, setAsideId)) { try { Toast.makeText(app, "Saved. Review it in Orbit.", Toast.LENGTH_SHORT).show(); } catch (Exception ignored) { /* no toast */ } }
                hide(true);
            }
        }), fill(app));
        card.addView(btn(app, "Open Orbit to review", false, new View.OnClickListener() {
            @Override public void onClick(View v) {
                Overlay.record(app, id, group, type, setAsideId);
                hide(true);
                try {
                    Intent i = new Intent(app, MainActivity.class).putExtra("url", "#/review")
                            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
                    app.startActivity(i);
                } catch (Exception ignored) {
                    // Orbit could not be opened from here; the answer is saved and waits in Orbit
                }
            }
        }), fill(app));
        card.addView(btn(app, "Back", false, new View.OnClickListener() { @Override public void onClick(View v) { main(app); } }), fill(app));
    }

    // ------------------------------------------------------------------ what the alert said (a quick read for display only; Orbit parses it properly)
    /** {app, amount, direction, snippet}. Display only. Nothing here is saved or sent. */
    static String[] describe(JSONObject it) {
        String app = it == null ? "" : it.optString("app"), title = it == null ? "" : it.optString("title"), body = it == null ? "" : it.optString("text");
        String all = title + " " + body, amount = "Amount in the alert", dir = "";
        Matcher m = AMOUNT.matcher(all);
        if (m.find()) amount = "\u20A6" + m.group(1);
        if (IN.matcher(all).find()) dir = "Money in (looks like)";
        else if (OUT.matcher(all).find()) dir = "Money out (looks like)";
        String snip = (title.length() > 0 && body.length() > 0 ? title + ": " + body : title + body).replaceAll("\\s+", " ").trim();
        if (snip.length() > 160) snip = snip.substring(0, 157) + "...";
        return new String[] { app.length() == 0 ? "Bank alert" : app, amount, dir, snip };
    }

    // ------------------------------------------------------------------ small view helpers
    private static int dp(Context c, int v) { return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, c.getResources().getDisplayMetrics())); }

    private static GradientDrawable rounded(int fill, int radiusDp, int stroke, Context c) {
        GradientDrawable g = new GradientDrawable();
        g.setColor(fill); g.setCornerRadius(dp(c, radiusDp));
        if (stroke != 0) g.setStroke(dp(c, 1), stroke);
        return g;
    }

    private static TextView text(Context c, String s, int sp, int color, boolean bold) {
        TextView t = new TextView(c);
        t.setText(s); t.setTextColor(color); t.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        if (bold) t.setTypeface(Typeface.DEFAULT_BOLD);
        return t;
    }

    private static TextView label(Context c, String s) {
        TextView t = text(c, s.toUpperCase(Locale.ROOT), 11, DIM, true);
        t.setLetterSpacing(0.06f); t.setPadding(0, dp(c, 10), 0, dp(c, 4));
        return t;
    }

    private static LinearLayout row(Context c) {
        LinearLayout r = new LinearLayout(c);
        r.setOrientation(LinearLayout.HORIZONTAL);
        return r;
    }

    private static LinearLayout.LayoutParams weight(Context c) {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        lp.setMargins(dp(c, 3), dp(c, 3), dp(c, 3), dp(c, 3));
        return lp;
    }

    private static LinearLayout.LayoutParams fill(Context c) {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.setMargins(0, dp(c, 3), 0, dp(c, 3));
        return lp;
    }

    private static TextView btn(Context c, String s, boolean primary, View.OnClickListener l) { return btn(c, s, primary, l, primary ? 0xFF000000 : TEXT); }

    /** At least 44dp tall so it is easy to hit, whatever the phone. */
    private static TextView btn(Context c, String s, boolean primary, View.OnClickListener l, int color) {
        TextView t = text(c, s, 14, color, true);
        t.setGravity(Gravity.CENTER);
        t.setMinHeight(dp(c, 44));
        t.setPadding(dp(c, 10), dp(c, 8), dp(c, 10), dp(c, 8));
        t.setBackground(rounded(primary ? ORANGE : BTN, 12, primary ? 0 : STROKE, c));
        t.setClickable(true);
        t.setOnClickListener(l);
        return t;
    }
}
