#!/usr/bin/env python3
"""Клиент хаба агентов. Один файл, только стандартная библиотека.

Два режима:
  hub.py hook            вызывается хуками Claude Code, читает событие из stdin;
  hub.py <команда> ...   команды агента: join, say, cancel, task, decision, assume, assume-withdraw, checkpoint, sections, wait-owner, launch-request, heavy, light и другие.

Хук никогда не мешает работе: при любом сбое он молча завершается с кодом 0.
"""
import argparse
import json
import os
import re
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
HOOK_TIMEOUT = 2.5
# После сбоя связи хук не трогает хаб это число секунд, чтобы не тормозить каждый вызов инструмента.
BREAKER_SEC = 30


class HubError(Exception):
    pass


class HubDown(HubError):
    """Хаб не отвечает: его перезапускают или он упал. Отличаем от отказа, который хаб дал сам."""


# ---------- настройки ----------

def find_up(start, name):
    """Ищет .claude/hub/<name> в папке и выше. Нужен для рабочих деревьев git внутри проекта."""
    d = os.path.abspath(start)
    while True:
        p = os.path.join(d, '.claude', 'hub', name)
        if os.path.isfile(p):
            return p
        parent = os.path.dirname(d)
        if parent == d:
            return None
        d = parent


def load_json(path):
    if not path:
        return {}
    try:
        with open(path, encoding='utf-8') as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def config():
    starts = [os.environ.get('CLAUDE_PROJECT_DIR') or '', os.getcwd(), os.path.dirname(os.path.dirname(HERE))]
    conf, local = {}, {}
    for s in starts:
        if s and not conf:
            conf = load_json(find_up(s, 'hub.json'))
        if s and not local:
            local = load_json(find_up(s, 'hub.local.json'))
    url = os.environ.get('HUB_URL') or conf.get('url') or ''
    token = os.environ.get('HUB_TOKEN') or local.get('token') or ''
    return url.rstrip('/'), token


def hostname():
    """Имя машины: по нему делится очередь тяжёлых прогонов. HUB_HOST задаёт его явно, например в контейнере."""
    return os.environ.get('HUB_HOST') or socket.gethostname()


def identity(session=None):
    return {
        'session': session or os.environ.get('CLAUDE_CODE_SESSION_ID') or '',
        'app': os.environ.get('CLAUDE_CODE_HOST_SESSION_ID') or '',
        'host': hostname(),
    }


# ---------- запросы ----------

def call(method, path, body=None, query=None, timeout=30, session=None):
    url, token = config()
    if not url or not token:
        raise HubError('Хаб не настроен: нет .claude/hub/hub.json или .claude/hub/hub.local.json. Подключи проект командой `dispatch init`.')
    who = identity(session)
    full = f'{url}/api/v1{path}'
    if query:
        full += '?' + urllib.parse.urlencode({k: v for k, v in query.items() if v is not None})
    data = json.dumps(body or {}).encode('utf-8') if method != 'GET' else None
    req = urllib.request.Request(full, data=data, method=method)
    req.add_header('Authorization', f'Bearer {token}')
    req.add_header('Content-Type', 'application/json')
    if who['session']:
        req.add_header('X-Hub-Session', who['session'])
    if who['app']:
        req.add_header('X-Hub-App-Session', who['app'])
    req.add_header('X-Hub-Host', urllib.parse.quote(who['host']))
    # Хаб может стоять рядом на этой же машине: системный прокси для него не нужен.
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({})) if is_local(url) else urllib.request.build_opener()
    try:
        with opener.open(req, timeout=timeout) as res:
            return json.loads(res.read().decode('utf-8') or 'null')
    except urllib.error.HTTPError as e:
        try:
            msg = json.loads(e.read().decode('utf-8')).get('error')
        except Exception:
            msg = None
        raise HubError(msg or f'Хаб ответил ошибкой {e.code}.')
    except (urllib.error.URLError, socket.timeout, OSError) as e:
        raise HubDown(f'Хаб недоступен ({url}): {getattr(e, "reason", e)}')


def is_local(url):
    host = urllib.parse.urlparse(url).hostname or ''
    return host in ('localhost', '127.0.0.1', '::1') or host.endswith('.localhost')


# ---------- режим хука ----------

def breaker_path():
    return os.path.join(tempfile.gettempdir(), f'hub-breaker-{os.getuid()}')


def hook():
    try:
        event = json.load(sys.stdin)
    except Exception:
        return 0
    name = event.get('hook_event_name') or ''
    # Хаб недавно не ответил: не ждём его на каждом вызове инструмента. Старт сессии пробуем всегда.
    try:
        if name != 'SessionStart' and time.time() - os.path.getmtime(breaker_path()) < BREAKER_SEC:
            return 0
    except OSError:
        pass
    tool_input = event.get('tool_input') if isinstance(event.get('tool_input'), dict) else {}
    body = {
        'event': name,
        'agent_id': event.get('agent_id'),
        'agent_type': event.get('agent_type'),
        'source': event.get('source'),
        'reason': event.get('reason'),
        'tool_name': event.get('tool_name'),
        'skill': tool_input.get('skill'),
        'description': tool_input.get('description'),
        # Начало поручения временному помощнику и его итог: целиком они хабу не нужны.
        'prompt': clip(tool_input.get('prompt')) if name == 'PreToolUse' and event.get('tool_name') in ('Agent', 'Task') else None,
        'last_assistant_message': clip(event.get('last_assistant_message')) if name == 'SubagentStop' else None,
        'stop_hook_active': event.get('stop_hook_active'),
        'model': event.get('model'),
        'cwd': event.get('cwd'),
    }
    # Для экрана качества: кто начал ход и сколько занято контекста. Текста запроса хаб не получает.
    if name == 'UserPromptSubmit':
        body['prompt_from'] = prompt_from(event.get('prompt'))
    if name == 'Stop':
        body['context_base'], body['context_tokens'] = context_sizes(event.get('transcript_path'))
    try:
        res = call('POST', '/hook', body, timeout=HOOK_TIMEOUT, session=event.get('session_id')) or {}
    except Exception:
        try:
            open(breaker_path(), 'w').close()
        except OSError:
            pass
        return 0
    try:
        os.remove(breaker_path())
    except OSError:
        pass
    if res.get('block') and name == 'Stop':
        print(json.dumps({'decision': 'block', 'reason': res['block']}, ensure_ascii=False))
    elif res.get('context') and name in ('SessionStart', 'UserPromptSubmit', 'PostToolUse'):
        print(json.dumps({'hookSpecificOutput': {'hookEventName': name, 'additionalContext': res['context']}}, ensure_ascii=False))
    return 0


INJECTED = re.compile(r'<(system-reminder|side-sessions-event|task-notification|cross-session-message)\b.*?</\1>', re.S)


def prompt_from(text):
    """Кто начал ход: owner — человек написал в чат, peer — другая сессия, system — приложение."""
    if not isinstance(text, str):
        return None
    if '<cross-session-message' in text or text.lstrip().startswith('Background (from the session that started this one)'):
        return 'peer'
    return 'owner' if INJECTED.sub('', text).strip() else 'system'


