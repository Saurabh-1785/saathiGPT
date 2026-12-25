-- $1 from, $2 to, $3 brand key or null, $4 sources or null, $5 go-live time, $6 price per sent message in rupees
with c as (
  select c.id, c.outcome, c.state, c.first_message_at, c.resolved_at, c.last_customer_at, n.attempted_at
  from conversations c
  join ndrs n on n.id = c.ndr_id
  join shipments s on s.id = c.shipment_id
  where c.first_message_at >= $1 and c.first_message_at < $2
    and ($3::text is null or s.brand_key = $3)
    and ($4::text[] is null or c.source = any ($4))
    and c.close_reason is distinct from 'superseded'
), cost as (
  select coalesce(sum(l.cost_inr), 0) as llm from llm_calls l join c on c.id = l.conversation_id
), sent as (
  select count(*) as n from messages m join c on c.id = m.conversation_id where m.sender in ('agent','human')
), t as (
  select
    count(*)                                                                           as contacted,
    count(*) filter (where last_customer_at is not null)                               as replied,
    count(*) filter (where outcome in ('reattempt','address_updated','prepaid','rto')) as resolved,
    count(*) filter (where outcome = 'reattempt')                                      as booked,
    count(*) filter (where outcome in ('reattempt','address_updated','prepaid'))       as fixed,
    count(*) filter (where outcome = 'rto')                                            as rto,
    count(*) filter (where state = 'needs_human')                                      as needs_human,
    count(*) filter (where outcome = 'opted_out')                                      as opted_out,
    percentile_cont(0.5) within group (order by extract(epoch from resolved_at - first_message_at) / 60)
      filter (where resolved_at is not null)                                           as median_minutes_to_resolve,
    count(*) filter (where attempted_at >= $5)                                         as fresh_ndrs,
    count(*) filter (where attempted_at >= $5
      and first_message_at - attempted_at <= interval '30 minutes')                    as fresh_within_30
  from c
)
select t.*,
  round(100.0 * booked / nullif(contacted, 0), 1)           as rescued_pct,
  round(100.0 * fixed / nullif(contacted, 0), 1)            as rescued_or_fixed_pct,
  round(100.0 * fresh_within_30 / nullif(fresh_ndrs, 0), 1) as within_30_pct,
  cost.llm                                                  as llm_cost_inr,
  sent.n                                                    as messages_sent,
  round((cost.llm + sent.n * $6::numeric) / nullif(booked, 0), 2) as est_live_cost_per_rescued
from t, cost, sent;
