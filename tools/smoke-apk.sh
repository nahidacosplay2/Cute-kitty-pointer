#!/usr/bin/env bash
# Проверка собранного приложения на эмуляторе Android: ставит APK, запускает и смотрит,
# что окно открылось, сайт загрузился и ничего не упало. Запускается сценарием apk.yml
# (в ветках, перед тем как изменения попадут в main). Результат пишет заметками GitHub Actions.
#
# У одного шага сборки GitHub показывает не больше десяти заметок, а сами заметки короткие,
# поэтому всё важное собрано в одну заметку, а снимок экрана сжат и разрезан на несколько частей.
set -uo pipefail

APK="${1:?usage: smoke-apk.sh <file.apk>}"
PKG="app.goodkitty.points"
note() { echo "::notice title=Эмулятор · $1::$2"; }
bad() { echo "::error title=Эмулятор · $1::$2"; FAILED=1; }
oneline() { tr -d '\r' | awk '{ printf "%s%%0A", $0 }'; }
kitty_log() { adb logcat -d -s GoodKitty:V 2>/dev/null | grep -F 'GoodKitty' | tr -d '\r'; }
FAILED=0

adb install -r "$APK" >install.log 2>&1 || { bad "установка" "$(oneline < install.log)"; exit 1; }
# разрешение на уведомления выдаём сами: иначе системный диалог закрыл бы окно приложения
adb shell pm grant "$PKG" android.permission.POST_NOTIFICATIONS 2>/dev/null || true
adb logcat -c || true
adb shell am start -W -n "$PKG/.MainActivity" >start.log 2>&1 || { bad "запуск" "$(oneline < start.log)"; exit 1; }

# Ждём, пока сайт загрузится в окне приложения: об этом оно пишет в журнал («page loaded: адрес»).
# Сеть в только что запущенном эмуляторе просыпается не сразу — тогда приложение покажет экран
# «нет связи» и само откроет сайт, как только тот начнёт отвечать. Даём на это до двух минут.
loaded=""
for _ in $(seq 1 40); do
  sleep 3
  case "$(kitty_log)" in *'page loaded: https://'*) loaded="yes"; break ;; esac
done

# Мост и снимок проверяем сразу после загрузки, пока журнал не очищен для self-теста виджета.
# Приложение само спрашивает у странички, видит ли она window.KittyBridge: раньше это не
# проверялось нигде, и мёртвый мост уезжал в релиз, а виджет молчал.
# Сеть на только что запущенном эмуляторе бывает вялой (DNS, перезагрузка странички),
# поэтому не сдаёмся после первой ошибки, а ждём до двух минут: страничка успеет и
# загрузиться заново, и прислать состояние.
bridge_ok=0
page_widget=""
site_push=0
for _ in $(seq 1 40); do
  sleep 3
  log="$(kitty_log)"
  bridge_ok="$(printf '%s\n' "$log" | grep -c 'js bridge: BRIDGE-OK')"
  page_widget="$(printf '%s\n' "$log" | grep -o 'WIDGET=[0-9]' | tail -n 1 | cut -d= -f2)"
  site_push="$(printf '%s\n' "$log" | grep -cE 'widget screen (choose|login|boot|app)')"
  [ "$bridge_ok" -gt 0 ] && [ -n "$page_widget" ] || continue
  # старый сайт (без KITTY_WIDGET=2) подсказок экрана не шлёт — ждать нечего
  [ "$page_widget" = "2" ] || break
  [ "$site_push" -gt 0 ] && break
done
sleep 3 # страничке нужно ещё немного, чтобы дорисоваться
journal="$(kitty_log | sed -E 's/^.*GoodKitty *: *//' | tail -n 14 | oneline)"

case "$bridge_ok" in
  [1-9]*) note "мост" "сайт видит window.KittyBridge: снимок, уведомления и вибрация доедут" ;;
  *) bad "мост" "сайт не увидел мост%0A${journal:-(журнал пуст)}" ;;
