package app.universe;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import java.util.Iterator;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Orbit alert popup: settings, scheduling and what you chose, all kept in the same private "orbit_capture" preferences as the alerts.
 *
 * When a new bank alert is caught (Capture.add) and you switched the popup on and Android lets Orbit "display over other apps", the popup is
 * scheduled for the delay you set. It survives the process being suspended: the due time is stored, and both a handler (short delays) and an
 * AlarmManager alarm (long ones, snoozes) fire it; whichever fires first wins, the other finds nothing due and does nothing.
 *
 * What the popup records is only what you SAID about an alert: {id, group, type, setAsideId?, ts}. Orbit's web code reads it later, behind the
 * Finance PIN. Nothing is saved to Orbit from here, and no balance is ever stored or shown: Set Asides are known by name only.
 * Used by the Orbit APK only (declared in app/src/finance/AndroidManifest.xml).
 */
final class Overlay {
    private Overlay() {}

    // The same limits as OVERLAY_LIMITS in apps/finance/lib/notice.js.
    static final int SECONDS_MAX = 600, MINUTES_MAX = 180, SNOOZE_MIN = 1, SNOOZE_MAX = 720;
    private static final int DEFAULT_DELAY = 10, DEFAULT_SNOOZE = 15, MAX_LABELS = 100, MAX_CHOICES = 300, MAX_IGNORED = 3;
    private static final long FAST_PATH_MS = 120_000L, STALE_MS = 3 * 24 * 60 * 60 * 1000L;
    private static final Object LOCK = new Object();
    static final String ACTION_SHOW = "app.universe.finance.OVERLAY_SHOW";

    private static SharedPreferences p(Context c) { return Capture.prefs(c); }

    static boolean supported() { return Capture.supported(); }

    /** Android's "Display over other apps" switch for Orbit. */
    static boolean granted(Context c) {
        try { return Build.VERSION.SDK_INT < 23 || Settings.canDrawOverlays(c); } catch (Exception e) { return false; }
    }
    static boolean enabled(Context c) { return p(c).getBoolean("ov_on", false); }
    static String unit(Context c) { return "m".equals(p(c).getString("ov_unit", "s")) ? "m" : "s"; }
    static int delay(Context c) { return clamp(p(c).getInt("ov_delay", DEFAULT_DELAY), 0, "m".equals(unit(c)) ? MINUTES_MAX : SECONDS_MAX); }
    static int snooze(Context c) { return clamp(p(c).getInt("ov_snooze", DEFAULT_SNOOZE), SNOOZE_MIN, SNOOZE_MAX); }
    static long delayMs(Context c) { return "m".equals(unit(c)) ? delay(c) * 60_000L : delay(c) * 1000L; }
    private static int clamp(int v, int lo, int hi) { return Math.max(lo, Math.min(hi, v)); }

    // ---------------------------------------------------------------- settings (what the Bridge exposes)
    static String status(Context c) {
        JSONObject o = new JSONObject();
        try {
            o.put("supported", supported());
            o.put("permission", supported() && granted(c));
            o.put("enabled", enabled(c));
            o.put("delay", delay(c));
            o.put("unit", unit(c));
            o.put("snoozeMinutes", snooze(c));
            o.put("pending", choices(c).length());
        } catch (Exception ignored) {
            // empty status
        }
        return o.toString();
    }

    /** {enabled, delay, unit: "s"|"m", snoozeMinutes}. Out-of-range numbers are clamped, never trusted. */
    static void configure(Context c, String json) {
        try {
            JSONObject o = new JSONObject(json);
            boolean on = o.optBoolean("enabled", false);
            String unit = "m".equals(o.optString("unit")) ? "m" : "s";
            int delay = clamp(o.optInt("delay", DEFAULT_DELAY), "m".equals(unit) ? 1 : 0, "m".equals(unit) ? MINUTES_MAX : SECONDS_MAX);
            int snooze = clamp(o.optInt("snoozeMinutes", DEFAULT_SNOOZE), SNOOZE_MIN, SNOOZE_MAX);
            p(c).edit().putBoolean("ov_on", on).putInt("ov_delay", delay).putString("ov_unit", unit).putInt("ov_snooze", snooze).apply();
            if (!on) cancelAll(c);
        } catch (Exception ignored) {
            // bad payload: keep the old settings
        }
    }

