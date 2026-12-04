package app.goodkitty.points;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;
import android.webkit.JavascriptInterface;

import org.json.JSONArray;

/**
 * Мост «сайт → приложение». Сайт зовёт его из своего JavaScript (window.KittyBridge),
 * когда происходит что-то заметное:
 *   notify(kind, title, text) — показать милое уведомление;
 *   state(json)               — сохранить снимок состояния (очки, статус, таймер) для виджета;
 *   buzz(pattern)             — коротко вибрировать в ответ на действие котика.
 *
 * Методы вызываются на фоновом потоке WebView, поэтому здесь только потокобезопасные вызовы:
 * NotificationManager, Vibrator и SharedPreferences.apply() такими и являются.
 */
public class KittyBridge {
    static final String PREFS = "kitty_widget";
    static final String PREF_STATE = "state";
    static final String PREF_PIC = "hero_pic";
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

    @JavascriptInterface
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

    public void state(String json) {
        if (json == null || json.length() > MAX_JSON) return;
        prefs(context).edit().putString(PREF_STATE, json).apply();
        KittyWidget.update(context);
    }
}
