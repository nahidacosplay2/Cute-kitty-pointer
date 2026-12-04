package app.goodkitty.points;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.Context;
import android.content.Intent;
import android.os.SystemClock;
import android.util.Log;

/**
 * Приёмник виджета. Держит таймер обратного отсчёта: пока на экране есть хотя бы один
 * виджет, раз в минуту будит приложение ACTION_TICK, чтобы перерисовать «сколько осталось».
 * Состояние (очки, статус) приходит с сайта через мост и перерисовывает виджет сразу.
 *
 * Будильник ставят и onEnabled (первый виджет), и onUpdate (виджет добавили заново), а после
 * перезагрузки телефона и обновления приложения — отдельные вещания ниже: иначе отсчёт
 * замирал до следующего открытия приложения, а пустой виджет так и оставался пустым.
 */
public class KittyWidgetProvider extends AppWidgetProvider {
    static final String ACTION_TICK = "app.goodkitty.points.TICK";
    static final String ACTION_STATE = "app.goodkitty.points.STATE";
    private static final long TICK_MS = 60_000L;

    @Override
    public void onUpdate(Context context, AppWidgetManager manager, int[] ids) {
        arm(context);
        KittyWidget.update(context);
    }

    @Override
    public void onEnabled(Context context) {
        arm(context);
        KittyWidget.update(context);
    }

    @Override
    public void onDisabled(Context context) {
        alarm(context).cancel(tickIntent(context));
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        super.onReceive(context, intent);
        String action = intent == null ? null : intent.getAction();
        if (Intent.ACTION_BOOT_COMPLETED.equals(action)
                || Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)
                || Intent.ACTION_TIME_CHANGED.equals(action)
                || Intent.ACTION_TIMEZONE_CHANGED.equals(action)) {
            arm(context); // новый будильник вместо забытого — и сразу свежий виджет
            KittyWidget.update(context);
            return;
        }
        if (ACTION_TICK.equals(action) || ACTION_STATE.equals(action)) KittyWidget.update(context);
    }

    /** Ставит (или переставляет) будильник отсчёта. Повторный вызов безопасен. */
    private static void arm(Context context) {
        try {
            alarm(context).setInexactRepeating(
                    AlarmManager.ELAPSED_REALTIME, SystemClock.elapsedRealtime() + TICK_MS, TICK_MS,
                    tickIntent(context));
        } catch (RuntimeException e) {
            Log.w("GoodKitty", "widget: будильник отсчёта не поставился (" + e + ")");
        }
    }

    private static AlarmManager alarm(Context context) {
        return (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
    }

    private static PendingIntent tickIntent(Context context) {
        return PendingIntent.getBroadcast(
                context, 0,
                new Intent(context, KittyWidgetProvider.class).setAction(ACTION_TICK),
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }
}