    // ---------------------------------------------------------------- Set Aside names (never amounts)
    static void setLabels(Context c, String json) {
        try {
            JSONArray in = new JSONArray(json), out = new JSONArray();
            for (int i = 0; i < in.length() && out.length() < MAX_LABELS; i++) {
                JSONObject o = in.optJSONObject(i);
                if (o == null) continue;
                String id = o.optString("id"), name = o.optString("name");
                if (id.length() == 0 || id.length() > 80 || name.length() == 0) continue;
                JSONObject x = new JSONObject(); // copied field by field: anything else the page sent is dropped here
                x.put("id", id); x.put("name", cut(name, 60));
                x.put("parentAccountId", cut(o.optString("parentAccountId"), 80)); x.put("parentName", cut(o.optString("parentName"), 60));
                out.put(x);
            }
            p(c).edit().putString("ov_labels", out.toString()).apply();
        } catch (Exception ignored) {
            // bad payload
        }
    }
    static JSONArray labels(Context c) { return read(c, "ov_labels"); }
    private static String cut(String s, int n) { return s == null ? "" : s.length() > n ? s.substring(0, n) : s; }

    // ---------------------------------------------------------------- what you chose on the popup
    private static boolean validChoice(String group, String type) {
        if ("regular".equals(group)) return "income".equals(type) || "expense".equals(type) || "transfer".equals(type);
        if ("loan".equals(group)) return "borrowed".equals(type) || "lent".equals(type) || "repayment".equals(type);
        if ("set_aside".equals(group)) return "expense".equals(type);
        return false;
    }

    static boolean record(Context c, String id, String group, String type, String setAsideId) {
        if (id == null || !validChoice(group, type)) return false;
        if ("set_aside".equals(group) && (setAsideId == null || setAsideId.length() == 0)) return false;
        synchronized (LOCK) {
            try {
                JSONArray old = read(c, "ov_choices"), next = new JSONArray();
                for (int i = 0; i < old.length(); i++) { JSONObject o = old.optJSONObject(i); if (o != null && !id.equals(o.optString("id"))) next.put(o); }
                JSONObject x = new JSONObject();
                x.put("id", id); x.put("group", group); x.put("type", type);
                if ("set_aside".equals(group)) x.put("setAsideId", setAsideId);
                x.put("ts", System.currentTimeMillis());
                next.put(x);
                while (next.length() > MAX_CHOICES) next.remove(0);
                p(c).edit().putString("ov_choices", next.toString()).apply();
            } catch (Exception e) {
                return false;
            }
        }
        unschedule(c, id); // answered: it must not pop up again
        return true;
    }

    static JSONArray choices(Context c) { synchronized (LOCK) { return read(c, "ov_choices"); } }
    static String choicesJson(Context c) { return choices(c).toString(); }
    static boolean hasChoice(Context c, String id) {
        JSONArray a = choices(c);
        for (int i = 0; i < a.length(); i++) { JSONObject o = a.optJSONObject(i); if (o != null && id.equals(o.optString("id"))) return true; }
        return false;
    }

    /** Orbit handled these alerts (saved, skipped or dismissed): forget what you chose and anything scheduled for them. */
    static void forget(Context c, java.util.Set<String> ids) {
        if (ids == null || ids.isEmpty()) return;
        synchronized (LOCK) {
            try {
                JSONArray old = read(c, "ov_choices"), next = new JSONArray();
                for (int i = 0; i < old.length(); i++) { JSONObject o = old.optJSONObject(i); if (o != null && !ids.contains(o.optString("id"))) next.put(o); }
                p(c).edit().putString("ov_choices", next.toString()).apply();
            } catch (Exception ignored) {
                // nothing to forget
            }
        }
        for (String id : ids) unschedule(c, id);
    }

    static void clearChoices(Context c, String idsJson) {
        try {
            JSONArray ids = new JSONArray(idsJson);
            java.util.HashSet<String> set = new java.util.HashSet<String>();
            for (int i = 0; i < ids.length(); i++) set.add(ids.optString(i));
            forget(c, set);
        } catch (Exception ignored) {
            // bad payload
        }
    }

    // ---------------------------------------------------------------- scheduling
    private static JSONObject due(Context c) {
        try { return new JSONObject(p(c).getString("ov_due", "{}")); } catch (Exception e) { return new JSONObject(); }
    }
    private static void saveDue(Context c, JSONObject o) { p(c).edit().putString("ov_due", o.toString()).apply(); }

    /** A new alert was stored. Schedules the popup after your delay, only if it is switched on and Android allows drawing over other apps. */
    static void onCaptured(Context c, String id) {
        if (id == null || !supported() || !enabled(c) || !granted(c)) return;
        schedule(c, id, System.currentTimeMillis() + delayMs(c));
    }

