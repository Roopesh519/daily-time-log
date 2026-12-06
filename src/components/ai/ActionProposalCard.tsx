'use client';

import { useState } from 'react';
import { AlertTriangle, CheckCircle2, Loader2, XCircle } from 'lucide-react';
import ConfirmationModal from '@/components/ConfirmationModal';
import type { CalendarOperation, ChatAttachment, OperationResult } from '@/types/ai';
import { apiFetch, ApiClientError } from './api';
import { formatEventWhen, formatLocalRange } from './format';
import StateBadge from './StateBadge';

type Proposal = Extract<ChatAttachment, { type: 'action_proposal' }>;

interface ActionProposalCardProps {
  proposal: Proposal;
  onPatch: (actionId: string, patch: Partial<Proposal>) => void;
  onError: (error: ApiClientError) => void;
  onCalendarChanged?: () => void;
}

const KIND_STYLES = {
  create: { label: 'Create', className: 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-200' },
  update: { label: 'Update', className: 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-200' },
  delete: { label: 'Delete', className: 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200' },
};

function ChangeRow({ label, before, after }: { label: string; before?: string; after: string }) {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-[6rem_1fr] gap-1 sm:gap-2 text-sm">
      <span className="text-xs font-medium text-gray-500 dark:text-gray-400 sm:pt-0.5">{label}</span>
      <div className="min-w-0">
        {before !== undefined && (
          <p className="text-gray-500 dark:text-gray-400 line-through whitespace-pre-wrap break-words line-clamp-3">
            {before || '(empty)'}
          </p>
        )}
        <p className="text-gray-900 dark:text-gray-100 whitespace-pre-wrap break-words">{after || '(empty)'}</p>
      </div>
    </div>
  );
}

function OperationView({ op, result }: { op: CalendarOperation; result?: OperationResult }) {
  const style = KIND_STYLES[op.kind];
  const conflicts = op.kind !== 'delete' ? op.conflicts ?? [] : [];

  return (
    <li className="py-3 first:pt-0 last:pb-0">
      <div className="flex items-start gap-2">
        <span className={`mt-0.5 px-2 py-0.5 rounded text-xs font-medium ${style.className}`}>{style.label}</span>
        <div className="min-w-0 flex-1 space-y-2">
          {op.kind === 'create' && (
            <>
              <p className="font-medium text-gray-900 dark:text-white break-words">{op.create.title}</p>
              <p className="text-sm text-gray-600 dark:text-gray-300">
                {formatEventWhen({ allDay: op.create.allDay, startLocal: op.create.startLocal, endLocal: op.create.endLocal })}
              </p>
              {op.create.location && <ChangeRow label="Location" after={op.create.location} />}
              {op.create.description && <ChangeRow label="Description" after={op.create.description} />}
            </>
          )}
          {op.kind === 'update' && (
            <>
              <p className="font-medium text-gray-900 dark:text-white break-words">{op.before.title}</p>
              <p className="text-xs text-gray-500 dark:text-gray-400">{formatEventWhen(op.before)}</p>
              {op.changes.title !== undefined && <ChangeRow label="Title" before={op.before.title} after={op.changes.title} />}
              {op.changes.startLocal && op.changes.endLocal && (
                <ChangeRow
                  label="Time"
                  before={formatEventWhen(op.before)}
                  after={formatLocalRange(op.changes.startLocal, op.changes.endLocal)}
                />
              )}
              {op.changes.location !== undefined && (
                <ChangeRow label="Location" before={op.before.location ?? ''} after={op.changes.location} />
              )}
              {op.changes.description !== undefined && (
                <ChangeRow label="Description" before={op.before.description} after={op.changes.description} />
              )}
              {op.before.isRecurringInstance && (
                <p className="text-xs text-gray-500 dark:text-gray-400">Only this occurrence of the recurring event changes.</p>
              )}
            </>
          )}
          {op.kind === 'delete' && (
            <>
              <p className="font-medium text-gray-900 dark:text-white break-words">{op.before.title}</p>
              <p className="text-sm text-gray-600 dark:text-gray-300">{formatEventWhen(op.before)}</p>
              {op.before.isRecurringInstance && (
                <p className="text-xs text-gray-500 dark:text-gray-400">Only this occurrence of the recurring event is deleted.</p>
              )}
              {op.before.attendeesCount > 0 && (
                <p className="text-xs text-amber-700 dark:text-amber-300">
                  This event has {op.before.attendeesCount} attendee(s). They will not be notified automatically.
                </p>
              )}
            </>
          )}

          {conflicts.length > 0 && (
            <div className="flex items-start text-xs text-amber-700 dark:text-amber-300">
              <AlertTriangle className="h-3.5 w-3.5 mr-1 mt-0.5 flex-shrink-0" />
              <span>
                Overlaps with: {conflicts.map((c) => `${c.title} (${c.startLocal.slice(11)}–${c.endLocal.slice(11)})`).join(', ')}
              </span>
            </div>
          )}

          {result && (
            <p
              className={`flex items-center text-sm ${
                result.ok ? 'text-green-700 dark:text-green-400' : 'text-red-600 dark:text-red-400'
              }`}
            >
              {result.ok ? <CheckCircle2 className="h-4 w-4 mr-1" /> : <XCircle className="h-4 w-4 mr-1" />}
              {result.ok ? 'Done' : result.error}
            </p>
          )}
        </div>
      </div>
    </li>
  );
}

export default function ActionProposalCard({ proposal, onPatch, onError, onCalendarChanged }: ActionProposalCardProps) {
  const [busy, setBusy] = useState<'confirm' | 'cancel' | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const count = proposal.operations.length;
  const hasDelete = proposal.operations.some((op) => op.kind === 'delete');
  const isPending = proposal.state === 'pending';

  const decide = async (decision: 'confirm' | 'cancel') => {
    setConfirmOpen(false);
    setBusy(decision);
    setMessage(null);
    try {
      const result = await apiFetch<{ state: Proposal['state']; results?: OperationResult[]; message: string }>(
        `/api/ai/actions/${proposal.actionId}`,
        { method: 'POST', body: { decision } }
      );
      onPatch(proposal.actionId, { state: result.state, results: result.results });
      setMessage(result.message);
      if (decision === 'confirm' && result.results?.some((r) => r.ok)) onCalendarChanged?.();
    } catch (err) {
      const apiError = err instanceof ApiClientError ? err : new ApiClientError('Something went wrong.', 500);
      setMessage(apiError.message);
      onError(apiError);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div
      className={`rounded-lg border bg-white dark:bg-gray-800 overflow-hidden ${
        hasDelete ? 'border-red-200 dark:border-red-900' : 'border-gray-200 dark:border-gray-700'
      }`}
    >
      <div className="px-3 py-2 sm:px-4 border-b border-gray-100 dark:border-gray-700 flex items-center justify-between gap-2">
        <p className="text-sm font-medium text-gray-900 dark:text-white">
          Proposed calendar change{count === 1 ? '' : `s (${count})`}
        </p>
        <StateBadge state={proposal.state} />
      </div>

      <ul className="px-3 py-3 sm:px-4 divide-y divide-gray-100 dark:divide-gray-700">
        {proposal.operations.map((op, i) => (
          <OperationView key={i} op={op} result={proposal.results?.[i]} />
        ))}
      </ul>

      {message && (
        <p className="px-3 sm:px-4 pb-2 text-sm text-gray-600 dark:text-gray-300">{message}</p>
      )}

      {isPending && (
        <div className="flex flex-wrap gap-2 px-3 pb-3 sm:px-4">
          <button
            type="button"
            onClick={() => (hasDelete || count > 1 ? setConfirmOpen(true) : decide('confirm'))}
            disabled={busy !== null}
            className={`inline-flex items-center px-3 py-1.5 text-sm font-medium rounded-md text-white disabled:opacity-50 ${
              hasDelete ? 'bg-red-600 hover:bg-red-700' : 'bg-blue-600 hover:bg-blue-700'
            }`}
          >
            {busy === 'confirm' && <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />}
            {count === 1 ? 'Confirm' : `Confirm all ${count}`}
          </button>
          <button
            type="button"
            onClick={() => decide('cancel')}
            disabled={busy !== null}
            className="inline-flex items-center px-3 py-1.5 text-sm font-medium rounded-md border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-50"
          >
            Cancel
          </button>
        </div>
      )}

      <ConfirmationModal
        isOpen={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        onConfirm={() => decide('confirm')}
        type={hasDelete ? 'danger' : 'warning'}
        title={hasDelete ? 'Delete calendar event(s)?' : `Apply ${count} calendar changes?`}
        message={
          hasDelete
            ? 'Deleted events are removed from your Google Calendar. This cannot be undone from this app.'
            : `All ${count} changes listed will be applied to your Google Calendar.`
        }
        confirmText={hasDelete ? 'Delete' : 'Apply all'}
        isLoading={busy === 'confirm'}
      />
    </div>
  );
}