def usage_tokens(line):
    """Размер контекста из строки записи сессии с ответом модели; None, если строка не про это."""
    try:
        entry = json.loads(line)
    except ValueError:
        return None
    if not isinstance(entry, dict) or entry.get('isSidechain'):
        return None
    usage = (entry.get('message') or {}).get('usage') if isinstance(entry.get('message'), dict) else None
    if not isinstance(usage, dict):
        return None
    return sum(int(usage.get(k) or 0) for k in ('input_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens')) or None


def context_sizes(path):
    """Контекст сессии в токенах: на первом ходе (до любой работы) и сейчас. Чего в записи нет, то None."""
    base = last = None
    if not isinstance(path, str):
        return base, last
    try:
        with open(path, 'rb') as f:
            for line in f.read(4_000_000).split(b'\n'):
                if b'"usage"' in line:
                    base = usage_tokens(line)
                    if base:
                        break
            f.seek(0, 2)
            f.seek(max(0, f.tell() - 600_000))
            for line in reversed(f.read().split(b'\n')):
                if b'"usage"' in line:
                    last = usage_tokens(line)
                    if last:
                        break
    except OSError:
        pass
    return base, last


def clip(value, limit=300):
    """Одна строка не длиннее limit знаков."""
    if not isinstance(value, str):
        return None
    flat = ' '.join(value.split())
    return flat if len(flat) <= limit else flat[:limit - 1] + '…'


# ---------- команды агента ----------

def text_arg(value):
    """Текст можно передать аргументом, через «-» из stdin или «@файл»."""
    if value == '-':
        return sys.stdin.read().strip()
    if value and value.startswith('@') and os.path.isfile(value[1:]):
        with open(value[1:], encoding='utf-8') as f:
            return f.read().strip()
    return value


def cmd_join(a):
    res = call('POST', '/agents/join', {
        'name': a.name, 'role': a.role, 'kind': a.kind, 'parent': a.parent, 'inherit': a.inherit, 'resume': a.resume,
        'skills': a.skills,
    })
    print(res['text'])


def cmd_expect(a):
    res = call('POST', f'/agents/{urllib.parse.quote(a.name, safe="")}/expect', {'skills': a.skills, 'clear': a.clear})
    if not res['skills']:
        print(f'У агента {res["agent"]} больше нет скиллов из задания.')
        return
    line = f'Скиллы из задания для {res["agent"]}: {", ".join(res["skills"])}.'
    line += f' Ещё не загружены: {", ".join(res["missing"])}.' if res['missing'] else ' Все загружены.'
    print(line)


def cmd_sections(a):
    res = call('POST', '/me/sections', {'sections': a.sections, 'clear': a.clear})
    if res['sections']:
        print(f'Записано, какие разделы ведёт {res["agent"]}: {", ".join(res["sections"])}. По ним коллеги находят, кому писать.')
    else:
        print(f'У агента {res["agent"]} больше нет разделов.')


def cmd_now(a):
    res = call('POST', '/me/doing', {'text': text_arg(a.text)})
    print(f'Записано, чем занят {res["agent"]}: {res["doing"]}' + wait_note(res))


def wait_note(res):
    """Хаб снимает ожидание владельца сам, когда агент снова заработал: говорим об этом агенту."""
    return '\nОтметка «жду владельца» снята.' if res.get('wait_cleared') else ''


def cmd_wait_owner(a):
    res = call('POST', '/me/wait-owner', {'text': text_arg(a.text), 'clear': a.clear})
    if not res['waiting']:
        print('Отметка «жду владельца» снята.' if res['cleared'] else 'Отметки «жду владельца» и не было.')
        return
    print(f'Записано: {res["agent"]} ждёт владельца. {res["waiting"]}')
    print('Отметка снимется сама, когда ты вызовешь hub now, запишешь контрольную точку или отправишь сообщение. '
          'Снять вручную: hub wait-owner --clear.')
    print('Она для разговора, который владелец уже ведёт в твоём чате. Вопрос, где нужен выбор, оформи карточкой решения: hub decision new.')


def cmd_usage(a):
    res = call('POST', '/usage', {'percent': a.percent, 'resets': a.resets})
    tail = f', сброс {res["resets_at"]}' if res.get('resets_at') else ''
    print(f'Записано: израсходовано {res["percent"]} % недельного лимита{tail}.')


DEPTH_WORD = {'touch': 'заденет', 'edit': 'придётся править', 'rework': 'придётся переписать'}
LEVEL_WORD = {'record': 'записано', 'inform': 'владельцу сообщено', 'approve': 'ждёт подтверждения'}
STATUS_WORD = {'open': 'не разобрано', 'ok': 'принято', 'redo': 'на переделку', 'withdrawn': 'отозвано'}


def cmd_assume(a):
    res = call('POST', '/assumptions', {'text': text_arg(a.text), 'task': a.task, 'touches': a.touch or [], 'about': a.about})
    print(res['text'])


def cmd_assume_withdraw(a):
    print(call('POST', f'/assumptions/{a.id}/withdraw', {'reason': text_arg(a.reason)})['text'])


def cmd_assumptions(a):
    rows = call('GET', '/assumptions', query={
        'status': a.status, 'about': a.about, 'section': '\n'.join(a.section) if a.section else None})
    if not rows:
        print('Допущений нет.')
    for r in rows:
        touches = ', '.join(f'{t["section"]} ({DEPTH_WORD.get(t["depth"], t["depth"])})' for t in r['touches']) or 'об организации работы'
        where = f' · задача {r["task"]}' if r.get('task') else ''
        card = f' · карточка {r["decision"]}' if r.get('decision') else ''
        redo = f' · переделка в задаче {r["redo_task"]}' if r.get('redo_task') else ''
        gone = ''
        if r['status'] == 'withdrawn':
            by = f': {r["withdrawn_by"]}' if r.get('withdrawn_by') else ''
            gone = f' · отозвано{by}, причина: {r["withdraw_reason"]}'
        # У отозванного ступень уже ничего не значит: «ждёт подтверждения» рядом с «отозвано» сбивало бы.
        state = STATUS_WORD.get(r['status'], r['status'])
        if r['status'] != 'withdrawn':
            state = f'{LEVEL_WORD.get(r["level"], r["level"])}, {state}'
        print(f'#{r["id"]} [{state}] '
              f'{r["agent"] or "?"}{where}{card}{redo}: {r["text"]} — {touches}{gone}')


