package app.universe;

import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.os.IBinder;

/**
 * Hosts the alert popup window while it is on screen, so Android is less likely to end the process under it.
 * Declared only in the Orbit APK. If Android refuses to start it from the background, the popup is drawn directly instead.
 */
public class OverlayService extends Service {
    /** Shows the popup for this alert. Never throws. */
    static void show(Context app, String id) {
        try {
            app.startService(new Intent(app, OverlayService.class).putExtra("id", id));
        } catch (Exception e) {
            OverlayWindow.show(app, id); // a background start was refused: draw it from here
        }
    }

    @Override
    public int onStartCommand(Intent i, int flags, final int startId) {
        String id = i == null ? null : i.getStringExtra("id");
        OverlayWindow.onClose(new Runnable() { @Override public void run() { stopSelf(); } });
        if (id != null) OverlayWindow.show(getApplicationContext(), id);
        else stopSelf();
        return START_NOT_STICKY;
    }

    @Override public IBinder onBind(Intent i) { return null; }

    @Override
    public void onDestroy() {
        OverlayWindow.onClose(null);
        OverlayWindow.hide(false);
        super.onDestroy();
    }
}