esac
# И сайт правда шлёт состояние: на эмуляторе вход не выполнен, поэтому приходит подсказка об
# экране («widget screen choose») — тем же путём, что и очки (KittyBridge.state → prefs).
# Нет её — значит сайт с приложением не разговаривает, и виджет останется пустым.
# Проверка строгая только для странички с KITTY_WIDGET=2: приложение в ветке собирается
# раньше, чем его сайт попадает в main, и до слияния на Pages лежит прошлый релиз.
case "$page_widget" in
  2)
    case "$site_push" in
      [1-9]*) note "сайт-снимок" "сайт сам прислал состояние для виджета (KittyBridge.state дошёл)" ;;
      *) bad "сайт-снимок" "сайт знает про виджет, но состояния не прислал: виджет останется пустым%0A${journal:-(журнал пуст)}" ;;
    esac
    ;;
  "")
    note "сайт-снимок" "страничка так и не ответила про мост — смотри журнал приложения в заметке «мост»"
    ;;
  *)
    note "сайт-снимок" "на Pages ещё прошлый релиз сайта (без подсказок экрана) — проверка станет строгой после слияния в main; мост живой, это отдельная проверка"
    ;;
esac

resumed="$(adb shell dumpsys activity activities 2>/dev/null | grep -E 'ResumedActivity' | head -n 4 | oneline)"
case "$resumed" in
  *"$PKG/.MainActivity"*) window="приложение на экране" ;;
  *) window="приложение НЕ на экране"; bad "окно" "приложение не на экране%0A$resumed" ;;
esac

crash="$(adb logcat -d -b crash 2>/dev/null | grep -A 12 "$PKG" | head -n 30 | oneline)"
[ -z "$crash" ] || bad "падение" "$crash"

webview="$(adb shell dumpsys webviewupdate 2>/dev/null | grep -iE 'Current WebView package' | head -n 1 | tr -d '\r' | sed -E 's/^ +//')"

# виджет: приёмник должен быть зарегистрирован в пакете, иначе его не предложить домашнему экрану
widget="$(adb shell dumpsys package "$PKG" 2>/dev/null | grep -c 'KittyWidgetProvider' | tr -d '\r')"
case "$widget" in
  [1-9]*) note "виджет" "приёмник KittyWidgetProvider зарегистрирован ($widget упоминаний)" ;;
  *) bad "виджет" "KittyWidgetProvider не найден в пакете приложения" ;;
esac
# мост: сайт видит window.KittyBridge — проверяем, что интерфейс действительно добавлен в WebView,
# дёрнув приёмник виджета broadcast'ом (без виджета он просто ничего не перерисует, но не упадёт)
adb shell am broadcast -a app.goodkitty.points.STATE -n "$PKG/.KittyWidgetProvider" >widget.log 2>&1 \
  && note "broadcast" "ACTION_STATE доставлен приёмнику" \
  || bad "broadcast" "$(oneline < widget.log)"

# макет виджета: приложение само надувает RemoteViews (apply в пустой контейнер) — ровно то,
# что делает launcher при размещении виджета. Сломанный res/layout или ресурс уронят apply,
# и в logcat не появится WIDGET-INFLATE-OK — проверка упадёт вместо релиза с мёртвым виджетом.
adb logcat -c >/dev/null 2>&1 || true
adb shell am start -n "$PKG/.MainActivity" -a app.goodkitty.points.SELFTEST >selftest.log 2>&1 || true
sleep 2
inflate="$(adb logcat -d -s KittySelfTest:V 2>/dev/null | grep -c 'WIDGET-INFLATE-OK' | tr -d '\r')"
inflate_log="$(adb logcat -d -s KittySelfTest:V 2>/dev/null | head -n 4 | tr '\n' ' ' | tr -d '\r')"
case "$inflate" in
  [1-9]*) note "виджет-макет" "RemoteViews надут в процессе приложения: макет виджета жив" ;;
  *) bad "виджет-макет" "макет виджета не надут: ${inflate_log:-нет строк KittySelfTest в logcat}" ;;
esac
# окошко картинки: мост KittyBridge.heroPic → prefs → ImageView виджета
picok="$(adb logcat -d -s KittySelfTest:V 2>/dev/null | grep -c 'WIDGET-PIC-OK' | tr -d '\r')"
case "$picok" in
  [1-9]*) note "виджет-картинка" "окошко героя получает картинку через мост и показывает её" ;;
  *) bad "виджет-картинка" "картинка героя не дошла до окошка: ${inflate_log:-нет строк KittySelfTest в logcat}" ;;
