#!/usr/bin/env bash
# Демо-данные для проверки экранов глазами. Создаёт три системы.
#
# demo («Демо: бронирование») — обычный день: команда из одиннадцати агентов без лидов и двух служебных, временные
#   помощники, задачи во всех состояниях, решения всех видов с фактами и словами действий, ветки со спором
#   и вопросом владельцу, допущения (принятое, на переделке, «решил сам»), разделы агентов, очередь прогонов, лимит.
# demo-hard («Демо: трудный час») — то, что редко, но больно: трое ждут друг друга по кругу, цепочка ожидания
#   в четыре звена, прогон дольше обычного, выполненное решение с просьбой об откате, сообщение владельца
#   четырём адресатам, из которых один его ещё не получил. Команда матричная: три лида, у каждого исполнители.
# demo-empty («Демо: новая система») — один оркестратор и больше ничего: пустые состояния экранов.
#
# Всё содержимое создаётся клиентом kit/hub.py и изображением хуков, как в smoke.sh.
# Напрямую в базу идут только шаги со временем: они раздвигают его, чтобы день выглядел прожитым
# (кто когда работал, кто сколько ждёт), и не дают хабу снять «живые» прогоны очереди.
#
# Запуск: scripts/seed-demo.sh   (нужны работающий хаб, .env с HUB_OWNER_TOKEN и контейнер базы)
# Повторный запуск удаляет прежние демо-системы и собирает их заново.
# Отметка «последний просмотр» у владельца одна на все системы: сценарий ставит её на «4 часа назад».
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; . ./.env; set +a
export HUB_URL="${HUB_URL:-http://127.0.0.1:4901}"
HUB="python3 kit/hub.py"
# Система, с которой сейчас работает сценарий: короткое имя, приставка сессий и имя машины для очереди прогонов.
# Машина у каждой демо-системы своя, чтобы не занимать очередь настоящей и друг друга.
SLUG=demo; PFX=demo; STAND=demo-stand
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
trap 'echo "Сбой на строке $LINENO" >&2' ERR
: > "$TMP/summaries"; : > "$TMP/stamps"

owner()  { curl -sS --noproxy '*' -H "authorization: Bearer $HUB_OWNER_TOKEN" -H 'content-type: application/json' "$@"; }
sysapi() { local path=$1; shift; owner "$HUB_URL/api/owner/systems/$SLUG/$path" "$@"; }
field()  { python3 -c 'import json,sys; print(json.load(sys.stdin)[sys.argv[1]])' "$1"; }
jstr()   { python3 -c 'import json,sys; print(json.dumps(sys.argv[1], ensure_ascii=False))' "$1"; }
num()    { sed -E 's/^[^#]*#([0-9]+).*/\1/' <<<"$1" | head -1; }
key()    { grep -o 'DEC-[0-9]*' <<<"$1" | head -1; }

# Сессия агента: agent <короткое имя> команда hub.py...
agent()  { local who=$1; shift; CLAUDE_CODE_SESSION_ID="$PFX-$who" CLAUDE_CODE_HOST_SESSION_ID="local_$PFX-$who" HUB_HOST=$STAND $HUB "$@"; }
# Хук сессии: hookev <короткое имя> <событие> [хвост JSON]
hookev() { local who=$1 name=$2 extra=${3:-}; printf '{"hook_event_name":"%s","session_id":"%s-%s"%s}' "$name" "$PFX" "$who" "$extra" | agent "$who" hook; }
tool()   { local who; for who in "$@"; do hookev "$who" PostToolUse ',"tool_name":"Bash"' >/dev/null; done; }
skill()  { local who=$1 s; shift; for s in "$@"; do hookev "$who" PreToolUse ",\"tool_name\":\"Skill\",\"tool_input\":{\"skill\":\"$s\"}" >/dev/null; done; }
join()   { local who=$1; shift; hookev "$who" SessionStart ',"source":"startup"' >/dev/null; agent "$who" join "$@" >/dev/null; }
# Сообщение: say <кто> аргументы «hub say». Номер остаётся в MSG.
say()    { local who=$1; shift; MSG=$(num "$(agent "$who" say "$@")"); }
# Длинное сообщение с готовой выжимкой: sayl <кто> "<выжимка>" аргументы «hub say».
sayl()   { local who=$1 sum=$2; shift 2; say "$who" "$@"; printf '%s\t%s\n' "$MSG" "$sum" >> "$TMP/summaries"; }
# Все сообщения, появившиеся с прошлой отметки, получат время «столько минут назад».
stamp()  { printf '%s %s\n' "$(sysapi 'feed?limit=1' | python3 -c 'import json,sys; r=json.load(sys.stdin); print(r[0]["id"] if r else 0)')" "$1" >> "$TMP/stamps"; }
# Отметка проверки: check <кто> <задача> <номер по порядку> <passed|failed> "<доказательство>"
check()  { local who=$1 k=$2 n=$3 state=$4 proof=$5 id
           id=$(agent orc task show "$k" | sed -n 's/^  проверка \([0-9]*\).*/\1/p' | sed -n "${n}p")
           agent "$who" task check "$k" "$id" "$state" --evidence "$proof" >/dev/null; }
task()   { local who=$1; shift; agent "$who" task "$@" >/dev/null; }
# Помощник: sub <кто> <номер> <тип> "<название>" "<поручение>" [скилл]
substart() { local who=$1 id=$2 type=$3 name=$4 brief=$5 sk=${6:-}
             hookev "$who" PreToolUse ",\"tool_name\":\"Agent\",\"tool_input\":{\"description\":$(jstr "$name"),\"prompt\":$(jstr "$brief")}" >/dev/null
             hookev "$who" SubagentStart ",\"agent_id\":\"$id\",\"agent_type\":\"$type\"" >/dev/null
             [ -z "$sk" ] || hookev "$who" PreToolUse ",\"agent_id\":\"$id\",\"agent_type\":\"$type\",\"tool_name\":\"Skill\",\"tool_input\":{\"skill\":\"$sk\"}" >/dev/null; }
substop()  { hookev "$1" SubagentStop ",\"agent_id\":\"$2\",\"agent_type\":\"$3\",\"last_assistant_message\":$(jstr "$4")" >/dev/null; }
# Действие владельца над решением: decide <ключ> <approve|return|undo|rollback> [тело]
decide()   { local body="${3:-}"; [ -n "$body" ] || body='{}'; sysapi "decisions/$1/$2" -X POST -d "$body" >/dev/null; }
# Запрос к API агентов без клиента: v1 <кто> аргументы curl. Нужен там, где клиент сам довёл бы дело до конца.
v1()       { local who=$1; shift; curl -sS --noproxy '*' -H "authorization: Bearer $HUB_TOKEN" -H "x-hub-session: $PFX-$who" -H 'content-type: application/json' "$@"; }
# Новая система, дальше сценарий работает с ней: newsys <короткое имя> "<название>" <приставка сессий> <машина>
newsys()   { SLUG=$1; PFX=$3; STAND=$4; : > "$TMP/summaries"; : > "$TMP/stamps"
             HUB_TOKEN=$(owner -X POST "$HUB_URL/api/owner/systems" -d "{\"slug\":\"$1\",\"name\":$(jstr "$2"),\"owner_name\":\"Олег\"}" | field token)
             [ -n "$HUB_TOKEN" ] || { echo "Система $1 не создана: проверь, что хаб запущен и ключ владельца верный." >&2; exit 1; }
             export HUB_TOKEN; }
# Владелец уже разрешил исполнителей и поднял потолок: без этого команда целиком себя не назовёт.
openup()   { sysapi settings -X POST -d '{"settings":{"launch_stage":"all","agents_limit":12}}' >/dev/null; }
# Сессия выжимок сдаёт выжимки всех длинных сообщений, которые есть на этот момент.
# Выжимка берётся из записанных sayl, а если её нет — это первая фраза сообщения.
summarize() { local prev="" text="" out
              while :; do
                if [ -n "$prev" ]; then out=$(agent sum next-summary --done "$prev" --text "$text" --max-wait 1)
                else out=$(agent sum next-summary --max-wait 1); fi
                prev=$(sed -n 's/^MESSAGE //p' <<<"$out")
                [ -n "$prev" ] || break
                text=$(awk -F'\t' -v id="$prev" '$1 == id { print $2 }' "$TMP/summaries")
                [ -n "$text" ] || text=$(python3 -c 'import re,sys; b=" ".join(sys.stdin.read().split("<<<",1)[1].rsplit(">>>",1)[0].split()); print(re.split(r"(?<=[.!?])\s", b)[0][:150])' <<<"$out")
              done; }
# Отметки времени сообщений строкой для SQL: (номер, минут назад), ...
stampvalues() { awk '{ printf "%s(%s, %s)", (NR > 1 ? ", " : ""), $1, $2 }' "$TMP/stamps"; }

echo "Прежние демо-системы"
for old in demo demo-hard demo-empty; do
  owner -X DELETE "$HUB_URL/api/owner/systems/$old" -d "{\"confirm\":\"$old\"}" >/dev/null 2>&1 || true
done

echo "Система demo: обычный день"
newsys demo "Демо: бронирование" demo demo-stand
openup

