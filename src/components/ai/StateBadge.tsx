import type { ActionState } from '@/types/ai';

const STYLES: Record<ActionState, { label: string; className: string }> = {
  pending: { label: 'Awaiting confirmation', className: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200' },
  applied: { label: 'Applied', className: 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-200' },
  partial: { label: 'Partially applied', className: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200' },
  failed: { label: 'Failed', className: 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200' },
  cancelled: { label: 'Cancelled', className: 'bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-300' },
  superseded: { label: 'Superseded', className: 'bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-300' },
  expired: { label: 'Expired', className: 'bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-300' },
};

export default function StateBadge({ state }: { state: ActionState }) {
  const style = STYLES[state] ?? STYLES.pending;
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium whitespace-nowrap ${style.className}`}>
      {style.label}
    </span>
  );
}