esac
# цепочка снимка: мост KittyBridge.state → SharedPreferences → тексты виджета (имена и огонёк)
chain="$(adb logcat -d -s KittySelfTest:V 2>/dev/null | grep -c 'WIDGET-STATE-OK' | tr -d '\r')"
case "$chain" in
  [1-9]*) note "виджет-цепочка" "мост → prefs → виджет: имена и огонёк «там новое» на месте" ;;
  *) bad "виджет-цепочка" "снимок не дошёл до виджета: ${inflate_log:-нет строк KittySelfTest в logcat}" ;;
esac

# подсказка на пустом виджете: снимка нет, сайт сказал «показан вход» — виджет просит войти,
# а не повторяет «открой приложение» (именно эта строка и путала котика: он открывал, а ничего)
hint="$(adb logcat -d -s KittySelfTest:V 2>/dev/null | grep -c 'WIDGET-HINT-OK' | tr -d '\r')"
hint_bad="$(adb logcat -d -s KittySelfTest:V 2>/dev/null | grep 'WIDGET-HINT-BAD' | head -n 1 | tr -d '\r')"
case "$hint" in
  [1-9]*) note "виджет-подсказка" "пустой виджет просит войти, а не «открой приложение»" ;;
  *) bad "виджет-подсказка" "подсказка на пустом виджете не та: ${hint_bad:-нет строки WIDGET-HINT в logcat}" ;;
esac

# нативная половина моста: self-тест зовёт KittyBridge.state из самой странички — если это
# не сработало, дело точно не в сайте, а в приложении
pushok="$(adb logcat -d -s GoodKitty:V 2>/dev/null | grep -c 'bridge push: BRIDGE-PUSH-OK' | tr -d '\r')"
pushbad="$(adb logcat -d -s GoodKitty:V 2>/dev/null | grep 'bridge push:' | tail -n 1 | tr -d '\r')"
case "$pushok" in
  [1-9]*) note "мост-вызов" "вызов KittyBridge.state из странички дошёл до приложения" ;;
  *) bad "мост-вызов" "вызов моста из странички не сработал: ${pushbad:-нет строки «bridge push»}" ;;
esac

# вибрация: сайт зовёт window.KittyBridge.buzz(...), а в WebView нет navigator.vibrate.
# Проверяем, что метод действительно попал в код приложения — иначе отклик будет немым.
# (На эмуляторе мотора обычно нет, поэтому проверить сам толчок нельзя — смотрим в classes.dex.)
if unzip -p "$APK" classes.dex 2>/dev/null | grep -aq 'buzz'; then
  note "вибрация" "KittyBridge.buzz в коде приложения: отклик на тап будет ощутимым"
else
  bad "вибрация" "в classes.dex нет метода buzz — вибрация в приложении работать не будет"
fi

if [ -n "$loaded" ]; then
  note "итог" "${window} · сайт загрузился%0A${webview}%0Aжурнал приложения:%0A${journal}"
else
  bad "сайт" "за две минуты сайт в приложении так и не загрузился%0A${webview}%0Aжурнал приложения:%0A${journal:-(пусто)}"
  note "итог" "${window} · сайт НЕ загрузился"
fi

# маленький снимок экрана прямо в заметках (base64), чтобы на него можно было взглянуть
if adb exec-out screencap -p > shot.png 2>/dev/null && [ -s shot.png ]; then
  python3 -m pip install --quiet --disable-pip-version-check pillow >/dev/null 2>&1 || true
  python3 - <<'PY' || true
import base64, io
try:
    from PIL import Image
    im = Image.open('shot.png').convert('RGB')
    im.thumbnail((300, 660))
    size, limit = 3000, 8  # часть помещается в одну заметку; вместе с «итогом» заметок выходит не больше девяти
    data = ''
    for quality in (38, 32, 26, 20, 15, 10, 6):
        buf = io.BytesIO()
        im.save(buf, 'JPEG', quality=quality, optimize=True)
        data = base64.b64encode(buf.getvalue()).decode()
        if len(data) <= size * limit:
            break
    parts = [data[i:i + size] for i in range(0, len(data), size)]
    for n, part in enumerate(parts[:limit]):
        print(f'::notice title=Эмулятор · снимок {n + 1}/{len(parts)}::{part}')
except Exception as err:  # noqa: BLE001
    print(f'::warning title=Эмулятор · снимок::{err}')
PY
fi

exit "$FAILED"
