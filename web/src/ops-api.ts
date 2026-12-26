// The console's calls (sections 9.6 and 9.7). Every one that changes something sends X-Requested-With.
import { call } from './api.ts';

export type Me = { name: string; role: 'admin' | 'agent' };
export type Alert = 'tms_key_rejected' | 'llm_credit' | 'llm_failing' | 'llm_cap' | 'no_sync';
export type Version = { version: number; needs_human: number; sync: { on: boolean; last_success_at: string | null }; alerts: Alert[] };

export type Sender = 'customer' | 'bot' | 'team';
export type Row = {
  id: string; awb: string; brand: string; customer: string; phone: string | null; reason_code: string; remark: string | null; language: string;
  state: string; mode: 'agent' | 'human'; holder: string | null; handoff_reason: string | null; close_reason: string | null; outcome: string | null; source: string;
  last_message: { from: Sender; by: string | null; text: string; at: string } | null;
  waiting_since: string | null;
};
export type Page = { total: number; page: number; per_page: number; conversations: Row[] };

export type Slot = 'morning' | 'afternoon' | 'evening';
export type Change = { kind: 'reattempt' | 'address' | 'prepaid' | 'rto'; body: Record<string, string> };
export type Write = {
  id: string; kind: Change['kind'] | 'opt_out'; body: Record<string, string>; status: string; attempts: number; confirmed_by: string | null;
  last_http: number | null; last_error: string | null; next_attempt_at: string | null; created_at: string; finished_at: string | null;
};
export type OpsMessage = { seq: number; from: Sender; by: string | null; text: string; at: string; language: string };
export type Draft = { goals: string[]; date?: string; slot?: Slot; line1?: string; landmark?: string; pincode?: string };
export type Detail = {
  id: string; state: string; mode: 'agent' | 'human'; holder: string | null; held_by_me: boolean; unchanged_since_takeover: boolean; language: string; source: string;
  outcome: string | null; handoff_reason: string | null; close_reason: string | null; next_action: 'remind' | 'handoff' | 'settle' | null; next_action_at: string | null;
  opted_out: boolean; chat_url: string; viewer: { phone_access: boolean; demo_tools: boolean };
  shipment: {
    id: string; awb: string; brand: string; allowed_actions: string[]; customer: string; phone: string | null; item: string | null; cod_amount: number | null;
    payment_mode: string; attempt_no: number; attempted_at: string; reason_code: string; remark: string | null;
    line1: string; landmark: string | null; city: string; pincode: string;
  };
  booking: { date: string; slot: Slot } | null;
  returning: boolean;
  draft: Draft;
  missing: string[];
  proposal: { text: string; actions: Change[] } | null;
  requested: Change[];
  bookable: { date: string; slots: Slot[] }[];
  rto_reasons: string[];
  approved_replies: { key: string; label: string; text: string }[];
  write_running: boolean;
  write_unclear: boolean;
  writes: Write[];
  messages: OpsMessage[];
};
export type TimelineEvent = { id: string; type: string; actor: string; by: string | null; at: string; data: Record<string, any>; write: string | null; text: string | null };
export type ProblemStatus = 'needs_human' | 'unknown' | 'rejected';
export type Problem = {
  id: string; status: ProblemStatus; kind: Write['kind']; body: Record<string, string>; attempts: number; last_http: number | null; last_error: string | null;
  next_attempt_at: string | null; created_at: string; conversation_id: string | null; awb: string; brand: string; customer: string;
  readback: 'match' | 'no_match' | 'cannot_tell' | null; checked: { by: string; note: string; at: string } | null;
};
export type Problems = { total: number; page: number; per_page: number; counts: Record<ProblemStatus, number>; writes: Problem[] };
export type Metrics = {
  from: string; to: string; go_live_at: string; contacted: number; replied: number; replied_pct: number | null; resolved: number; resolved_pct: number | null;
  rescued: number; rescued_pct: number | null; rescued_or_fixed: number; rescued_or_fixed_pct: number | null; median_minutes_to_resolve: number | null;
  within_30: { ndrs: number; in_time: number; pct: number | null }; needs_human: number; needs_human_pct: number | null; opted_out: number; opted_out_pct: number | null;
  by_outcome: Record<'reattempt' | 'address_updated' | 'prepaid' | 'rto', number>; write_health: Record<'response' | 'retry' | 'readback' | 'human', number>;
  messages_sent: number; message_price_inr: number;
  cost_inr: { llm_total: number; per_rescued_llm: number | null; per_rescued_estimated_live: number | null };
};
export type NotContacted = {
  id: string; awb: string; brand: string; customer: string; reason_code: string; remark: string | null; attempt_no: number; attempted_at: string;
  why: 'opted_out' | 'not_pilot' | 'old_customer' | 'limit' | 'waiting';
};
export type NotContactedPage = { total: number; page: number; per_page: number; shipments: NotContacted[] };
export type Policy = {
  second_reattempt: 'auto' | 'human'; rto_after_reattempt: 'auto' | 'human'; reattempt_after_rto: 'auto' | 'human' | 'recent'; second_address: 'auto' | 'human';
};
export type Status = {
  version: string; started_at: string;
  sync: { on: boolean; last_webhook_at: string | null; last_success_at: string | null; ndrs_imported: number; import_done: boolean; pages_left: number | null };
  tms: { calls: number; max: number; window_s: number; paused_until: string | null };
  llm: { model: string; off: 'credit' | 'cap' | 'paused' | null; failures_last_hour: number; cost_today_inr: number; cap_inr: number };
  demo: { on: boolean; failures_today: number; last_failure_at: string | null; last_failure: string | null; backup_until: string | null; backup_max: number };
  demo_backups_today: number;
  possible_address_leaks: number;
  tms_change_policy: Policy;
};
export type BrandSettings = {
  auto_contact: boolean; tone: 'friendly' | 'formal'; allowed_actions: string[]; languages: string[]; remind_after_min: number; handoff_after_min: number;
};
export type Brand = { key: string; name: string } & BrandSettings;

