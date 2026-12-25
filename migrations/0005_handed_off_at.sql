-- When the chat came to a person: "Waiting" and the default order of the console list (section 10.3).
alter table conversations add column handed_off_at timestamptz;
update conversations set handed_off_at = updated_at where state = 'needs_human';
