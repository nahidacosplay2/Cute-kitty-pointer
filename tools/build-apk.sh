#!/usr/bin/env bash
# Собирает приложение для Android (android/) в один APK-файл.
#
#   SITE_URL=https://имя.github.io/репозиторий/ bash tools/build-apk.sh [куда-положить.apk]
#
# Обычно его запускает сценарий .github/workflows/apk.yml: на серверах GitHub уже есть всё нужное.
# Чтобы собрать у себя, нужны JDK 17+ и Android SDK (переменная ANDROID_HOME) с пакетами
# build-tools и platforms. Gradle и сторонние библиотеки не используются: приложение — это одно
# окно с сайтом, поэтому хватает инструментов из самого SDK (aapt2, d8, zipalign, apksigner).
#
# Подпись. По умолчанию для каждой сборки создаётся новый случайный ключ, который нигде не
# сохраняется. Это безопасно, но обновить уже установленное приложение новой сборкой нельзя:
# старую версию придётся сначала удалить (данные сайта при этом не теряются — они в хранилище).
# Свой постоянный ключ можно передать через KEYSTORE_B64 (PKCS12 в base64) и KEYSTORE_PASS.
#
# Переменные: SITE_URL (обязательно), VERSION_CODE, VERSION_NAME, KEYSTORE_B64, KEYSTORE_PASS, KEY_ALIAS.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP="$ROOT/android"
OUT="${1:-$ROOT/build/good-kitty-points.apk}"
MIN_SDK=24      # Android 7.0
TARGET_SDK=34   # Android 14
VERSION_CODE="${VERSION_CODE:-1}"
VERSION_NAME="${VERSION_NAME:-1.${VERSION_CODE}}"
KEY_ALIAS="${KEY_ALIAS:-kitty}"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

fail() {
  echo "::error title=APK::$1"
  exit 1
}

# Запускает один шаг сборки. Если шаг упал, конец его вывода попадает в заметную ошибку
# (в GitHub Actions перенос строки внутри такого сообщения записывается как %0A).
run() {
  local name="$1"; shift
  local log="$WORK/step.log"
  echo "▶ $name"
  if "$@" >"$log" 2>&1; then
    cat "$log"
  else
    local code=$?
    cat "$log"
    local tail_text
    tail_text="$(tail -n 30 "$log" | sed 's/%/%25/g' | tr -d '\r' | awk '{ printf "%s%%0A", $0 }')"
    echo "::error title=APK · ${name}::${tail_text}"
    exit "$code"
  fi
}

[ -n "${SITE_URL:-}" ] || fail "Не задан адрес сайта: SITE_URL=https://имя.github.io/репозиторий/"
case "$SITE_URL" in
  https://*/) ;;
  *) fail "SITE_URL должен начинаться с https:// и заканчиваться на / (сейчас: $SITE_URL)" ;;
esac

SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
[ -n "$SDK" ] && [ -d "$SDK/build-tools" ] || fail "Android SDK не найден: задай ANDROID_HOME"
BT="$(find "$SDK/build-tools" -mindepth 1 -maxdepth 1 -type d | sort -V | tail -n 1)"
# Берём самую новую готовую платформу (android-35, android-36.1 …), а предварительные версии
# (beta, rc) — только если других нет.
PLATFORM="$(find "$SDK/platforms" -mindepth 1 -maxdepth 1 -type d -name 'android-[0-9]*' | grep -E '/android-[0-9]+(\.[0-9]+)?$' | sort -V | tail -n 1 || true)"
[ -n "$PLATFORM" ] || PLATFORM="$(find "$SDK/platforms" -mindepth 1 -maxdepth 1 -type d -name 'android-[0-9]*' | sort -V | tail -n 1)"
ANDROID_JAR="$PLATFORM/android.jar"
[ -x "$BT/aapt2" ] && [ -f "$ANDROID_JAR" ] || fail "В Android SDK нет build-tools или platforms (нашлось: '$BT', '$PLATFORM')"
command -v javac >/dev/null || fail "Не найден javac (нужен JDK 17 или новее)"
JAVA_VERSION="$(javac -version 2>&1 | head -n 1)"
echo "build-tools: $BT"
echo "platform:    $PLATFORM"
echo "java:        $JAVA_VERSION"

