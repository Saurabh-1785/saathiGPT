-- 0001_init.sql  (gen_random_uuid() is built in to Postgres)

create table brands (
  key              text primary key,                       -- 'boat', 'mamaearth'
  name             text not null unique,                   -- exactly as the TMS sends it: 'boAt'
  tone             text not null default 'friendly' check (tone in ('friendly','formal')),
  allowed_actions  text[] not null default '{reattempt,address,prepaid,rto}'
                   check (allowed_actions <@ array['reattempt','address','prepaid','rto']),
  languages        text[] not null default '{en,hinglish,hi,ta}'
                   check (languages <@ array['en','hinglish','hi','ta'] and 'en' = any(languages)),
  auto_contact     boolean not null default false,         -- true for pilot brands only
  remind_after_min  integer not null default 60 check (remind_after_min between 1 and 1440),
  handoff_after_min integer not null default 60 check (handoff_after_min between 1 and 1440),
  updated_at       timestamptz not null default now()
);

create table tenants (
  id            uuid primary key default gen_random_uuid(),
  kind          text not null check (kind in ('own','eval')),
  name          text not null,
  api_key_hash  text not null unique,                      -- sha256 hex, used for lookup
  api_key_enc   text not null,                             -- AES-256-GCM, base64
  key_status    text not null default 'ok' check (key_status in ('ok','rejected')),
  created_at    timestamptz not null default now()
);
create unique index one_own_tenant on tenants (kind) where kind = 'own';

create table shipments (
  id                 uuid primary key default gen_random_uuid(),
  tenant_id          uuid not null references tenants(id),
  awb                text not null,
  brand_key          text not null references brands(key),
  customer_name      text not null,
  phone_enc          text,                                 -- AES-256-GCM, base64
  phone_hash         text,                                 -- HMAC-SHA256 of the 10 digits
  phone_masked       text,                                 -- '91******21', the only form the UI sees
  preferred_language text check (preferred_language in ('en','hi','ta')),
  line1              text not null,
  landmark           text,
  city               text not null,
  pincode            text not null,
  item_name          text,
  cod_amount         integer,
  payment_mode       text not null default 'COD',
  tms_status         text,
  booked_date        date,                                 -- latest re-attempt the TMS confirmed
  booked_slot        text check (booked_slot in ('morning','afternoon','evening')),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  unique (tenant_id, awb)
);
create index shipments_phone on shipments (tenant_id, phone_hash);

create table ndrs (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null references tenants(id),
  shipment_id    uuid not null references shipments(id),
  ndr_id         text not null,                            -- the TMS's own id
  reason_code    text not null check (reason_code in ('CUSTOMER_NOT_REACHABLE','ADDRESS_ISSUE',
                   'FUTURE_DELIVERY_REQUESTED','CUSTOMER_REFUSED','COD_NOT_READY','OTHER')),
  courier_remark text,
  attempt_no     smallint not null default 1,
  attempted_at   timestamptz not null,
  tms_status     text not null default 'open' check (tms_status in ('open','closed')),
  source         text not null check (source in ('poll','webhook','eval','demo')),
  first_seen_at  timestamptz not null default now(),
  unique (tenant_id, ndr_id)
);
create index ndrs_shipment on ndrs (shipment_id, attempted_at desc);

create table ops_users (
  id            uuid primary key default gen_random_uuid(),
  email         text not null unique,
  name          text not null,
  password_hash text not null,                             -- scrypt
  role          text not null default 'agent' check (role in ('admin','agent')),
  created_at    timestamptz not null default now()
);

create table conversations (
  id               uuid primary key default gen_random_uuid(),   -- conversation_id in the test hook
  tenant_id        uuid not null references tenants(id),
  shipment_id      uuid not null references shipments(id),
  ndr_id           uuid not null references ndrs(id),
  source           text not null check (source in ('live','eval','demo')),
  chat_token       text not null unique,                   -- 32 random bytes, base64url
  state            text not null check (state in ('opening_sent','reminded','collecting','confirming',
                     'writing','write_pending','offering_slot','resolved','needs_human','closed','opted_out')),
  mode             text not null default 'agent' check (mode in ('agent','human')),
  assigned_to      uuid references ops_users(id),
  reply_language   text not null check (reply_language in ('en','hinglish','hi','ta')),
  pending_field    text check (pending_field in ('intent','day','slot','day_slot','line1','landmark',
                     'pincode','address','pincode_city','stop_or_cancel','alternative')),
  draft            jsonb not null default '{}',            -- details read so far (section 4.4)
  outcome          text check (outcome in ('reattempt','address_updated','prepaid','rto','opted_out')),
  close_reason     text check (close_reason in ('abuse','ops_closed','superseded')),
  handoff_reason   text check (handoff_reason in ('no_reply','customer_asked','unclear','write_failed',
                     'change_after_booking','pincode_unserviceable','pincode_city','already_received','other')),
  reminder_count   smallint not null default 0 check (reminder_count in (0,1)),
  unclear_count    smallint not null default 0,
  next_action      text check (next_action in ('remind','handoff','settle')),
  next_action_at   timestamptz,
  last_seq         integer not null default 0,
  first_message_at timestamptz,
  last_customer_at timestamptz,
  resolved_at      timestamptz,                            -- time the TMS confirmed the first outcome
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  check ((next_action is null) = (next_action_at is null)),
  check (mode = 'agent' or assigned_to is not null),
  check (state <> 'opted_out' or next_action is null)
);
create unique index one_live_conversation_per_ndr on conversations (ndr_id)
  where state not in ('resolved','closed','opted_out');
create index conversations_list on conversations (updated_at desc);
create index conversations_state on conversations (state, mode, updated_at desc);
create index conversations_due on conversations (next_action_at) where next_action is not null;
create index conversations_shipment on conversations (shipment_id);

