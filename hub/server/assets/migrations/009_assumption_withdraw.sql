-- Отзыв допущения, записанного по ошибке, и допущения об организации работы.

-- withdrawn — допущение отозвал автор или оркестратор. Запись остаётся в журнале с причиной.
alter table assumptions drop constraint assumptions_status_check;
alter table assumptions add constraint assumptions_status_check check (status in ('open', 'ok', 'redo', 'withdrawn'));
alter table assumptions add column withdrawn_at timestamptz;
alter table assumptions add column withdrawn_by int references agents on delete set null;
alter table assumptions add column withdraw_reason text;

-- О чём допущение: product — о продукте, с разделами; work — об организации работы, без разделов.
alter table assumptions add column about text not null default 'product' check (about in ('product', 'work'));

-- withdrawn — карточка закрыта без ответа владельца: допущение, которое она подтверждала, отозвано.
alter table decisions drop constraint decisions_status_check;
alter table decisions add constraint decisions_status_check check (status in ('open', 'provisional', 'approved', 'returned', 'withdrawn'));