    static void schedule(Context c, String id, long atMs) {
        final Context app = c.getApplicationContext();
        final String key = id;
        synchronized (LOCK) {
            JSONObject due = due(app);
            try { due.put(id, atMs); } catch (Exception e) { return; }
            saveDue(app, due);
        }
        arm(app, id, atMs);
        long wait = atMs - System.currentTimeMillis();
        if (wait <= FAST_PATH_MS) new Handler(Looper.getMainLooper()).postDelayed(new Runnable() { @Override public void run() { fire(app, key); } }, Math.max(0, wait));
    }

    private static PendingIntent pending(Context app, String id, int flags) {
        Intent i = new Intent(app, OverlayReceiver.class).setAction(ACTION_SHOW).setData(Uri.parse("orbit://overlay/" + Uri.encode(id))).putExtra("id", id);
        return PendingIntent.getBroadcast(app, 0, i, flags | PendingIntent.FLAG_IMMUTABLE);
    }

    private static void arm(Context app, String id, long atMs) {
        try {
            AlarmManager am = (AlarmManager) app.getSystemService(Context.ALARM_SERVICE);
            if (am != null) am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, atMs, pending(app, id, PendingIntent.FLAG_UPDATE_CURRENT));
        } catch (Exception ignored) {
            // alarms refused: the handler path and rearm() on the next start still cover it. Never crash over a reminder.
        }
    }

    private static void cancelAlarm(Context app, String id) {
        try {
            AlarmManager am = (AlarmManager) app.getSystemService(Context.ALARM_SERVICE);
            if (am != null) am.cancel(pending(app, id, PendingIntent.FLAG_UPDATE_CURRENT));
        } catch (Exception ignored) {
            // nothing to cancel
        }
    }

    static void unschedule(Context c, String id) {
        Context app = c.getApplicationContext();
        synchronized (LOCK) { JSONObject due = due(app); if (due.has(id)) { due.remove(id); saveDue(app, due); } }
        cancelAlarm(app, id);
    }

    static void cancelAll(Context c) {
        Context app = c.getApplicationContext();
        JSONObject due;
        synchronized (LOCK) { due = due(app); saveDue(app, new JSONObject()); }
        Iterator<String> it = due.keys();
        while (it.hasNext()) cancelAlarm(app, it.next());
    }

    /** Runs when a timer or alarm goes off. Draws the popup only if everything still holds: still due, still switched on, still allowed, alert still waiting, not answered. */
    static void fire(Context c, String id) {
        Context app = c.getApplicationContext();
        synchronized (LOCK) {
            JSONObject due = due(app);
            if (!due.has(id)) return; // the other timer got here first
            if (System.currentTimeMillis() + 1500 < due.optLong(id)) return; // an old timer, after a newer snooze moved it later
            due.remove(id); saveDue(app, due);
        }
        cancelAlarm(app, id);
        if (!supported() || !enabled(app) || !granted(app)) return; // switched off or permission taken away since: do nothing, quietly
        if (Capture.find(app, id) == null || hasChoice(app, id)) return;
        OverlayService.show(app, id);
    }

    /** Re-arms what was waiting (after a reboot, an app update, or the process being restarted). */
    static void rearm(Context c) {
        Context app = c.getApplicationContext();
        if (!supported()) return;
        JSONObject due;
        synchronized (LOCK) { due = due(app); }
        long now = System.currentTimeMillis();
        Iterator<String> it = due.keys();
        java.util.ArrayList<String> ids = new java.util.ArrayList<String>();
        while (it.hasNext()) ids.add(it.next());
        for (String id : ids) {
            long at = due.optLong(id);
            if (!enabled(app) || now - at > STALE_MS) { unschedule(app, id); continue; }
            schedule(app, id, Math.max(at, now + 3000));
        }
    }

    /** Remind me later: back after the number of minutes you picked. */
    static void snooze(Context c, String id, int minutes) {
        schedule(c, id, System.currentTimeMillis() + clamp(minutes, SNOOZE_MIN, SNOOZE_MAX) * 60_000L);
    }

    /** The popup was left alone: it comes back after your default snooze, up to three times, then waits in Orbit quietly. */
    static void ignored(Context c, String id) {
        Context app = c.getApplicationContext();
        int n;
        synchronized (LOCK) {
            JSONObject o;
            try { o = new JSONObject(p(app).getString("ov_ign", "{}")); } catch (Exception e) { o = new JSONObject(); }
            n = o.optInt(id, 0) + 1;
            try { o.put(id, n); } catch (Exception ignored) { /* keep going */ }
            p(app).edit().putString("ov_ign", o.toString()).apply();
        }
        if (n < MAX_IGNORED) snooze(app, id, snooze(app));
    }

    private static JSONArray read(Context c, String key) {
        try { return new JSONArray(p(c).getString(key, "[]")); } catch (Exception e) { return new JSONArray(); }
    }
}
