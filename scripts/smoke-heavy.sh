#!/usr/bin/env bash
# Проверка очереди прогонов на запущенном сервере: порядок, запуск первым, место на диске,
# вложенный вызов и лёгкая очередь. Создаёт временную систему и изображает агентов через hub.py.
# Имя машины своё, поэтому чужие прогоны на этом компьютере проверке не мешают, а она не мешает им.
# Запуск: scripts/smoke-heavy.sh   (нужны работающий хаб и .env с HUB_OWNER_TOKEN)
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; . ./.env; set +a
export HUB_URL="${HUB_URL:-http://127.0.0.1:4901}"
SLUG="smoke-heavy-$(date +%s)"
export HUB_HOST="$SLUG"
# Сценарий сам могли запустить через hub heavy: для его прогонов внешнего слота нет.
unset HUB_SLOT
HUB="python3 kit/hub.py"
PASS=0; FAIL=0
TMP=$(mktemp -d)
LOG="$TMP/order"

ok()   { PASS=$((PASS+1)); echo "  ok    $1"; }
bad()  { FAIL=$((FAIL+1)); echo "  FAIL  $1"; echo "        $2" | head -5; }
has()  { if grep -q -- "$2" <<<"$1"; then ok "$3"; else bad "$3" "нет «$2» в: $1"; fi; }
hasnt(){ if grep -q -- "$2" <<<"$1"; then bad "$3" "есть «$2» в: $1"; else ok "$3"; fi; }
eq()   { if [ "$1" = "$2" ]; then ok "$3"; else bad "$3" "ждали «$2», получили «$1»"; fi; }
owner(){ curl -sS --noproxy '*' -H "authorization: Bearer $HUB_OWNER_TOKEN" -H 'content-type: application/json' "$@"; }
# Изображаем сессию: as <session> <app-session> команда...
as()   { local s=$1 a=$2; shift 2; CLAUDE_CODE_SESSION_ID=$s CLAUDE_CODE_HOST_SESSION_ID=$a "$@"; }
start(){ printf '{"hook_event_name":"SessionStart","session_id":"%s","source":"startup"}' "$1" | as "$1" "$2" $HUB hook >/dev/null; }
settings(){ owner -X POST "$HUB_URL/api/owner/systems/$SLUG/settings" -d "{\"settings\":$1}" >/dev/null; }
# bq 'выражение python' печатает значение выражения над доской: очередь q и последние прогоны r своей системы.
bq()   { owner "$HUB_URL/api/owner/board" | S="$SLUG" python3 -c '
import json, os, sys
b = json.load(sys.stdin); S = os.environ["S"]
q = [x for x in b["queue"] if x["system"] == S]; r = [x for x in b["runs"] if x["system"] == S]
print(eval(sys.argv[1]))' "$1" 2>&1 | tail -1; }
# Ждёт, пока в списке очереди появится строка: until_list <heavy|light> 'образец'
until_list() { local i; for i in $(seq 1 60); do as $A $AA $HUB "$1" list | grep -q -- "$2" && return 0; sleep 0.2; done; echo "не дождались «$2» в очереди $1"; return 1; }
drop() { owner -X DELETE "$HUB_URL/api/owner/systems/$SLUG" -d "{\"confirm\":\"$SLUG\"}"; }
# Сценарий оборвался на середине: временная система всё равно не должна остаться.
CREATED=""
cleanup() { wait || true; [ -z "$CREATED" ] || drop >/dev/null || true; rm -rf "$TMP"; }
trap cleanup EXIT

echo "Система $SLUG"
export HUB_TOKEN=$(owner -X POST "$HUB_URL/api/owner/systems" -d "{\"slug\":\"$SLUG\",\"name\":\"Проверка очереди\",\"owner_name\":\"Олег\"}" | python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])')
[ -n "$HUB_TOKEN" ] && ok "система создана, ключ выдан" || { echo "нет ключа"; exit 1; }
CREATED=1
A=sess-a-$SLUG; AA=local_a-$SLUG; B=sess-b-$SLUG; BB=local_b-$SLUG
start $A $AA; start $B $BB
as $A $AA $HUB join --name Skipper --role "оркестратор" --kind orchestrator >/dev/null
as $B $BB $HUB join --name Кардинал --role "бэкенд" --kind lead --parent Skipper --inherit brief >/dev/null

