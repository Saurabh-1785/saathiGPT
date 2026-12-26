// What a person can do in a chat (section 10.4). The server checks every rule again; this page only
// offers what can work: days without Sundays, open slots, actions the brand allows.
import { type FormEvent, type ReactNode, useState } from 'react';
import { isPincode, NOT_A_PINCODE } from '../../../src/rules/pincode.ts';
import { type ActionBody, type Change, type Detail, opsApi, type Slot } from '../ops-api.ts';
import { linkTo } from '../router.ts';
import { leaveQuestion } from '../takeover-text.ts';
import { useChange, useChanging } from '../use-change.ts';
import { changeText, dayText, slotText } from '../words.ts';
import { Button, FIELD, FieldProblem, FormProblem, Problem, problemText } from './ui.tsx';

type FormProps = { chat: Detail; onDone: (message: string) => void; onCancel: () => void };

const RESULT: Record<string, string> = {
  confirmed: 'Done. The TMS confirmed the change.',
  rejected: 'The TMS refused this change. Nothing was changed.',
  needs_human: 'We could not find out if the TMS has this change. Check it in the TMS.',
};
const resultText = (status: string) => RESULT[status] ?? 'Sent. The TMS has not confirmed it yet; this page shows it when it does.';

function useAction(chat: Detail, onDone: (message: string) => void) {
  return useChange(chat.id, (body: ActionBody) => opsApi.act(chat.id, body), (r) => onDone(resultText(r.status)));
}

// `fields`: the ones whose problem the form shows itself, at the field.
function Submit({ chat, pending, label, error, fields, onCancel, disabled = false }: { chat: Detail; pending: boolean; label: string; error: unknown; fields?: string[]; onCancel: () => void; disabled?: boolean }) {
  const changing = useChanging(chat.id);
  return (
    <div className="space-y-2">
      <FormProblem error={error} {...(fields ? { fields } : {})} />
      <div className="flex gap-2">
        <Button type="submit" kind="main" disabled={disabled || changing || chat.write_running}>{pending ? 'Waiting for the TMS…' : label}</Button>
        <Button onClick={onCancel} disabled={pending}>Cancel</Button>
      </div>
    </div>
  );
}

function Replace({ chat, checked, onChange }: { chat: Detail; checked: boolean; onChange: (v: boolean) => void }) {
  if (!chat.booking) return null;
  return (
    <label className="flex items-start gap-2 rounded-lg bg-accent-soft p-2.5">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="mt-0.5 size-4 accent-accent" />
      <span>Delivery is booked for <b>{slotText(chat.booking)}</b>. Replace the existing booking.</span>
    </label>
  );
}

const CHOICE = 'grid min-h-10 cursor-pointer place-items-center rounded-lg border px-2 text-center font-semibold has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-accent has-disabled:cursor-not-allowed has-disabled:text-soft/60 has-disabled:line-through';
const chosen = (on: boolean) => (on ? 'border-accent bg-accent text-white' : 'border-line bg-white');

