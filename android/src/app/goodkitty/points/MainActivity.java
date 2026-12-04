package app.goodkitty.points;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.TextUtils;
import android.util.Log;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.webkit.ConsoleMessage;
import android.webkit.CookieManager;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.io.IOException;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * Good Kitty Points для Android — окно, в котором открыт сайт.
 *
 * Всё содержимое (очки, пароли, шифрование) живёт на сайте, поэтому приложение не нужно
 * обновлять, когда сайт меняется. Здесь только то, чего нет у обычной вкладки браузера:
 * своя иконка и заставка, выбор картинок из галереи, цвет системных панелей под тему
 * странички и экран «нет связи», который сам открывает сайт, как только связь вернётся.
 */
public class MainActivity extends Activity {
    private static final String TAG = "GoodKitty";
    private static final int REQUEST_FILE = 41;

    /**
     * Проверка моста: сайт видит window.KittyBridge и все нужные методы? Раньше это не проверялось
     * нигде — и мост мог пропасть незаметно: виджет молчал, а сборка считалась удачной.
     */
    private static final String BRIDGE_PROBE_JS =
            "(function(){try{var b=window.KittyBridge;"
            + "var ok=b&&typeof b.state==='function'&&typeof b.notify==='function'"
            + "&&typeof b.heroPic==='function'&&typeof b.buzz==='function';"
            // KITTY_WIDGET=2 — отданная страничка уже умеет подсказывать, какой экран открыт;
            // PAGE=… — запустились ли её скрипты (по этому видно, где порвалась цепочка)
            + "var page=window.KITTY_PAGE||'none';"
            + "if(!ok)return 'BRIDGE-MISSING';"
            + "return 'BRIDGE-OK WIDGET='+(window.KITTY_WIDGET===2?2:0)+' PAGE='+page;"
            + "}catch(e){return 'BRIDGE-ERROR';}})()";

    /** Читает цвет темы странички: <meta name="theme-color">. */
    private static final String THEME_COLOR_JS =
            "(function(){var m=document.querySelector('meta[name=\"theme-color\"]');return m?m.content:'';})()";

    private WebView web;
    private String siteUrl;
    private ValueCallback<Uri[]> fileCallback;
    private boolean showingOffline;

    // экран «нет связи»: время от времени проверяем, не вернулась ли она
    private final Handler handler = new Handler(Looper.getMainLooper());
    private boolean resumed;
    private boolean probing;
    private int retryNo;
    /** После экрана «нет связи» историю переходов очищаем, чтобы кнопка «назад» на него не возвращала. */
    private boolean dropHistory;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        siteUrl = getString(R.string.site_url);

        web = new WebView(this);
        // Пока страница не нарисована, видна заставка (фон окна).
        web.setBackgroundColor(Color.TRANSPARENT);
        web.setVisibility(View.INVISIBLE);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        setContentView(web, new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        // Self-тест сборки (его шлёт CI-эмулятор): надуваем макет виджета прямо в процессе,
        // как это делает launcher. Сломанный res/layout сразу попадёт в лог и проверка упадёт.
        // singleTask: повторный запуск приходит и в onCreate (холодный старт), и в onNewIntent.
        maybeSelfTest(getIntent());

        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setAllowFileAccess(false);
        settings.setTextZoom(100);
        settings.setUserAgentString(settings.getUserAgentString() + " GoodKittyApp/" + getString(R.string.app_version));

        CookieManager cookies = CookieManager.getInstance();
        cookies.setAcceptCookie(true);
        cookies.setAcceptThirdPartyCookies(web, false);

        web.setWebViewClient(new Client());
        web.setWebChromeClient(new Chrome());
        // Мост «сайт → приложение»: милые уведомления и снимок состояния для виджета.
        // Зовётся только JavaScript'ом нашего сайта (WebView ходит лишь на siteUrl).
        web.addJavascriptInterface(new KittyBridge(this), "KittyBridge");

        if (savedInstanceState == null || web.restoreState(savedInstanceState) == null) {
            web.loadUrl(siteUrl);
        }
    }

