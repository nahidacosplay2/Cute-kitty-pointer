package app.goodkitty.points;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.os.Build;

/**
 * Милые уведомления приложения: очко от напарника, «напарник в сети», «звёздочка зарядилась».
 * Тексты придумывает сайт (он присылает их через мост KittyBridge), здесь только оформление.
 */
final class KittyNotify {
    private static final String CHANNEL = "kitty-events";
    private static final int FALLBACK_ICON = android.R.drawable.star_big_on;

    private KittyNotify() {
    }

    /** Цвет огонька уведомления под настроение события. */
    private static int colorOf(String kind) {
        if ("plus".equals(kind)) return Color.rgb(99, 185, 247);
        if ("minus".equals(kind)) return Color.rgb(255, 182, 0);
        if ("online".equals(kind)) return Color.rgb(55, 211, 155);
        if ("ready".equals(kind)) return Color.rgb(255, 216, 74);
        if ("gift".equals(kind)) return Color.rgb(255, 143, 177);   // подарок — розовый
        if ("star".equals(kind)) return Color.rgb(255, 175, 58);   // юбилей воспоминаний — медовый
        if ("miss".equals(kind)) return Color.rgb(179, 157, 255);  // «скучаем» — лавандовый
        return Color.rgb(147, 197, 253); // hello и прочие приветствия
    }

    /** Разные события не складываются в стопку: новое заменяет прежнее того же вида. */
    private static int idOf(String kind) {
        return String.valueOf(kind).hashCode();
    }

    static void post(Context context, String kind, String title, String text) {
        if (title == null || title.isEmpty()) return;
        NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager == null) return;
        // Android 13+: без разрешения уведомления молча не показываются — но и не падаем.
        if (Build.VERSION.SDK_INT >= 33
                && context.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)
                        != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            return;
        }
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel channel = new NotificationChannel(
                    CHANNEL, context.getString(R.string.notify_channel), NotificationManager.IMPORTANCE_DEFAULT);
            channel.setDescription(context.getString(R.string.notify_channel_text));
            channel.enableVibration(true);
            // «мяу»: два коротких толчка — уведомления котиков узнаваемы на ощупь
            channel.setVibrationPattern(new long[] { 0, 90, 70, 90 });
            channel.enableLights(true);
            channel.setLightColor(Color.rgb(99, 230, 255));
            manager.createNotificationChannel(channel);
        }

        Intent open = new Intent(context, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent content = PendingIntent.getActivity(
                context, 0, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        int icon = context.getResources().getIdentifier("ic_notify_star", "drawable", context.getPackageName());
        Notification.Builder builder = (Build.VERSION.SDK_INT >= 26)
                ? new Notification.Builder(context, CHANNEL)
                : new Notification.Builder(context);
        builder.setSmallIcon(icon != 0 ? icon : FALLBACK_ICON)
                .setColor(colorOf(kind))
                .setContentTitle(title)
                .setContentText(text)
                .setStyle(new Notification.BigTextStyle().bigText(text == null || text.isEmpty() ? title : text))
                .setContentIntent(content)
                .setAutoCancel(true)
                .setOnlyAlertOnce(false);
        manager.notify(idOf(kind), builder.build());
    }
}
