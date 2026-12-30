#!/usr/bin/env bash
# Сквозная проверка хаба на запущенном сервере. Создаёт временную систему, изображает агентов
# через клиент hub.py и проверяет доставку, звонки, отмену, задачи, решения, очередь, выжимки,
# журнал допущений и отзыв из него, контрольные точки, разделы агентов, откат решений, круг ожидания, ожидание владельца, действующий устав,
# ограничение запуска агентов и доску владельца.
# Запуск: scripts/smoke.sh   (нужны работающий хаб и .env с HUB_OWNER_TOKEN)
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; . ./.env; set +a
export HUB_URL="${HUB_URL:-http://127.0.0.1:4901}"
HUB="python3 kit/hub.py"
SLUG="smoke-$(date +%s)"
PASS=0; FAIL=0

ok()   { PASS=$((PASS+1)); echo "  ok    $1"; }
bad()  { FAIL=$((FAIL+1)); echo "  FAIL  $1"; echo "        $2" | head -5; }
has()  { if grep -q -- "$2" <<<"$1"; then ok "$3"; else bad "$3" "нет «$2» в: $1"; fi; }
hasnt(){ if grep -q -- "$2" <<<"$1"; then bad "$3" "есть «$2» в: $1"; else ok "$3"; fi; }
owner(){ curl -sS --noproxy '*' -H "authorization: Bearer $HUB_OWNER_TOKEN" -H 'content-type: application/json' "$@"; }
# Изображаем сессию: as <session> <app-session> команда...
as()   { local s=$1 a=$2; shift 2; CLAUDE_CODE_SESSION_ID=$s CLAUDE_CODE_HOST_SESSION_ID=$a "$@"; }
hook() { local s=$1 a=$2 json=$3; printf '%s' "$json" | as "$s" "$a" $HUB hook; }
ev()   { printf '{"hook_event_name":"%s","session_id":"%s"%s}' "$1" "$2" "${3:-}"; }
eq()   { if [ "$1" = "$2" ]; then ok "$3"; else bad "$3" "ждали «$2», получили «$1»"; fi; }
num()  { sed -E 's/^[^#]*#([0-9]+).*/\1/' <<<"$1" | head -1; }
key()  { grep -o 'DEC-[0-9]*' <<<"$1" | head -1; }
# Значение выражения python над ответом сервера r: jget "r['ids']" <<<"$out"
# Вызов с экранированными кавычками внутри "$(...)" не пишем: bash 3.2 из macOS разбирает его неверно.
jget() { python3 -c 'import json,sys; r = json.load(sys.stdin); print(eval(sys.argv[1]))' "$1" 2>&1 | tail -1; }
jstr() { python3 -c 'import json,sys; print(json.dumps(sys.argv[1], ensure_ascii=False))' "$1"; }
board(){ owner "$HUB_URL/api/owner/board"; }
# Действие владельца над решением: dapi <ключ> <approve|return|undo> [тело]
dapi() { local body="${3:-}"; [ -n "$body" ] || body='{}'; owner -X POST "$HUB_URL/api/owner/systems/$SLUG/decisions/$1/$2" -d "$body"; }
review(){ owner -X POST "$HUB_URL/api/owner/systems/$SLUG/assumptions/review" -d "$1"; }
# Вернуть допущения в разбор: aundo '{"ids":[...]}'
aundo() { owner -X POST "$HUB_URL/api/owner/systems/$SLUG/assumptions/undo" -d "$1"; }
# Ждёт, пока выражение над доской станет True, не дольше заданного числа секунд: until_bq <секунд> 'выражение'
until_bq() { local left=$1; while [ "$left" -gt 0 ]; do [ "$(bq "$2")" = "True" ] && return 0; sleep 1; left=$((left-1)); done; return 1; }
# bq 'выражение python' печатает значение выражения над доской b. Всё выбирается только из своей системы.
bq()   { board | S="$SLUG" python3 -c '
import json, os, sys
b = json.load(sys.stdin); S = os.environ["S"]
mine = lambda xs: [x for x in xs if x["system"] == S]
agent = lambda name: next(a for a in mine(b["agents"]) if a["name"] == name)
dec = lambda key: next(d for d in mine(b["decisions"]) if d["key"] == key)
task = lambda key: next(t for t in mine(b["tasks"]) if t["key"] == key)
asm = lambda i: next(x for x in mine(b["assumptions"]) if x["id"] == i)
thread = lambda key: next(t for t in mine(b["threads"]) if t["task"] == key)
msgs = lambda: [m for t in mine(b["threads"]) for m in t["messages"]]
msg = lambda i: next(m for m in msgs() if m["id"] == i)
kinds = lambda name: sorted(set(s["kind"] for s in agent(name)["segments"]))
system = lambda: next(s for s in b["systems"] if s["id"] == S)
print(eval(sys.argv[1]))' "$1" 2>&1 | tail -1; }

echo "Система $SLUG"
export HUB_TOKEN=$(owner -X POST "$HUB_URL/api/owner/systems" -d "{\"slug\":\"$SLUG\",\"name\":\"Проверка\",\"owner_name\":\"Олег\"}" | python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])')
[ -n "$HUB_TOKEN" ] && ok "система создана, ключ выдан" || { echo "нет ключа"; exit 1; }
# Сценарию нужны исполнители и много агентов сразу: ограничение запуска снимает владелец. Само оно проверяется в конце, в своей системе.
owner -X POST "$HUB_URL/api/owner/systems/$SLUG/settings" -d '{"settings":{"launch_stage":"all","agents_limit":50}}' >/dev/null
A=sess-a-$SLUG; AA=local_a-$SLUG; B=sess-b-$SLUG; BB=local_b-$SLUG

echo "Вступление в команду"
out=$(hook $A $AA "$(ev SessionStart $A ',"source":"startup"')")
has "$out" "ещё не назвала" "сессии, которая себя не назвала, хук объясняет, что делать"
out=$(as $A $AA $HUB join --name Skipper --role "оркестратор" --kind orchestrator)
has "$out" "Ты — Skipper" "оркестратор назвал себя"
hook $B $BB "$(ev SessionStart $B ',"source":"startup"')" >/dev/null
out=$(as $B $BB $HUB join --name Кардинал --role "бэкенд" --kind lead --parent Skipper --inherit brief)
has "$out" "Ты — Кардинал" "лид назвал себя и своего создателя"
out=$(as sess-x-$SLUG local_x $HUB join --name Кардинал --kind lead 2>&1 || true)
has "$out" "занято" "занятое имя без --resume отклоняется"

echo "Доставка посреди хода"
out=$(as $A $AA $HUB say --to Кардинал --type question --title "Сетка цен" "Какой формат у сетки цен?")
has "$out" "Адресаты: Кардинал" "вопрос отправлен"
Q=$(sed -E 's/.*#([0-9]+).*/\1/' <<<"$out")
out=$(hook $B $BB "$(ev PostToolUse $B ',"tool_name":"Bash"')")
has "$out" "Какой формат у сетки цен" "хук после инструмента подложил вопрос в контекст"
out=$(hook $B $BB "$(ev PostToolUse $B ',"tool_name":"Bash"')")
hasnt "$out" "Какой формат" "повторно то же сообщение не приходит"
out=$(hook $B $BB "$(ev PostToolUse $B ',"tool_name":"Bash","agent_id":"sub1","agent_type":"general-purpose"')")
[ -z "$out" ] && ok "субагенту сообщения не подкладываются" || bad "субагент" "$out"
as $B $BB $HUB say --reply-to $Q "Массив строк по шагам времени." >/dev/null
out=$(owner "$HUB_URL/api/owner/systems/$SLUG/overview")
hasnt "$out" "Какой формат у сетки" "ответ адресата закрыл ожидание"

echo "Доставка перед остановкой и звонок спящей сессии"
as $A $AA $HUB say --to Кардинал "Проверь стенд." >/dev/null
out=$(hook $B $BB "$(ev Stop $B)")
has "$out" '"decision": "block"' "хук остановки не дал уйти в простой и отдал сообщение"
out=$(hook $B $BB "$(ev Stop $B)")
[ -z "$out" ] && ok "без входящих сессия уходит в простой" || bad "простой" "$out"
as $A $AA $HUB say --to Кардинал "Сообщение спящему." >/dev/null
out=$(as lst-$SLUG local_lst $HUB wait-ring --max-wait 8)
has "$out" "session: $BB" "звонок создан сразу и адресован сессии приложения"
RING=$(sed -n 's/^RING //p' <<<"$out")
out=$(hook $B $BB "$(ev UserPromptSubmit $B)")
has "$out" "Сообщение спящему" "проснувшаяся сессия получила содержание от хука"
out=$(as lst-$SLUG local_lst $HUB wait-ring --done "$RING" --max-wait 2)
has "$out" "NO-RING" "после доставки новых звонков нет"

echo "Отмена"
hook $B $BB "$(ev Stop $B)" >/dev/null
out=$(as $A $AA $HUB say --to Кардинал "Почисти данные клиентов.")
C=$(sed -E 's/.*#([0-9]+).*/\1/' <<<"$out")
out=$(as $A $AA $HUB cancel $C "владелец отменил")
has "$out" "Не дошло до адресата: 1" "недоставленное поручение погашено"
out=$(hook $B $BB "$(ev PostToolUse $B ',"tool_name":"Bash"')")
hasnt "$out" "Почисти данные" "отменённое поручение до агента не дошло"

echo "Возражение"
out=$(as $B $BB $HUB say --to Skipper --type objection "Не согласен со склейкой ячеек." 2>&1 || true)
has "$out" "основание" "возражение без основания отклоняется"
out=$(as $B $BB $HUB say --to Skipper --type objection --because "в образце значение стоит в каждой ячейке" "Не согласен со склейкой ячеек.")
has "$out" "Отправлено" "возражение с основанием принято"
OBJ=$(num "$out")

echo "Задачи"
as $A $AA $HUB task new "Правила бронирования" --key RULES-018 >/dev/null
out=$(as $A $AA $HUB task new "Последнее время начала" --key CAL-142 --owner Кардинал --dep RULES-018 --check "Сценарий в браузере" --independent-check "Приёмка экрана")
has "$out" "CAL-142 создана" "задача с зависимостью и проверками создана"
out=$(as $A $AA $HUB task dep RULES-018 CAL-142 2>&1 || true)
has "$out" "цикл" "зависимость, замыкающая цикл, отклонена"
out=$(as $B $BB $HUB task status CAL-142 RUNNING 2>&1 || true)
has "$out" "не приняты зависимости" "задачу нельзя начать до приёмки зависимости"
as $A $AA $HUB task status RULES-018 ACCEPTED >/dev/null
as $B $BB $HUB task status CAL-142 RUNNING >/dev/null
out=$(as $B $BB $HUB task status CAL-142 BLOCKED 2>&1 || true)
has "$out" "причина" "блокировка без причины отклоняется"
out=$(as $B $BB $HUB task status CAL-142 ACCEPTED 2>&1 || true)
has "$out" "нельзя принять" "без пройденных проверок задача не принимается"
CH=$(as $A $AA $HUB task show CAL-142 | sed -n 's/^  проверка \([0-9]*\).*/\1/p')
C1=$(sed -n 1p <<<"$CH"); C2=$(sed -n 2p <<<"$CH")
out=$(as $B $BB $HUB task check CAL-142 $C1 passed 2>&1 || true)
has "$out" "доказательство" "пройденная проверка требует доказательства"
as $B $BB $HUB task check CAL-142 $C1 passed --evidence "playwright trace build 41" >/dev/null
out=$(as $B $BB $HUB task check CAL-142 $C2 passed --evidence "сам посмотрел" 2>&1 || true)
has "$out" "независимой" "независимую проверку не может отметить ответственный"
as $A $AA $HUB task check CAL-142 $C2 passed --evidence "приёмщик, снимки в build 41" >/dev/null
out=$(as $B $BB $HUB task status CAL-142 ACCEPTED)
has "$out" "ACCEPTED" "после всех проверок задача принята"
out=$(owner "$HUB_URL/api/owner/systems/$SLUG/overview")
has "$out" 'CAL-142' "принятое, но не выпущенное видно владельцу"
as $A $AA $HUB release "выпуск 1" CAL-142 RULES-018 >/dev/null && ok "выпуск отмечен"

