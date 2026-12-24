-- NDRs saved by the first import. MAX_AUTO_OPEN limits only these, also when a later start or the
-- 6-hour full read contacts one that has no chat yet (section 3.1).
alter table ndrs add column first_import boolean not null default false;
