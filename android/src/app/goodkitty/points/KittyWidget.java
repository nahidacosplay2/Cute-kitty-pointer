package app.goodkitty.points;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.view.View;
import android.widget.RemoteViews;

import org.json.JSONObject;

/**
 * Виджет на домашнем экране: счёт обоих котиков, статус «в сети» и сколько осталось
 * до следующего подарка. Данные присылает сайт через мост (KittyBridge.state),
 * а таймер виджет докручивает сам раз в минуту по будильнику из KittyWidgetProvider.
 */
final class KittyWidget {
    private KittyWidget() {
    }

    /** Перерисовать все виджеты приложения. Можно звать с любого потока. */
    static void update(Context context) {
        try {
            AppWidgetManager manager = AppWidgetManager.getInstance(context);
            if (manager == null) return;
            ComponentName name = new ComponentName(context, KittyWidgetProvider.class);
            int[] ids = manager.getAppWidgetIds(name);
            if (ids == null || ids.length == 0) return;
            manager.updateAppWidget(ids, build(context));
        } catch (RuntimeException e) {
            // Любая неожиданность (кривой снимок, сбой ресурсов) не должна оставлять launcher
            // с навсегда мёртвым виджетом: пробуем показать хотя бы пустую заготовку макета.
            try {
                AppWidgetManager manager = AppWidgetManager.getInstance(context);
                ComponentName name = new ComponentName(context, KittyWidgetProvider.class);
                int[] ids = manager == null ? null : manager.getAppWidgetIds(name);
                if (manager != null && ids != null && ids.length > 0) {
                    manager.updateAppWidget(ids, new RemoteViews(context.getPackageName(), R.layout.widget_kitty));
                }
            } catch (RuntimeException ignored) {
                // совсем беда — молча пропускаем: следующий TICK попробует ещё раз
            }
        }
    }

    /** package-private: self-тест в MainActivity надувает макет вживую, как это делает launcher. */
    static RemoteViews build(Context context) {
        RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.widget_kitty);

        String myName = null;
        String theirName = null;
        String my = "—";
        String their = "—";
        boolean online = false;
        int fresh = 0; // сколько подарков (картинок и фраз) котик ещё не посмотрел
        String mode = ""; // чей профиль открыт: murk — ночная тема, rere — пастельная
        String status = context.getString(R.string.widget_empty);
        String cool = context.getString(R.string.widget_dots);

        String json = KittyBridge.prefs(context).getString(KittyBridge.PREF_STATE, null);
        if (json != null) {
            try {
                JSONObject data = new JSONObject(json);
                myName = optName(data, "myName");
                theirName = optName(data, "theirName");
                my = String.valueOf(data.optInt("my", 0));
                their = String.valueOf(data.optInt("their", 0));
                online = data.optBoolean("online", false);
                long seenAt = data.optLong("seenAt", 0L);
                long coolEnd = data.optLong("coolEnd", 0L);
                long now = System.currentTimeMillis();

                if (theirName == null) theirName = context.getString(R.string.widget_partner);
                if (online) {
                    status = context.getString(R.string.widget_online, theirName);
                } else if (seenAt > 0) {
                    status = context.getString(R.string.widget_was, theirName, ago(context, now - seenAt));
                } else {
                    status = context.getString(R.string.widget_quiet, theirName);
                }
                cool = coolEnd > now
                        ? context.getString(R.string.widget_wait, clock(coolEnd - now))
                        : context.getString(R.string.widget_ready);
                fresh = Math.max(0, data.optInt("fresh", 0));
                mode = data.optString("mode", "");
            } catch (RuntimeException | org.json.JSONException e) {
                // кривой снимок — остаётся заготовка выше
            }
        }

        views.setTextViewText(R.id.widget_my, my);
        views.setTextViewText(R.id.widget_their, their);
        views.setTextViewText(R.id.widget_names, names(context, myName, theirName));
        views.setTextViewText(R.id.widget_status, status);
        views.setTextViewText(R.id.widget_cool, cool);
        views.setImageViewResource(R.id.widget_dot, online ? R.drawable.dot_on : R.drawable.dot_off);
        // огонёк «там новое»: те же огоньки, что горят на кнопках галереи и реплик на сайте
        if (fresh > 0) {
            views.setTextViewText(R.id.widget_fresh, context.getString(
                    fresh == 1 ? R.string.widget_fresh_one : R.string.widget_fresh_many, fresh));
            views.setViewVisibility(R.id.widget_fresh, View.VISIBLE);
        } else {
            views.setViewVisibility(R.id.widget_fresh, View.GONE);
        }