echo "Решения"
out=$(as $A $AA $HUB decision new "Может ли заказ закончиться в 22:00?" --option "Да :: последнее начало в 21:00" --option "Нет :: последнее начало в 20:45" --recommend "Да" --provisional A)
has "$out" "временно" "временное решение создано"
DEC=$(sed -E 's/.*(DEC-[0-9]+).*/\1/' <<<"$out")
out=$(owner -X POST "$HUB_URL/api/owner/systems/$SLUG/decisions/$DEC/approve" -d '{"option":"A"}')
has "$out" "approved" "владелец утвердил вариант"
out=$(hook $A $AA "$(ev PostToolUse $A ',"tool_name":"Bash"')")
has "$out" "утверждено владельцем" "оркестратор получил решение владельца"

echo "Владелец в чате и выжимки"
LONG="Сервер с шагом 1 закоммичен. Подключай шаг 1б в рабочие файлы тем же порядком, что утром: восемь файлов, две добавки, коды в реестр, сверка, заглушка с примерами, рассылка, мне строка о коммите. Порядок у тебя такой: заглушка первой."
out=$(owner -X POST "$HUB_URL/api/owner/systems/$SLUG/say" -d "$(python3 -c 'import json,sys; print(json.dumps({"to":["Кардинал"],"text":sys.argv[1]}))' "$LONG")")
has "$out" '"to"' "владелец написал агенту из дашборда"
out=$(as sum-$SLUG local_sum $HUB next-summary --max-wait 5)
has "$out" "Подключай шаг 1б" "сессия выжимок получила текст без имён и контекста"
M=$(sed -n 's/^MESSAGE //p' <<<"$out")
as sum-$SLUG local_sum $HUB next-summary --done "$M" --text "Владелец просит подключить шаг 1б, заглушка первой." --max-wait 1 >/dev/null
out=$(owner "$HUB_URL/api/owner/systems/$SLUG/feed?limit=5")
has "$out" "заглушка первой." "выжимка появилась в ленте рядом с оригиналом"

echo "Скиллы и субагенты"
hook $B $BB "$(ev PreToolUse $B ',"tool_name":"Skill","tool_input":{"skill":"impeccable"}')" >/dev/null
hook $B $BB "$(ev PreToolUse $B ',"tool_name":"Agent","tool_input":{"description":"Собрать форму брони"}')" >/dev/null
hook $B $BB "$(ev SubagentStart $B ',"agent_id":"sub7","agent_type":"general-purpose"')" >/dev/null
hook $B $BB "$(ev SubagentStop $B ',"agent_id":"sub7","agent_type":"general-purpose"')" >/dev/null
out=$(owner "$HUB_URL/api/owner/systems/$SLUG/overview")
has "$out" "impeccable" "загруженный скилл виден в карточке агента"
has "$out" "Собрать форму брони" "субагент записан временным узлом с описанием поручения"

echo "Пересоздание агента"
hook sess-b2-$SLUG local_b2 "$(ev SessionStart sess-b2-$SLUG ',"source":"startup"')" >/dev/null
out=$(as sess-b2-$SLUG local_b2 $HUB join --name Кардинал --resume)
has "$out" "Ты — Кардинал" "новое воплощение привязано к прежней записи"
out=$(as $B $BB $HUB say --to Skipper "я старый" 2>&1 || true)
has "$out" "заменено" "старое воплощение больше не пишет от имени агента"

echo "Очередь тяжёлых прогонов"
( as $A $AA $HUB heavy --label first -- sleep 3 >/dev/null 2>&1 ) &
sleep 1
start=$(date +%s)
out=$(as sess-b2-$SLUG local_b2 $HUB heavy --label second -- echo second-ran)
took=$(( $(date +%s) - start ))
has "$out" "second-ran" "второй прогон выполнен"
[ "$took" -ge 2 ] && ok "второй прогон ждал, пока освободится слот (${took} с)" || bad "очередь" "второй прогон не ждал: ${took} с"
wait

TMP=$(mktemp -d)
B2=sess-b2-$SLUG; BB2=local_b2
C=sess-c-$SLUG; CC=local_c-$SLUG
tool() { hook "$1" "$2" "$(ev PostToolUse "$1" ',"tool_name":"Bash"')"; }

echo "Устав, виды решений и необратимость"
out=$(as $A $AA $HUB charter get)
has "$out" "mute_after_min = 15 (умолчание)" "устав новой системы показывает настройки со значениями по умолчанию"
has "$out" "Разделы не заданы" "устав новой системы говорит, что разделов нет"
CHJ='json.loads(sys.stdin.read().split("\n{", 1)[1].join(["{", ""]))'
eq "$(python3 -c "import json,sys; print($CHJ)" <<<"$out")" "{'short': None, 'sections': [], 'actions': {}, 'settings': {}}" "пустой устав показан в форме, которую принимает set"
out=$(as $A $AA $HUB charter set 'не json' 2>&1 || true)
has "$out" "Ошибка: JSON устава не разобран" "неразобранный устав отклоняется понятным текстом"
MERGE='"merge":{"reversible":true,"undo":"откат одной командой","verb":"Влить","doing":"вливает","done":"Влито"}'
out=$(as $A $AA $HUB charter set '{"short":"Проверка хаба целиком"}' 2>&1 || true)
has "$out" "длиннее 12 знаков" "короткое название длиннее 12 знаков отклоняется"
out=$(as $A $AA $HUB charter set '{"actions":{"merge":{"reversible":true,"verb":""}}}' 2>&1 || true)
has "$out" "непустой строкой" "пустое слово действия в уставе отклоняется"
as $A $AA $HUB charter set '{"short":"Проверка","sections":["Заказы","Календарь","Цены","Клиенты"],"actions":{'"$MERGE"',"delete":{"reversible":false,"undo":"вернуть нельзя"}}}' >/dev/null
out=$(as $A $AA $HUB decision new "Влить сбор за отмену?" --kind yes 2>&1 || true)
has "$out" "вид действия" "карточка «да» без вида действия отклоняется"
out=$(as $A $AA $HUB decision new "Влить?" --kind yes --action merge --fact "Ветка=fee" --fact "Коммит=718f188a" --fact "Проверки=4 из 4" --fact "Файлов=12" --fact "Автор=Кардинал" 2>&1 || true)
has "$out" "не больше 4 фактов" "пятый факт у карточки отклоняется"
out=$(as $A $AA $HUB decision new "Влить «Сбор за отмену» в основную ветку?" --kind yes --action merge --yes-label "Влить" --short "Влить сбор за отмену" --task CAL-142 \
  --fact "Ветка=cancel-with-fee" --fact "Коммит=718f188a")
has "$out" "обратимо: откат одной командой" "обратимость карточки «да» взята из устава"
YES=$(key "$out")
out=$(as $A $AA $HUB decision new "Удалить 6 рабочих папок?" --kind yes --action delete --yes-label "Удалить")
has "$out" "необратимо" "действие, которое устав назвал необратимым, необратимо"
DEL=$(key "$out")
out=$(as $A $AA $HUB decision new "Сбросить кеш поиска?" --kind yes --action flush)
has "$out" "необратимо" "действие, которого нет в уставе, считается необратимым"
WIPE=$(key "$out")
eq "$(bq "(lambda d: (d['irreversible'], d['undoNote'], d['yesLabel'], d['kind'], d['task']))(dec('$YES'))")" \
   "(False, 'откат одной командой', 'Влить', 'yes', 'CAL-142')" "доска: вид «да», подпись кнопки и откат из устава"
eq "$(bq "dec('$DEL')['irreversible'], dec('$DEL')['undoNote'], dec('$WIPE')['irreversible'], dec('$WIPE')['undoNote']")" \
   "(True, 'вернуть нельзя', True, None)" "доска: необратимость считает сервер по уставу"
eq "$(bq "system()['short'], dec('$YES')['words'], dec('$DEL')['words']['verb'], dec('$YES')['facts'], dec('$DEL')['facts']")" \
   "('Проверка', {'verb': 'Влить', 'doing': 'вливает', 'done': 'Влито'}, None, [{'label': 'Ветка', 'value': 'cancel-with-fee'}, {'label': 'Коммит', 'value': '718f188a'}], [])" \
   "доска: короткое название системы, слова действия из устава и факты карточки"
eq "$(bq "dec('$DEC')['kind'], dec('$DEC')['provisional']['option'], dec('$DEC')['provisional']['by'] == agent('Skipper')['id']")" \
   "('temp', 'A', True)" "доска: временное решение имеет вид temp и помнит, кто что применил"
as $A $AA $HUB charter set '{"actions":{'"$MERGE"',"delete":{"reversible":false,"undo":"вернуть нельзя"},"flush":{"reversible":true,"undo":"кеш соберётся заново"}}}' >/dev/null
eq "$(bq "dec('$WIPE')['irreversible'], dec('$WIPE')['undoNote']")" "(False, 'кеш соберётся заново')" "правка устава пересчитала обратимость нерешённой карточки"
eq "$(bq "system()['sections'], system()['orchestrator'] == agent('Skipper')['id']")" \
   "(['Заказы', 'Календарь', 'Цены', 'Клиенты'], True)" "доска: разделы из устава и оркестратор системы"

echo "Разделы агента"
out=$(as $B2 $BB2 $HUB sections Склад 2>&1 || true)
has "$out" "Допустимые разделы: Заказы, Календарь, Цены, Клиенты" "раздел агента вне устава отклонён с перечнем допустимых"
out=$(as $B2 $BB2 $HUB sections 2>&1 || true)
has "$out" "Перечисли разделы" "команда без разделов объясняет, что передать"
out=$(as $B2 $BB2 $HUB sections календарь Заказы)
has "$out" "Календарь, Заказы" "агент записал разделы, написание взято из устава"
eq "$(bq "agent('Кардинал')['sections'], agent('Skipper')['sections']")" "(['Календарь', 'Заказы'], [])" "доска: разделы, которые ведёт агент"
out=$(as $A $AA $HUB who --section календарь)
has "$out" "^Кардинал" "по разделу находится тот, кто его ведёт"
hasnt "$out" "^Skipper" "остальных в ответе по разделу нет"
out=$(as $A $AA $HUB who --section Цены)
has "$out" "никто не ведёт" "раздел без ведущего: клиент говорит, к кому идти"
out=$(as $A $AA $HUB who --section Склад 2>&1 || true)
has "$out" "нет в уставе" "поиск по разделу вне устава отклонён"
out=$(as $A $AA $HUB who)
has "$out" "ведёт: Календарь, Заказы" "в общем составе команды разделы тоже видны"
out=$(as $B2 $BB2 $HUB me)
has "$out" "Ты ведёшь разделы: Календарь, Заказы" "карточка состояния напоминает агенту его разделы"
as $B2 $BB2 $HUB sections --clear >/dev/null
eq "$(bq "agent('Кардинал')['sections']")" "[]" "список разделов очищается"
as $B2 $BB2 $HUB sections Календарь >/dev/null

echo "Ожидание агента и богатая карточка"
eq "$(bq "agent('Кардинал')['state'], agent('Кардинал')['wait']['to'] == agent('Skipper')['id'], agent('Кардинал')['wait']['why'][:23]")" \
   "('wait', True, 'Не согласен со склейкой')" "неотвеченное возражение: агент ждёт адресата"
