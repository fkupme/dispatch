#!/usr/bin/env python3
"""Подключает проект к хабу агентов: кладёт набор в .claude/hub и включает хуки.

Обычно его вызывает команда `dispatch init`. Напрямую он нужен при работе из исходников.

Примеры:
  # система уже создана, ключ известен
  python3 kit/install.py --project ~/projects/my-app --url http://127.0.0.1:4900 --system my-app --token hub_...

  # создать систему ключом владельца и сразу подключить проект
  python3 kit/install.py --project ~/projects/my-app --url http://127.0.0.1:4900 --system my-app \\
      --name "Моё приложение" --owner-name Олег --owner-token "$HUB_OWNER_TOKEN"

  # заодно скрыть в проекте личные скиллы и плагины этой машины, кроме названных
  python3 kit/install.py --project ~/projects/my-app --url http://127.0.0.1:4900 --system my-app --token hub_... \\
      --trim-skills --keep-skills frontend-design,webapp-testing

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


def ignore_local(project, lines=('.claude/hub/hub.local.json', '.claude/worktrees/')):
    path = os.path.join(project, '.gitignore')
    # Ключ системы и рабочие деревья агентов: без второй строки папки команды видны
    # в основной папке как неотслеживаемые, и их легко закоммитить по ошибке.
    for line in lines:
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


# --- Лишние скиллы -----------------------------------------------------------------------------
# Список всех скиллов машины попадает в начало каждой сессии. Команде, которая пишет код проекта,
# личные скиллы владельца про другие его дела не нужны, а место во входе каждого агента занимают.
# Скрываем их только в этом проекте и только в личном файле настроек: он не попадает в git,
# поэтому имена личных скиллов не утекают в репозиторий, и действует в рабочих деревьях проекта.

SKILLS_STATE = os.path.join('.claude', 'hub', 'skills.local.json')
SKILLS_SETTINGS = os.path.join('.claude', 'settings.local.json')


def claude_home():
    return os.environ.get('CLAUDE_CONFIG_DIR') or os.path.expanduser('~/.claude')


def read_json(path, default=None):
    try:
        with open(path, encoding='utf-8') as f:
            return json.load(f)
    except FileNotFoundError:
        return {} if default is None else default
    except ValueError:
        sys.exit(f'{path} не разобран как JSON. Исправь файл и запусти команду снова.')


def write_json(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
        f.write('\n')


def machine_skills():
    """Личные скиллы этой машины: папки в ~/.claude/skills, где лежит SKILL.md."""
    root = os.path.join(claude_home(), 'skills')
    try:
        names = sorted(os.listdir(root))
    except OSError:
        return []
    return [n for n in names if os.path.isfile(os.path.join(root, n, 'SKILL.md'))]


def machine_plugins():
    """Плагины, включённые в личных настройках. Ключ выглядит как имя@источник."""
    try:
        with open(os.path.join(claude_home(), 'settings.json'), encoding='utf-8') as f:
            enabled = json.load(f).get('enabledPlugins')
    except (OSError, ValueError):
        return []
    if not isinstance(enabled, dict):
        return []
    return sorted(k for k, v in enabled.items() if v)


def skills_state(project):
    """Что команда скрыла в проекте раньше. Пустой словарь, если не скрывала."""
    return read_json(os.path.join(project, SKILLS_STATE))


def skills_view(project):
    """Что из личных скиллов и плагинов машины видно сессиям проекта, а что нет: два списка."""
    merged = {'skillOverrides': {}, 'enabledPlugins': {}}
    for name in ('settings.json', 'settings.local.json'):
        data = read_json(os.path.join(project, '.claude', name))
        for key in merged:
            if isinstance(data.get(key), dict):
                merged[key].update(data[key])
    shown, hidden = [], []
    for name in machine_skills():
        (hidden if merged['skillOverrides'].get(name) == 'off' else shown).append(name)
    for key in machine_plugins():
        (hidden if merged['enabledPlugins'].get(key) is False else shown).append(key)
    return shown, hidden


def _unhide(settings, state):
    """Убирает из настроек только свои записи: значение, которое владелец поменял сам, остаётся."""
    overrides = settings.get('skillOverrides')
    if isinstance(overrides, dict):
        for name in state.get('skills', []):
            if overrides.get(name) == 'off':
                del overrides[name]
        if not overrides:
            del settings['skillOverrides']
    plugins = settings.get('enabledPlugins')
    if isinstance(plugins, dict):
        for key in state.get('plugins', []):
            if plugins.get(key) is False:
                del plugins[key]
        if not plugins:
            del settings['enabledPlugins']


def trim_skills(project, keep=None):
    """Скрывает в проекте личные скиллы и плагины этой машины, кроме названных в keep.

    keep=None оставляет прежний список оставленных. Скиллы самого проекта (.claude/skills),
    встроенные скиллы Claude Code и то, что уже задано в настройках проекта, не трогаются.
    Возвращает словарь: что скрыто, что оставлено и какие имена из keep не нашлись.
    """
    state = skills_state(project)
    keep = list(state.get('keep', [])) if keep is None else list(keep)
    path = os.path.join(project, SKILLS_SETTINGS)
    settings = read_json(path)
    _unhide(settings, state)
    shared = read_json(os.path.join(project, '.claude', 'settings.json'))
    skills, plugins = machine_skills(), machine_plugins()

    def own(name):
        return os.path.isfile(os.path.join(project, '.claude', 'skills', name, 'SKILL.md'))

    overrides = settings.get('skillOverrides') if isinstance(settings.get('skillOverrides'), dict) else {}
    enabled = settings.get('enabledPlugins') if isinstance(settings.get('enabledPlugins'), dict) else {}
    set_skills = set(overrides) | set(shared.get('skillOverrides') or {})
    set_plugins = set(enabled) | set(shared.get('enabledPlugins') or {})
    hidden, off, kept = [], [], []
    for name in skills:
        if name in keep:
            kept.append(name)
        elif name not in set_skills and not own(name):
            overrides[name] = 'off'
            hidden.append(name)
    for key in plugins:
        if key in keep or key.split('@')[0] in keep:
            kept.append(key)
        elif key not in set_plugins:
            enabled[key] = False
            off.append(key)
    if overrides:
        settings['skillOverrides'] = overrides
    if enabled:
        settings['enabledPlugins'] = enabled
    if settings or os.path.exists(path):
        write_json(path, settings)
    write_json(os.path.join(project, SKILLS_STATE), {'keep': keep, 'skills': hidden, 'plugins': off})
    ignore_local(project, (SKILLS_STATE, SKILLS_SETTINGS))
    known = set(skills) | set(plugins) | {k.split('@')[0] for k in plugins}
    return {'skills': hidden, 'plugins': off, 'kept': kept, 'unknown': [k for k in keep if k not in known]}


def restore_skills(project):
    """Возвращает проекту всё, что скрыла команда. Возвращает прежнее состояние."""
    state = skills_state(project)
    path = os.path.join(project, SKILLS_SETTINGS)
    if os.path.exists(path):
        settings = read_json(path)
        _unhide(settings, state)
        write_json(path, settings)
    try:
        os.remove(os.path.join(project, SKILLS_STATE))
    except FileNotFoundError:
        pass
    return state


def report_skills(res):
    if not res['skills'] and not res['plugins']:
        print('Личных скиллов и плагинов, которые стоит скрыть в проекте, на этой машине нет.')
    else:
        print(f"В проекте скрыто личных скиллов: {len(res['skills'])}, выключено плагинов: {len(res['plugins'])}. "
              'Их список больше не занимает место в начале каждой сессии команды.')
        print(f'Записано в {SKILLS_SETTINGS}: файл личный, в git не попадает, в других проектах всё как было.')
        print('Действует на сессии, открытые после этого. Посмотреть список: dispatch skills. '
              'Оставить нужные: dispatch skills --keep имя,имя. Вернуть все: dispatch skills --restore.')
    if res['kept']:
        print('Оставлены: ' + ', '.join(res['kept']) + '.')
    if res['unknown']:
        print('Не нашлись на этой машине (проверьте имена): ' + ', '.join(res['unknown']) + '.')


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
    p.add_argument('--trim-skills', action='store_true', help='скрыть в проекте личные скиллы и плагины этой машины')
    p.add_argument('--keep-skills', help='какие из них оставить: имена через запятую')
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
    if a.trim_skills or a.keep_skills is not None:
        print()
        keep = [k.strip() for k in a.keep_skills.split(',') if k.strip()] if a.keep_skills is not None else None
        report_skills(trim_skills(project, keep))


if __name__ == '__main__':
    main()