echo "Команда"
join orc   --name Диспетчер --role "Оркестратор" --kind orchestrator --skills loop,code-review
agent orc charter set '{
  "short": "Бронь",
  "sections": ["Заказы", "Календарь", "Цены", "Клиенты", "Залы", "Поиск", "Оплата", "Уведомления"],
  "actions": {
    "merge":  {"reversible": true,  "undo": "откат одной командой", "verb": "Влить", "doing": "вливает", "done": "Влито"},
    "deploy": {"reversible": true,  "undo": "вернуть прошлый выпуск — 5 минут", "verb": "Выложить", "doing": "выкладывает", "done": "Выложено"},
    "spawn":  {"reversible": true,  "undo": "остановить в любой момент", "verb": "Запустить", "doing": "запускает", "done": "Запущен"},
    "delete": {"reversible": false, "undo": "вернуть нельзя", "verb": "Удалить", "doing": "удаляет", "done": "Удалено"}
  },
  "quality": "Экран принимает не тот, кто его делал. Спеки своей функции обязательны.",
  "release": "Выпуск собирает оркестратор, выкладку разрешает владелец.",
  "settings": {"mute_after_min": 1440, "assume_approve_edits": 3, "provisional_limit": 5}
}' >/dev/null
join ring  --name Слушатель --role "Будит простаивающие сессии" --kind service --parent Диспетчер --inherit brief
join sum   --name Выжимки --role "Пишет выжимки сообщений" --kind service --parent Диспетчер --inherit brief
join cal   --name Календарь --role "Ведёт календарь и форму брони" --kind executor --parent Диспетчер --inherit brief --skills impeccable,emil-design-eng,animate
join price --name Цены --role "Ведёт цены, скидки и отмену" --kind executor --parent Диспетчер --inherit brief --skills impeccable,frontend-design
join cli   --name Клиенты --role "Ведёт карточку клиента и споры" --kind executor --parent Диспетчер --inherit fork --skills impeccable,unhappy-paths
join halls --name Залы --role "Ведёт залы, услуги и оборудование" --kind executor --parent Диспетчер --inherit brief --skills impeccable,emil-design-eng
join find  --name Поиск --role "Ведёт поиск и оформление на сайте" --kind executor --parent Диспетчер --inherit fork --skills impeccable,animate
join ana   --name Аналитик --role "Ведёт описание продукта" --kind executor --parent Диспетчер --inherit brief --skills brd-compare
join look  --name Дизайн-ревью --role "Смотрит экраны перед показом" --kind executor --parent Диспетчер --inherit fork --skills impeccable,frontend-design,dataviz
join imp   --name Импорт --role "Переносит старые заказы" --kind executor --parent Диспетчер --inherit brief --skills happy-path-audit
join foto  --name "Фото залов" --role "Готовит снимки залов для карточек" --kind executor --parent Залы --inherit fork --skills media-use
join rep   --name Отчёты --role "Считает загрузку залов" --kind executor --parent Диспетчер --inherit brief
agent ring wait-ring --max-wait 1 >/dev/null
agent sum next-summary --max-wait 1 >/dev/null
# Кто какие разделы ведёт: по ним агенты находят, кому писать напрямую. «Уведомления» пока никто не ведёт.
agent cal sections Календарь Заказы >/dev/null
agent price sections Цены Оплата >/dev/null
agent cli sections Клиенты >/dev/null
agent halls sections Залы >/dev/null
agent find sections Поиск >/dev/null
agent imp sections Заказы >/dev/null
agent foto sections Залы >/dev/null
skill orc loop code-review
skill cal impeccable emil-design-eng animate
skill price impeccable
skill cli impeccable unhappy-paths
skill halls impeccable emil-design-eng
skill find impeccable animate
skill ana brd-compare
skill look impeccable frontend-design
skill imp happy-path-audit
skill foto media-use

echo "Задачи"
task orc new "Общий статус заказа" --key T-104 --owner Календарь --goal "Статус одинаковый в календаре, карточке и списке." --check "Один источник для трёх экранов"
task orc new "Сбор за отмену" --key T-109 --owner Цены --goal "При поздней отмене клиент видит сбор до нажатия." \
  --check "Сумма видна до отмены" --check "Один расчёт на сервере и в браузере" --check "Спеки своей функции" --independent-check "Экран принят чужими глазами"
task orc new "Окно отмены со старым сбором" --key T-110 --owner Цены --goal "Старый вариант окна отмены." --independent-check "Экран принят чужими глазами"
task orc new "Право «Отмена без сбора»" --key T-112 --owner Цены --dep T-109 --goal "Сбор можно простить, и видно, кто это сделал." \
  --check "Без права кнопки нет" --check "В журнале видно, кто простил" --check "Один пример на сервере и в браузере"
task orc new "Поиск по заказам" --key T-113 --owner Поиск --goal "Найти заказ по телефону, имени или номеру." --check "Ответ быстрее 200 мс" --independent-check "Экран принят чужими глазами"
task orc new "Долг клиента в карточке" --key T-115 --owner Клиенты --dep T-112 --goal "В карточке видно, сколько клиент должен и за что." \
  --check "Сумма сходится с заказами" --check "Прощённый сбор не считается долгом"
task orc new "Группы оборудования" --key T-116 --owner Залы --goal "Стулья, свет и звук разложены по группам." \
  --independent-check "Экран принят чужими глазами" --check "Спеки своей функции" --check "Повторный прогон после правки"
task orc new "Повтор заказа" --key T-117 --owner Календарь --dep T-104 --goal "Повторить бронь на другой день за два нажатия." \
  --independent-check "Экран принят чужими глазами" --check "Конфликт времени виден до сохранения" --check "Клавиатура проходит всю форму"
task orc new "Оформление брони на сайте" --key T-118 --owner Поиск --dep T-104 --goal "Клиент заполняет форму и получает бронь. Если время заняли, он не теряет введённое." \
  --check "Форма заполняется без единого запроса" --independent-check "Экран принят чужими глазами" --check "Занятое время не теряет данные"
task orc new "Ревью экранов оборудования" --key T-119 --owner Дизайн-ревью --goal "Семь экранов оборудования удобны и ничего не съезжает на двух ширинах." --check "Список замечаний с местом и причиной"
task orc new "Описание оформления в вики" --key T-121 --owner Аналитик --dep T-118 --goal "Страница вики совпадает с тем, что работает." --check "Ссылки на страницы не битые"
task orc new "Напоминание за час до брони" --key T-122 --dep T-104 --goal "Клиент получает сообщение за час и может отменить бронь из него." --check "Сообщение уходит один раз"
task orc new "Выпуск 15" --key T-123 --owner Диспетчер --dep T-109 --dep T-113 --goal "Собрать готовые части, прогнать один раз и отдать на выкладку." \
  --check "Все части влиты без конфликтов" --check "Полный прогон" --check "Список изменений простыми словами"
task orc new "Импорт старых заказов" --key T-124 --owner Импорт --goal "4 800 заказов из старой системы видны в календаре без потерь." --check "Ни один заказ не потерян" --check "Повторный импорт не плодит копии"
task orc new "Фото залов в карточке" --key T-125 --owner "Фото залов" --goal "У каждого зала есть три снимка одного размера." --check "Снимки не тяжелее 300 КБ"
task orc new "Отчёт по загрузке залов" --key T-126 --owner Отчёты --goal "Владелец видит, какие залы стоят пустыми по дням недели." --check "Цифры сходятся с календарём"

# Утро, до ухода владельца: готово и выпущено.
task cal status T-104 RUNNING
check cal T-104 1 passed "Проверено на 9 статусах: календарь, карточка и список берут статус из одного места."
task cal status T-104 ACCEPTED
agent orc release "Выпуск 13" T-104 >/dev/null
task orc status T-122 READY
task price status T-110 STALE --note "Заменена задачей T-109: сбор теперь считается до нажатия."
task price status T-109 RUNNING
task find status T-113 RUNNING
task halls status T-116 RUNNING
task cal status T-117 RUNNING
task find status T-118 RUNNING
task look status T-119 RUNNING
task imp status T-124 RUNNING
task foto status T-125 RUNNING
task rep status T-126 RUNNING
sayl orc "План на день: выпуск 15 из четырёх частей, сначала сбор за отмену и поиск по заказам." --title "План на день" \
  --to Календарь --to Цены --to Залы --to Поиск \
  "План на сегодня. В выпуск 15 идут четыре части: сбор за отмену, поиск по заказам, группы оборудования и повтор заказа. Первыми сдаём сбор за отмену и поиск, они почти готовы. Экраны принимает Дизайн-ревью, а не тот, кто их делал. Тяжёлые прогоны только через очередь. Вопросы владельцу оформляем карточками, в чат ему не пишем."
tool cal price halls find
stamp 640

echo "Владелец отошёл: дальше то, что он пропустил"
LEFT=$(python3 -c 'import datetime; print((datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(minutes=250)).isoformat())')
owner -X POST "$HUB_URL/api/owner/seen" -d "{\"last_event_id\":$(owner "$HUB_URL/api/owner/board" | field lastEventId),\"at\":\"$LEFT\"}" >/dev/null

# Спор про занятое время в ветке задачи T-118.
sayl find "Если зал заняли во время оформления, предлагает сразу показать свободный зал того же объекта." --task T-118 --to Диспетчер --type proposal \
  "Проверил путь на стенде: клиент заполняет форму две-три минуты, и если за это время время забирают, сервер отвечает отказом на последнем шаге. Сейчас мы просто возвращаем в поиск. Предлагаю не выбрасывать человека: берём соседний зал того же объекта на те же часы, показываем разницу в цене и сохраняем имя, телефон и состав."
