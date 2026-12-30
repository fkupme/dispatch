#!/usr/bin/env bash
# Хаб разработки на копии постоянной базы (hub_qa): проверять расчёты на настоящих данных, не трогая постоянный хаб.
# Копию делает и обновляет тот, кому она нужна:
#   docker exec agents-hub-db-1 sh -c 'dropdb -U hub --if-exists hub_qa && createdb -U hub hub_qa && pg_dump -U hub hub_prod | psql -q -U hub hub_qa'
# Запуск: scripts/dev-qa.sh   (порт 4901, тот же, что у обычного хаба разработки: одновременно работает один из них)
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; . ./.env; set +a
export DATABASE_URL="${DATABASE_URL%/*}/hub_qa"
# Свой ключ владельца для этой копии: настоящий в браузер разработки не вводим.
# Файл .qa-owner-token в git не попадает; нет файла — действует ключ из .env.
if [ -s .qa-owner-token ]; then export HUB_OWNER_TOKEN="$(cat .qa-owner-token)"; fi
exec pnpm --dir hub dev