    /** Android 13+: спрашиваем разрешение на уведомления, когда сайт уже открылся. */
    private boolean permissionAsked;

    /**
     * Надуть RemoteViews виджета вживую (apply в пустой контейнер): ловим любую поломку
     * макета или ресурсов до релиза. Результат пишем в logcat тегом KittySelfTest.
     */
    private void widgetSelfTest() {
        try {
            // apply() не прикрепляет вид к родителю (inflate с attachToRoot=false),
            // поэтому надутый корень берём из возвращаемого значения
            android.widget.FrameLayout host = new android.widget.FrameLayout(this);
            android.view.View root = KittyWidget.build(this).apply(this, host);
            int child = root instanceof android.view.ViewGroup
                    ? ((android.view.ViewGroup) root).getChildCount() : 0;
            android.util.Log.i("KittySelfTest", "WIDGET-INFLATE-OK child=" + child);

            // вся цепочка целиком: сайт → мост KittyBridge.state → SharedPreferences →
            // макет виджета с именами и огоньком «там новое». Ловим случай, когда снимок
            // сохраняется, но виджет его не показывает (или наоборот).
            new KittyBridge(this).state("{\"v\":1,\"my\":3,\"their\":5,\"myName\":\"Арис\","
                    + "\"theirName\":\"Ибуки\",\"online\":true,\"seenAt\":0,\"coolEnd\":0,\"fresh\":2}");
            android.view.View root2 = KittyWidget.build(this).apply(this, new android.widget.FrameLayout(this));
            android.widget.TextView names = root2.findViewById(R.id.widget_names);
            android.widget.TextView freshPill = root2.findViewById(R.id.widget_fresh);
            String got = names == null ? "" : String.valueOf(names.getText());
            boolean chain = got.contains("Арис") && got.contains("Ибуки")
                    && freshPill != null && freshPill.getVisibility() == android.view.View.VISIBLE;
            android.util.Log.i("KittySelfTest", chain
                    ? "WIDGET-STATE-OK names=" + got
                    : "WIDGET-STATE-BAD names=" + got + " fresh=" + freshPill);

            // пустой виджет: снимка нет, но сайт сказал «показан вход» — виджет обязан просить
            // войти, а не повторять «открой приложение» (именно эта строка и путала котика)
            android.content.SharedPreferences prefs = KittyBridge.prefs(this);
            String savedState = prefs.getString(KittyBridge.PREF_STATE, null);
            String savedScreen = prefs.getString(KittyBridge.PREF_SCREEN, "");
            prefs.edit().remove(KittyBridge.PREF_STATE).apply();
            new KittyBridge(this).state("{\"v\":2,\"screen\":\"login\",\"kitty\":\"rere\"}");
            android.view.View rootHint = KittyWidget.build(this).apply(this, new android.widget.FrameLayout(this));
            android.widget.TextView hintView = rootHint.findViewById(R.id.widget_status);
            String hint = hintView == null ? "" : String.valueOf(hintView.getText());
            boolean hintOk = hint.equals(getString(R.string.widget_need_login));
            android.util.Log.i("KittySelfTest", hintOk ? "WIDGET-HINT-OK" : "WIDGET-HINT-BAD " + hint);
            // возвращаем то, что было: self-тест не должен стирать настоящий снимок
            android.content.SharedPreferences.Editor back = prefs.edit().putString(KittyBridge.PREF_SCREEN, savedScreen);
            if (savedState == null) back.remove(KittyBridge.PREF_STATE);
            else back.putString(KittyBridge.PREF_STATE, savedState);
            back.apply();

            // окошко картинки героя: мост heroPic → prefs → ImageView в виджете
            android.graphics.Bitmap tiny = android.graphics.Bitmap.createBitmap(
                    16, 16, android.graphics.Bitmap.Config.ARGB_8888);
            java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
            tiny.compress(android.graphics.Bitmap.CompressFormat.JPEG, 80, bos);
            new KittyBridge(this).heroPic(android.util.Base64.encodeToString(
                    bos.toByteArray(), android.util.Base64.NO_WRAP));
            android.view.View root3 = KittyWidget.build(this).apply(this, new android.widget.FrameLayout(this));
            android.widget.ImageView picView = root3.findViewById(R.id.widget_pic);
            boolean picOk = picView != null
                    && picView.getVisibility() == android.view.View.VISIBLE
                    && picView.getDrawable() != null;
            android.util.Log.i("KittySelfTest", picOk ? "WIDGET-PIC-OK" : "WIDGET-PIC-BAD");
        } catch (Throwable t) {
            // одной строкой: класс и сообщение всей цепочки причин + верхние кадры —
            // так аннотация CI сразу показывает, что именно отвалилось
            StringBuilder sb = new StringBuilder("WIDGET-INFLATE-FAIL ");
            for (Throwable x = t; x != null; x = x.getCause()) sb.append('[').append(x).append("] ");
            StackTraceElement[] st = t.getStackTrace();
            for (int i = 0; i < st.length && i < 6; i++) sb.append(" | ").append(st[i]);
            android.util.Log.e("KittySelfTest", sb.toString());
        }
    }

