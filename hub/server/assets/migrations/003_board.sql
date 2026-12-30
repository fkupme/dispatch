-- Доска владельца: отмена решений, журнал допущений, итог временного помощника, общая отметка просмотра.

-- Что было у решения до ответа владельца: к этому состоянию оно возвращается при отмене.
alter table decisions add column prev_status text check (prev_status in ('open', 'provisional'));
alter table decisions add column prev_note text;
-- Вариант, который оркестратор применил временно. Остаётся и после ответа владельца.
alter table decisions add column provisional_option text;
update decisions set provisional_option = chosen where provisional_by is not null and status = 'provisional';
-- Судьба отмены доставленного решения: sent — просьба ушла, in-time — успели, too-late — не успели.
alter table decisions add column cancel_state text check (cancel_state in ('sent', 'in-time', 'too-late'));
alter table decisions add column cancel_message_id bigint references messages on delete set null;

-- Журнал допущений. Ступень считает сервер по разделам, которые придётся трогать при переделке.
create table assumptions (
  id           bigserial primary key,
  system_id    int not null references systems on delete cascade,
  agent_id     int references agents on delete set null,
  task_id      int references tasks on delete set null,
  text         text not null,
  -- [{ "section": "Заказы", "depth": "touch" | "edit" | "rework" }]
  touches      jsonb not null default '[]',
  level        text not null check (level in ('record', 'inform', 'approve')),
  -- Для ступени approve: карточка, которая ждёт владельца.
  decision_id  int references decisions on delete set null,
  -- Для ступени inform: сообщение владельцу.
  message_id   bigint references messages on delete set null,
  status       text not null default 'open' check (status in ('open', 'ok', 'redo')),
  redo_task_id int references tasks on delete set null,
  review_note  text,
  reviewed_at  timestamptz,
  created_at   timestamptz not null default now()
);
create index assumptions_system on assumptions (system_id, id desc);

-- Временный помощник: полный текст поручения (начало) и итог, последнее, что он сообщил родителю.
alter table subagent_runs add column brief text;
alter table subagent_runs add column outcome text;

-- Почему владелец пометил выжимку ошибочной.
alter table summaries add column flag_reason text;
alter table summaries add column flagged_at timestamptz;

-- Отметка «последний просмотр» одна на все системы.
create table owner_seen (
  id            boolean primary key default true check (id),
  last_event_id bigint not null default 0,
  at            timestamptz not null default now()
);
insert into owner_seen (last_event_id, at)
  select max(last_event_id), max(at) from owner_marks having count(*) > 0;
drop table owner_marks;

create index events_kind on events (kind, id);
