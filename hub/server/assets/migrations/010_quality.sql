-- Данные для экрана качества.

-- Размер контекста на первом ходе сессии, в токенах: сколько занято до любой работы. Сообщает клиент из записи сессии.
alter table incarnations add column context_base integer;

-- Показатели считаются по журналу событий за день.
create index if not exists events_system_at on events (system_id, at);
