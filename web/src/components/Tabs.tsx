// The quick views on top of a list.
export function Tabs({ label, tabs, open, onOpen }: { label: string; tabs: { key: string; label: string }[]; open: string; onOpen: (key: string) => void }) {
  return (
    <div className="flex gap-1 overflow-x-auto border-b border-line bg-white px-3" role="group" aria-label={label}>
      {tabs.map((t) => (
        <button key={t.key} type="button" aria-pressed={t.key === open} onClick={() => onOpen(t.key)} className={`min-h-11 shrink-0 border-b-2 px-3 font-semibold ${t.key === open ? 'border-accent text-accent' : 'border-transparent text-soft hover:text-ink'}`}>
          {t.label}
        </button>
      ))}
    </div>
  );
}