def cmd_checkpoint(a):
    if a.action == 'show':
        print(call('GET', '/checkpoints', query={'id': a.id, 'agent': a.agent, 'task': a.task})['text'])
        return
    if a.agent:
        raise HubError('Точку записывают только от своего имени. Чужую можно посмотреть: hub checkpoint show --agent <имя>.')
    # Точка целиком из файла: --json @point.json. Флаги перекрывают поля файла, правила добавляются к ним.
    point = {}
    if a.json:
        try:
            point = json.loads(text_arg(a.json))
        except ValueError:
            raise HubError('В --json не разобран JSON. Проверь содержимое, а если передаёшь @файл, то и путь к нему.')
        if not isinstance(point, dict):
            raise HubError('В --json нужен объект с полями done, next, open, refs, rules, task.')
        unknown = sorted(set(point) - {'done', 'next', 'open', 'refs', 'rules', 'task'})
        if unknown:
            raise HubError(f'В --json незнакомые поля: {", ".join(unknown)}. Есть: done, next, open, refs, rules, task.')
    flags = {'done': a.done, 'next': a.next, 'open': a.open, 'refs': a.refs}
    point.update({k: text_arg(v) for k, v in flags.items() if v is not None})
    if a.task:
        point['task'] = a.task
    if a.rule:
        rules = point.get('rules') or []
        point['rules'] = (rules if isinstance(rules, list) else [rules]) + [text_arg(r) for r in a.rule]
    res = call('POST', '/checkpoints', point)
    where = f' по задаче {res["task"]}' if res.get('task') else ''
    print(f'Контрольная точка #{res["id"]}{where} записана. Хаб вернёт её после сжатия контекста и новому воплощению.' + wait_note(res))
    if res.get('lost_rules'):
        print('В прошлой точке были правила, которых нет в этой. Если они ещё действуют, запиши точку заново вместе с ними:')
        for r in res['lost_rules']:
            print(f'- {r}')


def cmd_me(a):
    print(call('GET', '/me')['text'])


def cmd_who(a):
    try:
        print(call('GET', '/launch')['text'])
    except HubError as e:
        # Хаб старее клиента об ограничении запуска не знает: состав всё равно показываем.
        if 'Нет такого адреса' not in str(e):
            raise
    rows = call('GET', '/agents', query={'section': a.section})
    if a.section and not rows:
        print(f'Раздел «{a.section}» пока никто не ведёт. Спроси оркестратора: он знает, кому писать.')
    for r in rows:
        if r['kind'] == 'owner':
            state = 'владелец, читает дашборд'
        elif r.get('unreachable'):
            state = 'НЕДОСТУПЕН'
        else:
            state = {'working': 'работает', 'idle': 'простаивает'}.get(r.get('state'), 'нет сессии')
        extra = []
        if r.get('sections'):
            extra.append('ведёт: ' + ', '.join(r['sections']))
        if r.get('parent'):
            extra.append(f'от {r["parent"]}' + (f' ({r["inherit"]})' if r.get('inherit') else ''))
        if r.get('skills'):
            extra.append('скиллы: ' + ', '.join(r['skills']))
        have = {x.lower().split(':')[-1] for x in r.get('skills') or []}
        lack = [x for x in r.get('required_skills') or [] if x.lower().split(':')[-1] not in have]
        if lack:
            extra.append('не загружены из задания: ' + ', '.join(lack))
        if r.get('waits_owner'):
            extra.append('ждёт владельца: ' + r['waits_owner'])
        if r.get('doing'):
            extra.append('занят: ' + r['doing'])
        if r.get('compactions'):
            extra.append(f'сжатий {r["compactions"]}')
        if r.get('undelivered'):
            extra.append(f'не доставлено {r["undelivered"]}')
        print(f'{r["name"]} — {r["role"] or r["kind"]} — {state}' + (' · ' + ' · '.join(extra) if extra else ''))


def cmd_say(a):
    res = call('POST', '/messages', {
        'to': a.to or None, 'thread': a.thread, 'task': a.task, 'title': a.title, 'type': a.type,
        'text': text_arg(a.text), 'reply_to': a.reply_to, 'because': a.because,
    })
    to = ', '.join(res['to']) or 'никому: в системе нет адресатов'
    print(f'Отправлено #{res["id"]} в ветку {res["thread"]}. Адресаты: {to}.' + wait_note(res))


def cmd_cancel(a):
    res = call('POST', f'/messages/{a.id}/cancel', {'reason': a.reason or ''})
    print(f'Сообщение #{res["cancelled"]} отменено. Не дошло до адресата: {res["stopped_before_delivery"]}. '
          f'Уже получили и предупреждены: {res["already_delivered"]}.')


def cmd_inbox(a):
    print(call('GET', '/inbox')['text'])


def cmd_read(a):
    m = call('GET', f'/messages/{a.id}')
    to = ', '.join(f'{t["name"]} ({t["state"]})' for t in m['to']) or '—'
    print(f'#{m["id"]} {m["type"]} от {m["from_name"] or "хаба"} → {to} · ветка {m["thread"]} «{m["thread_title"]}»'
          + (f' · задача {m["task"]}' if m.get('task') else '')
          + (' · ОТМЕНЕНО' if m.get('cancelled_at') else ''))
    print(m['body'])


def cmd_thread(a):
    res = call('GET', f'/threads/{a.id}', query={'limit': a.limit})
    print(f'Ветка {res["thread"]["id"]} «{res["thread"]["title"]}»')
    for m in res['messages']:
        mark = ' (отменено)' if m.get('cancelled_at') else ''
        print(f'--- #{m["id"]} {m["type"]} от {m["from_name"] or "хаба"}{mark}\n{m["body"]}')


def cmd_task(a):
    if a.action == 'new':
        res = call('POST', '/tasks', {
            'key': a.key, 'title': a.title, 'goal': a.goal or '', 'owner': a.owner,
            'deps': a.dep or [], 'checks': [{'title': c} for c in (a.check or [])]
                + [{'title': c, 'independent': True} for c in (a.independent_check or [])],
        })
        print(f'Задача {res["key"]} создана.')
    elif a.action == 'list':
        rows = call('GET', '/tasks', query={'status': a.status})
        if not rows:
            print('Задач нет.')
        for t in rows:
            line = f'{t["key"]} {t["status"]} — {t["title"]} · {t["owner"] or "без ответственного"} · проверки {t["checks_passed"]}/{t["checks_required"]}'
            if t['status'] == 'BLOCKED':
                line += f' · ждёт {t["blocked_on"]}: {t["blocked_reason"]}'
            if t['status'] == 'ACCEPTED' and not t['released_at']:
                line += ' · не выпущена'
            print(line)
    elif a.action == 'show':
        res = call('GET', f'/tasks/{a.key}')
        t = res['task']
        print(f'{t["key"]} {t["status"]} — {t["title"]}\nОтветственный: {t["owner"] or "—"}')
        if t.get('goal'):
            print(f'Цель: {t["goal"]}')
        if t['status'] == 'BLOCKED':
            print(f'Ждёт {t["blocked_on"]}: {t["blocked_reason"]}')
        if res['deps']:
            print('Зависит от: ' + ', '.join(f'{d["key"]} ({d["status"]})' for d in res['deps']))
        for c in res['checks']:
            flags = ('' if c['required'] else ' необязательная') + (' независимая' if c['independent'] else '')
            ev = f' — {c["evidence"]}' if c.get('evidence') else ''
            print(f'  проверка {c["id"]} [{c["state"]}]{flags}: {c["title"]}{ev}')
    elif a.action == 'status':
        res = call('POST', f'/tasks/{a.key}/status', {
            'status': a.status, 'reason': a.reason, 'on': a.on, 'note': a.note, 'owner': a.owner,
        })
        print(f'Задача {res["key"]}: {res["status"]}.')
    elif a.action == 'dep':
        call('POST', f'/tasks/{a.key}/deps', {'on': a.on})
        print(f'Задача {a.key} теперь зависит от {a.on}.')
    elif a.action == 'check-add':
        res = call('POST', f'/tasks/{a.key}/checks', {'title': a.title, 'required': not a.optional, 'independent': a.independent})
        print(f'Проверка {res["check"]} добавлена к {res["key"]}.')
    elif a.action == 'check':
        res = call('POST', f'/tasks/{a.key}/checks/{a.check_id}', {'state': a.state, 'evidence': a.evidence})
        print(f'Проверка {res["check"]} задачи {res["key"]}: {res["state"]}.')


