package app.universe;

import android.content.Context;
import android.content.SharedPreferences;
import androidx.core.app.NotificationManagerCompat;
import java.security.MessageDigest;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Bank / wallet alerts caught by BankListener, kept on this phone until you review them in Orbit.
 * Only the raw title and text are stored (Orbit's web code reads and interprets them), only for the apps you chose to watch,
 * and only alerts that mention an amount. Nothing here is sent anywhere. Used by the Orbit APK only: the listener service is
 * declared in app/src/finance/AndroidManifest.xml, so no other Universe app can receive notifications.
 */
final class Capture {
    private Capture() {}

    private static final Object LOCK = new Object();
    private static final int MAX = 300;
    private static final long KEEP_MS = 45L * 24 * 60 * 60 * 1000;
    private static final long TWIN_MS = 2L * 60 * 1000;
    private static final String[] ALL = { "opay", "palmpay", "moniepoint", "momo" };
    // A Naira sign (\u20A6), NGN, "N500" or the word naira: an alert with no amount is of no use to us.
    private static final Pattern MONEY = Pattern.compile("(?i)(\u20A6|ngn|\\bn\\s?\\d|naira)");
    private static final Pattern DIGIT = Pattern.compile("\\d");

    private static SharedPreferences p(Context c) {
        return c.getApplicationContext().getSharedPreferences("orbit_capture", Context.MODE_PRIVATE);
    }

    static boolean supported() { return "finance".equals(BuildConfig.APP_ID); }

    /** True when you switched on Notification access for this app in Android settings. */
    static boolean enabled(Context c) {
        try { return NotificationManagerCompat.getEnabledListenerPackages(c).contains(c.getPackageName()); }
        catch (Exception e) { return false; }
    }

    private static JSONArray read(Context c, String key) {
        try { return new JSONArray(p(c).getString(key, "[]")); } catch (Exception e) { return new JSONArray(); }
    }

    // ---- which apps are watched (lower-case names; all four until you change it) ----
    static Set<String> watched(Context c) {
        Set<String> out = new HashSet<String>();
        if (p(c).getString("watch", null) == null) { for (String a : ALL) out.add(a); return out; }
        JSONArray a = read(c, "watch");
        for (int i = 0; i < a.length(); i++) out.add(a.optString(i).toLowerCase(Locale.ROOT));
        return out;
    }

    static void setWatched(Context c, String json) {
        try {
            JSONArray in = new JSONArray(json), out = new JSONArray();
            for (int i = 0; i < in.length(); i++) {
                String s = in.optString(i).toLowerCase(Locale.ROOT);
                for (String a : ALL) if (a.equals(s)) out.put(a);
            }
            p(c).edit().putString("watch", out.toString()).apply();
        } catch (Exception ignored) {
            // bad payload
        }
    }

    /** Matches on the app's name as shown on the phone, or its package id when the name could not be read. */
    static boolean watching(Context c, String label, String pkg) {
        String hay = ((label == null ? "" : label) + " " + (pkg == null ? "" : pkg)).toLowerCase(Locale.ROOT).replace(" ", "");
        for (String w : watched(c)) if (hay.contains(w)) return true;
        return false;
    }

    private static String sha(String s) {
        try {
            byte[] d = MessageDigest.getInstance("SHA-1").digest(s.getBytes("UTF-8"));
            StringBuilder b = new StringBuilder();
            for (int i = 0; i < 10; i++) b.append(String.format(Locale.ROOT, "%02x", d[i]));
            return b.toString();
        } catch (Exception e) {
            return Integer.toHexString(s.hashCode());
        }
    }

    // ---- storing ----
    static void add(Context c, String key, String pkg, String label, String title, String text, long ts) {
        if (title == null) title = "";
        if (text == null) text = "";
        String all = title + " " + text;
        if (!MONEY.matcher(all).find() || !DIGIT.matcher(all).find()) return;
        synchronized (LOCK) {
            try {
                String id = sha(pkg + "|" + key + "|" + ts), twin = sha(pkg + "|" + title + "|" + text);
                JSONArray gone = read(c, "gone");
                for (int i = 0; i < gone.length(); i++) if (id.equals(gone.optString(i))) return; // you already dealt with this one
                JSONArray old = read(c, "items"), next = new JSONArray();
                long now = System.currentTimeMillis();
                for (int i = 0; i < old.length(); i++) {
                    JSONObject o = old.optJSONObject(i);
                    if (o == null || now - o.optLong("ts") > KEEP_MS) continue;
                    if (id.equals(o.optString("id"))) return;
                    if (twin.equals(o.optString("twin")) && Math.abs(ts - o.optLong("ts")) < TWIN_MS) return; // the same alert posted again
                    next.put(o);
                }
                JSONObject it = new JSONObject();
                it.put("id", id); it.put("twin", twin); it.put("pkg", pkg); it.put("app", label);
                it.put("title", title); it.put("text", text); it.put("ts", ts);
                next.put(it);
                while (next.length() > MAX) next.remove(0);
                p(c).edit().putString("items", next.toString()).apply();
            } catch (Exception ignored) {
                // never let a bad alert break the listener
            }
        }
    }

    /** Everything waiting for review, as a JSON array of {id, app, pkg, title, text, ts}. */
    static String list(Context c) {
        synchronized (LOCK) {
            JSONArray old = read(c, "items"), out = new JSONArray();
            for (int i = 0; i < old.length(); i++) {
                JSONObject o = old.optJSONObject(i);
                if (o == null) continue;
                try {
                    JSONObject x = new JSONObject();
                    x.put("id", o.optString("id")); x.put("app", o.optString("app")); x.put("pkg", o.optString("pkg"));
                    x.put("title", o.optString("title")); x.put("text", o.optString("text")); x.put("ts", o.optLong("ts"));
                    out.put(x);
                } catch (Exception ignored) {
                    // skip it
                }
            }
            return out.toString();
        }
    }

    /** Forgets handled alerts (saved, skipped or dismissed in Orbit). Their ids are remembered so a re-read of the shade does not bring them back. */
    static void drop(Context c, String idsJson) {
        synchronized (LOCK) {
            try {
                JSONArray ids = new JSONArray(idsJson), old = read(c, "items"), next = new JSONArray(), gone = read(c, "gone");
                Set<String> set = new HashSet<String>();
                for (int i = 0; i < ids.length(); i++) set.add(ids.optString(i));
                for (int i = 0; i < old.length(); i++) {
                    JSONObject o = old.optJSONObject(i);
                    if (o != null && !set.contains(o.optString("id"))) next.put(o);
                }
                for (String id : set) gone.put(id);
                while (gone.length() > MAX) gone.remove(0);
                p(c).edit().putString("items", next.toString()).putString("gone", gone.toString()).apply();
            } catch (Exception ignored) {
                // bad payload
            }
        }
    }

    static void clear(Context c) {
        synchronized (LOCK) { p(c).edit().putString("items", "[]").apply(); }
    }

    static String status(Context c) {
        JSONObject o = new JSONObject();
        try {
            o.put("supported", supported());
            o.put("enabled", supported() && enabled(c));
            o.put("count", read(c, "items").length());
            JSONArray w = new JSONArray();
            for (String s : watched(c)) w.put(s);
            o.put("watch", w);
        } catch (Exception ignored) {
            // empty status
        }
        return o.toString();
    }
}
