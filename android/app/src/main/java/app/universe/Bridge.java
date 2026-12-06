package app.universe;

import android.content.Intent;
import android.net.Uri;
import android.provider.Settings;
import android.webkit.JavascriptInterface;
import org.json.JSONObject;

/** What the web pages can call: window.UniverseNative.* */
public final class Bridge {
    private final MainActivity act;

    Bridge(MainActivity act) { this.act = act; }

    /** Jupiter reports what is playing (JSON). Drives the notification, lock screen and widgets. */
    @JavascriptInterface
    public void player(String json) { Hub.update(act.getApplicationContext(), json); }

    @JavascriptInterface
    public boolean canNotify() { return Notifier.allowed(act.getApplicationContext()); }

    @JavascriptInterface
    public void requestPermission() {
        act.runOnUiThread(new Runnable() {
            @Override public void run() { act.askNotifications(); }
        });
    }

    // ---- Saving and sharing files made by the page (a WebView cannot download blob: links or share files by itself) ----
    /** Starts a file transfer. Returns a token, or an empty string if it could not start. */
    @JavascriptInterface
    public String fileBegin(String name, String mime) { return Files.begin(act.getApplicationContext(), name, mime); }

    /** One base64 piece of the file, in order. */
    @JavascriptInterface
    public boolean fileChunk(String token, String base64) { return Files.chunk(token, base64); }

    /** Finishes it. action is "save" (Downloads) or "share" (share sheet). Returns "ok" or a message to show. */
    @JavascriptInterface
    public String fileEnd(String token, String action, String title, String text) { return Files.end(act, token, action, title, text); }

    @JavascriptInterface
    public void fileAbort(String token) { Files.abort(token); }

    // ---- Orbit: transactions found in your bank / wallet notifications (see Capture.java and BankListener.java) ----
    /** {supported, enabled, count, watch[]}. supported is false in every app except Orbit. */
    @JavascriptInterface
    public String captureStatus() { return Capture.supported() ? Capture.status(act.getApplicationContext()) : "{\"supported\":false}"; }

    /** The raw alerts waiting for review: [{id, app, pkg, title, text, ts}]. */
    @JavascriptInterface
    public String captureList() { return Capture.supported() ? Capture.list(act.getApplicationContext()) : "[]"; }

    /** Forgets alerts you dealt with (JSON array of ids). */
    @JavascriptInterface
    public void captureDrop(String idsJson) { if (Capture.supported()) Capture.drop(act.getApplicationContext(), idsJson); }

    /** Which apps to watch: JSON array of "opay", "palmpay", "moniepoint", "momo". */
    @JavascriptInterface
    public void captureWatch(String json) { if (Capture.supported()) Capture.setWatched(act.getApplicationContext(), json); }

    @JavascriptInterface
    public void captureClear() { if (Capture.supported()) Capture.clear(act.getApplicationContext()); }

    /** Opens Android's Notification access screen (where you switch Orbit on). what: "access", "battery" or "app". */
    @JavascriptInterface
    public void captureOpen(final String what) {
        if (!Capture.supported()) return;
        act.runOnUiThread(new Runnable() {
            @Override public void run() {
                try {
                    Intent i;
                    if ("battery".equals(what)) i = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
                    else if ("app".equals(what)) i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + act.getPackageName()));
                    else i = new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS);
                    act.startActivity(i);
                } catch (Exception e) {
                    try { act.startActivity(new Intent(Settings.ACTION_SETTINGS)); } catch (Exception ignored) { /* nothing more to try */ }
                }
            }
        });
    }

    /** Shows a notification: {id, app, title, body, url}. */
    @JavascriptInterface
    public void pushNotice(String json) {
        try {
            JSONObject o = new JSONObject(json);
            Notifier.post(act.getApplicationContext(), o.optString("app"), o.optString("id"), o.optString("title"), o.optString("body"), o.optString("url"));
        } catch (Exception ignored) {
            // bad payload
        }
    }
}