def cmd_release(a):
    res = call('POST', '/release', {'label': a.label, 'tasks': a.tasks})
    print(f'Выпуск «{res["label"]}»: {", ".join(res["released"])}.')


def parse_option(raw, index):
    """Вариант из флага: «название :: +плюс; -минус; против: Имя, Имя; просто последствие»."""
    title, _, tail = raw.partition('::')
    option = {'id': chr(65 + index), 'title': title.strip(), 'pros': [], 'cons': []}
    plain = []
    for part in tail.split(';'):
        part = part.strip()
        if part.lower().startswith('против:'):
            option['against'] = [n.strip() for n in part.split(':', 1)[1].split(',') if n.strip()]
        elif part.startswith('+'):
            option['pros'].append(part[1:].strip())
        elif part.startswith('-') or part.startswith('−'):
            option['cons'].append(part[1:].strip())
        elif part:
            plain.append(part)
    if plain:
        option['consequences'] = '; '.join(plain)
    return option


def parse_fact(raw):
    """Факт из флага: «подпись=значение»."""
    label, sep, value = raw.partition('=')
    if not sep or not label.strip() or not value.strip():
        raise HubError(f'Факт «{raw}» не разобран. Формат: --fact "Ветка=cancel-with-fee".')
    return {'label': label.strip(), 'value': value.strip()}


def cmd_decision(a):
    if a.action == 'new':
        # Богатая карточка целиком из файла: --json @card.json. Флаги дополняют и перекрывают файл.
        card = json.loads(text_arg(a.json)) if a.json else {}
        if not isinstance(card, dict):
            raise HubError('В --json нужен объект с полями карточки: question, kind, options и другими.')
        flags = {
            'question': text_arg(a.question) if a.question else None,
            'kind': a.kind, 'short': a.short, 'action': a.act, 'yes_label': a.yes_label, 'if_silent': a.if_silent,
            'context': text_arg(a.context) if a.context else None, 'task': a.task, 'message': a.message,
            'recommendation': a.recommend, 'provisional': a.provisional, 'note': a.note,
        }
        card.update({k: v for k, v in flags.items() if v is not None})
        if a.option:
            card['options'] = [parse_option(raw, i) for i, raw in enumerate(a.option)]
        if a.blocks:
            card['blocks'] = list(card.get('blocks') or []) + a.blocks
        if a.fact:
            card['facts'] = list(card.get('facts') or []) + [parse_fact(raw) for raw in a.fact]
        if not card.get('question'):
            raise HubError('Нужен вопрос: первым аргументом или полем question в --json.')
        res = call('POST', '/decisions', card)
        tail = ' Вариант применён временно, ждёт подтверждения владельца.' if res['status'] == 'provisional' else ' Ждёт владельца.'
        if res.get('kind') == 'yes':
            tail += (' Действие по уставу необратимо: владелец подтвердит его отдельно.' if res.get('irreversible')
                     else f' Действие по уставу обратимо{": " + res["undo"] if res.get("undo") else ""}.')
        print(f'Карточка решения {res["key"]} создана.{tail}')
    elif a.action == 'done':
        res = call('POST', f'/decisions/{a.key}/done')
        print(f'Решение {res["key"]} отмечено выполненным. Отменить его владелец уже не сможет.')
    elif a.action == 'rolled-back':
        res = call('POST', f'/decisions/{a.key}/rolled-back')
        print(f'Записано: действие по решению {res["key"]} откатили. Владелец увидит это на карточке.')
    elif a.action == 'cancel-result':
        res = call('POST', f'/decisions/{a.key}/cancel-result', {'outcome': a.outcome})
        if res['cancel'] == 'in-time':
            print(f'Отмена решения {res["key"]} принята: действие не выполнено, решение снова ждёт владельца.')
        else:
            print(f'Записано: отменить решение {res["key"]} не успели, действие выполнено.')
    else:
        key = getattr(a, 'key', None)
        rows = [call('GET', f'/decisions/{key}')] if key else call('GET', '/decisions', query={'status': getattr(a, 'status', None)})
        if not rows:
            print('Решений нет.')
        for d in rows:
            chosen = f' → {d["chosen"]}' if d.get('chosen') else ''
            marks = []
            if d.get('kind') == 'yes':
                marks.append('достаточно «да»: ' + (d.get('action') or '?') + (', необратимо' if d.get('irreversible') else ''))
            if d.get('executed_at'):
                marks.append('выполнено')
            if d['status'] == 'withdrawn':
                marks.append('отозвано вместе с допущением: ' + (d.get('note') or 'причина не записана'))
            if d.get('cancel'):
                marks.append({'sent': 'владелец просит отменить', 'in-time': 'отмену успели', 'too-late': 'отменить не успели'}[d['cancel']])
            if d.get('rollback'):
                marks.append({'sent': 'владелец просит откатить', 'done': 'откатили'}[d['rollback']])
            print(f'{d["key"]} [{d["status"]}{chosen}] {d["question"]}' + (f' ({"; ".join(marks)})' if marks else ''))
            if a.action == 'show' or d['status'] in ('open', 'provisional'):
                for o in d['options']:
                    extra = [o['consequences']] if o.get('consequences') else []
                    extra += [f'+ {x}' for x in o.get('pros') or []] + [f'- {x}' for x in o.get('cons') or []]
                    if o.get('cost'):
                        extra.append(f'цена: {o["cost"]}')
                    if o.get('against'):
                        extra.append('возражали: ' + ', '.join(o['against']))
                    print(f'    {o["id"]}. {o["title"]}' + (f' — {"; ".join(extra)}' if extra else ''))
                if d.get('facts'):
                    print('    Факты: ' + '; '.join(f'{f["label"]} — {f["value"]}' for f in d['facts']))
                if d.get('if_silent'):
                    print(f'    Пока владелец молчит: {d["if_silent"]}')
                if d.get('blocks'):
                    print(f'    Держит задачи: {", ".join(d["blocks"])}')
                if d.get('note'):
                    print(f'    Примечание: {d["note"]}')