echo "Второй ждёт первого"
( as $A $AA $HUB heavy --label first -- sleep 3 >/dev/null 2>&1 ) &
until_list heavy "running — first"
began=$(date +%s)
out=$(as $B $BB $HUB heavy --label second -- echo second-ran)
took=$(( $(date +%s) - began ))
has "$out" "впереди 1" "второму сказано, сколько прогонов впереди"
has "$out" "second-ran" "второй прогон выполнен"
[ "$took" -ge 2 ] && ok "второй прогон ждал, пока освободится слот (${took} с)" || bad "очередь" "второй прогон не ждал: ${took} с"
wait
rc=0; as $B $BB $HUB heavy --label code -- sh -c 'exit 7' >/dev/null || rc=$?
eq "$rc" 7 "код завершения команды дошёл до агента"
rc=0; out=$(as $B $BB $HUB heavy --label missing -- no-such-command-$SLUG arg 2>&1) || rc=$?
has "$out" "не запустилась" "команда не нашлась: агенту сказано об этом"
hasnt "$(as $A $AA $HUB heavy list)" "running" "слот после этого свободен"

echo "Первым в очереди"
rc=0; out=$(as $B $BB $HUB heavy --first --label sneaky -- echo sneaky-ran 2>&1) || rc=$?
has "$out" "только оркестратор" "лиду --first отказано с объяснением"
hasnt "$out" "sneaky-ran" "его команда не выполнялась"
eq "$rc" 1 "отказ — это ошибка команды"
hasnt "$(as $A $AA $HUB heavy list)" "sneaky" "в очередь отказанный прогон не попал"
rc=0; out=$(as sess-x-$SLUG local_x $HUB heavy --first -- echo sneaky-ran 2>&1) || rc=$?
has "$out" "не назвала себя" "сессии без имени --first тоже недоступен"
: > "$LOG"
# Идущий прогон держим двенадцать секунд: за это время надо успеть поставить в очередь троих.
# При четырёх секундах на загруженной машине он заканчивался раньше, и проверка падала.
( as $B $BB $HUB heavy --label now -- sh -c "sleep 12; echo now >> '$LOG'" >/dev/null 2>&1 ) &
until_list heavy "running — now"
( as $B $BB $HUB heavy --label plain-1 -- sh -c "echo plain-1 >> '$LOG'" >/dev/null 2>&1 ) &
until_list heavy "waiting — plain-1"
( as $B $BB $HUB heavy --label plain-2 -- sh -c "echo plain-2 >> '$LOG'" >/dev/null 2>&1 ) &
until_list heavy "waiting — plain-2"
( as $A $AA $HUB heavy --first --label urgent -- sh -c "echo urgent >> '$LOG'" >"$TMP/urgent" 2>&1 ) &
until_list heavy "waiting — urgent"
eq "$(as $A $AA $HUB heavy list | head -4 | sed -E 's/^[0-9]+ ([a-z]+ — [^ ]+).*/\1/' | tr '\n' ';')" \
   "running — now;waiting — urgent;waiting — plain-1;waiting — plain-2;" "список показывает очередь в том порядке, в каком она пойдёт"
wait
eq "$(tr '\n' ' ' < "$LOG")" "now urgent plain-1 plain-2 " "идущий прогон не прерван, срочный прошёл раньше ожидавших, остальные по порядку"
has "$(cat "$TMP/urgent")" "впереди 1" "срочному сказано, что впереди только идущий прогон"