as $A $AA $HUB say --reply-to $OBJ "Принято, ячейки не склеиваем." >/dev/null
eq "$(bq "agent('Кардинал')['state'], agent('Кардинал')['wait'], msg($OBJ)['answered']")" "('work', None, True)" "ответ снял ожидание, агент снова работает"
as $A $AA $HUB task new "Оформление брони" --key BOOK-7 --owner Кардинал --check "Сценарий в браузере" >/dev/null
as $B2 $BB2 $HUB task status BOOK-7 RUNNING >/dev/null
cat > "$TMP/card.json" <<CARD
{"kind": "ask", "question": "Зал заняли, пока клиент оформлял бронь. Что он увидит?", "short": "Зал заняли во время оформления",
 "context": "Клиент заполняет форму две-три минуты.", "if_silent": "На стенде стоит вариант A.", "task": "BOOK-7", "message": $Q,
 "recommendation": "B",
 "options": [
   {"title": "Сообщение и возврат в поиск", "pros": ["Готово уже сейчас"], "cons": ["Клиент начинает подбор заново"], "cost": "уже сделано", "undo": "можно поменять потом", "against": ["skipper"]},
   {"title": "Предложить соседний зал", "pros": ["Данные не вводятся второй раз"], "cost": "полдня", "undo": "можно поменять потом"}],
 "blocks": [{"task": "BOOK-7", "note": "Доделывает оформление по выбранному варианту"}]}
CARD
out=$(as $B2 $BB2 $HUB decision new "Кого спросить?" --option "Да :: против: Никто" --option "Нет" 2>&1 || true)
has "$out" "Нет агента «Никто»" "возражавший, которого нет в команде, отклоняется"
out=$(as $B2 $BB2 $HUB decision new --json "@$TMP/card.json")
has "$out" "Ждёт владельца" "богатая карточка создана из файла"
ASK=$(key "$out")
eq "$(bq "dec('$ASK')['options'][0]['against'] == [agent('Skipper')['id']], dec('$ASK')['options'][1]['against']")" "(True, [])" "доска: кто возражал против варианта"
out=$(as $B2 $BB2 $HUB decision show $ASK)
has "$out" "возражали: Skipper" "агенту возражавшие показаны по именам"
eq "$(bq "(lambda d: (d['kind'], d['short'], d['message'], d['task'], d['options'][0]['cons'], d['options'][1]['cost'], d['ifSilent'], d['frees'][0]['task'], d['frees'][0]['note'][:10], d['thread'] is not None))(dec('$ASK'))")" \
   "('ask', 'Зал заняли во время оформления', $Q, 'BOOK-7', ['Клиент начинает подбор заново'], 'полдня', 'На стенде стоит вариант A.', 'BOOK-7', 'Доделывает', True)" \
   "доска: варианты с плюсами, минусами и ценой, первоисточник, что будет без ответа, какие задачи отпустит"
eq "$(bq "agent('Кардинал')['state'], agent('Кардинал')['wait']['to'], agent('Кардинал')['wait']['ref'], task('BOOK-7')['decision']")" \
   "('you', 'you', '$ASK', '$ASK')" "открытое решение: агент ждёт владельца, задача помнит, что её держит"
eq "$(bq "(lambda a: (a['state'], a['wait'], [x['key'] for x in a['asks']]))(agent('Skipper'))")" \
   "('work', None, ['$YES', '$DEL', '$WIPE'])" "карточка сама ожидания не создаёт: оркестратор работает и держит три вопроса"
eq "$(bq "[x['key'] for x in agent('Кардинал')['asks']], agent('Кардинал')['segments'][-1]['kind']")" "(['$ASK'], 'y')" "вопрос агента виден в его списке, последний отрезок графика — ждёт владельца"
as $A $AA $HUB task new "Мелкая правка подписи" --key SIDE-1 --owner Кардинал >/dev/null
as $B2 $BB2 $HUB task status SIDE-1 RUNNING >/dev/null
eq "$(bq "(lambda a: (a['state'], a['wait'], [x['key'] for x in a['asks']], a['segments'][-1]['kind']))(agent('Кардинал')), task('BOOK-7')['decision']")" \
   "(('work', None, ['$ASK'], 'w'), '$ASK')" "есть другая задача в работе: агент работает, вопрос остаётся в списке"
as $B2 $BB2 $HUB task status SIDE-1 STALE --note "правка не нужна" >/dev/null
eq "$(bq "agent('Кардинал')['state'], agent('Кардинал')['wait']['ref']")" "('you', '$ASK')" "другой работы не осталось: агент снова ждёт владельца"

echo "Ответ в пути и три случая отмены"
tool $A $AA >/dev/null
out=$(dapi $ASK approve '{"option":"B"}')
has "$out" "pending" "после ответа владельца решение в пути"
eq "$(bq "dec('$ASK')['handoff'], agent('Кардинал')['state'], agent('Кардинал')['wait']['to'] == agent('Skipper')['id'], agent('Кардинал')['wait']['ref']")" \
   "('pending', 'wait', True, '$ASK')" "ответ в пути: агент ждёт уже оркестратора, а не владельца"
out=$(dapi $ASK undo)
has "$out" "full" "недоставленный ответ отменяется целиком"
eq "$(bq "dec('$ASK')['status'], dec('$ASK')['handoff'], dec('$ASK')['chosen'], dec('$ASK')['cancel'], agent('Кардинал')['state']")" \
   "('open', 'none', None, None, 'you')" "решение вернулось в прежнее состояние и снова ждёт владельца"
out=$(tool $A $AA)
hasnt "$out" "утверждено владельцем" "погашенный ответ до оркестратора не дошёл"
dapi $ASK approve '{"option":"A"}' >/dev/null
out=$(tool $A $AA)
has "$out" "утверждено владельцем: вариант A" "оркестратор получил новый ответ"
eq "$(bq "dec('$ASK')['handoff']")" "delivered" "доска: ответ получен"
out=$(dapi $ASK undo)
has "$out" "cancel-sent" "после доставки отмена уходит просьбой"
eq "$(bq "dec('$ASK')['cancel'], dec('$ASK')['status']")" "('sent', 'approved')" "доска: отмена отправлена, решение пока в силе"
out=$(tool $A $AA)
has "$out" "просит отменить решение $ASK" "оркестратор получил срочную просьбу об отмене"
out=$(dapi $ASK undo)
has "$out" "уже отправлена" "повторная просьба об отмене отклоняется"
out=$(as $A $AA $HUB me)
has "$out" "просит отменить решения" "карточка состояния напоминает оркестратору о просьбе об отмене"
has "$out" "Вопрос задаёшь один раз" "карточка оркестратора напоминает, когда писать владельцу"
has "$out" "выполняешь ты сам" "карточка оркестратора напоминает, где действует согласие владельца"
hasnt "$(as $B2 $BB2 $HUB me)" "выполняешь ты сам" "исполнителю правила оркестратора не показываются"
out=$(as $B2 $BB2 $HUB decision cancel-result $ASK in-time 2>&1 || true)
has "$out" "только оркестратор" "исход отмены сообщает только оркестратор"
out=$(as $A $AA $HUB decision cancel-result $ASK in-time)
has "$out" "снова ждёт владельца" "оркестратор сообщил: отменить успели"
eq "$(bq "dec('$ASK')['status'], dec('$ASK')['cancel'], dec('$ASK')['handoff']")" "('open', 'in-time', 'none')" "успели: решение вернулось, судьба отмены видна"
dapi $ASK approve '{"option":"B"}' >/dev/null
tool $A $AA >/dev/null
dapi $ASK undo >/dev/null
out=$(as $A $AA $HUB decision done $ASK 2>&1 || true)
has "$out" "cancel-result" "пока исход отмены не назван, отметить выполнение нельзя"
out=$(as $A $AA $HUB decision cancel-result $ASK too-late)
has "$out" "не успели" "оркестратор сообщил: отменить не успели"
eq "$(bq "dec('$ASK')['status'], dec('$ASK')['cancel'], dec('$ASK')['handoff'], dec('$ASK')['chosen']")" \
   "('approved', 'too-late', 'executed', 'B')" "не успели: решение осталось утверждённым и выполненным"
out=$(dapi $YES approve '{"option":"B"}' 2>&1)
has "$out" "нет варианта" "карточка «да» не принимает чужой вариант"
out=$(dapi $YES approve)
has "$out" "approved" "карточке «да» хватает ответа без варианта"
out=$(tool $A $AA)
has "$out" "«да» на «Влить сбор за отмену»" "оркестратор получил «да»"
out=$(dapi $YES rollback)
has "$out" "ещё не выполнено" "невыполненное решение не откатывается"
out=$(as $B2 $BB2 $HUB decision done $YES 2>&1 || true)
has "$out" "только оркестратор" "отметить выполнение может только оркестратор"
out=$(as $A $AA $HUB decision done $YES)
has "$out" "выполненным" "оркестратор отметил действие выполненным"
eq "$(bq "dec('$YES')['handoff'], dec('$YES')['chosen']")" "('executed', 'yes')" "доска: решение выполнено"
out=$(dapi $YES undo)
has "$out" "нужно новое решение об откате" "выполненное решение не отменяется"

echo "Откат выполненного решения"
out=$(as $A $AA $HUB decision rolled-back $YES 2>&1 || true)
has "$out" "не просил откатить" "без просьбы владельца откат не отмечается"
out=$(dapi $YES rollback)
eq "$(jget "r['key'], r['rollback']" <<<"$out")" "('$YES', 'sent')" "владелец попросил откатить выполненное обратимое решение"
eq "$(bq "dec('$YES')['rollback'], dec('$YES')['handoff'], dec('$YES')['status']")" "('sent', 'executed', 'approved')" "доска: откат отправлен"
out=$(tool $A $AA)
has "$out" "просит откатить выполненное решение $YES" "оркестратор получил срочную просьбу об откате"
has "$out" "откат одной командой" "в просьбе сказано, как действие откатывается по уставу"
out=$(dapi $YES rollback)
has "$out" "уже отправлена" "повторная просьба об откате отклоняется"
out=$(as $A $AA $HUB me)
has "$out" "просит откатить выполненные решения" "карточка состояния напоминает оркестратору об откате"
out=$(as $B2 $BB2 $HUB decision rolled-back $YES 2>&1 || true)
has "$out" "только оркестратор" "откат отмечает только оркестратор"
out=$(as $A $AA $HUB decision rolled-back $YES)
has "$out" "откатили" "оркестратор отметил откат"
eq "$(bq "dec('$YES')['rollback']")" "done" "доска: действие откатили"
dapi $DEL approve >/dev/null
tool $A $AA >/dev/null
as $A $AA $HUB decision done $DEL >/dev/null
out=$(dapi $DEL rollback)
has "$out" "необратимо (в уставе: вернуть нельзя)" "необратимое действие не откатывается, причина названа"
eq "$(bq "dec('$DEL')['rollback']")" "None" "отказ в откате ничего не меняет"

echo "Журнал допущений"
out=$(as $B2 $BB2 $HUB assume "Склад считаем одним на объект" --task BOOK-7 --touch "Склад:edit" 2>&1 || true)
has "$out" "Допустимые разделы: Заказы, Календарь, Цены, Клиенты" "раздел вне устава отклонён с перечнем допустимых"
out=$(as $B2 $BB2 $HUB assume "Время храним в поясе объекта" --task BOOK-7 2>&1 || true)
has "$out" "хотя бы один раздел" "допущение без разделов отклонено"
out=$(as $B2 $BB2 $HUB assume "Подпись кнопки берём из макета" --task BOOK-7 --touch "календарь:touch")
has "$out" "Ступень «записать»" "только задетые разделы: записать и работать дальше"
R1=$(num "$out")
out=$(as $B2 $BB2 $HUB assume "Скидку считаем до сбора за отмену" --task BOOK-7 --touch "Цены:edit" --touch "Заказы:touch")
has "$out" "Ступень «сообщить»" "есть правка раздела: владельцу ушло сообщение"
I1=$(num "$out")
out=$(as $B2 $BB2 $HUB assume "У заказа одна активность на зал" --task BOOK-7 --touch "Заказы:rework")
has "$out" "Жди подтверждения владельца, не начинай" "переделка раздела: клиент прямо говорит ждать владельца"
P1=$(num "$out"); P1DEC=$(key "$out")
out=$(as $B2 $BB2 $HUB me)
has "$out" "по ним не начинай" "карточка состояния напоминает агенту, что допущение ждёт владельца"
out=$(as $B2 $BB2 $HUB assume "Клиент один на бронь" --touch "Заказы:edit" --touch "Календарь:edit" --touch "Клиенты:edit")
has "$out" "порог устава 3" "три раздела с правкой: тоже ждать владельца"
P2=$(num "$out"); P2DEC=$(key "$out")
eq "$(bq "[asm(i)['level'] for i in ($R1, $I1, $P1, $P2)], [(t['section'], t['depth']) for t in asm($R1)['touches']], asm($P1)['decision'], asm($P1)['agent'] == agent('Кардинал')['id']")" \
   "(['record', 'inform', 'approve', 'approve'], [('Календарь', 'touch')], '$P1DEC', True)" "доска: ступень каждого допущения посчитал сервер"
