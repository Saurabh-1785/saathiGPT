-- The judges' demo account is an agent that may not see full phone numbers (sections 9.7 and 11.7).
alter table ops_users add column phone_access boolean not null default true;
