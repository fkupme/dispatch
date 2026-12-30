#!/usr/bin/env python3
"""Подключает проект к хабу агентов: кладёт набор в .claude/hub и включает хуки.

Обычно его вызывает команда `dispatch init`. Напрямую он нужен при работе из исходников.

Примеры:
  # система уже создана, ключ известен
  python3 kit/install.py --project ~/projects/my-app --url http://127.0.0.1:4900 --system my-app --token hub_...

  # создать систему ключом владельца и сразу подключить проект
  python3 kit/install.py --project ~/projects/my-app --url http://127.0.0.1:4900 --system my-app \\
      --name "Моё приложение" --owner-name Олег --owner-token "$HUB_OWNER_TOKEN"

Повторный запуск безопасен: файлы набора обновляются, чужие хуки и настройки не трогаются.
"""
import argparse
import json
import os
import shutil
import sys
import urllib.error
import urllib.parse
import urllib.request

KIT = os.path.dirname(os.path.abspath(__file__))
FILES = ['hub.py', 'AGENT.md', 'ORCHESTRATOR.md', 'LEAD.md', 'LISTENER.md', 'SUMMARIZER.md', 'CHARTER.template.md']
# Разрешение на команды клиента хаба: без него каждый агент останавливается на запросе доступа.
ALLOW = 'Bash(python3 .claude/hub/hub.py *)'
BLOCK_START, BLOCK_END = '<!-- agents-hub:start -->', '<!-- agents-hub:end -->'
MARK = '.claude/hub/hub.py'
# Хук ищет клиент в папке проекта и выше: так он работает и в рабочих деревьях git внутри проекта.
# Клиента нет или он упал — хук молча завершается, работа агента не останавливается.
HOOK = ('sh -c \'d="${CLAUDE_PROJECT_DIR:-$PWD}"; while [ -n "$d" ] && [ "$d" != "/" ]; do '
        'if [ -f "$d/.claude/hub/hub.py" ]; then python3 "$d/.claude/hub/hub.py" hook; exit 0; fi; '
        'd=$(dirname "$d"); done; exit 0\'')


def create_system(url, owner_token, slug, name, owner_name):
    body = json.dumps({'slug': slug, 'name': name, 'owner_name': owner_name}).encode('utf-8')
    req = urllib.request.Request(f'{url}/api/owner/systems', data=body, method='POST')
    req.add_header('Authorization', f'Bearer {owner_token}')
    req.add_header('Content-Type', 'application/json')
    host = urllib.parse.urlparse(url).hostname or ''
    local = host in ('localhost', '127.0.0.1', '::1')
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({})) if local else urllib.request.build_opener()
    try:
        with opener.open(req, timeout=15) as res:
            return json.loads(res.read().decode('utf-8'))['token']
    except urllib.error.HTTPError as e:
        try:
            msg = json.loads(e.read().decode('utf-8')).get('error')
        except Exception:
            msg = str(e)
        hint = ' Задай другое короткое имя флагом --system.' if e.code == 409 else ''
        sys.exit(f'Хаб не создал систему: {msg}{hint}')
    except (urllib.error.URLError, OSError) as e:
        sys.exit(f'Хаб недоступен ({url}): {e}')


def merge_hooks(settings_path, allow=True):
    try:
        with open(settings_path, encoding='utf-8') as f:
            settings = json.load(f)
    except FileNotFoundError:
        settings = {}
    except ValueError:
        sys.exit(f'{settings_path} не разобран как JSON. Исправь файл и запусти установку снова.')
    with open(os.path.join(KIT, 'settings.hooks.json'), encoding='utf-8') as f:
        ours = json.load(f)['hooks']
    hooks = settings.setdefault('hooks', {})
    for event, entries in ours.items():
        current = hooks.setdefault(event, [])
        # Убираем прежнюю версию нашего хука, чужие записи оставляем как есть.
        current[:] = [e for e in current if not any(MARK in h.get('command', '') for h in e.get('hooks', []))]
        for entry in entries:
            for h in entry['hooks']:
                h['command'] = HOOK
            current.append(entry)
    if allow:
        rules = settings.setdefault('permissions', {}).setdefault('allow', [])
        if ALLOW not in rules:
            rules.append(ALLOW)
    with open(settings_path, 'w', encoding='utf-8') as f:
        json.dump(settings, f, ensure_ascii=False, indent=2)
        f.write('\n')


def ignore_local(project):
    path = os.path.join(project, '.gitignore')
    # Ключ системы и рабочие деревья агентов: без второй строки папки команды видны
    # в основной папке как неотслеживаемые, и их легко закоммитить по ошибке.
    for line in ('.claude/hub/hub.local.json', '.claude/worktrees/'):
        try:
            with open(path, encoding='utf-8') as f:
                content = f.read()
        except FileNotFoundError:
            content = ''
        if line not in content.splitlines():
            with open(path, 'a', encoding='utf-8') as f:
                f.write(('' if content.endswith('\n') or not content else '\n') + line + '\n')


