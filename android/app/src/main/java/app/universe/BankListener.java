package app.universe;

import android.app.Notification;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;

/**
 * Reads the notifications of the bank / wallet apps you chose to watch (OPay, PalmPay, Moniepoint, MoMo) and keeps the raw text
 * for Orbit to review. It does nothing until you switch on Notification access for Orbit in Android settings, and it is only
 * declared in the Orbit APK (app/src/finance/AndroidManifest.xml). It never posts, changes or dismisses a notification.
 */
public class BankListener extends NotificationListenerService {

    @Override
    public void onListenerConnected() {
        super.onListenerConnected();
        Overlay.rearm(this); // popups waiting on a delay or a snooze are put back on the clock if the process was restarted
        try {
            // Alerts that arrived while the listener was not running are often still in the shade.
            StatusBarNotification[] now = getActiveNotifications();
            if (now != null) for (StatusBarNotification s : now) take(s);
        } catch (Exception ignored) {
            // some phones refuse; new alerts still arrive
        }
    }

    @Override
    public void onNotificationPosted(StatusBarNotification sbn) {
        take(sbn);
    }

    private void take(StatusBarNotification sbn) {
        try {
            if (sbn == null || getPackageName().equals(sbn.getPackageName())) return;
            Notification n = sbn.getNotification();
            if (n == null || (n.flags & Notification.FLAG_GROUP_SUMMARY) != 0) return;
            String pkg = sbn.getPackageName(), label = labelOf(pkg);
            if (!Capture.watching(this, label, pkg)) return;
            Bundle x = n.extras;
            if (x == null) return;
            CharSequence big = x.getCharSequence(Notification.EXTRA_BIG_TEXT);
            CharSequence text = big != null ? big : x.getCharSequence(Notification.EXTRA_TEXT);
            CharSequence title = x.getCharSequence(Notification.EXTRA_TITLE);
            String id = Capture.add(this, sbn.getKey(), pkg, label, title == null ? "" : title.toString(), text == null ? "" : text.toString(), sbn.getPostTime());
            if (id != null) Overlay.onCaptured(this, id); // a NEW alert (not a repeat): schedules the popup if you switched it on and Android allows it
        } catch (Exception ignored) {
            // never crash the listener over one odd notification
        }
    }

    private String labelOf(String pkg) {
        try {
            PackageManager pm = getPackageManager();
            return String.valueOf(pm.getApplicationLabel(pm.getApplicationInfo(pkg, 0)));
        } catch (Exception e) {
            return pkg; // Android hid the app from us: the package id still contains its name
        }
    }
}