PROPOSAL=$MSG; stamp 232
sayl orc "Спрашивает, можно ли держать время 10 минут, пока клиент заполняет форму." --task T-118 --to Календарь --type question \
  "Вопрос по твоей части: сможем ли мы удерживать время на 10 минут с начала оформления? Нужны последствия для календаря и сколько это работы. Если удержание возможно, вариант с соседним залом может не понадобиться, и форма останется проще."
ASKCAL=$MSG; stamp 226
tool cal find
sayl cal "Против удержания: вечером часть времени будет стоять закрытой зря, а в базе нужна новая запись." --reply-to $ASKCAL --to Диспетчер --to Поиск --type objection \
  --because "по данным учебного стенда оформление бросают в 3 случаях из 10, и каждое брошенное держало бы зал закрытым 10 минут в самые занятые часы" \
  "Держать время нельзя. Вечером залы будут стоять закрытыми зря: человек открыл форму и ушёл, а время десять минут никому не продаётся. Кроме того, удержание — это новая запись в базе и правка проверки пересечений, два дня работы и риск для уже принятого статуса заказа из T-104."
OBJECTION=$MSG; stamp 219
tool orc find
sayl find "Согласен не держать время, но тогда соседний зал обязателен: иначе клиент теряет заполненную форму." --reply-to $OBJECTION --to Календарь --to Диспетчер \
  "С удержанием согласен, не настаиваю. Но тогда вариант с соседним залом обязателен: без него клиент, у которого забрали время, теряет всё заполненное и начинает подбор заново. Это полдня работы на моей стороне, календарь трогать не придётся."
stamp 212
say orc --reply-to $OBJECTION --to Календарь --to Поиск --type result "Итог: время не держим. Если зал заняли, предлагаем соседний зал того же объекта. Поиск доделывает по этому варианту в T-118."
stamp 206
tool cal find orc

# Сбор за отмену принят. Право «Отмена без сбора» упирается в вопрос владельцу.
check price T-109 1 passed "Снимок окна отмены: сумма сбора стоит над кнопкой, build 212."
check price T-109 2 passed "server/api/examples/cancellation-fee: 14 примеров, расхождений нет."
check price T-109 3 passed "Прошло 3 из 3, 2 минуты, прогон в очереди хаба."
check look T-109 4 passed "Принят со второго круга: кнопка больше не уезжает под клавиатуру."
task price status T-109 ACCEPTED
task price status T-112 RUNNING
substart price sub-fee general-purpose "Сверка примеров" "Сверить расчёт сбора на сервере и в браузере по 14 примерам и вернуть список расхождений"
substop price sub-fee general-purpose "Нашлось одно расхождение: сервер округляет копейки вниз, браузер по обычным правилам. Остальные 13 примеров сходятся."
check price T-112 1 passed "Без права кнопки нет, сервер отвечает отказом. С правом кнопка есть. 2 спеки, 1 минута."
check price T-112 3 passed "14 примеров на сервере и в браузере, расхождений нет."
sayl price "Не может закончить право «Отмена без сбора»: не решено, кому его выдавать." --task T-112 --to Диспетчер --type blocker \
  "Не могу закончить право «Отмена без сбора». Сбор за позднюю отмену уже считается, осталось решить, кто может его простить: только владелец, все управляющие или те, кому владелец выдал право. От этого зависит и журнал, и карточка клиента у Клиентов. Сам выбрать не могу: это про деньги."
BLOCKER=$MSG; stamp 190
tool orc
say orc --reply-to $BLOCKER "Оформляй карточку владельцу с тремя вариантами, задачу ставь на паузу. Клиентам скажу, что долг в карточке ждёт тебя."
stamp 186
tool price
cat > "$TMP/d1.json" <<CARD
{"kind": "ask", "question": "Кому можно отменить бронь без сбора?", "short": "Отмена без сбора",
 "context": "Сбор за позднюю отмену уже считается. Иногда его надо простить: клиент постоянный или зал подвёл сам.",
 "if_silent": "Пока вы не ответили, без сбора не отменяет никто.", "task": "T-112", "message": $BLOCKER, "recommendation": "C",
 "options": [
  {"title": "Только владельцу", "pros": ["Деньги под полным контролем"], "cons": ["По вечерам и в выходные простить сбор некому"], "cost": "1 час", "undo": "можно поменять потом", "against": ["Клиенты"]},
  {"title": "Владельцу и всем управляющим", "pros": ["Решается на месте"], "cons": ["Нельзя забрать право у одного человека"], "cost": "1 час", "undo": "можно поменять потом", "against": ["Цены", "Диспетчер"]},
  {"title": "Тем, кому владелец выдал это право", "pros": ["Владелец сам решает, кому доверяет", "Видно, кто и когда простил сбор"], "cons": ["Одна новая галочка в правах"], "cost": "3 часа", "undo": "можно поменять потом"}],
 "blocks": [{"task": "T-112", "note": "Делает право по выбранному варианту"}]}
CARD
D_FEE=$(key "$(agent price decision new --json "@$TMP/d1.json")")
task price status T-112 BLOCKED --on Олег --reason "кому можно отменять без сбора"
cat > "$TMP/d6.json" <<CARD
{"kind": "ask", "question": "Копейки в сборе за отмену: в какую сторону округлять?", "short": "Копейки в сборе — вниз",
 "context": "Сервер и браузер округляли по-разному, и сумма расходилась на рубль. Оркестратор выбрал сам, чтобы не держать задачу.",
 "if_silent": "На этом уже держится принятый «Сбор за отмену».", "task": "T-109", "provisional": "A",
 "options": [
  {"title": "Округлять вниз, в пользу клиента", "pros": ["Спорить не о чем: берём не больше, чем обещали"], "cost": "уже сделано"},
  {"title": "Округлять по обычным правилам", "cons": ["Иногда берём на рубль больше, чем видно в условиях"], "cost": "15 минут"}]}
CARD
D_ROUND=$(key "$(agent orc decision new --json "@$TMP/d6.json")")

# Открытый вопрос владельцу прямо в чате.
sayl find "Спрашивает владельца, показывать ли «оплату на месте» залам, которые её не принимают." --to Олег --type question --title "Оплата на месте" \
  "Вопрос по оформлению, без которого не могу закрыть форму: у части залов владелец площадки не принимает оплату на месте, только заранее. Сейчас способ оплаты показан всем одинаково. Показывать «оплату на месте» только там, где её принимают, или оставить всем и разбираться с площадкой после брони?"
stamp 168

# Повтор заказа: временный помощник принял экран, вопрос владельцу о границе повтора.
substart cal sub-review screen-review "Проверка экрана" "Открыть форму повтора и сравнить с образцами на двух ширинах, вынести решение: принят или вернуть" web-design-guidelines
substop cal sub-review screen-review "Экран принят. Одно замечание после выпуска: подпись «Повторять до» сделать короче, на 1024 она переносится на вторую строку."
check look T-117 3 passed "Принят помощником и мной, снимки на 1440 и 1024 в build 214."
check cal T-117 2 passed "Tab: 14 остановок, порядок верный. Esc закрывает список, а не форму."
cat > "$TMP/d2.json" <<CARD
{"kind": "ask", "question": "На сколько вперёд можно повторить заказ?", "short": "Граница повтора заказа",
 "context": "Расписание залов открыто на 60 дней. Повтор «каждую неделю» без границы создаёт брони дальше, чем площадка знает свои часы.",
 "if_silent": "Пока вы не ответили, повтор ограничен 60 днями.", "task": "T-117", "recommendation": "A",
 "options": [
  {"title": "Не дальше открытого расписания, 60 дней", "pros": ["Каждая бронь проверена по настоящим часам"], "cons": ["Годовой абонемент придётся продлевать"], "cost": "уже сделано", "undo": "можно поменять потом"},
  {"title": "До года, дальние брони помечать «ждёт расписания»", "pros": ["Абонемент оформляется один раз"], "cons": ["Новый статус заказа", "Часть броней потом придётся двигать"], "cost": "2 дня", "undo": "вернуть дорого"}],
 "blocks": [{"task": "T-117", "note": "Закрывает проверку «Конфликт времени виден до сохранения»"}]}
CARD
D_REPEAT=$(key "$(agent cal decision new --json "@$TMP/d2.json")")
substart cal sub-grep Explore "Поиск по коду" "Найти все места, где ещё вызывают старую форму брони, и вернуть список файлов"

# «Достаточно да»: исполнитель для снимков уже запущен, выпуск 14 ждёт выкладки.
D_SPAWN=$(key "$(agent orc decision new "Запустить отдельного исполнителя на фото залов?" --kind yes --action spawn --yes-label "Запустить" --short "Исполнитель на фото залов" \
  --task T-125 --context "Снимков 96, Залы заняты оборудованием. Отдельный исполнитель закончит за вечер, недельного лимита уйдёт около 1 %." --if-silent "Фото залов не начаты." \
  --fact "Снимков=96" --fact "Лимит=около 1 % недели")")
decide "$D_SPAWN" approve
tool orc
agent orc decision done "$D_SPAWN" >/dev/null
check find T-113 1 passed "95 % ответов: 84 мс на 20 000 заказов."
check look T-113 2 passed "Принят: подсветка совпадения видна в обеих темах."
task find status T-113 ACCEPTED
D_DEPLOY=$(key "$(agent orc decision new "Выложить выпуск 14 на сервер?" --kind yes --action deploy --yes-label "Выложить" --short "Выложить выпуск 14" --task T-113 \
  --context "Внутри поиск по заказам и четыре мелких исправления. Полный прогон прошёл: 212 из 212 за 26 минут." --if-silent "Выпуск 14 собран и лежит." \
  --fact "Выпуск=14" --fact "Полный прогон=212 из 212" --fact "Длился=26 минут")")