    /**
     * Тормошим сайт: страничка слушает window focus и по нему шлёт снимок для виджета.
     * Даже если WebView сам не выстрелит focus/visibilitychange (старые прошивки,
     * сонный телефон), виджет освежится при каждом открытии приложения.
     */
    private void nudgeSite() {
        web.evaluateJavascript("try{window.dispatchEvent(new Event('focus'));}catch(e){}", null);
    }

    /**
     * Спрашиваем у странички, видит ли она мост. Ответ уходит в logcat (BRIDGE-OK/BRIDGE-MISSING),
     * и smoke-проверка сборки его требует: мёртвый мост больше не доедет до релиза.
     */
    private void checkBridge() {
        web.evaluateJavascript(BRIDGE_PROBE_JS, new ValueCallback<String>() {
            @Override
            public void onReceiveValue(String value) {
                String answer = value == null ? "" : value.replace("\"", "").trim();
                Log.i(TAG, "js bridge: " + (answer.isEmpty() ? "BRIDGE-MISSING" : answer));
            }
        });
    }

    /** Self-тест приходит action'ом app.goodkitty.points.SELFTEST — смотрим и тут, и в onNewIntent. */
    private void maybeSelfTest(Intent intent) {
        if (intent != null && "app.goodkitty.points.SELFTEST".equals(intent.getAction())) {
            widgetSelfTest();
            // и вторая половина цепочки: зовём мост из самой странички (как это делает сайт).
            // Так видно, что дело не в нативной части, если сайт вдруг молчит.
            web.evaluateJavascript(
                    "try{window.KittyBridge.state('{\"v\":2,\"screen\":\"selftest\"}');'BRIDGE-PUSH-OK'}"
                    + "catch(e){'BRIDGE-PUSH-BAD '+e}",
                    new ValueCallback<String>() {
                        @Override
                        public void onReceiveValue(String value) {
                            Log.i(TAG, "bridge push: " + (value == null ? "" : value.replace("\"", "")));
                        }
                    });
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        maybeSelfTest(intent);
    }

    private void askNotificationPermission() {
        if (permissionAsked || Build.VERSION.SDK_INT < 33) return;
        permissionAsked = true;
        if (checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)
                == android.content.pm.PackageManager.PERMISSION_GRANTED) return;
        requestPermissions(new String[] { android.Manifest.permission.POST_NOTIFICATIONS }, 77);
    }

    // ------------------------------------------------------------------ навигация

    /** Свои странички открываем внутри, всё остальное (например, GitHub) — в браузере. */
    private boolean isSite(Uri uri) {
        return uri != null && uri.toString().startsWith(siteUrl);
    }