function BookForm({ chat, onDone, onCancel }: FormProps) {
  const [date, setDate] = useState('');
  const [slot, setSlot] = useState<Slot | ''>('');
  const [note, setNote] = useState('');
  const [replace, setReplace] = useState(false);
  const action = useAction(chat, onDone);
  const slots = chat.bookable.find((d) => d.date === date)?.slots;
  const pick = (day: string) => {
    setDate(day);
    if (slot && !chat.bookable.find((d) => d.date === day)?.slots.includes(slot)) setSlot('');
  };
  function submit(e: FormEvent) {
    e.preventDefault();
    if (date && slot) action.mutate({ kind: 'reattempt', date, slot, ...(note.trim() ? { note: note.trim() } : {}), ...(chat.booking ? { replace } : {}) });
  }
  return (
    <form onSubmit={submit} className="space-y-3">
      <fieldset>
        <legend className="mb-1 font-semibold">Day</legend>
        <div className="grid grid-cols-2 gap-2">
          {chat.bookable.map((d) => (
            <label key={d.date} className={`${CHOICE} ${chosen(date === d.date)}`}>
              <input type="radio" name="day" className="sr-only" checked={date === d.date} onChange={() => pick(d.date)} />
              {dayText(d.date)}
            </label>
          ))}
        </div>
        <FieldProblem error={action.error} field="date" />
      </fieldset>
      <fieldset>
        <legend className="mb-1 font-semibold">Slot</legend>
        <div className="grid grid-cols-3 gap-2">
          {(['morning', 'afternoon', 'evening'] as const).map((s) => (
            <label key={s} className={`${CHOICE} ${chosen(slot === s)}`}>
              <input type="radio" name="slot" className="sr-only" disabled={slots !== undefined && !slots.includes(s)} checked={slot === s} onChange={() => setSlot(s)} />
              {s[0]!.toUpperCase() + s.slice(1)}
            </label>
          ))}
        </div>
        <FieldProblem error={action.error} field="slot" />
      </fieldset>
      <label className="block font-semibold">
        Note for the courier <span className="font-normal text-soft">(optional)</span>
        <input value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} className={`${FIELD} mt-1 font-normal`} />
        <FieldProblem error={action.error} field="note" />
      </label>
      <Replace chat={chat} checked={replace} onChange={setReplace} />
      <Submit chat={chat} pending={action.isPending} label="Book re-attempt" error={action.error} fields={['date', 'slot', 'note']} onCancel={onCancel} disabled={!date || !slot || (chat.booking !== null && !replace)} />
    </form>
  );
}

function AddressForm({ chat, onDone, onCancel }: FormProps) {
  const { shipment: s, draft } = chat;
  const [line1, setLine1] = useState(draft.line1 ?? s.line1);
  const [landmark, setLandmark] = useState(draft.landmark ?? s.landmark ?? '');
  const [pincode, setPincode] = useState(draft.pincode ?? s.pincode);
  const [check, setCheck] = useState<{ pin: string; text: string; ok: boolean } | null>(null);
  const action = useAction(chat, onDone);

  async function checkPincode() {
    const pin = pincode.trim();
    if (!pin || check?.pin === pin) return;
    if (!isPincode(pin)) return setCheck({ pin, text: NOT_A_PINCODE, ok: false });
    setCheck({ pin, text: 'Checking the pincode…', ok: true });
    // An answer for a pincode that has changed since is dropped.
    const answer = (text: string, ok: boolean) => setCheck((now) => (now?.pin === pin ? { pin, text, ok } : now));
    try {
      await opsApi.checkPincode(chat.id, pin);
      answer(`We deliver to ${pin}.`, true);
    } catch (e) {
      answer(problemText(e), false);
    }
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    action.mutate({ kind: 'address', line1: line1.trim(), landmark: landmark.trim(), pincode: pincode.trim() });
  }
  const label = 'block font-semibold';
  const field = `${FIELD} mt-1 font-normal`;
  return (
    <form onSubmit={submit} className="space-y-3">
      <label className={label}>House number, street and area<input required maxLength={200} value={line1} onChange={(e) => setLine1(e.target.value)} className={field} /><FieldProblem error={action.error} field="line1" /></label>
      <label className={label}>Landmark <span className="font-normal text-soft">(empty if there is none)</span><input maxLength={200} value={landmark} onChange={(e) => setLandmark(e.target.value)} className={field} /><FieldProblem error={action.error} field="landmark" /></label>
      <label className={label}>
        Pincode in {s.city}
        <input required inputMode="numeric" maxLength={6} value={pincode} onChange={(e) => setPincode(e.target.value)} onBlur={() => void checkPincode()} aria-describedby="pincode-check" className={field} />
        <FieldProblem error={action.error} field="pincode" />
      </label>
      <p id="pincode-check" role="status" className={check && !check.ok ? 'font-semibold' : 'text-soft'}>{check?.pin === pincode.trim() ? check.text : 'Checked when you leave the field.'}</p>
      <Submit chat={chat} pending={action.isPending} label="Update address" error={action.error} fields={['line1', 'landmark', 'pincode']} onCancel={onCancel} disabled={!line1.trim() || !pincode.trim() || (check?.pin === pincode.trim() && !check.ok)} />
    </form>
  );
}

