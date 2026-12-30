-- Хаб агентов: исходная схема. Описание сущностей в docs/SPEC.md.

create table systems (
  id          serial primary key,
  slug        text not null unique,
  name        text not null,
  token_hash  text not null,
  -- Устав системы: то, что оркестратор выяснил у владельца (качество, выпуск, пороги).
  charter     jsonb not null default '{}',
  -- Настройки механики: пороги звонков, предел временных решений и т. п.
  settings    jsonb not null default '{}',
  created_at  timestamptz not null default now()
);

-- Постоянная запись агента. К ней привязаны сообщения и задачи.
create table agents (
  id          serial primary key,
  system_id   int not null references systems on delete cascade,
  name        text not null,
  role        text not null default '',
  kind        text not null check (kind in ('owner', 'orchestrator', 'lead', 'executor', 'service')),
  parent_id   int references agents,
  inherit     text check (inherit in ('fork', 'brief')),
  status      text not null default 'active' check (status in ('active', 'retired')),
  unreachable boolean not null default false,
  created_at  timestamptz not null default now(),
  retired_at  timestamptz,
  unique (system_id, name)
);

-- Воплощение: конкретная сессия Claude Code, которая исполняет запись агента.
create table incarnations (
  id              serial primary key,
  system_id       int not null references systems on delete cascade,
  agent_id        int references agents,
  cc_session_id   text not null,
  app_session_id  text,
  host            text,
  model           text,
  cwd             text,
  state           text not null default 'working' check (state in ('working', 'idle', 'ended')),
  compactions     int not null default 0,
  context_tokens  int,
  last_agent_call jsonb,
  started_at      timestamptz not null default now(),
  last_seen_at    timestamptz not null default now(),
  last_stop_at    timestamptz,
  ended_at        timestamptz,
  end_reason      text,
  unique (system_id, cc_session_id)
);
create index incarnations_agent on incarnations (agent_id, state);

create table tasks (
  id            serial primary key,
  system_id     int not null references systems on delete cascade,
  key           text not null,
  title         text not null,
  goal          text not null default '',
  owner_id      int references agents,
  status        text not null default 'PENDING'
                check (status in ('PENDING', 'READY', 'RUNNING', 'BLOCKED', 'REVIEW', 'ACCEPTED', 'STALE')),
  blocked_reason text,
  blocked_on_id int references agents,
  created_by    int references agents,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  accepted_at   timestamptz,
  released_at   timestamptz,
  release_label text,
  unique (system_id, key)
);

create table task_deps (
  task_id       int not null references tasks on delete cascade,
  depends_on_id int not null references tasks on delete cascade,
  primary key (task_id, depends_on_id),
  check (task_id <> depends_on_id)
);

-- Проверки назначает оркестратор или лид. Что именно проверяется, хабу безразлично.
create table task_checks (
  id          serial primary key,
  task_id     int not null references tasks on delete cascade,
  title       text not null,
  required    boolean not null default true,
  -- Независимую проверку не может отметить ответственный за задачу.
  independent boolean not null default false,
  state       text not null default 'open' check (state in ('open', 'passed', 'failed')),
  evidence    text,
  checked_by  int references agents,
  checked_at  timestamptz
);

create table task_log (
  id          bigserial primary key,
  task_id     int not null references tasks on delete cascade,
  agent_id    int references agents,
  from_status text,
  to_status   text,
  note        text,
  at          timestamptz not null default now()
);

-- Временный узел дерева: субагент внутри воплощения.
create table subagent_runs (
  id             serial primary key,
  incarnation_id int not null references incarnations on delete cascade,
  cc_agent_id    text not null,
  agent_type     text,
  description    text,
  task_id        int references tasks on delete set null,
  started_at     timestamptz not null default now(),
  ended_at       timestamptz,
  unique (incarnation_id, cc_agent_id)
);

create table skill_loads (
  id              serial primary key,
  incarnation_id  int not null references incarnations on delete cascade,
  subagent_run_id int references subagent_runs on delete cascade,
  skill           text not null,
  loaded_at       timestamptz not null default now()
);
create index skill_loads_inc on skill_loads (incarnation_id);

create table threads (
  id          serial primary key,
  system_id   int not null references systems on delete cascade,
  title       text not null default '',
  task_id     int references tasks on delete set null,
  created_by  int references agents,
  created_at  timestamptz not null default now()
);