eq "$(bq "(lambda d: (d['kind'], d['action'], d['yesLabel'], d['irreversible'], d['frees'][0]['task']))(dec('$P1DEC'))")" \
   "('yes', 'assumption', 'Подтвердить', False, 'BOOK-7')" "ступень approve создала карточку «Подтвердить», она держит задачу"
eq "$(bq "agent('Кардинал')['state'], agent('Кардинал')['wait']['ref'], task('BOOK-7')['decision']")" \
   "('you', '$P1DEC', '$P1DEC')" "агент с допущением на подтверждении ждёт владельца"
eq "$(bq "dec('$P1DEC')['assumption'], dec('$YES')['assumption'], msg(asm($I1)['message'])['assumption'], asm($R1)['message'], msg($OBJ)['assumption']")" \
   "($P1, None, $I1, None, None)" "доска: карточка знает своё допущение, сообщение «решил сам» — своё"
eq "$(bq "[(asm(i)['undoable'], asm(i)['reviewedAt'], asm(i)['redoTask']) for i in ($R1, $P1)]")" "[(False, None, None), (False, None, None)]" "неразобранное допущение возвращать некуда"
eq "$(bq "any(m['from'] == agent('Кардинал')['id'] and m['to'] == ['you'] and 'Решение принял сам' in m['body'] and 'Цены (придётся править)' in m['body'] for m in msgs())")" \
   "True" "ступень inform: сообщение владельцу от имени агента с перечнем разделов"
eq "$(bq "[e['kind'] for e in mine(b['events']) if 'Скидку считаем' in e['text']]")" "['auto']" "ступень inform дала событие вида auto"
out=$(review "{\"ids\":[$R1,$P1],\"verdict\":\"ok\"}")
has "$out" "$P1" "владелец принял пачку допущений"
eq "$(bq "asm($R1)['status'], asm($P1)['status'], dec('$P1DEC')['status']")" "('ok', 'ok', 'approved')" "принятое допущение закрыло и свою карточку"
eq "$(bq "asm($R1)['undoable'], asm($R1)['reviewedAt'] is not None, asm($P1)['undoable']")" "(True, True, True)" "принятое допущение можно вернуть в разбор"
out=$(aundo "{\"ids\":[$R1,$P1]}")
eq "$(jget "r['ids']" <<<"$out")" "[$R1, $P1]" "владелец вернул принятые допущения в разбор"
eq "$(bq "asm($R1)['status'], asm($R1)['reviewedAt'], asm($P1)['status'], dec('$P1DEC')['status'], dec('$P1DEC')['handoff']")" \
   "('open', None, 'open', 'open', 'none')" "допущения снова не разобраны, недоставленное «да» по карточке погашено"
out=$(aundo "{\"ids\":[$R1]}")
has "$out" "возвращать нечего" "неразобранное допущение вернуть нельзя"
review "{\"ids\":[$R1,$P1],\"verdict\":\"ok\"}" >/dev/null
out=$(review "{\"ids\":[$I1,$P2],\"verdict\":\"redo\"}")
has "$out" "REDO-1" "первая переделка создала задачу"
eq "$(bq "[(asm(i)['undoable'], asm(i)['redoTask']) for i in ($I1, $P2)]")" "[(True, 'REDO-1'), (True, 'REDO-1')]" "пока оркестратор не получил сообщение, переделку можно отменить"
out=$(aundo "{\"ids\":[$I1]}")
eq "$(jget "r['ids'], r['removed_tasks']" <<<"$out")" "([$I1], [])" "одно допущение из двух вернули: задача осталась"
eq "$(bq "asm($I1)['status'], asm($I1)['redoTask'], asm($P2)['status'], asm($P2)['undoable'], 'Скидку считаем' in task('REDO-1')['goal'], 'Клиент один на бронь' in task('REDO-1')['goal']")" \
   "('open', None, 'redo', True, False, True)" "в задаче на переделку осталось только второе допущение"
eq "$(bq "sorted(m['cancelled'] for m in thread('REDO-1')['messages'])")" "[False, True]" "прежнее сообщение о переделке погашено, оркестратору идёт новое"
out=$(aundo "{\"ids\":[$P2]}")
eq "$(jget "r['ids'], r['removed_tasks']" <<<"$out")" "([$P2], ['REDO-1'])" "вернули последнее допущение: нетронутая задача удалена"
eq "$(bq "asm($P2)['status'], dec('$P2DEC')['status'], [t['key'] for t in mine(b['tasks']) if t['key'].startswith('REDO-')]")" \
   "('open', 'open', [])" "допущение и его карточка снова ждут владельца, задачи на переделку нет"
out=$(tool $A $AA)
hasnt "$out" "отправлены на переделку" "погашенные сообщения о переделке до оркестратора не дошли"
out=$(review "{\"ids\":[$I1,$P2],\"verdict\":\"redo\",\"note\":\"Сначала покажите модель заказа\"}")
has "$out" "REDO-1" "переделка создала задачу"
eq "$(bq "asm($I1)['status'], asm($P2)['status'], dec('$P2DEC')['status'], [t['key'] for t in mine(b['tasks']) if t['key'].startswith('REDO-')]")" \
   "('redo', 'redo', 'returned', ['REDO-1'])" "два допущения ушли в одну задачу на переделку"
eq "$(bq "all(x in task('REDO-1')['goal'] for x in ('Скидку считаем', 'Клиент один на бронь', 'Сначала покажите модель заказа'))")" \
   "True" "в цели задачи список допущений и слова владельца"
out=$(tool $A $AA)
has "$out" "отправлены на переделку" "оркестратор узнал о переделке"
out=$(aundo "{\"ids\":[$I1]}")
has "$out" "оркестратор уже получил сообщение о переделке (задача REDO-1)" "после доставки оркестратору переделку вернуть нельзя"
eq "$(bq "asm($I1)['undoable'], asm($I1)['status'], asm($P2)['undoable']")" "(False, 'redo', False)" "доска: отмены разбора у доставленной переделки нет"
out=$(review "{\"ids\":[$I1],\"verdict\":\"ok\"}")
has "$out" "уже разобраны" "повторный разбор отклоняется"
out=$(as $B2 $BB2 $HUB assume "Телефон клиента обязателен" --touch "Клиенты:rework")
P3=$(num "$out"); P3DEC=$(key "$out")
out=$(as $B2 $BB2 $HUB assume "Напоминание шлём за час" --task BOOK-7 --touch "Клиенты:rework")
P4=$(num "$out"); P4DEC=$(key "$out")
out=$(dapi $P4DEC approve '{"option":"yes"}')
has "$out" "approved" "карточка «да» принимает и вариант yes, как его шлёт экран"
dapi $P3DEC return '{"note":"Телефон не обязателен"}' >/dev/null
eq "$(bq "asm($P3)['status'], dec('$P3DEC')['status'], asm($P4)['status']")" "('redo', 'returned', 'ok')" "ответ на карточку допущения меняет статус допущения"
as $A $AA $HUB decision done $P1DEC >/dev/null
out=$(dapi $P1DEC rollback)
has "$out" "подтверждает допущение" "у подтверждённого допущения отката нет"

echo "Скиллы из задания, «чем занят», лимит, временный помощник"
hook $C $CC "$(ev SessionStart $C ',"source":"startup"')" >/dev/null
as $C $CC $HUB join --name Аналитик --role "описание продукта" --kind executor --parent Skipper --inherit brief --skills impeccable,brd-compare >/dev/null
eq "$(bq "agent('Аналитик')['missing'], agent('Аналитик')['skills']")" "(['impeccable', 'brd-compare'], [])" "скиллы из задания записаны, пока ни один не загружен"
hook $C $CC "$(ev PreToolUse $C ',"tool_name":"Skill","tool_input":{"skill":"design:impeccable"}')" >/dev/null
eq "$(bq "agent('Аналитик')['missing']")" "['brd-compare']" "загруженный скилл ушёл из недостающих"
out=$(as $C $CC $HUB expect Аналитик dataviz 2>&1 || true)
has "$out" "оркестратор или лид" "исполнитель не назначает скиллы из задания"
out=$(as $A $AA $HUB expect Аналитик impeccable dataviz)
has "$out" "Ещё не загружены: dataviz" "оркестратор назначил скиллы и видит, чего не хватает"
eq "$(bq "agent('Аналитик')['missing']")" "['dataviz']" "доска: недостающие скиллы после expect"
as $C $CC $HUB now "Сверяю описание брони с кодом" >/dev/null
eq "$(bq "(lambda a: (a['doing'], a['state'], a['kind'], a['parent'] == agent('Skipper')['id'], a['inherit'], a['initials'], a['lastSaid'] is not None))(agent('Аналитик'))")" \
   "('Сверяю описание брони с кодом', 'work', 'executor', True, 'brief', 'Ан', True)" "доска: чем занят, состояние, родитель и способ запуска"
out=$(as $C $CC $HUB usage 120 2>&1 || true)
has "$out" "от 0 до 100" "расход лимита вне границ отклонён"
RESETS=$(python3 -c 'import datetime; print((datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(days=3, hours=12)).isoformat())')
as $C $CC $HUB usage 63 --resets "$RESETS" >/dev/null
eq "$(bq "b['limit']['used'], b['limit']['weekPassed'], b['limit']['resetsAt'] is not None")" "(63, 50, True)" "доска: расход лимита и прошедшая часть недели"
LONGOUT=$(python3 -c 'print("Экран принят, одно замечание после выпуска. " * 12)')
SUB="next(a for a in mine(b['agents']) if a['kind'] == 'sub' and a['name'] == 'Проверка экрана')"
hook $C $CC "$(ev PreToolUse $C ',"tool_name":"Agent","tool_input":{"description":"Проверка экрана","prompt":"Открыть форму повтора и сравнить с образцами на двух ширинах"}')" >/dev/null
hook $C $CC "$(ev SubagentStart $C ',"agent_id":"sub9","agent_type":"screen-review"')" >/dev/null
hook $C $CC "$(ev PreToolUse $C ',"agent_id":"sub9","agent_type":"screen-review","tool_name":"Skill","tool_input":{"skill":"web-design-guidelines"}')" >/dev/null
eq "$(bq "(lambda s: (s['state'], s['ended'], s['outcome']))($SUB)")" "('work', None, None)" "временный помощник работает, итога ещё нет"
hook $C $CC "$(ev SubagentStop $C ",\"agent_id\":\"sub9\",\"agent_type\":\"screen-review\",\"last_assistant_message\":$(jstr "$LONGOUT")")" >/dev/null
eq "$(bq "(lambda s: (s['parent'] == agent('Аналитик')['id'], s['subType'], s['state'], s['inherit'], s['doing'][:14], s['skills'], len(s['outcome']) <= 300, s['outcome'][:12], s['id'].split(':')[1][0]))($SUB)")" \
   "(True, 'screen-review', 'end', 'brief', 'Открыть форму ', ['web-design-guidelines'], True, 'Экран принят', 's')" \
   "временный помощник: родитель, тип, поручение, свои скиллы и обрезанный итог"