echo "Свободное место на диске"
settings '{"heavy_min_free_gb":100000000}'
rc=0; out=$(as $B $BB $HUB heavy --label nospace -- touch "$TMP/ran" 2>&1) || rc=$?
eq "$rc" 75 "мало места: у отказа свой код завершения"
[ ! -e "$TMP/ran" ] && ok "команда не запускалась" || bad "место на диске" "команда выполнилась"
if grep -Eq 'свободно [0-9]+\.[0-9] ГБ, а нужно не меньше' <<<"$out"; then ok "агенту сказано, сколько гигабайт свободно и сколько нужно"; else bad "текст отказа" "$out"; fi
has "$out" "Освободи место" "агенту сказано, что делать"
hasnt "$(as $A $AA $HUB heavy list)" "running" "слот освобождён"
eq "$(bq "(r[0]['label'], r[0]['result'], r[0]['note'].startswith('не начат: на диске свободно'))")" "('nospace', 'fail', True)" "итог прогона на доске объясняет причину"
settings '{"heavy_min_free_gb":0.001}'
out=$(as $B $BB $HUB heavy --label space -- echo space-ran)
has "$out" "space-ran" "места хватает: прогон идёт, порог — настройка системы"

echo "Вложенный вызов"
printf '#!/bin/sh\npython3 kit/hub.py heavy --label inner -- sh -c "echo inner-ran; exit 3"\n' > "$TMP/project.sh"
began=$(date +%s)
rc=0; out=$(as $B $BB $HUB heavy --label outer -- sh "$TMP/project.sh" 2>&1) || rc=$?
took=$(( $(date +%s) - began ))
has "$out" "inner-ran" "вложенный прогон выполнен"
[ "$took" -le 5 ] && ok "вложенный прогон не ждал сам себя (${took} с)" || bad "вложенный вызов" "ждал ${took} с"
eq "$rc" 3 "код завершения вложенной команды дошёл наружу"
list=$(as $A $AA $HUB heavy list)
has "$list" "— outer" "внешний прогон записан"
hasnt "$list" "— inner" "вложенный отдельной записью не попал"
out=$(as $B $BB $HUB heavy --label outer-light -- $HUB light -- echo light-inside 2>&1)
has "$out" "light-inside" "лёгкая проверка внутри тяжёлого прогона идёт в его слоте"
hasnt "$(as $A $AA $HUB light list)" "light-inside" "и в лёгкую очередь не попадает"
rc=0; out=$(as $B $BB $HUB light -- $HUB heavy -- echo heavy-inside 2>&1) || rc=$?
has "$out" "изнутри лёгкого" "тяжёлый прогон внутри лёгкого отклонён с объяснением"
eq "$rc" 1 "и не выполнен"
( as $A $AA $HUB heavy --label holder -- sleep 3 >/dev/null 2>&1 ) &
until_list heavy "running — holder"
out=$(HUB_SLOT=heavy:1:99999999 as $B $BB $HUB heavy --label stale -- echo stale-ran)
has "$out" "впереди 1" "метка от уже законченного прогона не даёт пройти мимо очереди"
wait

