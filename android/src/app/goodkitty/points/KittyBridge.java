package app.goodkitty.points;

import android.content.Context;
import android.content.SharedPreferences;
import android.webkit.JavascriptInterface;

/**
 * Мост «сайт → приложение». Сайт зовёт его из своего JavaScript (window.KittyBridge),
 * когда происходит что-то заметное:
 *   notify(kind, title, text) — показать милое уведомление;
 *   state(json)               — сохранить снимок состояния (очки, статус, таймер) для виджета.
 *
 * Методы вызываются на фоновом потоке WebView, поэтому здесь только потокобезопасные вызовы:
 * NotificationManager и SharedPreferences.apply() такими и являются.
 */
public class KittyBridge {
    static final String PREFS = "kitty_widget";
    static final String PREF_STATE = "state";
    private static final int MAX_JSON = 8000;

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

    @JavascriptInterface
    public void state(String json) {
        if (json == null || json.length() > MAX_JSON) return;
        prefs(context).edit().putString(PREF_STATE, json).apply();
        KittyWidget.update(context);
    }
}
