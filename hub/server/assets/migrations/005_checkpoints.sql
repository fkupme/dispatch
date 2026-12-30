-- Контрольные точки: что сделано, что открыто и какой следующий шаг. Агент пишет их сам,
-- хаб возвращает после сжатия контекста и пересоздания. Точки не перезаписываются.
create table checkpoints (
  id             bigserial primary key,
  system_id      int not null references systems on delete cascade,
  agent_id       int not null references agents on delete cascade,
  incarnation_id int references incarnations on delete set null,
  task_id        int references tasks on delete set null,
  done           text not null,
  open           text,
  next           text not null,
  refs           text,
  rules          text[] not null default '{}',
  created_at     timestamptz not null default now()
);
create index checkpoints_agent on checkpoints (agent_id, id desc);
create index checkpoints_task on checkpoints (task_id);

-- Когда агенту последний раз напомнили записать точку: не чаще раза за интервал.
alter table agents add column checkpoint_reminded_at timestamptz;