echo "Простой, молчание и очередь прогонов"
hook $C $CC "$(ev Stop $C)" >/dev/null
eq "$(bq "agent('Аналитик')['state']")" "idle" "сессия ушла в простой: агент простаивает"
hook $C $CC "$(ev UserPromptSubmit $C)" >/dev/null
owner -X POST "$HUB_URL/api/owner/systems/$SLUG/settings" -d '{"settings":{"mute_after_min":0.01}}' >/dev/null
sleep 2
eq "$(bq "agent('Аналитик')['state'], b['muteAfterMin']")" "('mute', 0.01)" "работающий без событий дольше порога считается молчащим"
owner -X POST "$HUB_URL/api/owner/systems/$SLUG/settings" -d '{"settings":{"mute_after_min":15}}' >/dev/null
eq "$(bq "agent('Аналитик')['state']")" "work" "порог молчания — настройка системы"
as $A $AA $HUB heavy --label spec -- sleep 1 >/dev/null 2>&1
( as $A $AA $HUB heavy --label spec -- sleep 4 >/dev/null 2>&1 ) &
sleep 1
( as $C $CC $HUB heavy --label spec --note-from "$TMP/note" -- sh -c "echo 'прошло 2 из 3' > '$TMP/note'" >/dev/null 2>&1 ) &
sleep 1.5
eq "$(bq "agent('Аналитик')['state'], agent('Аналитик')['wait']['to'], [x['state'] for x in mine(b['queue'])], all(x['typicalMin'] is not None for x in mine(b['queue']))")" \
   "('queue', 'queue', ['running', 'waiting'], True)" "доска: агент стоит в очереди, у прогонов есть обычная длительность"
wait
eq "$(bq "(lambda r: (r['label'], r['note'], r['result'], r['agent'] == agent('Аналитик')['id']))(mine(b['runs'])[0])")" \
   "('spec', 'прошло 2 из 3', 'ok', True)" "итог прогона одной фразой дошёл до доски"
eq "$(bq "set(kinds('Аналитик')) <= set('wiaqy'), 'q' in kinds('Аналитик'), agent('Аналитик')['segments'][-1]['to'], 'y' in kinds('Кардинал'), 'a' in kinds('Кардинал')")" \
   "(True, True, None, True, True)" "отрезки графика: очередь, ожидание владельца и коллеги разведены"

echo "Спор в ветке, события, поток, отметка просмотра"
P=$(num "$(as $A $AA $HUB say --to Кардинал --type proposal --task BOOK-7 "Предлагаю держать время 10 минут, пока клиент заполняет форму.")")
O=$(num "$(as $B2 $BB2 $HUB say --reply-to $P --type objection --because "вечером залы будут стоять закрытыми зря" "Против удержания времени.")")
DISPUTE="(lambda d: (d['objection'], d['against'], d['ended']))(thread('BOOK-7')['dispute'])"
eq "$(bq "$DISPUTE")" "($O, $P, None)" "спор в ветке: возражение и то, на что возразили"
R=$(num "$(as $A $AA $HUB say --reply-to $O --type result "Итог: время не держим, предлагаем соседний зал.")")
eq "$(bq "$DISPUTE, msg($O)['answered'], 'BOOK-7' in msg($P)['refs'], 'you' in thread('BOOK-7')['participants']")" \
   "(($O, $P, $R), True, True, True)" "спор закончился итогом, ссылки и участники ветки на месте"
eq "$(bq "any('$ASK' in m['refs'] and m['from'] == 'you' and m['type'] == 'result' for m in msgs())")" "True" "ключ решения из текста попал в ссылки сообщения"
CHK=$(as $A $AA $HUB task show BOOK-7 | sed -n 's/^  проверка \([0-9]*\).*/\1/p' | head -1)
as $A $AA $HUB task check BOOK-7 $CHK failed --evidence "кнопка уезжает под клавиатуру" >/dev/null
as $B2 $BB2 $HUB task status BOOK-7 BLOCKED --reason "нет адреса стенда" --on Skipper >/dev/null
eq "$(bq "agent('Кардинал')['wait']['why']")" "ответ владельца по $P4DEC в пути" "ответ в пути важнее стоящей задачи"
tool $A $AA >/dev/null
eq "$(bq "(lambda a, t: (a['state'], a['wait']['to'] == agent('Skipper')['id'], a['wait']['why'], a['task'], t['status'], t['blockedOn'] == agent('Skipper')['id'], t['checks'][0]['state'], len(t['log']) >= 3))(agent('Кардинал'), task('BOOK-7'))")" \
   "('wait', True, 'нет адреса стенда', 'BOOK-7', 'BLOCKED', True, 'failed', True)" "задача в BLOCKED: агент ждёт того, на ком она стоит"
eq "$(bq "sorted(set(e['kind'] for e in mine(b['events'])))")" "['auto', 'done', 'fail', 'stop', 'talk', 'you']" "события переведены в шесть видов"
eq "$(bq "[e['go'] for e in mine(b['events']) if e['kind'] == 'talk'][-1] == 'feed/%d' % thread('BOOK-7')['id'], all(e['text'] and e['go'] for e in mine(b['events'])), len(b['events']) <= 60")" \
   "(True, True, True)" "у события есть человеческий текст и адрес перехода"
out=$(owner -X POST "$HUB_URL/api/owner/systems/$SLUG/summaries/$M/flag" -d '{"reason":"перепутано, кто кого просит"}')
has "$out" "перепутано" "пометка выжимки сохранила причину"
eq "$(bq "msg($M)['summaryState'], msg($M)['flagReason'], msg($M)['from'], msg($M)['delivery'][0]['state']")" \
   "('flagged', 'перепутано, кто кого просит', 'you', 'pending')" "доска: выжимка помечена с причиной, сообщение владельца ещё не доставлено"
( sleep 1; as $C $CC $HUB now "Проверяю поток событий" >/dev/null ) &
out=$(owner -N --max-time 3 "$HUB_URL/api/owner/stream" 2>/dev/null || true)
wait
has "$out" '"kind":"agent_doing"' "поток отдал событие хаба"
hasnt "$out" "^event: [^p]" "события хаба идут без имени, именован только ping"
LAST=$(bq "b['lastEventId']")
out=$(owner -X POST "$HUB_URL/api/owner/seen" -d "{\"last_event_id\":$LAST}")
has "$out" "seenAt" "владелец отметил просмотр"
eq "$(bq "len(mine(b['events'])), b['seenAt'] is not None")" "(0, True)" "после отметки событий с последнего просмотра нет"
# Отметка одна на все системы: возвращаем её туда, где она стояла до проверки.
BACK=$(python3 -c 'import json,sys; r=json.load(sys.stdin); print(json.dumps({"last_event_id": r["previous"], "at": r["previous_at"]} if r["previous_at"] else {"last_event_id": r["previous"]}))' <<<"$out")
owner -X POST "$HUB_URL/api/owner/seen" -d "$BACK" >/dev/null
rm -rf "$TMP"

echo "Отмена переделки, которую успели начать"
out=$(as $B2 $BB2 $HUB assume "Цвет кнопки берём из макета" --touch "Календарь:touch")
R2=$(num "$out")
out=$(review "{\"ids\":[$R2],\"verdict\":\"redo\"}")
has "$out" "REDO-2" "вторая переделка создала свою задачу"
out=$(tool $B2 $BB2)
has "$out" "Задача REDO-2" "автор допущения узнал о переделке раньше оркестратора"
as $B2 $BB2 $HUB task status REDO-2 RUNNING >/dev/null
out=$(aundo "{\"ids\":[$R2]}")
eq "$(jget "r['ids'], r['removed_tasks']" <<<"$out")" "([$R2], [])" "начатую задачу на переделку отмена не удаляет"
eq "$(bq "asm($R2)['status'], task('REDO-2')['status'], task('REDO-2')['log'][-1]['note']")" \
   "('open', 'STALE', 'владелец вернул допущения в разбор, переделка не нужна')" "начатая задача на переделку закрыта, история цела"
out=$(tool $B2 $BB2)
has "$out" "вернул допущения #$R2 в разбор" "автор, который успел получить сообщение, предупреждён об отмене"

echo "Отзыв допущения и допущение об организации работы"
OPENASM="len([a for a in mine(b['assumptions']) if a['status'] == 'open'])"
OPEN0=$(bq "$OPENASM")
out=$(as $B2 $BB2 $HUB assume "Скидка по карте 5 процентов" --task BOOK-7 --touch "Цены:edit")
W1=$(num "$out")
has "$out" "Других открытых допущений по тем же разделам (Цены) нет" "подсказка: по этому разделу других открытых нет"
out=$(as $A $AA $HUB assume "Скидка по карте пять процентов" --touch "Цены:touch" --touch "Клиенты:touch")
W2=$(num "$out")
has "$out" 'по тем же разделам (Цены, Клиенты): 1. .*hub assumptions --status open --section "Цены" --section "Клиенты"' "подсказка: одно открытое задевает те же разделы, названа команда"
out=$(as $A $AA $HUB assumptions --status open --section "цены" --section "Клиенты")
eq "$(grep -o '^#[0-9]*' <<<"$out" | tr '\n' ' ')" "#$W2 #$W1 " "команда из подсказки показывает именно их"
out=$(as $B2 $BB2 $HUB assume-withdraw $W2 "дубль" 2>&1 || true)
has "$out" "может его автор (Skipper) или оркестратор" "посторонний чужое допущение не отзовёт"
out=$(as $B2 $BB2 $HUB assume-withdraw $W1 " " 2>&1 || true)
has "$out" "почему отзываешь" "без причины отзыва нет"
eq "$(bq "asm($W1)['status'], asm($W2)['status'], $OPENASM - $OPEN0")" "('open', 'open', 2)" "отказы ничего не изменили"
W1MSG=$(bq "asm($W1)['message']")
eq "$(bq "len([e for e in mine(b['events']) if 'Скидка по карте 5' in e['text']])")" "1" "пока допущение не отозвано, событие о нём есть"
out=$(as $B2 $BB2 $HUB assume-withdraw "#$W1" "дубль: уже решено владельцем")
has "$out" "Допущение #$W1 отозвано" "автор отозвал своё допущение"
has "$out" "Сообщение #$W1MSG владельцу помечено отменённым" "сообщение владельцу погашено"
eq "$(bq "(lambda a: (a['status'], a['withdrawn']['reason'], a['withdrawn']['by'] == agent('Кардинал')['id'], a['undoable']))(asm($W1)), msg($W1MSG)['cancelled'], $OPENASM - $OPEN0")" \
   "(('withdrawn', 'дубль: уже решено владельцем', True, False), True, 1)" "доска: отозванное с причиной, в счётчик открытых не входит"
