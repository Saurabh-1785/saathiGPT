-- When the demo page took this saved NDR because the TMS could not create a new one (section 9.5).
alter table ndrs add column demo_claimed_at timestamptz;
