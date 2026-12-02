#!/usr/bin/env bash
# Проверка собранного приложения на эмуляторе Android: ставит APK, запускает и смотрит,
# что окно открылось, сайт загрузился и ничего не упало. Запускается сценарием apk.yml
# (в ветках, перед тем как изменения попадут в main). Результат пишет заметками GitHub Actions.
set -uo pipefail

APK="${1:?usage: smoke-apk.sh <file.apk>}"
PKG="app.goodkitty.points"
note() { echo "::notice title=Эмулятор · $1::$2"; }
bad() { echo "::error title=Эмулятор · $1::$2"; FAILED=1; }
oneline() { tr -d '\r' | awk '{ printf "%s%%0A", $0 }'; }
FAILED=0

adb install -r "$APK" >install.log 2>&1 || { bad "установка" "$(oneline < install.log)"; exit 1; }
adb logcat -c || true
adb shell am start -W -n "$PKG/.MainActivity" >start.log 2>&1 || { bad "запуск" "$(oneline < start.log)"; exit 1; }

# ждём, пока сайт загрузится в окне приложения
sleep 30

resumed="$(adb shell dumpsys activity activities 2>/dev/null | grep -E 'ResumedActivity' | head -n 4 | oneline)"
case "$resumed" in
  *"$PKG/.MainActivity"*) note "окно" "приложение на экране%0A$resumed" ;;
  *) bad "окно" "приложение не на экране%0A$resumed" ;;
esac

crash="$(adb logcat -d -b crash 2>/dev/null | grep -A 12 "$PKG" | head -n 30 | oneline)"
[ -z "$crash" ] || bad "падение" "$crash"

webview="$(adb shell dumpsys webviewupdate 2>/dev/null | grep -iE 'Current WebView package' | head -n 1 | tr -d '\r')"

# что видно на экране: тексты из дерева интерфейса (в него попадает и содержимое странички)
adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1 || true
adb pull /sdcard/ui.xml ui.xml >/dev/null 2>&1 || true
texts=""
if [ -s ui.xml ]; then
  texts="$(grep -oE '(text|content-desc)="[^"]+"' ui.xml | sed -E 's/^(text|content-desc)="//; s/"$//' | awk 'length > 0' | head -n 40 | tr '\n' '|')"
fi
note "экран" "${webview}%0Aтексты: ${texts:-(не удалось прочитать)}"
case "$texts" in
  *котик*|*Kitty*) ;;
  *) echo "::warning title=Эмулятор · сайт::в тексте на экране не нашлось слов со странички — посмотри снимок" ;;
esac

# маленький снимок экрана прямо в заметке (base64), чтобы на него можно было взглянуть
if adb exec-out screencap -p > shot.png 2>/dev/null && [ -s shot.png ]; then
  python3 -m pip install --quiet --disable-pip-version-check pillow >/dev/null 2>&1 || true
  python3 - <<'PY' || true
import base64, io
try:
    from PIL import Image
    im = Image.open('shot.png').convert('RGB')
    im.thumbnail((300, 660))
    buf = io.BytesIO()
    im.save(buf, 'JPEG', quality=38, optimize=True)
    data = base64.b64encode(buf.getvalue()).decode()
    size = 3000
    parts = [data[i:i + size] for i in range(0, len(data), size)]
    for n, part in enumerate(parts[:9]):
        print(f'::notice title=Эмулятор · снимок {n + 1}/{len(parts)}::{part}')
except Exception as err:  # noqa: BLE001
    print(f'::warning title=Эмулятор · снимок::{err}')
PY
fi

exit "$FAILED"