        // окошко с картинкой героя: приходит с сайта base64-ом и меняется вместе с персонажем
        String pic = KittyBridge.prefs(context).getString(KittyBridge.PREF_PIC, null);
        if (pic != null) {
            try {
                byte[] bytes = android.util.Base64.decode(pic, android.util.Base64.DEFAULT);
                android.graphics.Bitmap bmp =
                        android.graphics.BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
                if (bmp != null) {
                    views.setImageViewBitmap(R.id.widget_pic, bmp);
                    views.setViewVisibility(R.id.widget_pic, View.VISIBLE);
                }
            } catch (RuntimeException | OutOfMemoryError e) {
                // кривой base64 или совсем нет памяти — остаёмся без окошка
            }
        }

        // виджет одевается под профиль хозяйки: murk — неоновая ночь, rere — пастельная открытка
        final boolean night = "murk".equals(mode);
        views.setInt(R.id.widget_root, "setBackgroundResource",
                night ? R.drawable.widget_bg_night : R.drawable.widget_bg_cute);
        views.setImageViewResource(R.id.widget_cat,
                night ? R.drawable.widget_cat_night : R.drawable.widget_cat);
        views.setImageViewResource(R.id.widget_star,
                night ? R.drawable.widget_star_night : R.drawable.widget_star);
        views.setInt(R.id.widget_cool, "setBackgroundResource",
                night ? R.drawable.widget_chip_night : R.drawable.widget_chip);
        views.setInt(R.id.widget_pic, "setBackgroundResource",
                night ? R.drawable.widget_photo_frame_night : R.drawable.widget_photo_frame);
        views.setTextColor(R.id.widget_title, night ? 0xFF9DF4FF : 0xFFE75480);
        views.setTextColor(R.id.widget_names, night ? 0xFF8FA6E8 : 0xFFB589A6);
        views.setTextColor(R.id.widget_my, night ? 0xFFFFFFFF : 0xFFFF6FA5);
        views.setTextColor(R.id.widget_colon, night ? 0xFF6E86D8 : 0xFFE8AFC6);
        views.setTextColor(R.id.widget_their, night ? 0xFFFFD84A : 0xFFFFB03A);
        views.setTextColor(R.id.widget_status, night ? 0xFF8FF5DC : 0xFF96688A);
        views.setTextColor(R.id.widget_cool, night ? 0xFF06204A : 0xFF6B4A00);

        Intent open = new Intent(context, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent content = PendingIntent.getActivity(
                context, 0, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        views.setOnClickPendingIntent(R.id.widget_root, content);
        return views;
    }

    private static String optName(JSONObject data, String key) {
        String value = data.optString(key, null);
        if (value == null || value.isEmpty() || value.length() > 24) return null;
        return value;
    }

    private static String names(Context context, String myName, String theirName) {
        if (myName == null && theirName == null) return context.getString(R.string.widget_names_empty);
        return (myName == null ? "…" : myName) + "  ·  " + (theirName == null ? "…" : theirName);
    }

    /** «5 мин назад» / «2 ч назад» — коротко, как на сайте. */
    private static String ago(Context context, long ms) {
        long min = ms / 60_000L;
        if (min < 1) return context.getString(R.string.widget_just_now);
        if (min < 60) return context.getString(R.string.widget_min_ago, min);
        long hours = min / 60;
        if (hours < 24) return context.getString(R.string.widget_hour_ago, hours);
        return context.getString(R.string.widget_day_ago, hours / 24);
    }

    /** мм:сс, а больше часа — ч:мм:сс. */
    private static String clock(long ms) {
        long total = (ms + 999) / 1000;
        long hours = total / 3600;
        long minutes = (total % 3600) / 60;
        long seconds = total % 60;
        if (hours > 0) return hours + ":" + pad(minutes) + ":" + pad(seconds);
        return minutes + ":" + pad(seconds);
    }

    private static String pad(long value) {
        return value < 10 ? "0" + value : String.valueOf(value);
    }
}