task orc status T-123 RUNNING

echo "Допущения"
agent halls assume "Фото в карточке зала режем до 4:3, как в макете" --task T-116 --touch "Залы:touch" >/dev/null
agent cal assume "Подпись «Повторять до» берём из макета без сокращения" --task T-117 --touch "Календарь:touch" >/dev/null
agent halls assume "Группы оборудования сортируем по алфавиту, а не по порядку добавления" --task T-116 --touch "Залы:edit" --touch "Поиск:touch" >/dev/null
out=$(agent imp assume "У заказа одна активность на зал: вторую услугу на то же время при импорте не переносим" --task T-124 --touch "Заказы:rework" --touch "Календарь:edit")
D_ASSUME=$(key "$out")
# Эти два владелец позже отправит на переделку: первое оркестратор успеет получить, второе ещё нет.
A_NEAR=$(num "$(agent find assume "Соседний зал предлагаем только из того же объекта, другие адреса не показываем" --task T-118 --touch "Поиск:edit" --touch "Залы:touch")")
A_HALL=$(num "$(agent price assume "Если бронь отменил сам зал, сбор с клиента не берём" --task T-109 --touch "Цены:touch")")
FIRST_ASSUMPTION=$(agent orc assumptions | tail -1 | sed -E 's/^#([0-9]+).*/\1/')
sysapi assumptions/review -X POST -d "{\"ids\":[$FIRST_ASSUMPTION],\"verdict\":\"ok\"}" >/dev/null
stamp 96

echo "Задачи стоят, проверки падают"
check cli T-115 1 passed "Сверено 40 клиентов, расхождений нет."
task cli status T-115 BLOCKED --on Цены --reason "право «Отмена без сбора»: без него неясно, считать ли прощённый сбор долгом"
check look T-116 3 passed "Принят, сетка групп не разъезжается на 1024."
check halls T-116 1 failed "Прошло 2 из 3. Упала «Группа без вещей не показывается»: ожидали 0 групп, пришла 1."
task halls status T-116 REVIEW
check find T-118 1 passed "Запросов при заполнении: 0. Полей 6, прогон 38 секунд."
check look T-118 3 failed "Вернули: кнопка «Забронировать» уезжает под клавиатуру, сумма обновляется позже, чем выбор услуги."
D_MERGE=$(key "$(agent orc decision new "Влить «Сбор за отмену» в основную ветку?" --kind yes --action merge --yes-label "Влить" --short "Влить «Сбор за отмену»" --task T-109 \
  --context "Проверки пройдены 4 из 4. Код выпуска не меняется, пока вы не разрешите выкладку." --if-silent "Сбор за отмену принят, но лежит в своей ветке." \
  --fact "Ветка=cancel-with-fee" --fact "Коммит=718f188a" --fact "Проверки=4 из 4")")
cat > "$TMP/d7.json" <<CARD
{"kind": "ask", "question": "Напоминание за час до брони: берём в выпуск 15 или нет?", "short": "Напоминание не едет в 15-й",
 "context": "Часть не начата, а остальные четыре готовы или почти готовы.", "if_silent": "Выпуск 15 собирается без неё.", "task": "T-122", "provisional": "A",
 "options": [
  {"title": "Выпустить сегодня без напоминания", "pros": ["Четыре готовые части не лежат"], "cost": "так сейчас"},
  {"title": "Подождать напоминание", "cons": ["Выпуск уедет завтра к обеду"], "cost": "плюс сутки"}]}
CARD
D_REMIND=$(key "$(agent orc decision new --json "@$TMP/d7.json")")
say ana --to Поиск --type question --task T-121 "Какой вариант оформления войдёт в выпуск: с соседним залом или с возвратом в поиск? От этого зависит страница вики."
stamp 52
tool find
check look T-119 1 passed "Шесть замечаний: у каждого место, причина и снимок."
task look status T-119 REVIEW

echo "Выпуск 15 и ответ владельца"
sayl orc "Собирает выпуск 15: влиты 3 части из 5, идёт полный прогон, напоминание в выпуск не берёт." --task T-123 --to Олег \
  "Собираю выпуск 15. Влиты три части из пяти: поиск по заказам, сбор за отмену и общий статус. Группы оборудования вернулись с одной упавшей спекой, Залы правят. Напоминание за час в этот выпуск не беру, оно не начато. Полный прогон идёт в очереди, обычно он занимает 24 минуты."
RELEASE=$MSG; stamp 31
out=$(sysapi say -X POST -d "$(python3 -c 'import json,sys; print(json.dumps({"reply_to": int(sys.argv[1]), "text": sys.argv[2]}))' "$RELEASE" "Группы оборудования не ждём: если к концу прогона не починят, выпускаем без них. Рабочие папки пока не трогай.")")
sysapi assumptions/review -X POST -d "{\"ids\":[$A_NEAR],\"verdict\":\"redo\",\"note\":\"Если в том же объекте свободного зала нет, показывайте соседние адреса.\"}" >/dev/null
stamp 22
tool orc find
D_DELETE=$(key "$(agent orc decision new "Удалить 6 рабочих папок, где всё уже влито?" --kind yes --action delete --yes-label "Удалить 6 папок" --short "Удалить 6 рабочих папок" --task T-123 \
  --context "Ветки влиты, несохранённых правок нет, сессии закрыты. Освободится 11 ГБ." --if-silent "Папки лежат и занимают место." \
  --fact "Папки=order-status, equipment-gallery, cancel-with-fee и ещё 3" --fact "Освободится=11 ГБ")")
decide "$D_DEPLOY" approve '{"option":"yes"}'
tool orc

echo "Очередь прогонов"
agent orc heavy --label "Полный прогон" --note "209 из 209" -- true >/dev/null
agent halls heavy --label "Спеки оборудования" --note "прошло 3 из 3" -- true >/dev/null
agent price heavy --label "Спеки цен" --note "прошло 3 из 3" -- true >/dev/null
agent orc heavy --label "Полный прогон" --note "212 из 212" -- true >/dev/null
agent halls heavy --label "Спеки оборудования" --note "прошло 2 из 3, упала «Группа без вещей не показывается»" -- false >/dev/null || true
# Один прогон идёт и один ждёт. Клиент hub.py выполнил бы команду и освободил место,
# поэтому эти два места занимаем запросами к тому же API, которым пользуется клиент.
RUN_NOW=$(v1 orc -X POST "$HUB_URL/api/v1/heavy" -d '{"label":"Полный прогон","command":"pnpm test","host":"demo-stand","max_minutes":45}' | field id)
v1 orc "$HUB_URL/api/v1/heavy/$RUN_NOW/wait?wait=1" >/dev/null
RUN_NEXT=$(v1 halls -X POST "$HUB_URL/api/v1/heavy" -d '{"label":"Спеки оборудования","command":"pnpm test equipment","host":"demo-stand","max_minutes":15}' | field id)
v1 halls "$HUB_URL/api/v1/heavy/$RUN_NEXT/wait?wait=1" >/dev/null

echo "Чем заняты, лимит, выжимки"
agent orc now "Собирает выпуск 15: влиты 3 части из 5" >/dev/null
agent cal now "Переносит повтор заказа в новую форму" >/dev/null
agent price now "Стоит на праве «Отмена без сбора»" >/dev/null
agent cli now "Ждёт право, чтобы показать долг клиента" >/dev/null
agent halls now "Стоит в очереди прогонов, перед ней выпуск 15" >/dev/null
agent find now "Доделывает оформление с соседним залом" >/dev/null
agent ana now "Ждёт вариант оформления, чтобы описать его" >/dev/null
agent look now "Сдала замечания по оборудованию, новых экранов нет" >/dev/null
agent imp now "Остановил импорт: 1 900 заказов из 4 800, ждёт ответа про активности" >/dev/null
agent foto now "Режет снимки залов, готово 60 из 96" >/dev/null
agent rep now "Считает загрузку залов за 4 недели, готово 2" >/dev/null
RESETS=$(python3 -c 'import datetime; print((datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(days=2, hours=6)).isoformat())')
agent orc usage 63 --resets "$RESETS" >/dev/null
hookev look Stop >/dev/null

summarize
stamp 9
# Это сообщение остаётся без выжимки: на экране у него «готовится».
say foto --to Диспетчер --title "Снимки залов" \
  "Снимки залов: готово 60 из 96. У восьми залов исходники меньше нужного размера, растягивать их не стал, чтобы не было мыла. Могу взять для них по одному общему снимку объекта или оставить карточку с двумя фото вместо трёх. Пока оставил два, это видно в карточке, но ничего не ломает."
stamp 3
# Ответ владельца в пути: оркестратор его ещё не получил.
decide "$D_REPEAT" approve '{"option":"A","note":"Абонементы обсудим отдельно."}'
# Переделка, о которой оркестратор ещё не знает: владелец может её отменить.
sysapi assumptions/review -X POST -d "{\"ids\":[$A_HALL],\"verdict\":\"redo\"}" >/dev/null

echo "Время"
docker compose exec -T db psql -U hub -d hub -v ON_ERROR_STOP=1 -q <<SQL
select id as sid from systems where slug = '$SLUG' \gset

