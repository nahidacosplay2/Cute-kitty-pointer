package app.goodkitty.points;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.text.TextUtils;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.webkit.CookieManager;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

/**
 * Good Kitty Points для Android — окно, в котором открыт сайт.
 *
 * Всё содержимое (очки, пароли, шифрование) живёт на сайте, поэтому приложение не нужно
 * обновлять, когда сайт меняется. Здесь только то, чего нет у обычной вкладки браузера:
 * своя иконка и заставка, выбор картинок из галереи, цвет системных панелей под тему
 * странички и экран «нет связи».
 */
public class MainActivity extends Activity {
    private static final int REQUEST_FILE = 41;

    /** Читает цвет темы странички: <meta name="theme-color">. */
    private static final String THEME_COLOR_JS =
            "(function(){var m=document.querySelector('meta[name=\"theme-color\"]');return m?m.content:'';})()";

    private WebView web;
    private String siteUrl;
    private ValueCallback<Uri[]> fileCallback;
    private boolean showingOffline;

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

        if (savedInstanceState == null || web.restoreState(savedInstanceState) == null) {
            web.loadUrl(siteUrl);
        }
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
                showingOffline = false;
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
            if (!showingOffline) tintSystemBars();
            CookieManager.getInstance().flush();
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (request.isForMainFrame()) showOffline();
        }

        @Override
        public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
            // сайт ответил ошибкой на адрес самой странички (например, GitHub Pages выключен)
            if (request.isForMainFrame() && response.getStatusCode() >= 500) showOffline();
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
        web.onResume();
    }

    @Override
    protected void onPause() {
        web.onPause();
        CookieManager.getInstance().flush();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        ViewGroup parent = (ViewGroup) web.getParent();
        if (parent != null) parent.removeView(web);
        web.destroy();
        super.onDestroy();
    }
}