def cmd_launch_request(a):
    res = call('POST', '/launch', {'text': text_arg(a.text), 'stage': a.stage, 'limit': a.limit})
    print(f'Карточка решения {res["key"]} создана: {res["question"]} Ждёт владельца.')
    print('Когда он разрешит, хаб сам поменяет настройки и сообщит тебе. До этого новых агентов сверх разрешённого не запускай.')


def cmd_charter(a):
    if a.action == 'set':
        raw = text_arg(a.json)
        # Ответ charter get можно отправить обратно целиком: пояснения стоят до строки «{», с которой начинается JSON.
        if not raw.lstrip().startswith('{') and '\n{' in raw:
            raw = raw[raw.index('\n{'):]
        try:
            patch = json.loads(raw)
        except ValueError as e:
            raise HubError(f'JSON устава не разобран: {e}. Если передаёшь @файл, проверь и путь к нему.')
        if not isinstance(patch, dict):
            raise HubError('Нужен объект с разделами устава: short, sections, actions, settings и другими.')
        call('POST', '/charter', {'charter': patch})
        print('Устав обновлён: ' + ', '.join(patch.keys()))
    else:
        res = call('GET', '/charter')
        print(json.dumps({'charter': res['charter'], 'settings': res['settings']}, ensure_ascii=False, indent=2) if a.raw else res['text'])


# Клиент выставляет эту переменную команде прогона: «heavy:<номер>:<pid клиента>». По ней вложенный
# вызов узнаёт, что слот уже занят им самим.
SLOT_ENV = 'HUB_SLOT'
# Код завершения, если прогон не начат из-за нехватки места на диске: проверки не упали, их не было.
EXIT_NO_SPACE = 75


def cmd_heavy(a):
    return run_in_slot(a, 'heavy')


def cmd_light(a):
    return run_in_slot(a, 'light')


def run_in_slot(a, lane):
    """Прогон через очередь машины: heavy — тяжёлые, light — короткие проверки со своим слотом."""
    command = a.command
    if command and command[0] == '--':
        command = command[1:]
    if command == ['list']:
        rows = call('GET', f'/{lane}', query={'host': hostname()})
        if not rows:
            print('Очередь тяжёлых прогонов пуста.' if lane == 'heavy' else 'Очередь лёгких прогонов пуста.')
        for r in rows:
            print(f'{r["id"]} {r["state"]} — {r["label"] or r["command"]} · {r["agent"] or "?"} · {r["system"]}')
        return 0
    if not command:
        raise HubError(f'Укажи команду после «--»: hub {lane} -- ' + ('pnpm test calendar' if lane == 'heavy' else 'pnpm typecheck'))
    shown = ' '.join(command)
    outer = outer_slot()
    if outer == 'light' and lane == 'heavy':
        raise HubError('Тяжёлый прогон нельзя запускать изнутри лёгкого: он прошёл бы мимо очереди. '
                       f'Запусти его отдельно: hub heavy -- {shown}')
    if outer:
        return run_nested(command, shown)
    body = {'label': a.label or shown[:80], 'command': shown, 'host': hostname(), 'max_minutes': a.max_minutes}
    if getattr(a, 'first', False):
        body['first'] = True
    # Остановка по kill и по закрытию терминала идёт тем же путём, что Ctrl+C: команда остановлена
    # вместе с потомками, место в очереди освобождено. Иначе клиент умирал молча, а команда
    # продолжала работать мимо очереди.
    halt = {'sig': None}

    def on_stop(signum, _frame):
        if halt['sig'] is None:
            halt['sig'] = signum
            raise KeyboardInterrupt

    for number in (signal.SIGTERM, signal.SIGHUP):
        if signal.getsignal(number) != signal.SIG_IGN:  # nohup остаётся в силе
            signal.signal(number, on_stop)

    run = call('POST', f'/{lane}', body)
    rid = run['id']

    def finish(state, code, note):
        # Итог важен: без него хаб сочтёт прогон потерянным. Короткий перезапуск хаба пережидаем.
        for attempt in range(5):
            try:
                call('POST', f'/{lane}/{rid}/finish', {'state': state, 'exit_code': code, 'note': note}, timeout=10)
                return
            except HubDown:
                time.sleep(4)
            except HubError:
                return

    if run['ahead']:
        print(f'[хаб] В очереди, впереди {run["ahead"]}. Жду слот.', flush=True)
    proc = None
    stop = threading.Event()
    # Пока не доказано обратное, прогон считается отменённым: так его запишет остановка в любом месте.
    state, code, note = 'cancelled', 130, None
    try:
        down_since = None
        while True:
            try:
                res = call('GET', f'/{lane}/{rid}/wait', query={'wait': 25}, timeout=40)
                down_since = None
            except HubDown:
                # Хаб перезапускают. Место в очереди он помнит две минуты: ждём его возвращения, а не бросаем прогон.
                down_since = down_since or time.time()
                if time.time() - down_since > 100:
                    state, code, note = 'failed', 1, 'хаб недоступен дольше ста секунд'
                    raise
                time.sleep(3)
                continue
            if res.get('granted'):
                max_minutes = res['max_minutes']
                break

        if lane == 'heavy':
            # Хаб старой версии порога не присылает: проверка обязательна и тогда.
            lack = disk_lack(res.get('min_free_gb') or 5)
            if lack:
                state, code, note = 'failed', EXIT_NO_SPACE, f'не начат: {lack}'
                print(f'[хаб] Прогон не начат: {lack}. Команда не запускалась, слот освобождён.\n'
                      'Полный диск может повредить данные, поэтому обойти проверку нельзя. Освободи место: удали свои старые сборки, '
                      'кэши и отчёты тестов, чужие файлы и данные не трогай. Потом запусти команду снова. '
                      'Если удалять нечего, напиши оркестратору.', flush=True)
                return code
        print(f'[хаб] Слот получен, предел {max_minutes} мин: {shown}', flush=True)

        env = {**os.environ, SLOT_ENV: f'{lane}:{rid}:{os.getpid()}'}
        try:
            proc = subprocess.Popen(command if len(command) > 1 else command[0], shell=len(command) == 1, start_new_session=True, env=env)
        except OSError as e:
            # Как в оболочке: 127 — команды нет, 126 — есть, но не запускается.
            state, code, note = 'failed', 126 if os.path.exists(command[0]) else 127, 'команда не запустилась'
            print(f'Ошибка: команда не запустилась: {e}. Слот освобождён.', file=sys.stderr)
            return code

        def beat():
            while not stop.wait(20):
                try:
                    call('POST', f'/{lane}/{rid}/beat', timeout=10)
                except HubError:
                    pass

        threading.Thread(target=beat, daemon=True).start()
        code = proc.wait(timeout=max_minutes * 60)
        if code < 0:
            # Команду убил сигнал: код как в оболочке, 128 плюс номер сигнала.
            code = 128 - code
        state, note = ('done' if code == 0 else 'failed'), run_note(a)
    except subprocess.TimeoutExpired:
        kill_group(proc)
        state, code, note = 'timeout', 124, run_note(a)
        print(f'[хаб] Прогон оборван: дольше {max_minutes} мин.', flush=True)
        if lane == 'light':
            print('[хаб] Лёгкая очередь только для коротких проверок. Долгую команду запускай через hub heavy.', flush=True)
    except KeyboardInterrupt:
        if proc is not None:
            kill_group(proc)
        state, code = 'cancelled', 128 + int(halt['sig'] or signal.SIGINT)
        note = run_note(a) if proc is not None else None
    finally:
        stop.set()
        finish(state, code, note)
    return code