def claude_md(project):
    """Раздел о команде в CLAUDE.md проекта: чтобы хаб не выглядел для сессии чужим сервисом."""
    with open(os.path.join(KIT, 'CLAUDE.block.md'), encoding='utf-8') as f:
        block = f.read().strip()
    path = os.path.join(project, 'CLAUDE.md')
    try:
        with open(path, encoding='utf-8') as f:
            content = f.read()
    except FileNotFoundError:
        content = ''
    if BLOCK_START in content and BLOCK_END in content:
        a = content.index(BLOCK_START)
        b = content.index(BLOCK_END) + len(BLOCK_END)
        content = content[:a] + block + content[b:]
    else:
        content = (content.rstrip() + '\n\n' if content.strip() else '') + block + '\n'
    with open(path, 'w', encoding='utf-8') as f:
        f.write(content)


def connect(project, url, system, token, permissions=True, with_claude_md=True):
    """Кладёт набор в .claude/hub проекта и включает хуки. Возвращает папку набора."""
    dest = os.path.join(project, '.claude', 'hub')
    os.makedirs(dest, exist_ok=True)
    for name in FILES:
        shutil.copy2(os.path.join(KIT, name), os.path.join(dest, name))
    with open(os.path.join(dest, 'hub.json'), 'w', encoding='utf-8') as f:
        json.dump({'url': url, 'system': system}, f, ensure_ascii=False, indent=2)
        f.write('\n')
    local = os.path.join(dest, 'hub.local.json')
    with open(local, 'w', encoding='utf-8') as f:
        json.dump({'token': token}, f)
        f.write('\n')
    os.chmod(local, 0o600)
    merge_hooks(os.path.join(project, '.claude', 'settings.json'), allow=permissions)
    if with_claude_md:
        claude_md(project)
    ignore_local(project)
    return dest


def report(dest, permissions=True, with_claude_md=True):
    print(f'Проект подключён: {dest}')
    print('В .claude/settings.json добавлены хуки' + (f' и разрешение {ALLOW}' if permissions else '') + '.')
    if with_claude_md:
        print('В CLAUDE.md проекта добавлен раздел о команде и хабе.')
    print('Ключ системы лежит в .claude/hub/hub.local.json и в git не попадает.')
    print('Остальные файлы .claude/hub, .claude/settings.json и CLAUDE.md закоммить: они нужны сессиям в рабочих деревьях.')
    print('Дальше открой сессию оркестратора в проекте и дай ей .claude/hub/ORCHESTRATOR.md.')
    print()
    print('Проверь до первого агента: если в CLAUDE.md проекта или в памяти проекта')
    print('(~/.claude/projects/<папка проекта>/memory/) есть свои правила связи между агентами,')
    print('порядок вопросов владельцу или своя очередь тестов, они спорят с хабом.')
    print('Установка их не трогает: это делает оркестратор с согласия владельца.')


def main():
    p = argparse.ArgumentParser(description='Подключить проект к хабу агентов.')
    p.add_argument('--project', required=True, help='папка проекта')
    p.add_argument('--url', required=True, help='адрес хаба, например http://127.0.0.1:4900')
    p.add_argument('--system', required=True, help='короткое имя системы: латиница, цифры, дефис')
    p.add_argument('--token', help='ключ системы, если она уже создана')
    p.add_argument('--owner-token', help='ключ владельца: создать систему сейчас')
    p.add_argument('--name', help='название новой системы')
    p.add_argument('--owner-name', default='Владелец', help='как зовут владельца в чате агентов')
    p.add_argument('--no-permissions', action='store_true', help='не добавлять разрешение на команды клиента в settings.json')
    p.add_argument('--no-claude-md', action='store_true', help='не добавлять раздел о команде в CLAUDE.md проекта')
    a = p.parse_args()

    project = os.path.abspath(os.path.expanduser(a.project))
    if not os.path.isdir(project):
        sys.exit(f'Нет папки {project}')
    url = a.url.rstrip('/')
    token = a.token
    if not token:
        if not a.owner_token:
            sys.exit('Нужен --token существующей системы или --owner-token, чтобы создать новую.')
        token = create_system(url, a.owner_token, a.system, a.name or a.system, a.owner_name)
        print(f'Система «{a.system}» создана.')

    dest = connect(project, url, a.system, token, permissions=not a.no_permissions, with_claude_md=not a.no_claude_md)
    report(dest, permissions=not a.no_permissions, with_claude_md=not a.no_claude_md)


if __name__ == '__main__':
    main()