-- Когда агенты появились и когда последний раз писали «чем заняты».
with v(name, born_h) as (values
  ('Диспетчер', 96), ('Слушатель', 96), ('Выжимки', 96), ('Аналитик', 92), ('Календарь', 50), ('Цены', 50), ('Клиенты', 49),
  ('Залы', 48), ('Дизайн-ревью', 48), ('Отчёты', 50), ('Поиск', 30), ('Импорт', 7), ('Фото залов', 5))
update agents a set created_at = now() - make_interval(hours => v.born_h) from v where a.system_id = :sid and a.name = v.name;
with v(name, said_min) as (values
  ('Диспетчер', 3), ('Календарь', 5), ('Цены', 76), ('Клиенты', 80), ('Залы', 11), ('Дизайн-ревью', 44),
  ('Поиск', 3), ('Аналитик', 50), ('Отчёты', 1572), ('Импорт', 94), ('Фото залов', 4))
update incarnations i set doing_at = now() - make_interval(mins => v.said_min)
  from v join agents a on a.name = v.name and a.system_id = :sid where i.agent_id = a.id;
update incarnations i set started_at = a.created_at from agents a where i.agent_id = a.id and a.system_id = :sid;
-- Молчит: числится работающим, но событий от него нет дольше порога системы (сутки).
update incarnations i set last_seen_at = now() - interval '26 hours 10 minutes'
  from agents a where i.agent_id = a.id and a.system_id = :sid and a.name = 'Отчёты';
update incarnations i set last_stop_at = now() - interval '40 minutes'
  from agents a where i.agent_id = a.id and a.system_id = :sid and a.name = 'Дизайн-ревью';

-- Сообщения: каждая отметка сценария задаёт, сколько минут назад это было.
create temp table stamps (upto bigint, ago int);
insert into stamps values $(stampvalues);
update messages m set created_at = now() - make_interval(mins => s.ago) - make_interval(secs => 50 * (s.upto - m.id)::int)
  from (select upto, ago, lag(upto, 1, 0::bigint) over (order by upto) + 1 as first_id from stamps) s
 where m.system_id = :sid and m.id between s.first_id and s.upto;

-- Решения: когда спросили. Когда ответили, видно по сообщению с ответом.
with v(key, ago) as (values
  ('$D_FEE', 184), ('$D_ROUND', 178), ('$D_REPEAT', 150), ('$D_SPAWN', 140), ('$D_DEPLOY', 124),
  ('$D_ASSUME', 94), ('$D_MERGE', 76), ('$D_REMIND', 57), ('$D_DELETE', 18))
update decisions d set created_at = now() - make_interval(mins => v.ago) from v where d.system_id = :sid and d.key = v.key;
update decisions d set decided_at = now() - interval '128 minutes', executed_at = now() - interval '121 minutes' where d.system_id = :sid and d.key = '$D_SPAWN';
update messages m set created_at = now() - interval '128 minutes' from decisions d where d.system_id = :sid and d.key = '$D_SPAWN' and m.id = d.result_message_id;

-- Допущения, по порядку записи: когда записали и когда владелец разобрал.
with v(n, ago, reviewed) as (values (1, 300, 255), (2, 205, 0), (3, 118, 0), (4, 94, 0), (5, 88, 23), (6, 71, 0)),
     s as (select id, row_number() over (order by id) as n from assumptions where system_id = :sid)
update assumptions a set created_at = now() - make_interval(mins => v.ago),
       reviewed_at = case when a.reviewed_at is not null then now() - make_interval(mins => v.reviewed) end
  from s join v on v.n = s.n where a.id = s.id;
update messages m set created_at = a.created_at from assumptions a where a.system_id = :sid and m.id = a.message_id;

-- Время сообщений расставлено: по нему доставки, ответы, выжимки и время решений владельца.
update deliveries d set created_at = m.created_at,
       delivered_at = case when d.delivered_at is not null then least(now(), m.created_at + interval '70 seconds') end
  from messages m where d.message_id = m.id and m.system_id = :sid;
update messages m set answered_at = coalesce((select min(r.created_at) from messages r where r.reply_to = m.id), m.created_at + interval '5 minutes')
 where m.system_id = :sid and m.answered_at is not null;
update summaries s set ready_at = m.created_at + interval '40 seconds' from messages m where s.message_id = m.id and m.system_id = :sid and s.ready_at is not null;
update decisions d set decided_at = m.created_at from messages m where d.system_id = :sid and m.id = d.result_message_id and d.key <> '$D_SPAWN';

-- Задачи: журнал переходов, потом из него время самой задачи.
update task_log l set at = now() - interval '11 hours' from tasks t where l.task_id = t.id and t.system_id = :sid;
with v(key, st, ago) as (values
  ('T-104', 'RUNNING', 640), ('T-104', 'ACCEPTED', 560), ('T-110', 'STALE', 600), ('T-122', 'READY', 590),
  ('T-109', 'RUNNING', 630), ('T-109', 'ACCEPTED', 198), ('T-112', 'RUNNING', 196), ('T-112', 'BLOCKED', 184),
  ('T-113', 'RUNNING', 620), ('T-113', 'ACCEPTED', 127), ('T-115', 'BLOCKED', 80), ('T-116', 'RUNNING', 610), ('T-116', 'REVIEW', 44),
  ('T-117', 'RUNNING', 540), ('T-118', 'RUNNING', 520), ('T-119', 'RUNNING', 600), ('T-119', 'REVIEW', 45), ('T-123', 'RUNNING', 122),
  ('T-124', 'RUNNING', 410), ('T-125', 'RUNNING', 290), ('T-126', 'RUNNING', 1700))
update task_log l set at = now() - make_interval(mins => v.ago)
  from v join tasks t on t.key = v.key and t.system_id = :sid where l.task_id = t.id and l.to_status = v.st;
-- Задачи на переделку появились, когда владелец разобрал допущения.
update task_log l set at = s.reviewed_at from tasks t join assumptions s on s.redo_task_id = t.id where l.task_id = t.id and t.system_id = :sid;
update tasks t set created_at = now() - interval '11 hours',
       updated_at = (select max(l.at) from task_log l where l.task_id = t.id) where t.system_id = :sid;
update tasks t set created_at = t.updated_at where t.system_id = :sid and t.key like 'REDO-%';
update tasks t set accepted_at = t.updated_at where t.system_id = :sid and t.accepted_at is not null;
update tasks t set released_at = now() - interval '9 hours' where t.system_id = :sid and t.released_at is not null;
update task_checks c set checked_at = greatest(t.updated_at - interval '9 minutes', now() - interval '11 hours')
  from tasks t where c.task_id = t.id and t.system_id = :sid and c.checked_at is not null;
update task_checks c set checked_at = now() - make_interval(mins => v.ago)
  from (values ('T-116', 'failed', 47), ('T-118', 'failed', 61), ('T-117', 'passed', 133), ('T-118', 'passed', 240), ('T-115', 'passed', 95)) v(key, st, ago)
  join tasks t on t.key = v.key and t.system_id = :sid where c.task_id = t.id and c.state = v.st;

-- Временные помощники.
with v(name, start_ago, end_ago) as (values ('Сверка примеров', 228, 193), ('Проверка экрана', 164, 133), ('Поиск по коду', 8, null))
update subagent_runs r set started_at = now() - make_interval(mins => v.start_ago),
       ended_at = case when v.end_ago is not null then now() - make_interval(mins => v.end_ago) end
  from v, incarnations i where r.incarnation_id = i.id and i.system_id = :sid and r.description = v.name;

-- Прогоны, по порядку постановки: начало, длительность, давно ли стоят в очереди.
with v(n, start_ago, minutes) as (values (1, 560, 22), (2, 300, 3), (3, 190, 2), (4, 161, 26), (5, 50, 3)),
     h as (select id, row_number() over (order by id) as n from heavy_runs where system_id = :sid)
update heavy_runs r set queued_at = now() - make_interval(mins => v.start_ago + 1), started_at = now() - make_interval(mins => v.start_ago),
       finished_at = now() - make_interval(mins => v.start_ago - v.minutes), heartbeat_at = now() - make_interval(mins => v.start_ago - v.minutes)
  from h join v on v.n = h.n where r.id = h.id;
-- Два «живых» прогона: клиента за ними нет, поэтому отметку жизни ставим далеко вперёд, иначе хаб снимет их как пропавшие.
update heavy_runs set queued_at = now() - interval '14 minutes', started_at = now() - interval '14 minutes', heartbeat_at = now() + interval '60 days' where id = $RUN_NOW;
update heavy_runs set queued_at = now() - interval '11 minutes', heartbeat_at = now() + interval '60 days' where id = $RUN_NEXT;
update usage_reports set at = now() - interval '25 minutes' where system_id = :sid;

-- День агентов: когда работали и когда простаивали. Настоящие события сессий заменяем расписанием дня.
delete from events where system_id = :sid and kind in ('agent_state', 'agent_joined');
insert into events (system_id, kind, ref, at)
  select :sid, 'agent_joined', jsonb_build_object('agent', a.id), a.created_at from agents a where a.system_id = :sid and a.kind <> 'owner' order by a.created_at;