create table messages (
  id              bigint generated always as identity primary key,
  conversation_id uuid not null references conversations(id),
  seq             integer not null,
  sender          text not null check (sender in ('customer','agent','human')),
  template_key    text,                                    -- null for customer and human text
  body            text not null check (length(body) between 1 and 2000),
  body_masked     text not null,                           -- the only version that may leave our server
  has_address     boolean not null default false,          -- true: never sent to an LLM, now or as history
  client_msg_id   text,                                    -- protects the web chat from double taps
  ops_user_id     uuid references ops_users(id),
  created_at      timestamptz not null default now(),
  unique (conversation_id, seq),
  unique (conversation_id, client_msg_id)
);

create table proposals (
  id                  uuid primary key default gen_random_uuid(),
  conversation_id     uuid not null references conversations(id),
  actions             jsonb not null,                      -- ordered list (section 4.4)
  confirm_text        text not null,                       -- exactly what the customer said yes to
  origin              text not null check (origin in ('agent','human')),
  status              text not null default 'open' check (status in ('open','accepted','declined','replaced')),
  accepted_message_id bigint references messages(id),
  created_at          timestamptz not null default now(),
  decided_at          timestamptz
);
create unique index one_open_proposal on proposals (conversation_id) where status = 'open';

create table tms_writes (                                  -- the outbox
  id              uuid primary key default gen_random_uuid(),   -- sent as Idempotency-Key, never regenerated
  tenant_id       uuid not null references tenants(id),
  shipment_id     uuid not null references shipments(id),
  conversation_id uuid references conversations(id),
  proposal_id     uuid references proposals(id),
  kind            text not null check (kind in ('reattempt','address','prepaid','rto','opt_out')),
  step            smallint not null default 1,             -- order inside one proposal
  body            jsonb not null,                          -- frozen: the same body goes out on every retry
  body_hash       text not null,
  status          text not null default 'queued' check (status in ('queued','sending','unknown',
                    'confirmed','rejected','cancelled','needs_human')),
  attempts        smallint not null default 0,
  next_attempt_at timestamptz,
  first_sent_at   timestamptz,
  last_http       smallint,
  last_error      text,
  tms_response    jsonb,
  confirmed_by    text check (confirmed_by in ('response','retry','readback','human')),
  lock_fence      bigint,
  created_at      timestamptz not null default now(),
  finished_at     timestamptz,
  check (kind = 'opt_out' or proposal_id is not null),
  check (status <> 'cancelled' or attempts = 0),
  check (status <> 'confirmed' or confirmed_by is not null)
);
create unique index one_write_per_yes on tms_writes (proposal_id, kind) where proposal_id is not null;
create unique index one_write_in_flight on tms_writes (shipment_id)
  where status in ('sending','unknown') and kind <> 'opt_out';
create unique index one_opt_out on tms_writes (shipment_id) where kind = 'opt_out';
create index writes_due on tms_writes (next_attempt_at) where status in ('queued','sending','unknown');
create index writes_shipment on tms_writes (shipment_id, created_at desc);

create table shipment_locks (
  shipment_id uuid primary key references shipments(id),
  holder      text not null,                               -- '<instance id>:<random>'
  fence       bigint not null default 1,                   -- goes up each time the lock changes hands
  expires_at  timestamptz not null
);

create table shipment_events (
  id              bigint generated always as identity primary key,
  tenant_id       uuid not null references tenants(id),
  shipment_id     uuid not null references shipments(id),
  conversation_id uuid references conversations(id),
  write_id        uuid references tms_writes(id),
  type            text not null,                           -- list in section 4.5
  actor           text not null check (actor in ('tms','customer','agent','human','worker')),
  ops_user_id     uuid references ops_users(id),
  data            jsonb not null default '{}',             -- masked values only
  created_at      timestamptz not null default now()
);
create index events_shipment on shipment_events (shipment_id, id);

create function forbid_change() returns trigger language plpgsql as $$
begin raise exception 'shipment_events is append-only'; end $$;
create trigger shipment_events_append_only before update or delete on shipment_events
  for each row execute function forbid_change();

create table opt_outs (
  tenant_id       uuid not null references tenants(id),
  phone_hash      text not null,
  conversation_id uuid references conversations(id),
  created_at      timestamptz not null default now(),
  primary key (tenant_id, phone_hash)
);

create table pincode_cache (                               -- "yes, we serve it" answers only
  pincode    text primary key check (pincode ~ '^[1-9][0-9]{5}$'),
  tms_city   text,
  checked_at timestamptz not null default now()
);

create table sync_state (
  tenant_id     uuid primary key references tenants(id),
  import_done   boolean not null default false,
  next_page     integer not null default 1,
  last_new_at   timestamptz,
  webhook_url   text,
  updated_at    timestamptz not null default now()
);

create table llm_calls (
  id              bigint generated always as identity primary key,
  conversation_id uuid not null references conversations(id),
  message_id      bigint not null references messages(id),
  provider        text not null,
  model           text not null,
  prompt_version  text not null,
  input_tokens    integer not null default 0,
  cached_tokens   integer not null default 0,
  output_tokens   integer not null default 0,
  cost_inr        numeric(10,5) not null default 0,
  latency_ms      integer not null,
  result          text not null check (result in ('ok','timeout','http_error','bad_json','refused')),
  created_at      timestamptz not null default now()
);
create index llm_calls_conversation on llm_calls (conversation_id);

create table schema_migrations (
  name       text primary key,
  applied_at timestamptz not null default now()
);

create table app_settings (
  key        text primary key,                             -- 'tms_change_policy', 'usd_inr'
  value      jsonb not null,
  updated_at timestamptz not null default now()
);
