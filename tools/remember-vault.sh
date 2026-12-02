#!/usr/bin/env bash
# Записывает в docs/vault.json, где лежит хранилище очков, и отправляет изменение в репозиторий.
# Запускается сценарием .github/workflows/pages.yml (задача «remember») — руками запускать не нужно.
#
# Зачем: когда сайт публикуется прямо из ветки, сборки нет, и новому устройству пришлось бы
# искать хранилище через публичный GitHub API (60 запросов в час на один IP-адрес — на мобильном
# интернете этот лимит часто уже исчерпан соседями). Готовый файл рядом с сайтом снимает вопрос.
#
# В файле только номер служебной записи и зашифрованный ключ доступа — то же, что и так
# открыто лежит в Issues. Скрипт «мягкий»: если что-то не вышло, он предупреждает и завершается
# успешно — сайт умеет находить хранилище и сам.
#
# Переменные: GITHUB_REPOSITORY, GITHUB_TOKEN (нужны bake-vault.mjs), BRANCH — ветка для пуша,
# RETRY_PAUSE — пауза между попытками пуша в секундах (тесты ставят 0).

set -u

FILE="docs/vault.json"
BRANCH="${BRANCH:-main}"
note() { echo "::notice title=Good Kitty Points::$1"; }
warn() { echo "::warning title=Good Kitty Points::$1"; }

if ! node tools/bake-vault.mjs "$FILE"; then
  warn "Не получилось узнать у GitHub, где хранилище. Ничего страшного: сайт найдёт его сам, а файл обновится при следующем запуске."
  exit 0
fi

git add -- "$FILE"
if git diff --cached --quiet -- "$FILE"; then
  echo "$FILE уже актуален — менять нечего."
  exit 0
fi

git config user.name "github-actions[bot]"
git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
if ! git commit --quiet -m "kitty: обновить сведения о хранилище (docs/vault.json)" -- "$FILE"; then
  warn "Не получилось сохранить $FILE. Сайт всё равно найдёт хранилище сам."
  exit 0
fi

# Пока мы работали, в ветку могли отправить что-то ещё — тогда подтягиваем изменения и пробуем снова.
for attempt in 1 2 3; do
  if git push --quiet origin "HEAD:${BRANCH}"; then
    if grep -q '"configured":true' "$FILE"; then
      note "$FILE обновлён: новые устройства сразу знают, где лежат очки."
    else
      note "$FILE обновлён: хранилище больше не подключено."
    fi
    exit 0
  fi
  if [ "$attempt" -lt 3 ]; then
    sleep $((attempt * ${RETRY_PAUSE:-2}))
    if ! git pull --quiet --rebase origin "$BRANCH"; then
      git rebase --abort >/dev/null 2>&1 || true
      break
    fi
  fi
done

warn "Не получилось отправить $FILE в ветку ${BRANCH}. Сайт всё равно найдёт хранилище сам — просто чуть медленнее на новых устройствах."
exit 0
