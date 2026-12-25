// The right column (section 10.4): the shipment, its address, booking and draft.
import { useMutation } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { type Detail, opsApi } from '../ops-api.ts';
import { changeText, dayText, DETAIL, GOAL, PAYMENT, REASON, say, slotText, SOURCE } from '../words.ts';
import { Ago, problemText } from './ui.tsx';

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-b border-line px-4 py-3">
      <h2 className="mb-1.5 font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[6.5rem_1fr] items-baseline gap-x-3 gap-y-1">
      {rows.filter(([, value]) => value !== null && value !== undefined && value !== '').map(([name, value]) => (
        <div key={name} className="contents"><dt className="text-soft">{name}</dt><dd className="wrap-anywhere">{value}</dd></div>
      ))}
    </dl>
  );
}

const LINK = 'min-h-10 font-semibold lg:min-h-0 text-accent underline';

// The full number stays on the screen only while this chat is open. The server notes who looked.
function Phone({ chat }: { chat: Detail }) {
  const show = useMutation({ mutationFn: () => opsApi.phone(chat.shipment.id) });
  return (
    <>
      <span className="tabular-nums">{show.data?.phone ?? chat.shipment.phone ?? 'Not known'}</span>
      {chat.viewer.phone_access && !show.data && (
        <button type="button" disabled={show.isPending} onClick={() => show.mutate()} className={`${LINK} ml-3`}>{show.isPending ? 'Loading…' : 'Show phone'}</button>
      )}
      {show.isError && <span role="alert" className="block font-semibold">{problemText(show.error)}</span>}
    </>
  );
}

function CopyLink({ url }: { url: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => void navigator.clipboard.writeText(`${location.origin}${url}`).then(() => setCopied(true));
  return <button type="button" onClick={copy} className={`${LINK} mt-1`}>{copied ? 'Copied' : 'Copy the customer’s chat link'}</button>;
}

export function ShipmentCard({ chat, actions }: { chat: Detail; actions: ReactNode }) {
  const { shipment: s, draft: d, proposal } = chat;
  const change = proposal?.actions.find((a) => a.kind === 'address')?.body;
  const proposed = change ?? (d.goals.includes('address') && (d.line1 || d.pincode) ? { line1: d.line1, landmark: d.landmark, city: s.city, pincode: d.pincode } : null);
  const collected: [string, ReactNode][] = [
    ['Wants', d.goals.map((g) => say(GOAL, g)).join(', ')],
    [DETAIL.date!, d.date && dayText(d.date)], [DETAIL.slot!, d.slot], ['House, area', d.line1], [DETAIL.landmark!, d.landmark], [DETAIL.pincode!, d.pincode],
  ];
  const nothing = collected.every(([, value]) => !value);

  return (
    <div className="bg-white">
      <Part title="Actions">{actions}</Part>
      <Part title="Booking">
        <p className={chat.booking ? 'font-semibold text-green' : 'text-soft'}>{chat.booking ? slotText(chat.booking) : chat.returning ? 'None. The parcel goes back to the brand.' : 'None'}</p>
      </Part>
      <Part title="Shipment">
        <Facts rows={[
          ['AWB', s.awb], ['Brand', s.brand], ['Item', s.item], ['Cash to pay', s.cod_amount === null ? null : `₹${s.cod_amount}`], ['Payment', say(PAYMENT, s.payment_mode)],
          ['Problem', say(REASON, s.reason_code)], ['Courier note', s.remark],
          ['Attempt', <>Number {s.attempt_no}, <Ago at={s.attempted_at} /></>],
          ['Phone', <Phone chat={chat} />], ['Source', say(SOURCE, chat.source)],
        ]} />
        <CopyLink url={chat.chat_url} />
      </Part>
      <Part title="Address">
        <Facts rows={[['Now', [s.line1, s.landmark, s.city, s.pincode].filter(Boolean).join(', ')], ['Proposed', proposed && [proposed.line1, proposed.landmark, proposed.city, proposed.pincode].filter(Boolean).join(', ')]]} />
      </Part>
      <Part title="Draft">
        {nothing ? <p className="text-soft">The customer has given no details yet.</p> : <Facts rows={collected} />}
        {chat.missing.length > 0 && <p className="mt-1.5"><span className="text-soft">Still missing: </span><b>{chat.missing.map((m) => DETAIL[m]).join(', ')}</b></p>}
        {proposal && <p className="mt-1.5"><span className="text-soft">Waiting for a yes to: </span><b className="wrap-anywhere">{proposal.actions.map(changeText).join('; ')}</b></p>}
      </Part>
    </div>
  );
}