eq "$(bq "[e for e in mine(b['events']) if 'Скидка по карте 5' in e['text']]")" "[]" "о непросмотренном отозванном сводка молчит"
eq "$(bq "len([m for m in msgs() if m['id'] > $W1MSG and 'you' in m['to']])")" "0" "нового сообщения владельцу об отзыве нет"
out=$(as $B2 $BB2 $HUB assumptions)
has "$out" "#$W1 .*отозвано.*причина: дубль: уже решено владельцем" "журнал показывает отозванное с причиной"
out=$(as $B2 $BB2 $HUB assumptions --status open)
hasnt "$out" "#$W1 " "среди открытых отозванного нет"
out=$(as $B2 $BB2 $HUB assume-withdraw $W1 "ещё раз" 2>&1 || true)
has "$out" "уже отозвано: дубль" "повторный отзыв отклонён"
out=$(as $B2 $BB2 $HUB assume-withdraw $P4 "передумал" 2>&1 || true)
has "$out" "владелец уже разобрал: принял" "принятое допущение не отозвать"
out=$(as $B2 $BB2 $HUB assume-withdraw $I1 "передумал" 2>&1 || true)
has "$out" "отправил на переделку (задача REDO-1)" "отправленное на переделку не отозвать"
out=$(review "{\"ids\":[$W1],\"verdict\":\"ok\"}")
has "$out" "или отозваны" "владелец отозванное не разбирает"
out=$(aundo "{\"ids\":[$W1]}")
has "$out" "в разбор их не вернуть" "отозванное в разбор не возвращается"
out=$(as $B2 $BB2 $HUB assume "Заказ переносим вместе с оплатой" --task BOOK-7 --touch "Заказы:rework")
W3=$(num "$out"); W3DEC=$(key "$out")
eq "$(bq "task('BOOK-7')['decision']")" "$W3DEC" "карточка допущения держит задачу"
out=$(as $A $AA $HUB assume-withdraw $W3 "вопрос уже ждёт владельца в другой карточке")
has "$out" "Карточка $W3DEC закрыта" "оркестратор отозвал чужое допущение, карточка закрыта"
eq "$(bq "asm($W3)['status'], dec('$W3DEC')['status'], dec('$W3DEC')['note'], dec('$W3DEC')['handoff'], task('BOOK-7')['decision'], (agent('Кардинал')['wait'] or {}).get('ref') == '$W3DEC'")" \
   "('withdrawn', 'withdrawn', 'вопрос уже ждёт владельца в другой карточке', 'none', None, False)" "карточка владельца не ждёт, задачу и агента не держит"
out=$(dapi $W3DEC approve '{"option":"yes"}')
has "$out" "Отвечать на неё не нужно" "на отозванную карточку ответить нельзя"
eq "$(bq "asm($W3)['status']")" "withdrawn" "поздний ответ не воскресил допущение"
out=$(tool $B2 $BB2)
has "$out" "Твоё допущение #$W3 отозвано" "автор узнал, что его допущение отозвали"
has "$out" "ответа владельца по ней не будет" "автору сказано, что ждать владельца не нужно"
out=$(as $B2 $BB2 $HUB decision show $W3DEC)
has "$out" "отозвано вместе с допущением" "карточка у клиента помечена отозванной"
# Ответ по карточке дошёл, а допущение владелец вернул в разбор: карточка решена, отзывать нечего.
out=$(as $B2 $BB2 $HUB assume "Оплату берём сразу" --touch "Цены:rework")
W4=$(num "$out"); W4DEC=$(key "$out")
dapi $W4DEC approve '{"option":"yes"}' >/dev/null
tool $A $AA >/dev/null
aundo "{\"ids\":[$W4]}" >/dev/null
eq "$(bq "asm($W4)['status'], dec('$W4DEC')['status']")" "('open', 'approved')" "допущение снова в разборе, ответ по карточке в силе"
out=$(as $B2 $BB2 $HUB assume-withdraw $W4 "передумал" 2>&1 || true)
has "$out" "По карточке $W4DEC .* владелец уже ответил" "при решённой карточке отзыв отклонён"
out=$(as $B2 $BB2 $HUB assume "Работаем без слушателя" --about work --touch "Цены:touch" 2>&1 || true)
has "$out" "убери --touch" "организация работы и разделы вместе не записываются"
out=$(as $B2 $BB2 $HUB assume "Работаем без слушателя" --about work)
has "$out" "Ступень «записать» (об организации работы)" "допущение об организации работы записано без разделов"
has "$out" "об организации работы нет" "подсказка для организации работы считает свои допущения"
W5=$(num "$out")
out=$(as $A $AA $HUB assume "Выжимки готовит лид" --about work)
has "$out" "об организации работы: 1. .*--about work" "второе допущение об организации работы видит первое"
eq "$(bq "(lambda a: (a['about'], a['level'], a['touches'], a['status'], a['decision'], a['message']))(asm($W5))")" "('work', 'record', [], 'open', None, None)" "доска: разделов нет, ступень record"
out=$(as $B2 $BB2 $HUB assumptions --about work)
has "$out" "#$W5 .*— об организации работы" "журнал называет, о чём допущение"
out=$(review "{\"ids\":[$W5],\"verdict\":\"redo\"}")
W5REDO=$(jget "r['task']" <<<"$out")
eq "$(bq "asm($W5)['status'], 'Заденет: только организация работы' in task('$W5REDO')['goal']")" "('redo', True)" "переделка допущения без разделов: цель задачи читается"
aundo "{\"ids\":[$W5]}" >/dev/null
eq "$(bq "asm($W5)['status'], [t['key'] for t in mine(b['tasks']) if t['key'] == '$W5REDO']")" "('open', [])" "и её отмена возвращает всё на место"

echo "Круг ожидания"
L1=sess-l1-$SLUG; L2=sess-l2-$SLUG
hook $L1 local_l1 "$(ev SessionStart $L1 ',"source":"startup"')" >/dev/null
as $L1 local_l1 $HUB join --name Первый --role "вёрстка" --kind executor --parent Skipper >/dev/null
hook $L2 local_l2 "$(ev SessionStart $L2 ',"source":"startup"')" >/dev/null
as $L2 local_l2 $HUB join --name Второй --role "сервер" --kind executor --parent Skipper >/dev/null
owner -X POST "$HUB_URL/api/owner/systems/$SLUG/settings" -d '{"settings":{"loop_check_sec":1}}' >/dev/null
LOOPS="sum(1 for m in msgs() if m['from'] is None and 'по кругу' in m['body'])"
LQ1=$(num "$(as $L1 local_l1 $HUB say --to Второй --type question "Какой формат ответа у списка залов?")")
sleep 6
eq "$(bq "$LOOPS")" "0" "один ждёт другого: это ещё не круг, хаб молчит"
as $L2 local_l2 $HUB say --to Первый --type question "Какие поля списка залов тебе нужны?" >/dev/null
eq "$(bq "agent('Первый')['wait']['to'] == agent('Второй')['id'], agent('Второй')['wait']['to'] == agent('Первый')['id']")" "(True, True)" "двое ждут друг друга"
until_bq 15 "$LOOPS == 1" && ok "хаб нашёл круг ожидания и написал о нём" || bad "круг ожидания" "сообщения хаба о круге нет"
out=$(tool $A $AA)
has "$out" "Первый ждёт Второй" "оркестратор получил: кто кого ждёт"
has "$out" "разобрать его должен ты" "в сообщении сказано, что круг разбирает оркестратор"
eq "$(bq "[e['kind'] for e in mine(b['events']) if 'по кругу' in e['text']], [e['go'] for e in mine(b['events']) if 'по кругу' in e['text']]")" "(['stop'], ['queues'])" "круг попал в события владельца"
sleep 6
eq "$(bq "$LOOPS")" "1" "о том же круге хаб пишет один раз"
as $L2 local_l2 $HUB say --reply-to $LQ1 "Массив объектов: номер зала, название, вместимость." >/dev/null
eq "$(bq "agent('Первый')['wait']")" "None" "ответ разомкнул круг"
sleep 6
as $L1 local_l1 $HUB say --to Второй --type question "А сортировка по вместимости есть?" >/dev/null
until_bq 15 "$LOOPS == 2" && ok "круг собрался заново в том же составе: хаб написал ещё раз" || bad "повторный круг" "второго сообщения хаба нет"
owner -X POST "$HUB_URL/api/owner/systems/$SLUG/settings" -d '{"settings":{"loop_check_sec":60}}' >/dev/null

echo "Действующий устав"
as $A $AA $HUB charter set '{"settings":{"provisional_limit":7},"release":"по пятницам"}' >/dev/null
out=$(as $A $AA $HUB charter get)
has "$out" "provisional_limit = 7 (задано уставом)" "настройка из устава помечена заданной"
has "$out" "heavy_max_minutes = 15 (умолчание)" "остальные настройки помечены умолчанием"
eq "$(python3 -c "import json,sys; r=$CHJ; print(r['short'], r['sections'], sorted(r['actions']), r['settings']['provisional_limit'], 'heavy_max_minutes' in r['settings'], r['release'])" <<<"$out")" \
   "Проверка ['Заказы', 'Календарь', 'Цены', 'Клиенты'] ['delete', 'flush', 'merge'] 7 False по пятницам" "короткое имя, разделы, виды действий и прочее содержание устава на месте"
sed 's/"provisional_limit": 7/"provisional_limit": 8/' <<<"$out" | as $A $AA $HUB charter set - >/dev/null
again=$(as $A $AA $HUB charter get)
eq "$again" "$(sed 's/provisional_limit = 7/provisional_limit = 8/; s/"provisional_limit": 7/"provisional_limit": 8/' <<<"$out")" "исправленный ответ get принят обратно целиком, остальное не изменилось"
as $A $AA $HUB charter set '{"settings":{"provisional_limit":null}}' >/dev/null
out=$(as $A $AA $HUB charter get)
has "$out" "provisional_limit = 5 (умолчание)" "null возвращает настройке умолчание"
out=$(as $A $AA $HUB charter get --json)
eq "$(jget "sorted(r), r['charter']['short'], r['settings']['mute_after_min']" <<<"$out")" "(['charter', 'settings'], 'Проверка', 15)" "сырой JSON остался под флагом --json"

echo "Пустая карточка состояния"
N=sess-n-$SLUG
hook $N local_n "$(ev SessionStart $N ',"source":"startup"')" >/dev/null
as $N local_n $HUB join --name Новичок --role "тексты" --kind executor --parent Skipper >/dev/null
out=$(as $N local_n $HUB me)
has "$out" "Открытых задач у тебя нет" "hub me: задач нет"
has "$out" "От тебя никто не ждёт ответа" "hub me: никто не ждёт ответа"
has "$out" "Ты никого не ждёшь" "hub me: агент никого не ждёт"
has "$out" "Контрольной точки нет" "hub me: контрольной точки нет"
out=$(hook $N local_n "$(ev SessionStart $N ',"source":"compact"')")
has "$out" "Ты — Новичок" "карточка на старте пришла"
hasnt "$out" "Открытых задач\|никто не ждёт\|никого не ждёшь\|Контрольной точки нет" "карточка на старте о пустом молчит"
NQ=$(num "$(as $A $AA $HUB say --to Новичок --type question "Когда будут тексты?")")
out=$(as $N local_n $HUB me)
has "$out" "ещё не видел: 1" "hub me: о недоставленном вопросе сказано"
hasnt "$out" "никто не ждёт ответа" "hub me не обещает, что ответа никто не ждёт"
tool $N local_n >/dev/null
out=$(as $N local_n $HUB me)
has "$out" "#$NQ от Skipper" "hub me: вопрос, на который ждут ответа"
as $N local_n $HUB say --reply-to $NQ "Завтра." >/dev/null
ND=$(key "$(as $N local_n $HUB decision new "Какой тон у писем?" --option "Строгий" --option "Дружеский")")
out=$(as $N local_n $HUB me)
has "$out" "$ND: Какой тон у писем" "hub me: открытая карточка решения видна как ожидание"
hasnt "$out" "никого не ждёшь" "с открытой карточкой hub me не говорит «никого не ждёшь»"

