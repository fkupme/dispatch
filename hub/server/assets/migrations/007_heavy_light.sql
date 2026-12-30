-- Место в очереди тяжёлых прогонов: меньше — раньше, при равном раньше тот, кто встал раньше.
-- Обычный прогон получает 0, прогон с --first — на единицу меньше самого первого ожидающего.
alter table heavy_runs add column place int not null default 0;

-- Лёгкие прогоны: короткие проверки вроде проверки типов. У них свой слот на машине.
-- Таблица отдельная, чтобы они не попадали на доску владельца: доска читает heavy_runs.
create table light_runs (
  id             bigserial primary key,
  system_id      int not null references systems on delete cascade,
  host           text not null,
  agent_id       int references agents on delete cascade,
  incarnation_id int references incarnations on delete cascade,
  label          text not null default '',
  command        text not null default '',
  state          text not null default 'waiting'
                 check (state in ('waiting', 'running', 'done', 'failed', 'timeout', 'cancelled', 'lost')),
  max_minutes    double precision not null default 5,
  place          int not null default 0,
  exit_code      int,
  note           text,
  queued_at      timestamptz not null default now(),
  started_at     timestamptz,
  heartbeat_at   timestamptz,
  finished_at    timestamptz
);
create index light_open on light_runs (host, id) where state in ('waiting', 'running');
