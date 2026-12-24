-- Background retries of a write after the request gave up (section 5.4): 30 s, 1, 2, 4 and 6 minutes.
-- Counting them here tells the scheduler which wait comes next and when the final read-back is due.
alter table tms_writes add column background_tries smallint not null default 0;