function PrepaidForm({ chat, onDone, onCancel }: FormProps) {
  const action = useAction(chat, onDone);
  return (
    <form onSubmit={(e) => { e.preventDefault(); action.mutate({ kind: 'prepaid' }); }} className="space-y-3">
      <p>The TMS will send the payment link. Continue?</p>
      <Submit chat={chat} pending={action.isPending} label="Switch to prepaid" error={action.error} onCancel={onCancel} />
    </form>
  );
}

function RtoForm({ chat, onDone, onCancel }: FormProps) {
  const [reason, setReason] = useState('');
  const [replace, setReplace] = useState(false);
  const action = useAction(chat, onDone);
  return (
    <form onSubmit={(e) => { e.preventDefault(); action.mutate({ kind: 'rto', reason, ...(chat.booking ? { replace } : {}) }); }} className="space-y-3">
      <label className="block font-semibold">
        Reason
        <select required value={reason} onChange={(e) => setReason(e.target.value)} className={`${FIELD} mt-1 font-normal`}>
          <option value="">Choose a reason</option>
          {chat.rto_reasons.map((r) => <option key={r}>{r}</option>)}
        </select>
        <FieldProblem error={action.error} field="reason" />
      </label>
      <Replace chat={chat} checked={replace} onChange={setReplace} />
      <p>The parcel goes back to the brand. Mark it as RTO?</p>
      <Submit chat={chat} pending={action.isPending} label="Mark RTO" error={action.error} fields={['reason']} onCancel={onCancel} disabled={!reason || (chat.booking !== null && !replace)} />
    </form>
  );
}

function CloseForm({ chat, onDone, onCancel }: FormProps) {
  const [note, setNote] = useState('');
  const question = leaveQuestion(chat, 'Close the chat');
  const close = useChange(chat.id, () => opsApi.close(chat.id, note.trim()), () => onDone('The chat is closed.'));
  return (
    <form onSubmit={(e) => { e.preventDefault(); close.mutate(undefined); }} className="space-y-3">
      {question && <Problem>{question}</Problem>}
      <label className="block font-semibold">
        Why do you close it?
        <input required maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} className={`${FIELD} mt-1 font-normal`} />
        <FieldProblem error={close.error} field="note" />
      </label>
      <Submit chat={chat} pending={close.isPending} label={question ? 'Close anyway' : 'Close chat'} error={close.error} fields={['note']} onCancel={onCancel} disabled={!note.trim()} />
    </form>
  );
}

// The change the customer asked for after a booking. Same action, filled in already.
function bodyOf(c: Change, replace: boolean): ActionBody {
  const b = c.body;
  if (c.kind === 'reattempt') return { kind: 'reattempt', date: b.date!, slot: b.slot as Slot, replace };
  if (c.kind === 'address') return { kind: 'address', line1: b.line1!, landmark: b.landmark ?? '', pincode: b.pincode! };
  return c.kind === 'prepaid' ? { kind: 'prepaid' } : { kind: 'rto', reason: b.reason!, replace };
}

function Requested({ chat, onDone }: { chat: Detail; onDone: (message: string) => void }) {
  const action = useAction(chat, onDone);
  const changing = useChanging(chat.id);
  if (!chat.requested.length) return null;
  return (
    <div className="rounded-lg border border-accent bg-accent-soft p-3">
      <h3 className="font-semibold">Requested change</h3>
      <p className="text-soft">The customer asked for this after {chat.booking ? `the booking on ${slotText(chat.booking)}` : 'an earlier change'}.</p>
      <ul className="mt-2 space-y-2">
        {chat.requested.map((c) => (
          <li key={c.kind}>
            <p className="wrap-anywhere font-semibold">{changeText(c)}</p>
            {chat.held_by_me && !chat.opted_out && (
              <Button kind="main" className="mt-1.5" disabled={changing || chat.write_running} onClick={() => action.mutate(bodyOf(c, chat.booking !== null))}>
                {action.isPending ? 'Waiting for the TMS…' : 'Submit this change'}
              </Button>
            )}
          </li>
        ))}
      </ul>
      {action.isError && <div className="mt-2"><Problem>{problemText(action.error)}</Problem></div>}
    </div>
  );
}

