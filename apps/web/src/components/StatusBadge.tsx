import { type StudioStatus, statusLabel } from '@/lib/studios';

export function StatusBadge({ status }: { status: StudioStatus }) {
  const color = status === 'available' ? 'text-success border-success/50 bg-success/15' : status === 'preview' ? 'text-warning border-warning/50 bg-warning/15' : 'text-text-muted border-border bg-raised';
  return <span className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${color}`}>{statusLabel(status)}</span>;
}