def outer_slot():
    """Очередь, слот которой уже занят этим же прогоном: heavy, light или None, если вызов не вложенный."""
    lane, _, rest = os.environ.get(SLOT_ENV, '').partition(':')
    pid = rest.partition(':')[2]
    if lane not in ('heavy', 'light') or not pid.isdigit():
        return None
    try:
        os.kill(int(pid), 0)
    except ProcessLookupError:
        # Внешний прогон уже закончился, а процесс от него остался: слота у него больше нет.
        return None
    except OSError:
        pass
    return lane


def run_nested(command, shown):
    """Вложенный вызов: слот уже наш, поэтому ждать нельзя. Предел времени и итог — у внешнего прогона.

    Команда остаётся в группе процессов внешнего прогона, чтобы обрыв по времени остановил и её.
    """
    print(f'[хаб] Слот уже занят этим же прогоном, выполняю сразу: {shown}', flush=True)
    try:
        proc = subprocess.Popen(command if len(command) > 1 else command[0], shell=len(command) == 1)
    except OSError as e:
        raise HubError(f'Команда не запустилась: {e}.')
    try:
        code = proc.wait()
    except KeyboardInterrupt:
        # Остановка пришла во вложенный вызов: даём команде убрать за собой, а не убиваем её сразу.
        proc.terminate()
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()
        return 130
    return 128 - code if code < 0 else code


def disk_lack(min_gb):
    """Почему нельзя начинать прогон: мало места на диске рабочей папки. None, если места хватает."""
    try:
        free = shutil.disk_usage(os.getcwd()).free / 10**9
    except OSError as e:
        return f'не удалось узнать свободное место на диске ({e.strerror or e})'
    if free >= min_gb:
        return None
    return f'на диске свободно {free:.1f} ГБ, а нужно не меньше {min_gb:g} ГБ'


def run_note(a):
    """Итог прогона одной фразой: текст из --note или последняя непустая строка файла из --note-from.

    Файл пишет сама команда прогона (например, строку «прошло 212 из 215»). Нет файла — итога нет, это не ошибка.
    """
    if a.note:
        return clip(a.note, 200)
    if not a.note_from:
        return None
    try:
        with open(a.note_from, encoding='utf-8', errors='replace') as f:
            lines = [line.strip() for line in f if line.strip()]
    except OSError:
        return None
    return clip(lines[-1], 200) if lines else None


def kill_group(proc):
    try:
        os.killpg(proc.pid, signal.SIGTERM)
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass


def cmd_wait_ring(a):
    """Слушатель: ждёт звонок сколько угодно долго. Токены на ожидание не тратятся."""
    # Один долгий запрос держим не дольше 25 секунд, а с --max-wait не дольше него.
    hold = min(25, a.max_wait) if a.max_wait else 25
    query = {'wait': hold}
    if a.done:
        query.update({'done': a.done, 'result': 'ok'})
    if a.failed:
        query.update({'done': a.failed, 'result': 'fail', 'note': a.note or ''})
    deadline = time.time() + a.max_wait if a.max_wait else None
    while True:
        try:
            res = call('GET', '/rings/next', query=query, timeout=40)
        except HubError as e:
            # Хаб перезапускается или пропала сеть: ждём и пробуем снова, слушатель не должен падать.
            print(f'[хаб] {e}', file=sys.stderr, flush=True)
            time.sleep(10)
            continue
        query = {'wait': hold}
        ring = res.get('ring')
        if ring:
            print(f'RING {ring["id"]}')
            print(f'session: {ring["to"]}')
            print(f'agent: {ring["agent"]}')
            print(f'text: {ring["message"]}')
            return 0
        if deadline and time.time() > deadline:
            print('NO-RING')
            return 0


def cmd_next_summary(a):
    """Сессия выжимок: сдаёт выжимку предыдущего сообщения и ждёт следующее."""
    body = {}
    if a.done:
        body = {'done': a.done, 'text': text_arg(a.text), 'model': a.model}
    deadline = time.time() + a.max_wait if a.max_wait else None
    hold = min(25, a.max_wait) if a.max_wait else 25
    while True:
        try:
            res = call('POST', '/summaries/next', body, query={'wait': hold}, timeout=40)
        except HubError as e:
            print(f'[хаб] {e}', file=sys.stderr, flush=True)
            time.sleep(10)
            continue
        body = {}
        m = res.get('message')
        if m:
            print(f'MESSAGE {m["id"]}')
            print('<<<')
            print(m['body'])
            print('>>>')
            return 0
        if deadline and time.time() > deadline:
            print('NO-MESSAGE')
            return 0