insert into events (system_id, kind, ref, at)
  select :sid, 'agent_state', jsonb_build_object('agent', a.id, 'state', v.state), now() - make_interval(mins => v.ago)
    from (values
      ('Диспетчер', 1500, 'idle'), ('Диспетчер', 665, 'working'), ('Диспетчер', 480, 'idle'), ('Диспетчер', 452, 'working'),
      ('Календарь', 1480, 'idle'), ('Календарь', 645, 'working'), ('Календарь', 365, 'idle'), ('Календарь', 330, 'working'),
      ('Цены', 1490, 'idle'), ('Цены', 650, 'working'),
      ('Клиенты', 1470, 'idle'), ('Клиенты', 600, 'working'), ('Клиенты', 340, 'idle'), ('Клиенты', 310, 'working'),
      ('Залы', 1460, 'idle'), ('Залы', 620, 'working'), ('Залы', 540, 'idle'), ('Залы', 515, 'working'),
      ('Поиск', 1450, 'idle'), ('Поиск', 630, 'working'),
      ('Аналитик', 1520, 'idle'), ('Аналитик', 660, 'working'), ('Аналитик', 560, 'idle'), ('Аналитик', 290, 'working'),
      ('Дизайн-ревью', 1500, 'idle'), ('Дизайн-ревью', 610, 'working'), ('Дизайн-ревью', 40, 'idle')
    ) v(name, ago, state) join agents a on a.system_id = :sid and a.name = v.name
   order by v.ago desc;

-- События для сводки «Что я пропустил?» получают время того, о чём они.
update events e set at = m.created_at from messages m where e.system_id = :sid and e.kind = 'message' and m.id = (e.ref->>'message')::bigint;
update events e set at = case when e.ref->>'status' in ('open', 'provisional') then d.created_at else coalesce(d.decided_at, d.created_at) end
  from decisions d where e.system_id = :sid and e.kind = 'decision' and d.id = (e.ref->>'decision')::int;
update events e set at = s.created_at from assumptions s where e.system_id = :sid and e.kind = 'assumption' and s.id = (e.ref->>'assumption')::bigint;
update events e set at = l.at from task_log l
 where e.system_id = :sid and e.kind = 'task' and e.ref ? 'from' and l.task_id = (e.ref->>'task')::int and l.to_status = e.ref->>'status';
update events e set at = c.checked_at from task_checks c
 where e.system_id = :sid and e.kind = 'task' and e.ref ? 'check' and c.id = (e.ref->>'check')::int and c.checked_at is not null;
update events e set at = t.released_at from tasks t where e.system_id = :sid and e.kind = 'release' and t.system_id = :sid and t.key = e.ref->'tasks'->>0;
update events e set at = h.finished_at from heavy_runs h
 where e.system_id = :sid and e.kind = 'heavy' and h.id = (e.ref->>'run')::bigint and h.finished_at is not null and e.ref->>'state' not in ('waiting', 'running');

SQL

# ---------------------------------------------------------------------------------------------------------
echo "Система demo-hard: трудный час"
db() { docker compose exec -T db psql -U hub -d hub -v ON_ERROR_STOP=1 -q; }
newsys demo-hard "Демо: трудный час" hard hard-stand
openup
join orc   --name Кладовщик --role "Оркестратор" --kind orchestrator --skills loop
# Круги ожидания хаб ищет раз в минуту. Здесь поиск сначала выключен и включается, когда круг собран:
# так в сообщении хаба стоят те сроки ожидания, которые нужны сценарию.
agent orc charter set '{
  "short": "Трудный час",
  "sections": ["Прайсы", "Товары", "Единицы", "Цены", "Поставщики", "Фото", "Витрина", "Остатки"],
  "actions": {
    "deploy": {"reversible": true,  "undo": "вернуть прошлую выкладку — 5 минут", "verb": "Выложить", "doing": "выкладывает", "done": "Выложено"},
    "delete": {"reversible": false, "undo": "вернуть нельзя", "verb": "Удалить", "doing": "удаляет", "done": "Удалено"}
  },
  "quality": "Каждый прайс сверяется с каталогом по 40 случайным позициям.",
  "settings": {"mute_after_min": 1440, "loop_check_sec": 86400}
}' >/dev/null
join ring  --name Слушатель --role "Будит простаивающие сессии" --kind service --parent Кладовщик --inherit brief
join sum   --name Выжимки --role "Пишет выжимки сообщений" --kind service --parent Кладовщик --inherit brief
# Три лида, у каждого свои исполнители: на карте «Связи» видна матрица.
join parse --name "Разбор прайсов" --role "Лид: прайсы, единицы и поставщики" --kind lead --parent Кладовщик --inherit brief --skills pdf
join goods --name Товары --role "Лид: карточка товара и цены" --kind lead --parent Кладовщик --inherit brief
join shop  --name Витрина --role "Лид: страница каталога" --kind lead --parent Кладовщик --inherit brief --skills impeccable
join unit  --name Единицы --role "Приводит штуки, метры и килограммы" --kind executor --parent "Разбор прайсов" --inherit fork
join vend  --name Поставщики --role "Ведёт договоры и условия поставки" --kind executor --parent "Разбор прайсов" --inherit brief
join price --name "Цены каталога" --role "Считает цены с наценкой" --kind executor --parent Товары --inherit brief
join dup   --name "Склейка дублей" --role "Сводит одинаковые товары в одну карточку" --kind executor --parent Товары --inherit fork
join foto  --name "Фото товаров" --role "Подбирает снимки к позициям" --kind executor --parent Витрина --inherit brief --skills media-use
join stock --name Остатки --role "Переносит остатки со склада" --kind executor --parent Витрина --inherit brief
join tidy  --name Вёрстка --role "Собирает страницу каталога по макету" --kind executor --parent Витрина --inherit fork
agent ring wait-ring --max-wait 1 >/dev/null
agent sum next-summary --max-wait 1 >/dev/null
agent parse sections Прайсы >/dev/null
agent goods sections Товары >/dev/null
agent unit sections Единицы >/dev/null
agent price sections Цены >/dev/null
agent vend sections Поставщики >/dev/null
agent dup sections Товары >/dev/null
agent foto sections Фото >/dev/null
agent shop sections Витрина >/dev/null
agent stock sections Остатки >/dev/null
skill orc loop
skill parse pdf
skill foto media-use
skill shop impeccable

task orc new "Выкладка прайса «Север»" --key KAT-20 --owner Кладовщик --goal "1 240 позиций поставщика «Север» видны на витрине с ценами." --check "Сверка 40 позиций с прайсом"
task orc new "Разбор прайса «Запад»" --key KAT-21 --owner "Разбор прайсов" --goal "310 позиций «Запада» разобраны из PDF в таблицу." --check "Ни одна строка прайса не потеряна"
task orc new "Карточка товара из прайса" --key KAT-22 --owner Товары --goal "Из строки прайса получается карточка с обязательными полями." --check "Обязательные поля заполнены у всех позиций"
task orc new "Справочник единиц измерения" --key KAT-23 --owner Единицы --goal "У каждого товара одна единица: штука, метр или килограмм." --check "Нет товаров с двумя единицами"
task orc new "Цены каталога с наценкой" --key KAT-24 --owner "Цены каталога" --goal "Цена на витрине считается из цены поставщика и наценки." --check "Сверка 40 цен вручную"
task orc new "Договоры поставщиков" --key KAT-25 --owner Поставщики --goal "У каждого поставщика записаны условия: договор, отсрочка, возврат." --check "У каждого прайса есть поставщик"
task orc new "Склейка дублей" --key KAT-26 --owner "Склейка дублей" --goal "Один товар от двух поставщиков — одна карточка." --check "Дублей по артикулу нет"
task orc new "Фото к товарам" --key KAT-27 --owner "Фото товаров" --goal "У каждой карточки есть снимок." --check "Снимки не тяжелее 300 КБ"
task orc new "Витрина каталога" --key KAT-28 --owner Витрина --goal "Страница каталога без пустых мест." --independent-check "Экран принят чужими глазами"
task orc new "Полная сверка каталога" --key KAT-29 --owner Кладовщик --goal "Каталог сходится с прайсами после выкладки." --check "Сверка прошла целиком"
task orc new "Перенос остатков со склада" --key KAT-30 --owner Остатки --goal "Остатки по складу видны в карточке товара." --check "Спеки остатков"

# Вчерашнее дело: прайс «Север» выложен. Сегодня владелец попросит его откатить.
task orc status KAT-20 RUNNING
check orc KAT-20 1 passed "Сверено 40 позиций из 40: названия, единицы и цены совпали с прайсом."
task orc status KAT-20 ACCEPTED
H_DEPLOY=$(key "$(agent orc decision new "Выложить прайс «Север» на витрину?" --kind yes --action deploy --yes-label "Выложить" --short "Выложить прайс «Север»" --task KAT-20 \
  --context "Прайс разобран и сверен. На витрине появятся 1 240 позиций, прежние цены «Севера» заменятся новыми." --if-silent "Прайс «Север» разобран и лежит." \
  --fact "Поставщик=Север" --fact "Позиций=1 240" --fact "Сверка=40 из 40")")
decide "$H_DEPLOY" approve '{"option":"yes"}'
tool orc
agent orc decision done "$H_DEPLOY" >/dev/null
stamp 58
task parse status KAT-21 RUNNING
task goods status KAT-22 RUNNING
task unit status KAT-23 RUNNING
task price status KAT-24 RUNNING
task vend status KAT-25 RUNNING
task dup status KAT-26 RUNNING
task foto status KAT-27 RUNNING
task shop status KAT-28 RUNNING
task stock status KAT-30 RUNNING
task orc status KAT-29 RUNNING

