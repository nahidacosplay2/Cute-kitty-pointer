package app.goodkitty.points;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.util.Log;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;
import android.webkit.JavascriptInterface;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Мост «сайт → приложение». Сайт зовёт его из своего JavaScript (window.KittyBridge),
 * когда происходит что-то заметное:
 *   notify(kind, title, text) — показать милое уведомление;
 *   state(json)               — сохранить снимок состояния (очки, статус, таймер) для виджета
 *                               либо подсказку, какой экран открыт (screen: login/choose/…);
 *   buzz(pattern)             — коротко вибрировать в ответ на действие котика.
 *
 * Методы вызываются на фоновом потоке WebView, поэтому здесь только потокобезопасные вызовы:
 * NotificationManager, Vibrator и SharedPreferences.apply() такими и являются.
 */
public class KittyBridge {
    private static final String TAG = "GoodKitty";

    static final String PREFS = "kitty_widget";
    static final String PREF_STATE = "state";   // последний полный снимок (очки, статус, таймер)
    static final String PREF_PIC = "hero_pic";
    static final String PREF_SCREEN = "screen";  // что показал сайт: login | choose | boot | app
    static final String PREF_KITTY = "kitty";    // murk | rere — под кого одевается виджет
    static final String PREF_OPENED = "opened";  // когда страничка сайта последний раз открывалась
    private static final int MAX_JSON = 8000;
    private static final int MAX_PIC_B64 = 400_000; // квадрат 224px в JPEG весит гораздо меньше
    private static final int MAX_STEPS = 12;      // столько кусочков узора вибрации примем
    private static final long MAX_STEP_MS = 2000; // каждый — не длиннее двух секунд

    private final Context context;

    KittyBridge(Context context) {
        this.context = context.getApplicationContext();
    }

    static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /**
     * Страничка сайта открылась в приложении. Виджет по этой отметке отличает «приложение
     * ни разу не открывали» от «открывали, а снимок почему-то не дошёл» — и говорит разное.
     */
    static void markOpened(Context context) {
        try {
            prefs(context).edit().putLong(PREF_OPENED, System.currentTimeMillis()).apply();
        } catch (RuntimeException e) {
            // не смогли записать — не беда
        }
    }

    private static String cut(String value, int max) {
        if (value == null) return "";
        return value.length() <= max ? value : value.substring(0, max);
    }

    @JavascriptInterface
    public void notify(String kind, String title, String text) {
        KittyNotify.post(context, kind, cut(title, 90), cut(text, 260));
    }

    /**
     * Короткий вибро-отклик на действие котика: тап по облачку с репликой, смена картинки,
     * радость (подарок, напарник в сети, новое звание). В WebView нет navigator.vibrate,
     * поэтому вибрацию сайту даёт приложение.
     *
     * @param pattern миллисекунды в JSON: одно число («10») — вибрировать 10 мс,
     *                массив («[0,12,34,12]») — узор, где нулевой кусочек это пауза
     */
    @JavascriptInterface
    public void buzz(String pattern) {
        long[] steps = parsePattern(pattern);
        if (steps == null) return;
        try {
            Vibrator vibrator;
            if (Build.VERSION.SDK_INT >= 31) {
                VibratorManager manager =
                        (VibratorManager) context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE);
                vibrator = manager == null ? null : manager.getDefaultVibrator();
            } else {
                vibrator = (Vibrator) context.getSystemService(Context.VIBRATOR_SERVICE);
            }
            vibrate(vibrator, steps);
        } catch (RuntimeException e) {
            // мотора нет (эмулятор) или система не дала вибрировать — тихо пропускаем
        }
    }

    @SuppressWarnings("deprecation")
    private static void vibrate(Vibrator vibrator, long[] steps) {
        if (vibrator == null || !vibrator.hasVibrator()) return;
        if (Build.VERSION.SDK_INT >= 26) {
            vibrator.vibrate(VibrationEffect.createWaveform(steps, -1));
        } else {
            vibrator.vibrate(steps, -1);
        }
    }

    /** Разбирает узор вибрации и не даёт прислать что-то несуразное (мусор — просто не вибрируем). */
    private static long[] parsePattern(String pattern) {
        if (pattern == null) return null;
        String json = pattern.trim();
        if (json.isEmpty() || json.length() > 200) return null;
        try {
            if (json.charAt(0) == '[') {
                JSONArray parts = new JSONArray(json);
                int n = Math.min(parts.length(), MAX_STEPS);
                if (n == 0) return null;
                long[] steps = new long[n];
                long total = 0;
                for (int i = 0; i < n; i++) {
                    steps[i] = Math.max(0L, Math.min(MAX_STEP_MS, parts.optLong(i, 0L)));
                    total += steps[i];
                }
                return total > 0 ? steps : null;
            }
            // одно число — «вибрировать столько-то миллисекунд», как navigator.vibrate(10);
            // узор Android начинается с паузы, поэтому спереди добавляем нулевой кусочек
            long ms = Math.max(1L, Math.min(MAX_STEP_MS, (long) Double.parseDouble(json)));
            return new long[] { 0L, ms };
        } catch (RuntimeException | org.json.JSONException e) {
            return null;
        }
    }

    /**
     * Картинка героя для окошка в виджете: base64-JPEG, сайт шлёт её при каждой смене
     * персонажа. Сохраняем и сразу перерисовываем виджет.
     */
    @JavascriptInterface
    public void heroPic(String base64) {
        if (base64 == null || base64.isEmpty() || base64.length() > MAX_PIC_B64) return;
        prefs(context).edit().putString(PREF_PIC, base64).apply();
        KittyWidget.update(context);
    }

    /**
     * Снимок для виджета. Два вида:
     *   полный    — с очками (my/their): то, что виджет и показывает;
     *   подсказка — только screen (login / choose / boot / app): очков в нём нет, зато виджет
     *               знает, почему он пустой, и не стирает последние известные очки.
     */
    @JavascriptInterface
    public void state(String json) {
        if (json == null || json.length() > MAX_JSON) return;
        try {
            JSONObject data = new JSONObject(json);
            String kitty = data.optString("kitty", "");
            if (data.has("my") && data.has("their")) {
                // полный снимок: приложение открыто и котик внутри своей странички
                SharedPreferences.Editor edit = prefs(context).edit()
                        .putString(PREF_STATE, json)
                        .putString(PREF_SCREEN, "app")
                        .putLong(PREF_OPENED, System.currentTimeMillis());
                if (!kitty.isEmpty()) edit.putString(PREF_KITTY, kitty);
                edit.apply();
                Log.i(TAG, "widget snapshot my=" + data.optInt("my", 0) + " their=" + data.optInt("their", 0)
                        + " online=" + data.optBoolean("online", false) + " fresh=" + data.optInt("fresh", 0)
                        + " kitty=" + kitty);
            } else {
                String screen = data.optString("screen", "");
                if (screen.isEmpty()) return;
                SharedPreferences.Editor edit = prefs(context).edit().putString(PREF_SCREEN, screen);
                if (!kitty.isEmpty()) edit.putString(PREF_KITTY, kitty);
                edit.apply();
                Log.i(TAG, "widget screen " + screen + " kitty=" + kitty);
            }
        } catch (org.json.JSONException e) {
            Log.w(TAG, "widget state: снимок не разобрать — пропускаем");
            return;
        } catch (RuntimeException e) {
            Log.w(TAG, "widget state: сбой — пропускаем");
            return;
        }
        KittyWidget.update(context);
    }
}