type FormKey = 'reattempt' | 'address' | 'prepaid' | 'rto' | 'close';
const FORM: Record<FormKey, { label: string; form: (p: FormProps) => ReactNode }> = {
  reattempt: { label: 'Book re-attempt', form: BookForm },
  address: { label: 'Update address', form: AddressForm },
  prepaid: { label: 'Switch to prepaid', form: PrepaidForm },
  rto: { label: 'Mark RTO', form: RtoForm },
  close: { label: 'Close chat', form: CloseForm },
};
const TIMER: Record<string, string> = { remind: 'Send the reminder now', handoff: 'Pass to a person now', settle: 'Finish the chat now' };

export function Actions({ chat, isAdmin }: { chat: Detail; isAdmin: boolean }) {
  const [open, setOpen] = useState<FormKey | null>(null);
  const [message, setMessage] = useState('');
  const changing = useChanging(chat.id);
  const timer = useChange(chat.id, () => opsApi.runTimer(chat.id), () => setMessage('Done.'));
  if (chat.opted_out) return <p className="text-soft">This customer said STOP. No change can be made here.</p>;
  if (chat.close_reason === 'superseded') return null;

  const done = (text: string) => {
    setOpen(null);
    setMessage(text);
  };
  const forTms = chat.held_by_me ? (['reattempt', 'address', ...(chat.shipment.allowed_actions.includes('prepaid') ? ['prepaid'] : []), 'rto'] as FormKey[]) : [];
  const mayClose = chat.state !== 'closed' && (chat.mode === 'agent' || chat.held_by_me || isAdmin);
  const keys: FormKey[] = [...forTms, ...(mayClose ? (['close'] as const) : [])];
  const off = changing || chat.write_running;
  const Form = open && keys.includes(open) ? FORM[open].form : null;

  return (
    <div className="space-y-3">
      <Requested chat={chat} onDone={done} />
      {chat.write_unclear && <Problem>An earlier change needs checking in the TMS. Until then no new change can be sent. <a {...linkTo('/ops/tms-problems?status=needs_human')} className="text-accent underline">Open TMS problems</a></Problem>}
      {chat.write_running && <p role="status" className="rounded-lg bg-amber-soft px-3 py-2 font-semibold text-amber">Waiting for the TMS</p>}
      {message && !off && <p role="status" className="rounded-lg bg-accent-soft px-3 py-2 font-semibold">{message}</p>}
      {!chat.held_by_me && <p className="text-soft">{chat.mode === 'human' ? `Only ${chat.holder} can change this shipment now.` : 'Take over the chat to book, change the address or return the parcel.'}</p>}
      {Form && open ? (
        <div className="rounded-lg border border-line p-3">
          <h3 className="mb-3 text-base font-semibold">{FORM[open].label}</h3>
          <Form chat={chat} onDone={done} onCancel={() => setOpen(null)} />
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-2">
          {keys.map((k) => (
            <Button key={k} disabled={off || (k !== 'close' && chat.write_unclear)} onClick={() => { setOpen(k); setMessage(''); }}>{FORM[k].label}</Button>
          ))}
          {chat.viewer.demo_tools && chat.mode === 'agent' && chat.next_action && (
            <Button disabled={off} onClick={() => timer.mutate(undefined)} title="Demo only: does not wait for the timer">{TIMER[chat.next_action]}</Button>
          )}
        </div>
      )}
      {timer.isError && <Problem>{problemText(timer.error)}</Problem>}
    </div>
  );
}