create table messages (
  id                  bigserial primary key,
  system_id           int not null references systems on delete cascade,
  thread_id           int not null references threads on delete cascade,
  -- Пустой отправитель: сообщение самого хаба.
  from_agent_id       int references agents,
  from_incarnation_id int references incarnations on delete set null,
  type                text not null default 'note'
                      check (type in ('note', 'question', 'blocker', 'proposal', 'objection', 'result', 'cancel')),
  body                text not null,
  reply_to            bigint references messages on delete set null,
  cancels             bigint references messages on delete set null,
  cancelled_at        timestamptz,
  answered_at         timestamptz,
  created_at          timestamptz not null default now()
);
create index messages_thread on messages (thread_id, id);
create index messages_system on messages (system_id, id desc);

create table deliveries (
  id             bigserial primary key,
  message_id     bigint not null references messages on delete cascade,
  to_agent_id    int not null references agents on delete cascade,
  state          text not null default 'pending' check (state in ('pending', 'delivered', 'cancelled')),
  via            text,
  incarnation_id int references incarnations on delete set null,
  created_at     timestamptz not null default now(),
  delivered_at   timestamptz,
  unique (message_id, to_agent_id)
);
create index deliveries_pending on deliveries (to_agent_id) where state = 'pending';

-- Звонок: просьба слушателю разбудить сессию.
create table rings (
  id             bigserial primary key,
  system_id      int not null references systems on delete cascade,
  agent_id       int not null references agents on delete cascade,
  incarnation_id int references incarnations on delete set null,
  app_session_id text,
  state          text not null default 'queued' check (state in ('queued', 'sent', 'answered', 'failed')),
  attempt        int not null default 1,
  note           text,
  created_at     timestamptz not null default now(),
  sent_at        timestamptz,
  done_at        timestamptz
);
create index rings_open on rings (system_id, state) where state in ('queued', 'sent');

create table summaries (
  message_id bigint primary key references messages on delete cascade,
  state      text not null default 'pending' check (state in ('pending', 'taken', 'ready', 'flagged')),
  text       text,
  model      text,
  taken_at   timestamptz,
  ready_at   timestamptz
);
create index summaries_pending on summaries (state) where state in ('pending', 'taken');

create table decisions (
  id             serial primary key,
  system_id      int not null references systems on delete cascade,
  key            text not null,
  question       text not null,
  options        jsonb not null default '[]',
  recommendation text,
  status         text not null default 'open' check (status in ('open', 'provisional', 'approved', 'returned')),
  chosen         text,
  provisional_by int references agents,
  note           text,
  thread_id      int references threads on delete set null,
  created_by     int references agents,
  created_at     timestamptz not null default now(),
  decided_at     timestamptz,
  unique (system_id, key)
);

create table decision_blocks (
  decision_id int not null references decisions on delete cascade,
  task_id     int not null references tasks on delete cascade,
  primary key (decision_id, task_id)
);

-- Слот тяжёлого прогона привязан к машине, а не к системе.
create table heavy_runs (
  id             bigserial primary key,
  system_id      int not null references systems on delete cascade,
  host           text not null,
  agent_id       int references agents on delete set null,
  incarnation_id int references incarnations on delete set null,
  label          text not null default '',
  command        text not null default '',
  state          text not null default 'waiting'
                 check (state in ('waiting', 'running', 'done', 'failed', 'timeout', 'cancelled', 'lost')),
  max_minutes    int not null default 15,
  exit_code      int,
  queued_at      timestamptz not null default now(),
  started_at     timestamptz,
  heartbeat_at   timestamptz,
  finished_at    timestamptz
);
create index heavy_open on heavy_runs (host, id) where state in ('waiting', 'running');

-- Журнал событий: источник правды для дашборда и долгих запросов. NOTIFY только будит подписчиков.
create table events (
  id        bigserial primary key,
  system_id int references systems on delete cascade,
  kind      text not null,
  ref       jsonb not null default '{}',
  at        timestamptz not null default now()
);
create index events_system on events (system_id, id);

-- До какого события владелец уже всё видел: основа сводки «Что я пропустил?».
create table owner_marks (
  system_id     int primary key references systems on delete cascade,
  last_event_id bigint not null default 0,
  at            timestamptz not null default now()
);

-- Когда служебные агенты последний раз выходили на связь.
create table service_polls (
  system_id int not null references systems on delete cascade,
  kind      text not null check (kind in ('ring', 'summary')),
  at        timestamptz not null default now(),
  primary key (system_id, kind)
);