export type ActionBody =
  | { kind: 'reattempt'; date: string; slot: Slot; note?: string; replace?: boolean }
  | { kind: 'address'; line1: string; landmark: string; pincode: string; replace?: boolean }
  | { kind: 'prepaid'; replace?: boolean }
  | { kind: 'rto'; reason: string; replace?: boolean };

const OPS = { 'x-requested-with': 'ops' };
const read = <T>(url: string) => call<T>('GET', `/api/ops${url}`, undefined, 30_000, OPS);
// A change may wait for the TMS up to the server's own limit of 25 seconds.
const change = <T>(url: string, body?: unknown) => call<T>('POST', `/api/ops${url}`, body, 40_000, OPS);
const put = <T>(url: string, body: unknown) => call<T>('PUT', `/api/ops${url}`, body, 30_000, OPS);
const chat = (id: string) => `/conversations/${id}`;

export const opsApi = {
  me: () => call<Me>('GET', '/api/auth/me'),
  login: (email: string, password: string) => call<Me>('POST', '/api/auth/login', { email, password }),
  logout: () => call<null>('POST', '/api/auth/logout'),
  version: () => call<Version>('GET', '/api/ops/version', undefined, 10_000),
  conversations: (query: string) => read<Page>(`/conversations?${query}`),
  conversation: (id: string) => read<Detail>(chat(id)),
  timeline: (shipmentId: string) => read<{ events: TimelineEvent[] }>(`/shipments/${shipmentId}/timeline`),
  brands: () => read<{ brands: Brand[] }>('/brands'),
  checkPincode: (id: string, pincode: string) => read<{ ok: true }>(`${chat(id)}/pincode/${encodeURIComponent(pincode)}`),
  phone: (shipmentId: string) => read<{ phone: string }>(`/shipments/${shipmentId}/phone`),
  problems: (query: string) => read<Problems>(`/writes?${query}`),
  settle: (writeId: string, inTms: boolean, note: string) => change<{ status: string }>(`/writes/${writeId}/settle`, { in_tms: inTms, note }),
  metrics: (query: string) => read<Metrics>(`/metrics?${query}`),
  notContacted: (query: string) => read<NotContactedPage>(`/shipments?${query}`),
  startChat: (shipmentId: string) => change<{ conversation_id: string }>(`/shipments/${shipmentId}/start`),
  status: () => read<Status>('/status'),
  saveBrand: (key: string, settings: BrandSettings) => put<BrandSettings>(`/brands/${encodeURIComponent(key)}`, settings),
  savePolicy: (policy: Policy) => put<Policy>('/settings/tms-change-policy', policy),
  takeOver: (id: string) => change<{ mode: string }>(`${chat(id)}/takeover`),
  handBack: (id: string) => change<{ state: string }>(`${chat(id)}/release`),
  send: (id: string, text: string) => change<{ seq: number }>(`${chat(id)}/messages`, { text }),
  act: (id: string, body: ActionBody) => change<{ write_ids: string[]; status: string }>(`${chat(id)}/actions`, body),
  close: (id: string, note: string) => change<{ state: string }>(`${chat(id)}/close`, { note }),
  runTimer: (id: string) => change<{ action: string }>(`${chat(id)}/run-timer`),
};
