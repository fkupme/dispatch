-- Третья версия макета дашборда: разделы агента, факты и откат решения, отмена разбора допущений, круги ожидания.

-- Разделы проекта, которые ведёт агент: по ним коллеги находят, кому писать напрямую.
alter table agents add column sections text[] not null default '{}';

-- Факты для карточки решения: до четырёх пар [{ "label": "Ветка", "value": "cancel-with-fee" }].
alter table decisions add column facts jsonb not null default '[]';
-- Откат выполненного обратимого действия: sent — владелец попросил, done — оркестратор откатил.
alter table decisions add column rollback_state text check (rollback_state in ('sent', 'done'));
alter table decisions add column rollback_message_id bigint references messages on delete set null;
alter table decisions add column rollback_asked_at timestamptz;
alter table decisions add column rolled_back_at timestamptz;

-- Сообщение, которым оркестратору сообщили о переделке: пока оно не доставлено, разбор можно отменить.
alter table assumptions add column redo_message_id bigint references messages on delete set null;

-- Круги ожидания, о которых хаб уже написал оркестраторам. Один раз на состав круга:
-- запись живёт, пока круг держится, и удаляется, когда он распался.
create table wait_loops (
  system_id  int not null references systems on delete cascade,
  -- Номера записей агентов по возрастанию через запятую: «12,15,19».
  members    text not null,
  message_id bigint references messages on delete set null,
  noticed_at timestamptz not null default now(),
  primary key (system_id, members)
);