    private void openOutside(Uri uri) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, uri));
        } catch (ActivityNotFoundException e) {
            // на устройстве нет браузера — ничего не поделать
        }
    }

    private final class Client extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (isSite(uri)) {
                if (showingOffline) leaveOffline(); // нажали «Попробовать ещё раз»
                return false;
            }
            openOutside(uri);
            return true;
        }

        @Override
        public void onPageCommitVisible(WebView view, String url) {
            reveal();
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            reveal();
            if (!showingOffline) {
                Log.i(TAG, "page loaded: " + url);
                if (dropHistory) {
                    dropHistory = false;
                    view.clearHistory();
                }
                tintSystemBars();
                askNotificationPermission();
                // сайт открылся — виджет узнает, что приложение не «заброшено»: если снимка
                // почему-то нет, он скажет «войди в приложение», а не «открой приложение»
                KittyBridge.markOpened(MainActivity.this);
                checkBridge();
                nudgeSite();
            }
            CookieManager.getInstance().flush();
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (!request.isForMainFrame()) return;
            Log.w(TAG, "page failed: " + error.getErrorCode() + " " + error.getDescription() + " " + request.getUrl());
            showOffline();
        }

        @Override
        public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
            // сайт ответил ошибкой на адрес самой странички (например, GitHub Pages выключен)
            if (!request.isForMainFrame() || response.getStatusCode() < 500) return;
            Log.w(TAG, "page failed: HTTP " + response.getStatusCode() + " " + request.getUrl());
            showOffline();
        }
    }

    private void reveal() {
        if (web.getVisibility() != View.VISIBLE) web.setVisibility(View.VISIBLE);
    }

    // ------------------------------------------------------------------ экран «нет связи»

    private void showOffline() {
        showingOffline = true;
        String html = "<!doctype html><html lang=\"ru\"><head><meta charset=\"utf-8\">"
                + "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">"
                + "<style>"
                + "html,body{height:100%;margin:0}"
                + "body{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;"
                + "padding:24px;box-sizing:border-box;text-align:center;font-family:sans-serif;"
                + "background:#0b1648;color:#eaf6ff}"
                + "h1{margin:0;font-size:26px}p{margin:0;max-width:300px;line-height:1.45;color:#a9c4ee}"
                + "a{margin-top:10px;padding:14px 26px;border-radius:999px;background:#63e6ff;color:#06204a;"
                + "font-weight:bold;text-decoration:none}"
                + "</style></head><body>"
                + "<h1>" + TextUtils.htmlEncode(getString(R.string.offline_title)) + "</h1>"
                + "<p>" + TextUtils.htmlEncode(getString(R.string.offline_text)) + "</p>"
                + "<a href=\"" + TextUtils.htmlEncode(siteUrl) + "\">"
                + TextUtils.htmlEncode(getString(R.string.offline_retry)) + "</a>"
                + "</body></html>";
        web.loadDataWithBaseURL(null, html, "text/html", "utf-8", null);
        applyBarColor(Color.rgb(11, 22, 72));
        scheduleProbe();
    }

    /** Уходим с экрана «нет связи»: сайт открывается заново (сам или по кнопке). */
    private void leaveOffline() {
        showingOffline = false;
        dropHistory = true;
        retryNo = 0;
        handler.removeCallbacks(probeLater);
    }

    private final Runnable probeLater = new Runnable() {
        @Override
        public void run() {
            probe();
        }
    };

    /** Следующая проверка связи: через 3, 6, 12, 24 секунды, дальше — каждые полминуты. */
    private void scheduleProbe() {
        handler.removeCallbacks(probeLater);
        if (!showingOffline || !resumed) return;
        long delay = Math.min(30000L, 3000L << Math.min(retryNo, 4));
        retryNo++;
        handler.postDelayed(probeLater, delay);
    }

    /**
     * Тихонько спрашиваем у сайта, отвечает ли он, и только тогда открываем его заново:
     * так экран «нет связи» не мигает при каждой неудачной попытке.
     */
    private void probe() {
        if (!showingOffline || probing) return;
        probing = true;
        new Thread(new Runnable() {
            @Override
            public void run() {
                final boolean reachable = siteAnswers();
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        probing = false;
                        if (isFinishing() || isDestroyed() || !showingOffline) return;
                        if (reachable) {
                            Log.i(TAG, "connection is back, reloading");
                            leaveOffline();
                            web.loadUrl(siteUrl);
                        } else {
                            scheduleProbe();
                        }
                    }
                });
            }
        }, "kitty-probe").start();
    }

    /** Отвечает ли сайт? Вызывается не из главного потока. */
    private boolean siteAnswers() {
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(siteUrl).openConnection();
            connection.setRequestMethod("HEAD");
            connection.setConnectTimeout(6000);
            connection.setReadTimeout(6000);
            connection.setUseCaches(false);
            return connection.getResponseCode() < 500;
        } catch (IOException | RuntimeException e) {
            return false;
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    // ------------------------------------------------------------------ цвет системных панелей

    private void tintSystemBars() {
        web.evaluateJavascript(THEME_COLOR_JS, new ValueCallback<String>() {
            @Override
            public void onReceiveValue(String value) {
                // значение приходит как JSON-строка: "\"#050a24\""
                String css = value == null ? "" : value.replace("\"", "").trim();
                if (css.isEmpty()) return;
                try {
                    applyBarColor(Color.parseColor(css));
                } catch (IllegalArgumentException e) {
                    // непонятный цвет — оставляем как есть
                }
            }
        });
    }

    @SuppressWarnings("deprecation")
    private void applyBarColor(int color) {
        Window window = getWindow();
        window.setStatusBarColor(color);
        window.setNavigationBarColor(color);

        // на светлом фоне значки панелей должны быть тёмными
        double luminance = (0.299 * Color.red(color) + 0.587 * Color.green(color) + 0.114 * Color.blue(color)) / 255;
        int flags = 0;
        if (luminance > 0.6) {
            flags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
            if (Build.VERSION.SDK_INT >= 26) flags |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
        }
        window.getDecorView().setSystemUiVisibility(flags);
    }

    // ------------------------------------------------------------------ выбор картинки из галереи

    private final class Chrome extends WebChromeClient {
        /**
         * Ошибки странички — в журнал приложения. Без этого «сайт молчит» никак не отличить
         * от «сайт упал на первой же строке»: виджет в обоих случаях остаётся пустым.
         */
        @Override
        public boolean onConsoleMessage(ConsoleMessage message) {
            if (message == null || message.messageLevel() == ConsoleMessage.MessageLevel.LOG) return true;
            Log.w(TAG, "js " + message.messageLevel() + ": " + message.message()
                    + " (" + message.sourceId() + ":" + message.lineNumber() + ")");
            return true;
        }

        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (fileCallback != null) fileCallback.onReceiveValue(null);
            fileCallback = callback;
            try {
                startActivityForResult(params.createIntent(), REQUEST_FILE);
            } catch (ActivityNotFoundException e) {
                fileCallback = null;
                callback.onReceiveValue(null);
            }
            return true;
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQUEST_FILE || fileCallback == null) return;
        fileCallback.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode, data));
        fileCallback = null;
    }

    // ------------------------------------------------------------------ жизнь окна

    @SuppressWarnings("deprecation")
    @Override
    public void onBackPressed() {
        if (!showingOffline && web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        web.saveState(outState);
    }

    @Override
    protected void onResume() {
        super.onResume();
        resumed = true;
        web.onResume();
        nudgeSite();
        if (showingOffline) {
            // котик вернулся в приложение — проверяем связь сразу
            retryNo = 0;
            handler.removeCallbacks(probeLater);
            probe();
        }
    }

    @Override
    protected void onPause() {
        resumed = false;
        handler.removeCallbacks(probeLater);
        web.onPause();
        CookieManager.getInstance().flush();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        handler.removeCallbacks(probeLater);
        ViewGroup parent = (ViewGroup) web.getParent();
        if (parent != null) parent.removeView(web);
        web.destroy();
        super.onDestroy();
    }
}