# --- 1. ресурсы -------------------------------------------------------------
# Адрес сайта и номер версии попадают в приложение как обычные строки.
xml_escape() { printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g' -e "s/'/\\\\'/g" -e 's/"/\\"/g'; }
mkdir -p "$WORK/res-gen/values" "$WORK/gen" "$WORK/classes" "$WORK/dex"
cat > "$WORK/res-gen/values/build.xml" <<XML
<?xml version="1.0" encoding="utf-8"?>
<resources>
    <string name="site_url" translatable="false">$(xml_escape "$SITE_URL")</string>
    <string name="app_version" translatable="false">$(xml_escape "$VERSION_NAME")</string>
</resources>
XML

run "ресурсы (aapt2 compile)" "$BT/aapt2" compile --dir "$APP/res" -o "$WORK/res.zip"
run "ресурсы сборки (aapt2 compile)" "$BT/aapt2" compile --dir "$WORK/res-gen" -o "$WORK/res-gen.zip"
run "упаковка (aapt2 link)" "$BT/aapt2" link \
  -o "$WORK/unsigned.apk" \
  -I "$ANDROID_JAR" \
  --manifest "$APP/AndroidManifest.xml" \
  --java "$WORK/gen" \
  --min-sdk-version "$MIN_SDK" --target-sdk-version "$TARGET_SDK" \
  --version-code "$VERSION_CODE" --version-name "$VERSION_NAME" \
  "$WORK/res.zip" "$WORK/res-gen.zip"

# --- 2. код -----------------------------------------------------------------
mapfile -t SOURCES < <(find "$APP/src" "$WORK/gen" -name '*.java' | sort)
compile_java() {
  # Сначала — как принято для Android (Java 8 и классы платформы вместо классов JDK).
  # Совсем новые JDK могут уже не уметь Java 8 — тогда пробуем Java 11.
  javac -encoding UTF-8 -source 8 -target 8 -bootclasspath "$ANDROID_JAR" -Xlint:-options \
    -d "$WORK/classes" "${SOURCES[@]}" && return 0
  echo "(Java 8 не получилось — пробую Java 11)"
  rm -rf "$WORK/classes" && mkdir -p "$WORK/classes"
  javac -encoding UTF-8 -source 11 -target 11 -classpath "$ANDROID_JAR" -Xlint:-options -XDstringConcat=inline \
    -d "$WORK/classes" "${SOURCES[@]}"
}
run "код (javac)" compile_java

mapfile -t CLASSES < <(find "$WORK/classes" -name '*.class' | sort)
run "код (d8)" "$BT/d8" --release --min-api "$MIN_SDK" --lib "$ANDROID_JAR" --output "$WORK/dex" "${CLASSES[@]}"
[ -f "$WORK/dex/classes.dex" ] || fail "d8 не создал classes.dex"
(cd "$WORK/dex" && run "добавляем код в APK (zip)" zip -q -X "$WORK/unsigned.apk" classes.dex)

# --- 3. выравнивание и подпись ----------------------------------------------
run "выравнивание (zipalign)" "$BT/zipalign" -f -p 4 "$WORK/unsigned.apk" "$WORK/aligned.apk"

KEYSTORE="$WORK/keystore.p12"
if [ -n "${KEYSTORE_B64:-}" ]; then
  [ -n "${KEYSTORE_PASS:-}" ] || fail "Задан KEYSTORE_B64, но нет KEYSTORE_PASS"
  printf '%s' "$KEYSTORE_B64" | base64 -d > "$KEYSTORE" || fail "KEYSTORE_B64 — не base64"
  SIGNED_WITH="свой ключ"
else
  KEYSTORE_PASS="$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"
  run "ключ подписи (keytool)" keytool -genkeypair -keystore "$KEYSTORE" -storetype PKCS12 \
    -storepass "$KEYSTORE_PASS" -keypass "$KEYSTORE_PASS" -alias "$KEY_ALIAS" \
    -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=Good Kitty Points"
  SIGNED_WITH="одноразовый ключ"
fi

mkdir -p "$(dirname "$OUT")"
export KITTY_KS_PASS="$KEYSTORE_PASS"   # пароль передаём через окружение, а не в командной строке
run "подпись (apksigner)" "$BT/apksigner" sign --ks "$KEYSTORE" --ks-pass env:KITTY_KS_PASS \
  --ks-key-alias "$KEY_ALIAS" --out "$OUT" "$WORK/aligned.apk"
rm -f "$OUT.idsig"

# --- 4. проверка ------------------------------------------------------------
run "проверка подписи (apksigner verify)" "$BT/apksigner" verify --verbose "$OUT"
BADGING="$("$BT/aapt2" dump badging "$OUT" 2>&1 | grep -E '^(package|sdkVersion|minSdkVersion|targetSdkVersion|application-label:|launchable-activity)' | tr '\n' ' ' || true)"
CONTENT="$(unzip -l "$OUT" | awk 'NR>3 && $4 != "" { print $4 }' | sort | tr '\n' ' ' || true)"
SIZE_KB=$(( ($(wc -c < "$OUT") + 1023) / 1024 ))
SHA="$(sha256sum "$OUT" | cut -d' ' -f1)"
echo "::notice title=APK готов::${SIZE_KB} КБ · версия ${VERSION_NAME} (${VERSION_CODE}) · ${SIGNED_WITH} · сайт ${SITE_URL}%0A${BADGING}%0Aфайлы: ${CONTENT}%0A${JAVA_VERSION} · $(basename "$BT") · $(basename "$PLATFORM")%0Asha256 ${SHA}"
echo "Готово: $OUT"