echo "Ожидание владельца в разговоре"
WAITS="(lambda a: (a['state'], a['wait'] and (a['wait']['to'], a['wait']['why'], a['wait']['ref']), a['segments'][-1]['kind']))(agent('Новичок'))"
eq "$(bq "$WAITS")" "('work', None, 'w')" "до отметки агент работает"
out=$(as $N local_n $HUB wait-owner 2>&1 || true)
has "$out" "Скажи, чего ждёшь" "отметка без текста отклонена"
out=$(as $N local_n $HUB wait-owner "Жду ответов по уставу, 8 вопросов")
has "$out" "Новичок ждёт владельца" "агент отметил, что ждёт владельца"
has "$out" "карточкой решения" "клиент напомнил, что выбор оформляется карточкой"
eq "$(bq "$WAITS")" "('you', ('you', 'Жду ответов по уставу, 8 вопросов', None), 'y')" "доска: агент ждёт владельца, отрезок графика вида y"
SINCE=$(bq "agent('Новичок')['wait']['since']")
eq "$(bq "[(e['kind'], e['go'] == 'agents/' + agent('Новичок')['id']) for e in mine(b['events']) if '8 вопросов' in e['text']]")" "[('you', True)]" "событие вида you с текстом ведёт на карточку агента"
hook $N local_n "$(ev Stop $N)" >/dev/null
eq "$(bq "$WAITS")" "('you', ('you', 'Жду ответов по уставу, 8 вопросов', None), 'y')" "сессия простаивает: агент по-прежнему ждёт владельца, а не свободен"
hook $N local_n "$(ev UserPromptSubmit $N)" >/dev/null
as $N local_n $HUB wait-owner "Жду ответов по уставу, осталось 3" >/dev/null
eq "$(bq "agent('Новичок')['wait']['why'], agent('Новичок')['wait']['since'] == '$SINCE'")" "('Жду ответов по уставу, осталось 3', True)" "новый текст уточняет ожидание, отсчёт времени прежний"
as $N local_n $HUB wait-owner "Жду ответов по уставу, осталось 3" >/dev/null
eq "$(bq "sum('осталось 3' in e['text'] for e in mine(b['events']))")" "1" "повтор того же текста второго события не даёт"
out=$(as $N local_n $HUB me)
has "$out" "Ты отмечен ждущим владельца: «Жду ответов по уставу, осталось 3»" "карточка состояния напоминает об отметке"
out=$(as $A $AA $HUB who)
has "$out" "^Новичок.*ждёт владельца: Жду ответов" "отметка видна в составе команды"
out=$(as $N local_n $HUB wait-owner --clear)
has "$out" "снята" "отметка снята вручную"
eq "$(bq "$WAITS, 'y' in kinds('Новичок')")" "(('work', None, 'w'), True)" "агент снова работает, прошлое ожидание осталось на графике"
out=$(as $N local_n $HUB wait-owner --clear)
has "$out" "и не было" "снимать нечего: клиент так и говорит"
as $N local_n $HUB wait-owner "Жду макет" >/dev/null
out=$(as $N local_n $HUB now "Пишу тексты писем")
has "$out" "Отметка «жду владельца» снята" "hub now снял ожидание и сказал об этом"
eq "$(bq "$WAITS")" "('work', None, 'w')" "доска: после hub now ожидания нет"
as $N local_n $HUB wait-owner "Жду макет" >/dev/null
as $N local_n $HUB checkpoint --done "Собрал вопросы" --next "Написать письма" >/dev/null
eq "$(bq "$WAITS")" "('work', None, 'w')" "контрольная точка сняла ожидание"
as $N local_n $HUB wait-owner "Жду макет" >/dev/null
as $N local_n $HUB say --to Skipper "Макет получил, продолжаю." >/dev/null
eq "$(bq "$WAITS")" "('work', None, 'w')" "отправленное сообщение сняло ожидание"

echo "Контрольные точки"
K=sess-k-$SLUG; K2=sess-k2-$SLUG; V=sess-v-$SLUG
remind() { owner -X POST "$HUB_URL/api/owner/systems/$SLUG/settings" -d "{\"settings\":{\"checkpoint_remind_min\":$1}}" >/dev/null; }
# Текст, который хук подложит в контекст: ctxof <<<"$out"
ctxof() { python3 -c 'import json,sys; s = sys.stdin.read().strip(); print(json.loads(s)["hookSpecificOutput"]["additionalContext"] if s else "")'; }
hook $K local_k "$(ev SessionStart $K ',"source":"startup"')" >/dev/null
as $K local_k $HUB join --name Летописец --role "сервер" --kind executor --parent Skipper >/dev/null
out=$(tool $K local_k)
hasnt "$out" "hub checkpoint" "без задачи в работе о точке не напоминают"
as $A $AA $HUB task new "Сбор за отмену" --key FEE-1 --owner Летописец >/dev/null
as $A $AA $HUB task new "Скидки" --key FEE-2 --owner Летописец >/dev/null
as $K local_k $HUB task status FEE-1 RUNNING >/dev/null
out=$(hook $K local_k "$(ev PostToolUse $K ',"tool_name":"Bash","agent_id":"sub1","agent_type":"general-purpose"')")
hasnt "$out" "hub checkpoint" "субагенту о точке не напоминают"
out=$(tool $K local_k)
has "$out" "Задача FEE-1 в работе, контрольной точки ещё нет" "задача в работе, точки нет: хук напомнил"
out=$(tool $K local_k)
hasnt "$out" "hub checkpoint" "второй раз за интервал не напоминают"
eq "$(bq "agent('Летописец')['checkpoint']")" "None" "доска: точки ещё нет"
out=$(as $K local_k $HUB checkpoint show 2>&1 || true)
has "$out" "нет контрольных точек" "показывать нечего: клиент так и говорит"
out=$(as $K local_k $HUB checkpoint --task FEE-1 --next "Дальше" 2>&1 || true)
has "$out" "что сделано (--done)" "точка без «сделано» отклонена"
out=$(as $K local_k $HUB checkpoint --task FEE-1 --done "Готово" 2>&1 || true)
has "$out" "следующий шаг (--next)" "точка без следующего шага отклонена"
out=$(as $K local_k $HUB checkpoint --task FEE-9 --done "Готово" --next "Дальше" 2>&1 || true)
has "$out" "Нет задачи FEE-9" "точка по неизвестной задаче отклонена"
out=$(as $K local_k $HUB checkpoint --task FEE-1 --done "Схема сбора готова" --refs "ветка cancel-with-fee" --open "Округление" --next "Написать расчёт" --rule "Копейки не округляем (Олег, #12)" --rule "Базу не чистим (устав)")
has "$out" "по задаче FEE-1 записана" "точка записана"
CP1=$(num "$out")
out=$(as $K local_k $HUB checkpoint --task FEE-1 --done "Расчёт сбора готов" --open "Округление" --next "Подключить к отмене" --rule "Копейки не округляем (Олег, #12)")
has "$out" "Базу не чистим" "клиент предупредил о правиле, которое не попало в новую точку"
CP2=$(num "$out")
printf '%s' '{"done":["Прочитал устав","Поднял стенд"],"next":"Взять FEE-2","rules":["Стенд один на всех (Skipper)"]}' > "${TMPDIR:-/tmp}/$SLUG.json"
out=$(as $K local_k $HUB checkpoint --json "@${TMPDIR:-/tmp}/$SLUG.json" --open "Нет доступа к почте")
has "$out" "записана" "точка без задачи записана из файла"
CP3=$(num "$out")
rm -f "${TMPDIR:-/tmp}/$SLUG.json"
out=$(as $K local_k $HUB checkpoint show)
has "$out" "Поднял стенд" "show показывает свою последнюю точку"
has "$out" "Нет доступа к почте" "флаг дополнил точку из файла"
out=$(as $A $AA $HUB checkpoint show --agent Летописец --task FEE-1)
has "$out" "Расчёт сбора готов" "чужую точку по задаче может посмотреть любой агент"
hasnt "$out" "Схема сбора готова" "показана последняя точка, а не прежняя"
out=$(as $A $AA $HUB checkpoint show --task FEE-1 2>&1 || true)
has "$out" "Есть у: Летописец" "своей точки по задаче нет: клиент называет, у кого она есть"
out=$(as $K local_k $HUB checkpoint show $CP1)
has "$out" "Схема сбора готова" "прежняя точка осталась в истории и видна по номеру"
eq "$(bq "(lambda c: (c['task'], c['done'], c['open'], c['next'], c['at'] is not None))(agent('Летописец')['checkpoint'])")" \
   "(None, 'Прочитал устав\\nПоднял стенд', 'Нет доступа к почте', 'Взять FEE-2', True)" "доска: последняя точка агента"
out=$(hook $K local_k "$(ev SessionStart $K ',"source":"compact"')" | ctxof)
has "$out" "Сделано: Расчёт сбора готов" "после сжатия карточка вернула точку по задаче"
has "$out" "Следующий шаг: Подключить к отмене" "в карточке есть следующий шаг"
has "$out" "Правило: Копейки не округляем (Олег, #12)" "в карточке есть правила с источником"
has "$out" "Контрольная точка #$CP3 · без задачи" "в карточке есть и точка без задачи"
hasnt "$out" "Схема сбора готова" "прежняя точка по той же задаче в карточку не попала"
LONGCP=$(python3 -c 'print("Разобрал ещё один случай отмены. " * 400)')
as $K local_k $HUB checkpoint --task FEE-2 --done "$LONGCP" --open "$LONGCP" --next "Проверить скидки" --rule "Скидка до сбора (Олег)" >/dev/null
as $A $AA $HUB say --to Летописец "Письмо к старту. $LONGCP" >/dev/null
out=$(hook $K local_k "$(ev SessionStart $K ',"source":"compact"')" | ctxof)
has "$out" "обрезано, полный текст: hub checkpoint show" "длинная точка обрезана с указанием, где полный текст"
has "$out" "Следующий шаг: Проверить скидки" "короткие поля длинной точки целы"
has "$out" "Следующий шаг: Подключить к отмене" "длинная точка не вытеснила остальные"
has "$out" "Письмо к старту" "входящее пришло вместе с карточкой"
eq "$(python3 -c 'import sys; print(len(sys.stdin.read()) <= 9001)' <<<"$out")" "True" "карточка вместе с входящими не длиннее 9000 знаков"
as $K local_k $HUB task status FEE-2 STALE --note "скидок не будет" >/dev/null
hook $K2 local_k2 "$(ev SessionStart $K2 ',"source":"startup"')" >/dev/null
out=$(as $K2 local_k2 $HUB join --name Летописец --resume)
has "$out" "Расчёт сбора готов" "ответ join --resume содержит точку прежнего воплощения"
has "$out" "записало прежнее воплощение" "новому воплощению сказано, что точку записало прежнее"
has "$out" "задача FEE-2 (уже STALE)" "самая последняя точка приходит, даже если её задача закрыта"
out=$(as $K local_k $HUB checkpoint --done "я старый" --next "ничего" 2>&1 || true)
has "$out" "заменено" "старое воплощение точку не запишет"
out=$(tool $K2 local_k2)
hasnt "$out" "hub checkpoint" "свежая точка есть: напоминания нет"
remind 0.05
sleep 4
out=$(tool $K2 local_k2)
has "$out" "последняя контрольная точка записана" "точка старше порога: хук напомнил"
out=$(tool $K2 local_k2)
hasnt "$out" "hub checkpoint" "в том же интервале напоминание одно"
sleep 4
out=$(tool $K2 local_k2)
has "$out" "hub checkpoint --task FEE-1" "в следующем интервале хук напомнил снова"
hook $V local_v "$(ev SessionStart $V ',"source":"startup"')" >/dev/null
as $V local_v $HUB join --name Слушатель --kind service --parent Skipper >/dev/null
as $A $AA $HUB task new "Слушать звонки" --key RING-1 --owner Слушатель >/dev/null
as $V local_v $HUB task status RING-1 RUNNING >/dev/null
out=$(tool $V local_v)
hasnt "$out" "hub checkpoint" "служебному агенту о точке не напоминают"
remind 45

echo "Качество"
# Расчёт сегодняшнего дня держится в памяти минуту, поэтому ответ берём один раз, когда команда уже поработала.
# Клиент сообщает хабу, что ход начал человек, и размер контекста из записи сессии: первый ответ модели и последний.
TR=$(mktemp)
printf '%s\n' '{"type":"assistant","message":{"usage":{"input_tokens":2,"cache_read_input_tokens":40000,"cache_creation_input_tokens":2000}}}' \
  '{"type":"assistant","message":{"usage":{"input_tokens":5,"cache_read_input_tokens":90000,"cache_creation_input_tokens":0}}}' > "$TR"
