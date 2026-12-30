-- Агент ждёт владельца в разговоре, который идёт мимо хаба: в чате самого агента.
-- Законченные ожидания остаются: по ним строится график за сутки.
create table owner_waits (
  id         bigserial primary key,
  system_id  int not null references systems on delete cascade,
  agent_id   int not null references agents on delete cascade,
  text       text not null,
  started_at timestamptz not null default now(),
  ended_at   timestamptz
);
-- Действующее ожидание у агента одно.
create unique index owner_waits_open on owner_waits (agent_id) where ended_at is null;
create index owner_waits_agent on owner_waits (agent_id, started_at);