echo "  цепочка ожидания в четыре звена: Витрина → Фото товаров → Склейка дублей → Поставщики → владелец"
cat > "$TMP/h1.json" <<CARD
{"kind": "ask", "question": "Поставщик «Запад» прислал прайс без договора. Берём его товары в каталог?", "short": "Поставщик без договора",
 "context": "У «Запада» 310 позиций, цены ниже наших на 6 %. Договор обещают подписать на следующей неделе.",
 "if_silent": "Пока вы не ответили, товары «Запада» в каталог не попадают.", "task": "KAT-25", "recommendation": "B",
 "options": [
  {"title": "Берём сразу, договор догонит", "pros": ["Каталог полнее уже сегодня"], "cons": ["Без договора цены могут поменять в любой день"], "cost": "так можно уже сейчас", "undo": "позиции можно снять", "against": ["Поставщики", "Цены каталога"]},
  {"title": "Ждём договор", "pros": ["Цены и возврат закреплены"], "cons": ["310 позиций появятся через неделю"], "cost": "неделя ожидания", "undo": "можно поменять потом"}],
 "blocks": [{"task": "KAT-25", "note": "Заводит условия «Запада» по выбранному варианту"}]}
CARD
H_VEND=$(key "$(agent vend decision new --json "@$TMP/h1.json")")
task dup status KAT-26 BLOCKED --on Поставщики --reason "нужен список поставщиков с договорами: без него не понять, чья карточка главная"
sayl foto "Спрашивает, какие карточки останутся после склейки, чтобы не подбирать снимки к тем, что исчезнут." --task KAT-27 --to "Склейка дублей" --type question \
  "Какие карточки останутся после склейки дублей? У меня 140 товаров без снимков, и часть из них, похоже, дубли. Не хочу подбирать фото к карточкам, которые завтра исчезнут. Хватит списка артикулов, которые точно остаются."
stamp 33
tool dup
task shop status KAT-28 BLOCKED --on "Фото товаров" --reason "нет снимков для 140 товаров: на странице каталога пустые места"

echo "  круг ожидания: Разбор прайсов → Товары → Единицы → Разбор прайсов"
sayl parse "Спрашивает, какие поля товара обязательны: без этого не закончить разбор прайса «Запад»." --task KAT-21 --to Товары --type question \
  "Какие поля товара обязательны? В прайсе «Запад» у трети строк нет веса, а у части нет артикула. Мне надо понять, какие строки брать, а какие откладывать. Без этого разбор «Запада» закончить не могу."
Q_PARSE=$MSG; stamp 26
tool goods
task goods status KAT-22 BLOCKED --on Единицы --reason "нет справочника единиц: без него не сказать, какие поля товара обязательны"
sayl unit "Спрашивает, в чём цены в прайсе «Запад»: за штуку или за упаковку. От этого зависит справочник единиц." --task KAT-23 --to "Разбор прайсов" --type question \
  "В чём цены в прайсе «Запад»: за штуку или за упаковку? В самом прайсе этого не видно, а в разобранной таблице у половины строк стоит «уп.». Пока не знаю, справочник единиц не закрыть: одна и та же позиция получается и штукой, и упаковкой."
stamp 19
tool parse
# Круг замкнулся только что, а первые два звена держатся уже несколько минут: с этим хаб его и найдёт.
db <<SQL
update messages set created_at = now() - interval '7 minutes' where id = $Q_PARSE;
update tasks set updated_at = now() - interval '3 minutes' where key = 'KAT-22' and system_id = (select id from systems where slug = '$SLUG');
SQL
sysapi settings -X POST -d '{"settings":{"loop_check_sec":1}}' >/dev/null
LOOP_MSG=""
for _ in $(seq 1 30); do
  LOOP_MSG=$(sysapi 'feed?limit=5' | python3 -c 'import json,sys; print(next((m["id"] for m in json.load(sys.stdin) if m["from_name"] is None and "по кругу" in m["body"]), ""))')
  [ -z "$LOOP_MSG" ] || break
  sleep 1
done
sysapi settings -X POST -d '{"settings":{"loop_check_sec":60}}' >/dev/null
[ -n "$LOOP_MSG" ] || echo "  хаб не написал о круге за 30 секунд: сообщение появится позже, со сроками на тот момент" >&2
stamp 18
tool orc
task price status KAT-24 BLOCKED --on Товары --reason "карточки товаров не готовы: наценку считать не от чего"

echo "  сообщение владельца четырём адресатам, просьба об откате, очередь прогонов"
# Витрина ушла в простой раньше, чем владелец написал: она сообщение ещё не получила.
hookev shop Stop >/dev/null
out=$(sysapi say -X POST -d "$(python3 -c 'import json,sys; print(json.dumps({"to": ["Кладовщик", "Разбор прайсов", "Товары", "Витрина"], "title": "Прайс «Север»: цены без НДС", "text": sys.argv[1]}))' \
  "В прайсе «Север» цены стоят без НДС, а у остальных поставщиков с НДС. На витрине «Север» сейчас дешевле всех на 20 %, и это ошибка. Пока не разберёмся, новые позиции из этого прайса не берём и на витрину ничего не добавляем. Кладовщик, выкладку «Севера» прошу откатить.")")
printf '%s\t%s\n' "$(field id <<<"$out")" "Владелец: в прайсе «Север» цены без НДС, новые позиции из него не брать, выкладку откатить." >> "$TMP/summaries"
stamp 8
tool orc parse goods
decide "$H_DEPLOY" rollback
stamp 6
tool orc
say orc --to Олег --title "Откат «Севера»" "Откатываю выкладку «Севера»: вернётся прошлый прайс, это пять минут. Круг между Разбором прайсов, Товарами и Единицами разберу сразу после."
stamp 4
agent orc heavy --label "Полная сверка каталога" --note "сошлось 1 190 из 1 190" -- true >/dev/null
agent orc heavy --label "Полная сверка каталога" --note "сошлось 1 198 из 1 198" -- true >/dev/null
agent orc heavy --label "Полная сверка каталога" --note "сошлось 1 240 из 1 240" -- true >/dev/null
agent stock heavy --label "Спеки остатков" --note "прошло 6 из 6" -- true >/dev/null
# Сверка идёт уже вдвое дольше обычного, за ней стоят спеки остатков.
HRUN_NOW=$(v1 orc -X POST "$HUB_URL/api/v1/heavy" -d '{"label":"Полная сверка каталога","command":"pnpm verify catalog","host":"hard-stand","max_minutes":45}' | field id)
v1 orc "$HUB_URL/api/v1/heavy/$HRUN_NOW/wait?wait=1" >/dev/null
HRUN_NEXT=$(v1 stock -X POST "$HUB_URL/api/v1/heavy" -d '{"label":"Спеки остатков","command":"pnpm test stock","host":"hard-stand","max_minutes":15}' | field id)
v1 stock "$HUB_URL/api/v1/heavy/$HRUN_NEXT/wait?wait=1" >/dev/null

agent orc now "Откатывает выкладку «Севера», сверка каталога идёт вдвое дольше обычного" >/dev/null
agent parse now "Разбирает «Запад»: ждёт, какие поля товара обязательны" >/dev/null
agent goods now "Стоит без справочника единиц" >/dev/null
agent unit now "Ждёт, в чём цены в прайсе «Запад»" >/dev/null
agent price now "Ждёт карточки товаров, чтобы считать наценку" >/dev/null
agent vend now "Остановил условия «Запада» до ответа про договор" >/dev/null
agent dup now "Ждёт список поставщиков с договорами" >/dev/null
agent foto now "Ждёт, какие карточки останутся после склейки" >/dev/null
agent shop now "Собрала страницу каталога, 140 мест без снимков" >/dev/null
agent stock now "Стоит в очереди прогонов за сверкой каталога" >/dev/null
agent tidy now "Верстает карточку товара для страницы каталога" >/dev/null
summarize

db <<SQL
select id as sid from systems where slug = '$SLUG' \gset

with v(name, born_h) as (values
  ('Кладовщик', 30), ('Слушатель', 30), ('Выжимки', 30), ('Разбор прайсов', 9), ('Товары', 9), ('Единицы', 8),
  ('Цены каталога', 8), ('Поставщики', 7), ('Фото товаров', 7), ('Склейка дублей', 6), ('Витрина', 9), ('Остатки', 5), ('Вёрстка', 5))
update agents a set created_at = now() - make_interval(hours => v.born_h) from v where a.system_id = :sid and a.name = v.name;
with v(name, said_min) as (values
  ('Кладовщик', 4), ('Разбор прайсов', 26), ('Товары', 22), ('Единицы', 19), ('Цены каталога', 15), ('Поставщики', 41),
  ('Склейка дублей', 38), ('Фото товаров', 33), ('Витрина', 29), ('Остатки', 9), ('Вёрстка', 7))
update incarnations i set doing_at = now() - make_interval(mins => v.said_min)
  from v join agents a on a.name = v.name and a.system_id = :sid where i.agent_id = a.id;
update incarnations i set started_at = a.created_at from agents a where i.agent_id = a.id and a.system_id = :sid;
update incarnations i set last_stop_at = now() - interval '12 minutes'
  from agents a where i.agent_id = a.id and a.system_id = :sid and a.name = 'Витрина';

-- Сообщения: каждая отметка сценария задаёт, сколько минут назад это было.
create temp table stamps (upto bigint, ago int);
insert into stamps values $(stampvalues);
update messages m set created_at = now() - make_interval(mins => s.ago) - make_interval(secs => 50 * (s.upto - m.id)::int)
  from (select upto, ago, lag(upto, 1, 0::bigint) over (order by upto) + 1 as first_id from stamps) s
 where m.system_id = :sid and m.id between s.first_id and s.upto;
update deliveries d set created_at = m.created_at,
       delivered_at = case when d.delivered_at is not null then least(now(), m.created_at + interval '70 seconds') end
  from messages m where d.message_id = m.id and m.system_id = :sid;
