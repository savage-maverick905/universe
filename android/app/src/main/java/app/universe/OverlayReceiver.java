package app.universe;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * Wakes the alert popup: the AlarmManager alarm for a delayed or snoozed popup, and the restart events (reboot, app update) that clear alarms.
 * Declared only in the Orbit APK (app/src/finance/AndroidManifest.xml). Never throws: a reminder must not be able to crash the app.
 */
public class OverlayReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context c, Intent i) {
        try {
            String a = i == null ? null : i.getAction();
            if (Overlay.ACTION_SHOW.equals(a)) {
                String id = i.getStringExtra("id");
                if (id != null) Overlay.fire(c, id);
            } else if (Intent.ACTION_BOOT_COMPLETED.equals(a) || Intent.ACTION_MY_PACKAGE_REPLACED.equals(a)) {
                Overlay.rearm(c);
            }
        } catch (Exception ignored) {
            // nothing to do
        }
    }
}