hook $A $AA "$(ev UserPromptSubmit $A ',"prompt":"Запускай"')" >/dev/null
hook $A $AA "$(ev UserPromptSubmit $A ',"prompt":"<system-reminder>напоминание приложения</system-reminder>"')" >/dev/null
hook $A $AA "$(ev Stop $A ",\"transcript_path\":\"$TR\"")" >/dev/null
qual=$(owner "$HUB_URL/api/owner/systems/$SLUG/quality?days=1&tz=300")
# Значение показателя за последний день: qval <id>
qval() { jget "[m for p in r['days'][0]['params'] for m in p['metrics'] if m['id'] == '$1'][0]['value']" <<<"$qual"; }
eq "$(jget "r['system'] == '$SLUG', r['tz'], len(r['days']), len(r['days'][0]['hours'])" <<<"$qual")" "(True, 300, 1, 24)" "показатели: система, смещение часов, один день и 24 часа"
eq "$(jget "' '.join(p['key'] for p in r['days'][0]['params'])" <<<"$qual")" "result autonomy load planning context links checks cost" "у дня восемь параметров по порядку"
eq "$(jget "(lambda d: (d['partial'], d['from'] < d['to'], d['agents'] >= 2))(r['days'][0])" <<<"$qual")" "(True, True, True)" "день ещё идёт, агенты в нём работали"
eq "$(jget "$(qval released) >= 1" <<<"$qual")" "True" "отмеченный выпуск посчитан"
eq "$(jget "$(qval accepted_per_agent) > 0" <<<"$qual")" "True" "принятые задачи посчитаны"
eq "$(qval evidence_share)" "100" "все пройденные проверки с доказательством"
eq "$(jget "$(qval replacements) > 0" <<<"$qual")" "True" "замена сессии агента посчитана"
eq "$(qval owner_prompts)" "1" "сообщение владельца посчитано, напоминание приложения нет"
eq "$(jget "41 < $(qval base_tokens) < 43" <<<"$qual")" "True" "контекст на входе взят из первого ответа модели в записи сессии"
eq "$(jget "r['tz'], len(r['days'])" <<<"$(owner "$HUB_URL/api/owner/systems/$SLUG/quality?days=abc&tz=99999")")" "(840, 1)" "негодные параметры запроса приведены к допустимым"

echo "Сводка"
out=$(owner "$HUB_URL/api/owner/systems/$SLUG/missed")
has "$out" '"messages"' "сводка «Что я пропустил?» собирается"

echo "Уборка"
out=$(owner -X DELETE "$HUB_URL/api/owner/systems/$SLUG" -d "{\"confirm\":\"$SLUG\"}")
has "$out" "deleted" "временная система удалена"

echo "Ограничение запуска"
SLUG="$SLUG-launch"
export HUB_TOKEN=$(owner -X POST "$HUB_URL/api/owner/systems" -d "{\"slug\":\"$SLUG\",\"name\":\"Проверка запуска\",\"owner_name\":\"Олег\"}" | python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])')
O=sess-o-$SLUG; OO=local_o-$SLUG
# Настройки владельца: oset '{"agents_limit":3}'
oset() { owner -X POST "$HUB_URL/api/owner/systems/$SLUG/settings" -d "{\"settings\":$1}"; }
# Новая сессия называет себя: newjoin <имя> <вид> [флаги]. Отказ не роняет сценарий.
# Идентификатор сессии уходит в заголовке, поэтому из русского имени делаем число.
sid() { cksum <<<"$1" | cut -d' ' -f1; }
newjoin() { local name=$1 kind=$2 id; id=$(sid "$1"); shift 2; as "s-$id-$SLUG" "l-$id-$SLUG" $HUB join --name "$name" --kind "$kind" "$@" 2>&1 || true; }
first() { as $O $OO $HUB who | head -1; }
has "$(as $O $OO $HUB join --name Главный --kind orchestrator)" "Ты — Главный" "оркестратор называет себя на первой ступени"
has "$(newjoin ЛидА lead)" "Ты — ЛидА" "лид называет себя на первой ступени"
has "$(newjoin Слушатель service)" "Ты — Слушатель" "служебный агент называет себя на первой ступени"
eq "$(first)" "агентов 2 из 6, ступень: только лиды" "hub who: первая строка с умолчаниями, служебный и владелец не посчитаны"
out=$(newjoin Рабочий executor)
has "$out" "владелец должен увидеть лидов" "исполнителю на первой ступени отказано с объяснением"
has "$out" "hub launch-request" "отказ называет команду, которой просят следующую ступень"
hasnt "$(as $O $OO $HUB who)" "^Рабочий" "отказ не оставил записи агента"
out=$(as $O $OO $HUB charter set '{"short":"Запуск","settings":{"launch_stage":"all"}}' 2>&1 || true)
has "$out" "настройка владельца" "оркестратор не может сам открыть ступень"
out=$(as $O $OO $HUB charter set '{"settings":{"agents_limit":40,"provisional_limit":9}}' 2>&1 || true)
has "$out" "настройка владельца" "оркестратор не может сам поднять потолок"
out=$(as $O $OO $HUB charter get)
has "$out" "agents_limit = 6 (умолчание)" "после отказа потолок прежний"
has "$out" "launch_stage = leads (умолчание)" "после отказа ступень прежняя"
has "$out" "provisional_limit = 5 (умолчание)" "отклонённый устав не записан и частично"
has "$(oset '{"launch_stage":"вся"}')" "leads — только лиды" "опечатка владельца в ступени отклонена"
has "$(oset '{"agents_limit":0}')" "целое число больше нуля" "негодный потолок владельца отклонён"
oset '{"agents_limit":3}' >/dev/null
has "$(newjoin ЛидБ lead)" "Ты — ЛидБ" "последнее место под потолком занято"
out=$(newjoin ЛидВ lead)
has "$out" "агентов уже 3, потолок 3" "сверх потолка отказано, числа названы"
has "$out" "только владелец через карточку решения" "отказ говорит, кто поднимает потолок"
has "$(newjoin Выжимки service)" "Ты — Выжимки" "служебный агент проходит при полном потолке"
has "$(as s-new-$SLUG l-new-$SLUG $HUB join --name ЛидБ --resume 2>&1 || true)" "Ты — ЛидБ" "новое воплощение проходит при полном потолке"
out=$(as $O $OO $HUB charter get)
has "$out" "agents_limit = 3 (задано владельцем)" "устав показывает, что потолок задал владелец"
has "$(as $O $OO $HUB charter set - <<<"$out")" "Устав обновлён" "ответ charter get принимается обратно и после правки владельца"
# retire команды у клиента нет: запись закрывает оркестратор через API.
curl -sS --noproxy '*' -X POST -H "authorization: Bearer $HUB_TOKEN" -H "x-hub-session: $O" "$HUB_URL/api/v1/agents/$(python3 -c 'import urllib.parse; print(urllib.parse.quote("ЛидБ"))')/retire" >/dev/null
eq "$(first)" "агентов 2 из 3, ступень: только лиды" "закрытая запись в счёт не идёт"
has "$(newjoin ЛидВ lead)" "Ты — ЛидВ" "на освободившееся место прошёл новый лид"
has "$(as s-back-$SLUG l-back-$SLUG $HUB join --name ЛидБ --resume 2>&1 || true)" "потолок 3" "закрытая запись не возвращается в обход потолка"

out=$(as "s-$(sid ЛидА)-$SLUG" "l-$(sid ЛидА)-$SLUG" $HUB launch-request "Хочу исполнителей" 2>&1 || true)
has "$out" "только оркестратор" "лид просить о запуске не может"
out=$(as $O $OO $HUB decision new "Запустить?" --kind yes --action launch 2>&1 || true)
has "$out" "hub launch-request" "обычной карточкой запуск не попросить"
out=$(as $O $OO $HUB launch-request "Мало" --limit 2 2>&1 || true)
has "$out" "меньше числа действующих агентов" "потолок ниже числа действующих агентов не попросить"
out=$(as $O $OO $HUB launch-request "То же" --limit 3 2>&1 || true)
has "$out" "ничего не изменит" "просьба о том же потолке отклонена"
out=$(as $O $OO $HUB launch-request "Лиды готовы, нужны исполнители на календарь и заказы" --stage all --limit 5)
has "$out" "Карточка решения DEC-001 создана" "просьба о запуске стала карточкой"
eq "$(bq "(lambda d: (d['kind'], d['action'], d['yesLabel'], d['irreversible'], d['short'], [(f['label'], f['value']) for f in d['facts']]))(dec('DEC-001'))")" \
   "('yes', 'launch', 'Разрешить', False, 'Запуск исполнителей и потолок 5', [('Сейчас агентов', '3 из 3'), ('Ступень', 'только лиды → все'), ('Потолок', '3 → 5')])" "доска: карточка обратима и называет, что откроется"
has "$(bq "dec('DEC-001')['context'].replace(chr(10), ' ')")" "нужны исполнители на календарь.*потолок агентов поднимется с 3 до 5" "в карточке и причина, и что именно откроется"
out=$(as $O $OO $HUB launch-request "Ещё раз" --limit 9 2>&1 || true)
has "$out" "DEC-001 уже ждёт владельца" "вторая просьба, пока первая ждёт, отклонена"
eq "$(first)" "агентов 3 из 3, ступень: только лиды" "сама просьба ничего не открывает"
has "$(newjoin Рабочий executor)" "первая ступень" "до ответа владельца исполнитель не проходит"
eq "$(jget "r['status'], r['handoff']" <<<"$(dapi DEC-001 approve)")" "('approved', 'executed')" "владелец разрешил, хаб исполнил сам"
eq "$(first)" "агентов 3 из 5, ступень: все" "утверждение поменяло ступень и потолок"
out=$(tool $O $OO)
has "$out" "Хаб уже открыл запуск.*ступень: все, потолок агентов: 5" "оркестратор узнал, что открыто"
has "$(newjoin Рабочий executor)" "Ты — Рабочий" "после разрешения исполнитель проходит"
# Место одно: проверка и запись нового агента идут под одним замком.
TMP=$(mktemp -d)
newjoin Гонка1 executor >"$TMP/r1" & newjoin Гонка2 executor >"$TMP/r2" & newjoin Гонка3 executor >"$TMP/r3" & wait
eq "$(cat "$TMP"/r[123] | grep -c "Ты — Гонка")" "1" "трое одновременно на последнее место: прошёл один"
rm -rf "$TMP"
out=$(as $O $OO $HUB launch-request "Ещё" --stage all 2>&1 || true)
has "$out" "уже открыта" "просить открытую ступень незачем"
eq "$(jget "r['rollback']" <<<"$(dapi DEC-001 rollback)")" "done" "владелец откатил разрешение, хаб исполнил сам"
eq "$(first)" "агентов 5 из 3, ступень: только лиды" "откат вернул прежние настройки, действующие агенты остались"
has "$(tool $O $OO)" "Владелец отменил разрешение DEC-001" "оркестратор узнал об откате"
as $O $OO $HUB launch-request "Нужен лид тестирования" --limit 8 >/dev/null
dapi DEC-002 approve >/dev/null
eq "$(first)" "агентов 5 из 8, ступень: только лиды" "просьба только о потолке ступень не открывает"
as $O $OO $HUB launch-request "По уставу хватит шести" --limit 6 >/dev/null
has "$(owner "$HUB_URL/api/owner/systems/$SLUG/decisions" | tr -d '\n')" "опустится с 8 до 6" "в карточке сказано, что потолок опустится"
dapi DEC-003 approve >/dev/null
eq "$(first)" "агентов 5 из 6, ступень: только лиды" "оркестратор может попросить потолок ниже, хаб его держит"
out=$(owner -X DELETE "$HUB_URL/api/owner/systems/$SLUG" -d "{\"confirm\":\"$SLUG\"}")
has "$out" "deleted" "вторая временная система удалена"

echo
echo "Пройдено: $PASS, упало: $FAIL"
[ "$FAIL" -eq 0 ]