def build_parser():
    p = argparse.ArgumentParser(prog='hub', description='Клиент хаба агентов.')
    sub = p.add_subparsers(dest='cmd', metavar='команда')

    sub.add_parser('hook', help='режим хука Claude Code (читает событие из stdin)')
    sub.add_parser('help', help='список команд, то же что --help')

    r = sub.add_parser('join', help='назвать себя команде: имя, роль, кто тебя создал (это не вход и не авторизация)')
    r.add_argument('--name', required=True)
    r.add_argument('--role', default='')
    r.add_argument('--kind', default='executor', choices=['orchestrator', 'lead', 'executor', 'service'])
    r.add_argument('--parent', help='имя агента, который тебя создал')
    r.add_argument('--inherit', choices=['fork', 'brief'], help='fork: получил контекст родителя; brief: начал с чистого брифа')
    r.add_argument('--resume', action='store_true', help='я новое воплощение уже существующего агента')
    r.add_argument('--skills', help='скиллы из задания через запятую: по ним видно, чего ты ещё не загрузил')
    r.set_defaults(fn=cmd_join)

    ex = sub.add_parser('expect', help='оркестратор или лид: какие скиллы агент обязан загрузить (список заменяет прежний)')
    ex.add_argument('name', help='имя агента')
    ex.add_argument('skills', nargs='*', help='названия скиллов')
    ex.add_argument('--clear', action='store_true', help='снять все скиллы из задания')
    ex.set_defaults(fn=cmd_expect)

    sc = sub.add_parser('sections', help='какие разделы проекта ты ведёшь: по ним коллеги находят, кому писать (список заменяет прежний)')
    sc.add_argument('sections', nargs='*', help='названия разделов из устава')
    sc.add_argument('--clear', action='store_true', help='очистить список разделов')
    sc.set_defaults(fn=cmd_sections)

    nw = sub.add_parser('now', help='одна строка «чем занят сейчас» для карточки агента')
    nw.add_argument('text', help='текст; «-» читать из stdin; «@файл» взять из файла')
    nw.set_defaults(fn=cmd_now)

    wo = sub.add_parser('wait-owner', help='ты ждёшь владельца в разговоре, который он ведёт в твоём чате; если нужен выбор из вариантов, заводи карточку: decision new')
    wo.add_argument('text', nargs='?', help='чего ждёшь: «Жду ответов по уставу, 8 вопросов»; «-» читать из stdin; «@файл» взять из файла')
    wo.add_argument('--clear', action='store_true', help='снять отметку')
    wo.set_defaults(fn=cmd_wait_owner)

    us = sub.add_parser('usage', help='сообщить расход недельного лимита подписки, в процентах')
    us.add_argument('percent', type=float, help='израсходовано, от 0 до 100')
    us.add_argument('--resets', help='когда лимит сбросится, ISO 8601: 2026-12-31T09:00:00+03:00')
    us.set_defaults(fn=cmd_usage)

    am = sub.add_parser('assume', help='записать допущение и разделы, которые придётся трогать, если оно не подтвердится')
    am.add_argument('text', help='что допустил; «-» читать из stdin; «@файл» взять из файла')
    am.add_argument('--task', help='ключ задачи, в которой сделано допущение')
    am.add_argument('--touch', action='append', metavar='РАЗДЕЛ:ГЛУБИНА',
                    help='раздел и глубина: touch (заденет), edit (придётся править), rework (придётся переписать); можно несколько раз')
    am.add_argument('--about', choices=['product', 'work'],
                    help='work: допущение об организации работы (состав команды, порядок, инструменты), без --touch; по умолчанию product')
    am.set_defaults(fn=cmd_assume)

    aw = sub.add_parser('assume-withdraw', help='отозвать допущение, записанное по ошибке, пока владелец его не разобрал: своё или, если ты оркестратор, любое')
    aw.add_argument('id', type=lambda s: int(s.lstrip('#')), metavar='номер', help='номер допущения из hub assumptions')
    aw.add_argument('reason', metavar='почему', help='причина: «дубль #198»; «-» читать из stdin; «@файл» взять из файла')
    aw.set_defaults(fn=cmd_assume_withdraw)

    al = sub.add_parser('assumptions', help='журнал допущений системы')
    al.add_argument('--status', choices=['open', 'ok', 'redo', 'withdrawn'])
    al.add_argument('--section', action='append', help='только те, что задевают раздел; можно несколько раз')
    al.add_argument('--about', choices=['product', 'work'], help='work: только об организации работы')
    al.set_defaults(fn=cmd_assumptions)

    cp = sub.add_parser('checkpoint', help='контрольная точка: что сделано и какой следующий шаг; хаб вернёт её после сжатия контекста; show покажет последнюю')
    cp.add_argument('action', nargs='?', choices=['show'], help='show: показать последнюю точку; без этого слова точка записывается')
    cp.add_argument('id', nargs='?', type=int, help='для show: номер точки, если нужна не последняя')
    cp.add_argument('--task', help='ключ задачи')
    cp.add_argument('--agent', help='для show: чью точку показать (по умолчанию свою)')
    cp.add_argument('--done', help='что сделано (обязательно); здесь и в других полях «-» читает из stdin, «@файл» берёт из файла')
    cp.add_argument('--next', help='следующий шаг (обязательно)')
    cp.add_argument('--open', help='что не решено')
    cp.add_argument('--refs', help='коммиты, ветки, файлы')
    cp.add_argument('--rule', action='append', help='правило, которое нельзя потерять, и его источник; можно несколько раз. Действует последняя точка: повторяй правила, которые ещё в силе')
    cp.add_argument('--json', help='точка целиком: JSON строкой, «-» из stdin или «@файл»; поля done, next, open, refs, rules, task')
    cp.set_defaults(fn=cmd_checkpoint)

    sub.add_parser('me', help='моя карточка: задачи, кто ждёт меня, кого жду я').set_defaults(fn=cmd_me)
    wh = sub.add_parser('who', help='состав команды и состояние каждого; --section покажет, кто ведёт раздел')
    wh.add_argument('--section', help='название раздела: показать только тех, кто его ведёт')
    wh.set_defaults(fn=cmd_who)

    s = sub.add_parser('say', help='отправить сообщение')
    s.add_argument('text', help='текст; «-» читать из stdin; «@файл» взять из файла')
    s.add_argument('--to', action='append', help='имя адресата, можно несколько раз')
    s.add_argument('--type', default='note', choices=['note', 'question', 'blocker', 'proposal', 'objection', 'result'])
    s.add_argument('--reply-to', type=int, dest='reply_to', help='номер сообщения, на которое отвечаешь')
    s.add_argument('--thread', type=int, help='номер ветки')
    s.add_argument('--task', help='ключ задачи: сообщение уйдёт в её ветку')
    s.add_argument('--title', help='название новой ветки')
    s.add_argument('--because', help='основание, обязательно для возражения')
    s.set_defaults(fn=cmd_say)

    c = sub.add_parser('cancel', help='отменить своё сообщение')
    c.add_argument('id', type=int)
    c.add_argument('reason', nargs='?')
    c.set_defaults(fn=cmd_cancel)

    sub.add_parser('inbox', help='забрать входящие сейчас (обычно их приносят хуки)').set_defaults(fn=cmd_inbox)
    rd = sub.add_parser('read', help='полный текст сообщения')
    rd.add_argument('id', type=int)
    rd.set_defaults(fn=cmd_read)
    th = sub.add_parser('thread', help='последние сообщения ветки')
    th.add_argument('id', type=int)
    th.add_argument('--limit', type=int, default=30)
    th.set_defaults(fn=cmd_thread)

    t = sub.add_parser('task', help='задачи: new, list, show, status, dep, check-add, check')
    ts = t.add_subparsers(dest='action', required=True)
    tn = ts.add_parser('new')
    tn.add_argument('title')
    tn.add_argument('--key')
    tn.add_argument('--goal')
    tn.add_argument('--owner')
    tn.add_argument('--dep', action='append', help='ключ задачи, от которой зависим')
    tn.add_argument('--check', action='append', help='обязательная проверка')
    tn.add_argument('--independent-check', action='append', dest='independent_check', help='проверка, которую не может отметить ответственный')
    tl = ts.add_parser('list')
    tl.add_argument('--status')
    tsh = ts.add_parser('show')
    tsh.add_argument('key')
    tst = ts.add_parser('status')
    tst.add_argument('key')
    tst.add_argument('status', help='PENDING, READY, RUNNING, BLOCKED, REVIEW, ACCEPTED, STALE')
    tst.add_argument('--reason', help='причина блокировки')
    tst.add_argument('--on', help='кого ждём при блокировке')
    tst.add_argument('--note')
    tst.add_argument('--owner')
    td = ts.add_parser('dep')
    td.add_argument('key')
    td.add_argument('on')
    tca = ts.add_parser('check-add')
    tca.add_argument('key')
    tca.add_argument('title')
    tca.add_argument('--optional', action='store_true')
    tca.add_argument('--independent', action='store_true')
    tc = ts.add_parser('check')
    tc.add_argument('key')
    tc.add_argument('check_id', type=int)
    tc.add_argument('state', choices=['passed', 'failed', 'open'])
    tc.add_argument('--evidence', help='доказательство: коммит, сборка, снимок, отчёт')
    t.set_defaults(fn=cmd_task)

    rl = sub.add_parser('release', help='отметить принятые задачи выпущенными')
    rl.add_argument('label')
    rl.add_argument('tasks', nargs='+')
    rl.set_defaults(fn=cmd_release)

    d = sub.add_parser('decision', help='карточки решений для владельца: new, list, show, done, cancel-result, rolled-back')
    ds = d.add_subparsers(dest='action', required=True)
    dn = ds.add_parser('new')
    dn.add_argument('question', nargs='?', help='вопрос владельцу; можно не указывать, если он есть в --json')
    dn.add_argument('--json', help='карточка целиком: JSON строкой, «-» из stdin или «@файл»')
    dn.add_argument('--kind', choices=['ask', 'yes'], help='ask: нужен выбор из вариантов; yes: достаточно «да» на действие')
    dn.add_argument('--short', help='короткое название для списка')
    dn.add_argument('--action', dest='act', help='вид действия для карточки yes: по нему устав говорит, обратимо ли оно')
    dn.add_argument('--yes-label', dest='yes_label', help='подпись кнопки «да»: «Влить», «Выложить»')
    dn.add_argument('--if-silent', dest='if_silent', help='что происходит, пока владелец молчит')
    dn.add_argument('--context', help='что нужно знать, чтобы решить; «@файл» взять из файла')
    dn.add_argument('--task', help='ключ задачи, к которой относится вопрос')
    dn.add_argument('--message', type=int, help='номер сообщения-первоисточника')
    dn.add_argument('--option', action='append',
                    help='вариант: «название :: +плюс; -минус; против: Имя, Имя; последствие», для вида ask минимум два')
    dn.add_argument('--fact', action='append', metavar='ПОДПИСЬ=ЗНАЧЕНИЕ',
                    help='факт для карточки: ветка, коммит, проверки; не больше четырёх, можно несколько раз')
    dn.add_argument('--recommend', help='рекомендация команды')
    dn.add_argument('--blocks', action='append', help='ключ задачи, которую держит решение')
    dn.add_argument('--provisional', help='буква варианта, применённого временно (только оркестратор)')
    dn.add_argument('--note')
    dl = ds.add_parser('list')
    dl.add_argument('--status')
    dsh = ds.add_parser('show')
    dsh.add_argument('key', nargs='?', help='ключ решения; без него покажет все')
    dd = ds.add_parser('done', help='оркестратор: действие по решению выполнено')
    dd.add_argument('key')
    drb = ds.add_parser('rolled-back', help='оркестратор: действие откатили, как просил владелец')
    drb.add_argument('key')
    dc = ds.add_parser('cancel-result', help='оркестратор: исход просьбы владельца об отмене')
    dc.add_argument('key')
    dc.add_argument('outcome', choices=['in-time', 'too-late'], help='in-time: успели, действие не выполнено; too-late: уже выполнено')
    d.set_defaults(fn=cmd_decision)

    lr = sub.add_parser('launch-request', help='оркестратор: попросить владельца разрешить запуск исполнителей или поднять потолок агентов')
    lr.add_argument('text', help='что просишь и зачем; «-» читать из stdin; «@файл» взять из файла')
    lr.add_argument('--stage', choices=['all'], help='открыть следующую ступень: назвать себя смогут и исполнители; без флагов просится она же')
    lr.add_argument('--limit', type=int, help='новый потолок агентов, без владельца и служебных')
    lr.set_defaults(fn=cmd_launch_request)

    ch = sub.add_parser('charter', help='устав системы: get, set')
    chs = ch.add_subparsers(dest='action', required=True)
    cget = chs.add_parser('get', help='действующие значения: настройки с пометкой, откуда они, и устав в том виде, в каком его принимает set')
    cget.add_argument('--json', dest='raw', action='store_true', help='сырой JSON, как он лежит в хабе')
    cset = chs.add_parser('set')
    cset.add_argument('json', help='JSON с разделами устава или исправленный ответ get целиком; «-» из stdin; «@файл»')
    ch.set_defaults(fn=cmd_charter)

    h = sub.add_parser('heavy', help='тяжёлый прогон через очередь машины: hub heavy -- <команда>; hub heavy list')
    h.add_argument('--label')
    h.add_argument('--first', action='store_true', help='поставить первым среди ожидающих; только для оркестратора')
    h.add_argument('--max-minutes', type=int, dest='max_minutes')
    h.add_argument('--note-from', dest='note_from', help='файл, куда команда пишет итог: последняя непустая строка уйдёт в хаб')
    h.add_argument('--note', help='итог одной фразой, если он известен заранее')
    h.add_argument('command', nargs=argparse.REMAINDER, help='команда после «--» или слово list')
    h.set_defaults(fn=cmd_heavy)

    li = sub.add_parser('light', help='короткая проверка через лёгкую очередь: hub light -- <команда>; hub light list')
    li.add_argument('--label')
    li.add_argument('--max-minutes', type=int, dest='max_minutes', help='предел времени; больше предела из настроек поставить нельзя')
    li.add_argument('command', nargs=argparse.REMAINDER, help='команда после «--» или слово list')
    li.set_defaults(fn=cmd_light, note=None, note_from=None)

    w = sub.add_parser('wait-ring', help='слушатель: ждать звонок')
    w.add_argument('--done', type=int, help='номер звонка, который отправлен')
    w.add_argument('--failed', type=int, help='номер звонка, который отправить не удалось')
    w.add_argument('--note')
    w.add_argument('--max-wait', type=int, dest='max_wait', help='секунд ждать, затем вернуть NO-RING (по умолчанию ждать без предела)')
    w.set_defaults(fn=cmd_wait_ring)

    ns = sub.add_parser('next-summary', help='выжимки: сдать предыдущую и ждать следующее сообщение')
    ns.add_argument('--done', type=int, help='номер сообщения, для которого готова выжимка')
    ns.add_argument('--text', help='текст выжимки')
    ns.add_argument('--model', default='haiku')
    ns.add_argument('--max-wait', type=int, dest='max_wait')
    ns.set_defaults(fn=cmd_next_summary)
    return p


def main():
    if len(sys.argv) > 1 and sys.argv[1] == 'hook':
        try:
            return hook()
        except Exception:
            return 0
    parser = build_parser()
    args = parser.parse_args()
    if not getattr(args, 'fn', None):
        parser.print_help()
        return 0
    try:
        return args.fn(args) or 0
    except HubError as e:
        print(f'Ошибка: {e}', file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        return 130


if __name__ == '__main__':
    sys.exit(main())
