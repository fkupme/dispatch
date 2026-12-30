-- Данные, которых требует принятый макет дашборда (docs/design).

-- Скиллы из задания: чтобы было видно, чего агент не загрузил.
alter table agents add column required_skills text[] not null default '{}';

-- Одна строка «чем занят сейчас». Пишет сам агент командой hub now.
alter table incarnations add column doing text;
alter table incarnations add column doing_at timestamptz;

-- Карточка решения двух видов: ask — нужен выбор из вариантов; yes — достаточно «да» на действие.
alter table decisions add column kind text not null default 'ask' check (kind in ('ask', 'yes'));
alter table decisions add column short text;
-- Вид действия для карточки «да»: merge, deploy, delete и т. п. Обратимость вида берётся из устава.
alter table decisions add column action text;
alter table decisions add column yes_label text;
alter table decisions add column irreversible boolean not null default false;
-- Что происходит, пока владелец молчит.
alter table decisions add column if_silent text;
alter table decisions add column context text;
alter table decisions add column message_id bigint references messages on delete set null;
alter table decisions add column task_id int references tasks on delete set null;
-- Состояние передачи решения оркестратору: от него зависит, что значит «Отменить».
alter table decisions add column result_message_id bigint references messages on delete set null;
alter table decisions add column executed_at timestamptz;

-- Что задача будет делать после ответа владельца.
alter table decision_blocks add column note text;

-- Итог прогона одной фразой: «2 из 3».
alter table heavy_runs add column note text;

-- Расход недельного лимита подписки. Хаб его не знает: сообщает агент.
create table usage_reports (
  id             bigserial primary key,
  system_id      int not null references systems on delete cascade,
  reported_by    int references agents on delete set null,
  weekly_percent int not null check (weekly_percent between 0 and 100),
  resets_at      timestamptz,
  at             timestamptz not null default now()
);
create index usage_reports_at on usage_reports (at desc);