update summaries s set ready_at = m.created_at + interval '40 seconds' from messages m where s.message_id = m.id and m.system_id = :sid and s.ready_at is not null;

-- Решения: когда спросили, когда ответили, когда выполнили и когда попросили откатить.
with v(key, ago) as (values ('$H_DEPLOY', 66), ('$H_VEND', 41))
update decisions d set created_at = now() - make_interval(mins => v.ago) from v where d.system_id = :sid and d.key = v.key;
update decisions d set decided_at = m.created_at from messages m where d.system_id = :sid and m.id = d.result_message_id;
update decisions d set executed_at = now() - interval '51 minutes' where d.system_id = :sid and d.key = '$H_DEPLOY';
update decisions d set rollback_asked_at = m.created_at from messages m where d.system_id = :sid and m.id = d.rollback_message_id;
update wait_loops w set noticed_at = m.created_at from messages m where w.system_id = :sid and m.id = w.message_id;

-- Задачи: журнал переходов, потом из него время самой задачи.
update task_log l set at = now() - interval '7 hours' from tasks t where l.task_id = t.id and t.system_id = :sid;
with v(key, st, ago) as (values
  ('KAT-20', 'RUNNING', 320), ('KAT-20', 'ACCEPTED', 70), ('KAT-21', 'RUNNING', 180), ('KAT-22', 'RUNNING', 170), ('KAT-22', 'BLOCKED', 22),
  ('KAT-23', 'RUNNING', 160), ('KAT-24', 'RUNNING', 150), ('KAT-24', 'BLOCKED', 15), ('KAT-25', 'RUNNING', 200),
  ('KAT-26', 'RUNNING', 190), ('KAT-26', 'BLOCKED', 38), ('KAT-27', 'RUNNING', 140), ('KAT-28', 'RUNNING', 130), ('KAT-28', 'BLOCKED', 29),
  ('KAT-29', 'RUNNING', 35), ('KAT-30', 'RUNNING', 120))
update task_log l set at = now() - make_interval(mins => v.ago)
  from v join tasks t on t.key = v.key and t.system_id = :sid where l.task_id = t.id and l.to_status = v.st;
update tasks t set created_at = now() - interval '7 hours',
       updated_at = (select max(l.at) from task_log l where l.task_id = t.id) where t.system_id = :sid;
update tasks t set accepted_at = t.updated_at where t.system_id = :sid and t.accepted_at is not null;
update task_checks c set checked_at = t.updated_at - interval '6 minutes'
  from tasks t where c.task_id = t.id and t.system_id = :sid and c.checked_at is not null;

-- Прогоны: три прошлые сверки шли 12–14 минут, нынешняя идёт 31-ю минуту и оборвётся на 45-й.
with v(n, start_ago, minutes) as (values (1, 1500, 12), (2, 430, 14), (3, 210, 13), (4, 95, 3)),
     h as (select id, row_number() over (order by id) as n from heavy_runs where system_id = :sid)
update heavy_runs r set queued_at = now() - make_interval(mins => v.start_ago + 1), started_at = now() - make_interval(mins => v.start_ago),
       finished_at = now() - make_interval(mins => v.start_ago - v.minutes), heartbeat_at = now() - make_interval(mins => v.start_ago - v.minutes)
  from h join v on v.n = h.n where r.id = h.id;
-- Два «живых» прогона: клиента за ними нет, поэтому отметку жизни ставим далеко вперёд, иначе хаб снимет их как пропавшие.
update heavy_runs set queued_at = now() - interval '31 minutes', started_at = now() - interval '31 minutes', heartbeat_at = now() + interval '60 days' where id = $HRUN_NOW;
update heavy_runs set queued_at = now() - interval '9 minutes', heartbeat_at = now() + interval '60 days' where id = $HRUN_NEXT;

-- День агентов: настоящие события сессий заменяем расписанием дня.
delete from events where system_id = :sid and kind in ('agent_state', 'agent_joined');
insert into events (system_id, kind, ref, at)
  select :sid, 'agent_joined', jsonb_build_object('agent', a.id), a.created_at from agents a where a.system_id = :sid and a.kind <> 'owner' order by a.created_at;
insert into events (system_id, kind, ref, at)
  select :sid, 'agent_state', jsonb_build_object('agent', a.id, 'state', v.state), now() - make_interval(mins => v.ago)
    from (values ('Кладовщик', 1560, 'idle'), ('Кладовщик', 560, 'working'), ('Витрина', 12, 'idle')) v(name, ago, state)
    join agents a on a.system_id = :sid and a.name = v.name
   order by v.ago desc;

-- События для сводки «Что я пропустил?» получают время того, о чём они.
update events e set at = m.created_at from messages m
 where e.system_id = :sid and e.kind in ('message', 'wait_loop') and m.id = (e.ref->>'message')::bigint;
update events e set at = case when e.ref->>'status' in ('open', 'provisional') then d.created_at else coalesce(d.decided_at, d.created_at) end
  from decisions d where e.system_id = :sid and e.kind = 'decision' and d.id = (e.ref->>'decision')::int;
update events e set at = l.at from task_log l
 where e.system_id = :sid and e.kind = 'task' and e.ref ? 'from' and l.task_id = (e.ref->>'task')::int and l.to_status = e.ref->>'status';
update events e set at = h.finished_at from heavy_runs h
 where e.system_id = :sid and e.kind = 'heavy' and h.id = (e.ref->>'run')::bigint and h.finished_at is not null and e.ref->>'state' not in ('waiting', 'running');

SQL

# ---------------------------------------------------------------------------------------------------------
echo "Система demo-empty: новая система"
newsys demo-empty "Демо: новая система" empty empty-stand
join orc --name Проводник --role "Оркестратор" --kind orchestrator
agent orc charter set '{"short": "Новая"}' >/dev/null
db <<SQL
select id as sid from systems where slug = '$SLUG' \gset
update agents set created_at = now() - interval '12 minutes' where system_id = :sid and kind <> 'owner';
update incarnations i set started_at = a.created_at from agents a where i.agent_id = a.id and a.system_id = :sid;
update events set at = now() - interval '12 minutes' where system_id = :sid;
SQL

echo
owner "$HUB_URL/api/owner/board" | python3 -c '
import collections, json, sys
b = json.load(sys.stdin)
print("Демо-системы готовы: http://127.0.0.1:4901")
for system in b["systems"]:
    if not system["id"].startswith("demo"): continue
    S = system["id"]
    mine = lambda xs: [x for x in xs if x["system"] == S]
    agents = mine(b["agents"])
    names = {a["id"]: a["name"] for a in agents}
    names.update({"you": "владельца", "queue": "очередь прогонов"})
    print()
    print("%s — %s (коротко «%s»)" % (S, system["name"], system["short"]))
    print("  агентов %d, из них временных помощников %d" % (len(agents), sum(a["kind"] == "sub" for a in agents)))
    for a in agents:
        if a["kind"] == "sub": continue
        wait = " → ждёт %s: %s" % (names.get(a["wait"]["to"], a["wait"]["to"]), a["wait"]["why"]) if a["wait"] else ""
        asks = " · вопросов владельцу: %d" % len(a["asks"]) if a["asks"] else ""
        sections = " · ведёт: %s" % ", ".join(a["sections"]) if a["sections"] else ""
        print("    %-15s %-5s%s%s%s" % (a["name"], a["state"], wait, asks, sections))
    print("  задачи:", dict(collections.Counter(t["status"] for t in mine(b["tasks"]))))
    print("  решения:", ", ".join("%s %s/%s/%s%s%s%s" % (
        d["key"], d["kind"], d["status"], d["handoff"], " необратимо" if d["irreversible"] else "",
        " откат:%s" % d["rollback"] if d["rollback"] else "", " фактов:%d" % len(d["facts"]) if d["facts"] else "") for d in mine(b["decisions"])) or "нет")
    messages = [m for t in mine(b["threads"]) for m in t["messages"]]
    print("  веток %d, сообщений %d, без выжимки %d, споров %d, «решил сам» %d" % (
        len(mine(b["threads"])), len(messages), sum(m["summaryState"] == "pending" for m in messages),
        sum(bool(t["dispute"]) for t in mine(b["threads"])), sum(m["assumption"] is not None for m in messages)))
    for m in messages:
        if m["from"] == "you" and len(m["delivery"]) > 2:
            late = [names.get(d["to"], d["to"]) for d in m["delivery"] if d["state"] == "pending"]
            print("  сообщение владельца #%d: доставлено %d из %d, ещё не получили: %s" % (
                m["id"], sum(d["state"] == "delivered" for d in m["delivery"]), len(m["delivery"]), ", ".join(late) or "—"))
    hub = [m for m in messages if m["from"] is None and "по кругу" in m["body"]]
    if hub: print("  хаб о круге ожидания:", hub[-1]["body"][:230] + "…")
    print("  допущения:", ", ".join("#%d %s/%s%s" % (a["id"], a["level"], a["status"], " можно вернуть" if a["undoable"] else "") for a in mine(b["assumptions"])) or "нет")
    print("  очередь:", ["%s %s, обычно %s мин" % (q["label"], q["state"], q["typicalMin"]) for q in mine(b["queue"])], "завершённых прогонов:", len(mine(b["runs"])))
    print("  событий с последнего просмотра:", dict(collections.Counter(e["kind"] for e in mine(b["events"]))))
print()
print("лимит:", b["limit"])
'