echo "Лёгкая очередь"
: > "$LOG"
( as $A $AA $HUB heavy --label long -- sh -c "sleep 5; echo heavy >> '$LOG'" >/dev/null 2>&1 ) &
until_list heavy "running — long"
( as $A $AA $HUB light --label types-1 -- sh -c "sleep 2; echo light-1 >> '$LOG'" >/dev/null 2>&1 ) &
until_list light "running — types-1"
out=$(as $B $BB $HUB light --label types-2 -- sh -c "echo light-2 >> '$LOG'; echo types-ran")
has "$out" "types-ran" "лёгкий прогон выполнен"
has "$out" "предел 5 мин" "у лёгкого прогона свой предел времени"
has "$out" "впереди 1" "второй лёгкий ждал первого: слот один"
eq "$(bq "[x['label'] for x in q]")" "['long']" "на доске в очереди только тяжёлый прогон"
wait
eq "$(tr '\n' ' ' < "$LOG")" "light-1 light-2 heavy " "лёгкие прогоны прошли по порядку и не ждали тяжёлого"
( as $A $AA $HUB light --label slow-types -- sleep 3 >/dev/null 2>&1 ) &
until_list light "running — slow-types"
out=$(as $B $BB $HUB heavy --label beside -- echo beside-ran)
has "$out" "beside-ran" "тяжёлый прогон выполнен рядом с лёгким"
hasnt "$out" "Жду слот" "лёгкий прогон не занимает слот тяжёлого"
wait
eq "$(bq "[x['label'] for x in r if 'types' in x['label']]")" "[]" "в истории последних прогонов лёгких нет"
hasnt "$(as $A $AA $HUB heavy list)" "types" "в списке тяжёлых лёгких тоже нет"
has "$(as $B $BB $HUB light --max-minutes 60 -- true)" "предел 5 мин" "предел лёгкого прогона нельзя поднять флагом"
settings '{"light_max_minutes":0.03}'
rc=0; out=$(as $B $BB $HUB light -- sleep 30 2>&1) || rc=$?
eq "$rc" 124 "лёгкий прогон дольше предела оборван, предел — настройка системы"
has "$out" "через hub heavy" "агенту сказано, куда нести долгую команду"
as $B $BB $HUB light -- $HUB light -- sh -c "sleep 5; touch '$TMP/survived'" >/dev/null 2>&1 || true
sleep 5
[ ! -e "$TMP/survived" ] && ok "обрыв по времени останавливает и вложенную команду" || bad "обрыв" "вложенная команда продолжила работать"

echo "Остановка прогона"
settings '{"light_max_minutes":5}'
# Клиента останавливают обычным kill: команда должна умереть вместе с ним, а место освободиться.
CLAUDE_CODE_SESSION_ID=$B CLAUDE_CODE_HOST_SESSION_ID=$BB $HUB heavy --label killme -- sh -c "echo \$\$ > '$TMP/cmdpid'; sleep 60; touch '$TMP/lived'" >/dev/null 2>&1 &
CP=$!
until_list heavy "running — killme"
sleep 0.5
kill -TERM $CP; rc=0; wait $CP || rc=$?
eq "$rc" "143" "клиент, остановленный kill, выходит с кодом 143"
sleep 0.5
kill -0 "$(cat "$TMP/cmdpid")" 2>/dev/null && bad "команда остановлена" "процесс команды жив" || ok "команда остановлена вместе с клиентом"
has "$(as $A $AA $HUB heavy list)" "cancelled — killme" "остановленный прогон записан отменённым, а не потерянным"
# То же, пока клиент только ждёт места.
( as $B $BB $HUB heavy --label holder -- sleep 4 >/dev/null 2>&1 ) &
until_list heavy "running — holder"
CLAUDE_CODE_SESSION_ID=$B CLAUDE_CODE_HOST_SESSION_ID=$BB $HUB heavy --label waitme -- sh -c "touch '$TMP/ran'" >/dev/null 2>&1 &
CP=$!
until_list heavy "waiting — waitme"
kill -TERM $CP; wait $CP || true
has "$(as $A $AA $HUB heavy list)" "cancelled — waitme" "остановленный в очереди освобождает место сразу"
wait || true
[ ! -e "$TMP/ran" ] && ok "команда остановленного в очереди не запускалась" || bad "остановка в очереди" "команда всё же запустилась"
out=$(as $B $BB $HUB light -- no-such-command-$SLUG arg 2>&1) && rc=0 || rc=$?
eq "$rc" "127" "несуществующая команда даёт код 127, как в оболочке"

echo "Агент в своём прогоне не считается недоступным"
settings '{"ring_after_sec":1,"ring_retry_sec":1,"ring_max_attempts":1}'
( as $B $BB $HUB heavy --label busy -- sleep 9 >/dev/null 2>&1 ) &
until_list heavy "running — busy"
as $A $AA $HUB say "проверь контракт" --to Кардинал >/dev/null
sleep 6
hasnt "$(as $A $AA $HUB who)" "едоступ" "пока агент занят своим прогоном, хаб не объявляет его недоступным"
wait || true

echo "Уборка"
has "$(drop)" "deleted" "временная система удалена"
CREATED=""

echo
echo "Пройдено: $PASS, упало: $FAIL"
[ "$FAIL" -eq 0 ]
