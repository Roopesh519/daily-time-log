'use client';

import { useEffect, useState } from 'react';
import { AlertTriangle, Check, CheckCircle2, Copy, Edit3, ExternalLink, Loader2, RefreshCw, Send, X } from 'lucide-react';
import ConfirmationModal from '@/components/ConfirmationModal';
import type { ChatAttachment, OperationResult } from '@/types/ai';
import { apiFetch, ApiClientError, browserTimeZone } from './api';
import { formatEventWhen } from './format';
import StateBadge from './StateBadge';

type Proposal = Extract<ChatAttachment, { type: 'description_proposal' }>;

interface DescriptionComparisonProps {
  proposal: Proposal;
  conversationId?: string;
  /** Replace this proposal with a regenerated one. */
  onReplace: (oldActionId: string, next: Proposal) => void;
  onPatch: (actionId: string, patch: Partial<Proposal>) => void;
  onError: (error: ApiClientError) => void;
  onCalendarChanged?: () => void;
}

export default function DescriptionComparison({
  proposal,
  conversationId,
  onReplace,
  onPatch,
  onError,
  onCalendarChanged,
}: DescriptionComparisonProps) {
  const [draft, setDraft] = useState(proposal.appliedDescription ?? proposal.improved);
  const [isEditing, setIsEditing] = useState(false);
  const [extraContext, setExtraContext] = useState('');
  const [busy, setBusy] = useState<'regenerate' | 'apply' | 'cancel' | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setDraft(proposal.appliedDescription ?? proposal.improved);
    setIsEditing(false);
    setExtraContext('');
  }, [proposal.actionId, proposal.improved, proposal.appliedDescription]);

  const isPending = proposal.state === 'pending';
  const { event } = proposal;

  const handleError = (err: unknown) => {
    const apiError = err instanceof ApiClientError ? err : new ApiClientError('Something went wrong.', 500);
    setError(apiError.message);
    onError(apiError);
  };

  const regenerate = async () => {
    setBusy('regenerate');
    setError(null);
    try {
      const additionalContext = [proposal.additionalContext, extraContext.trim()].filter(Boolean).join('\n');
      const { proposal: next } = await apiFetch<{ proposal: Proposal }>('/api/ai/improve-description', {
        method: 'POST',
        body: {
          eventId: event.id,
          instructions: proposal.instructions,
          additionalContext: additionalContext || undefined,
          conversationId,
          replacesActionId: conversationId ? proposal.actionId : undefined,
          timeZone: browserTimeZone(),
        },
      });
      onReplace(proposal.actionId, next);
    } catch (err) {
      handleError(err);
    } finally {
      setBusy(null);
    }
  };

  const apply = async () => {
    setConfirmOpen(false);
    setBusy('apply');
    setError(null);
    try {
      const result = await apiFetch<{ state: Proposal['state']; results?: OperationResult[]; message: string }>(
        `/api/ai/actions/${proposal.actionId}`,
        { method: 'POST', body: { decision: 'confirm', description: draft } }
      );
      const applied = result.results?.[0];
      onPatch(proposal.actionId, {
        state: result.state,
        appliedDescription: applied?.ok ? applied.event?.description ?? draft : undefined,
      });
      if (!applied?.ok) setError(applied?.error ?? result.message);
      else onCalendarChanged?.();
    } catch (err) {
      handleError(err);
    } finally {
      setBusy(null);
    }
  };

  const cancel = async () => {
    setBusy('cancel');
    setError(null);
    try {
      await apiFetch(`/api/ai/actions/${proposal.actionId}`, { method: 'POST', body: { decision: 'cancel' } });
      onPatch(proposal.actionId, { state: 'cancelled' });
    } catch (err) {
      handleError(err);
    } finally {
      setBusy(null);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(draft);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setError('Could not copy to clipboard.');
    }
  };

  return (
    <div className="rounded-lg border border-blue-200 dark:border-blue-900 bg-white dark:bg-gray-800 overflow-hidden">
      <div className="px-3 py-2 sm:px-4 bg-blue-50 dark:bg-blue-900/20 border-b border-blue-100 dark:border-blue-900 flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-xs font-medium uppercase tracking-wide text-blue-700 dark:text-blue-300">Description improvement</p>
          <p className="font-medium text-gray-900 dark:text-white truncate" title={event.title}>
            {event.title}
          </p>
          <p className="text-xs text-gray-500 dark:text-gray-400">{formatEventWhen(event)}</p>
        </div>
        <div className="flex items-center gap-2 flex-shrink-0">
          <StateBadge state={proposal.state} />
          {event.htmlLink && (
            <a
              href={event.htmlLink}
              target="_blank"
              rel="noopener noreferrer"
              className="text-gray-400 hover:text-blue-600 dark:hover:text-blue-400"
              title="Open in Google Calendar"
            >
              <ExternalLink className="h-4 w-4" />
            </a>
          )}
        </div>
      </div>

      {proposal.status === 'needs_more_info' && proposal.questions.length > 0 && isPending && (
        <div className="mx-3 sm:mx-4 mt-3 rounded-md bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 p-3">
          <p className="flex items-center text-sm font-medium text-amber-800 dark:text-amber-200">
            <AlertTriangle className="h-4 w-4 mr-1.5" />
            More details would make this more accurate
          </p>
          <ul className="mt-1 list-disc pl-5 text-sm text-amber-800 dark:text-amber-200 space-y-0.5">
            {proposal.questions.map((q, i) => (
              <li key={i}>{q}</li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-amber-700 dark:text-amber-300">
            Answer below and regenerate, or reply in the chat. The draft only uses facts you have provided.
          </p>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 p-3 sm:p-4">
        <div>
          <p className="text-xs font-medium text-gray-500 dark:text-gray-400 mb-1">Original description</p>
          <div className="min-h-[8rem] rounded-md border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-900/40 p-3 text-sm text-gray-700 dark:text-gray-300 whitespace-pre-wrap">
            {proposal.original || <span className="italic text-gray-400">No description</span>}
          </div>
        </div>
        <div>
          <p className="text-xs font-medium text-gray-500 dark:text-gray-400 mb-1">
            {proposal.state === 'applied' ? 'Applied description' : isEditing ? 'AI-generated description (editing)' : 'AI-generated description'}
          </p>
          {isEditing && isPending ? (
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              rows={8}
              maxLength={8000}
              className="w-full min-h-[8rem] rounded-md border border-blue-300 dark:border-blue-700 bg-white dark:bg-gray-900 p-3 text-sm text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          ) : (
            <div className="min-h-[8rem] rounded-md border border-green-200 dark:border-green-900 bg-green-50/50 dark:bg-green-900/10 p-3 text-sm text-gray-800 dark:text-gray-200 whitespace-pre-wrap">
              {draft}
            </div>
          )}
        </div>
      </div>

      {isPending && (
        <div className="px-3 sm:px-4">
          <input
            type="text"
            value={extraContext}
            onChange={(e) => setExtraContext(e.target.value)}
            placeholder="Optional: add details for regeneration (features tested, bugs found…)"
            maxLength={1500}
            className="w-full rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 px-3 py-1.5 text-sm text-gray-900 dark:text-gray-100 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>
      )}

      {error && <p className="px-3 sm:px-4 pt-2 text-sm text-red-600 dark:text-red-400">{error}</p>}
      {proposal.state === 'applied' && (
        <p className="px-3 sm:px-4 pt-2 flex items-center text-sm text-green-700 dark:text-green-400">
          <CheckCircle2 className="h-4 w-4 mr-1.5" />
          Synced to Google Calendar. Other event details were left unchanged.
        </p>
      )}

      <div className="flex flex-wrap gap-2 p-3 sm:p-4">
        {isPending && (
          <>
            <button
              type="button"
              onClick={() => setConfirmOpen(true)}
              disabled={busy !== null || !draft.trim()}
              className="inline-flex items-center px-3 py-1.5 text-sm font-medium rounded-md bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {busy === 'apply' ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> : <Send className="h-4 w-4 mr-1.5" />}
              Apply to Google Calendar
            </button>
            <button
              type="button"
              onClick={() => setIsEditing((v) => !v)}
              disabled={busy !== null}
              className="inline-flex items-center px-3 py-1.5 text-sm font-medium rounded-md border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-50"
            >
              {isEditing ? <Check className="h-4 w-4 mr-1.5" /> : <Edit3 className="h-4 w-4 mr-1.5" />}
              {isEditing ? 'Done editing' : 'Edit'}
            </button>
            <button
              type="button"
              onClick={regenerate}
              disabled={busy !== null}
              className="inline-flex items-center px-3 py-1.5 text-sm font-medium rounded-md border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-50"
            >
              <RefreshCw className={`h-4 w-4 mr-1.5 ${busy === 'regenerate' ? 'animate-spin' : ''}`} />
              Regenerate
            </button>
          </>
        )}
        <button
          type="button"
          onClick={copy}
          className="inline-flex items-center px-3 py-1.5 text-sm font-medium rounded-md border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700"
        >
          {copied ? <Check className="h-4 w-4 mr-1.5 text-green-600" /> : <Copy className="h-4 w-4 mr-1.5" />}
          {copied ? 'Copied' : 'Copy'}
        </button>
        {isPending && (
          <button
            type="button"
            onClick={cancel}
            disabled={busy !== null}
            className="inline-flex items-center px-3 py-1.5 text-sm font-medium rounded-md text-gray-600 dark:text-gray-400 hover:text-red-600 dark:hover:text-red-400 disabled:opacity-50"
          >
            <X className="h-4 w-4 mr-1" />
            Cancel
          </button>
        )}
      </div>

      <ConfirmationModal
        isOpen={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        onConfirm={apply}
        type="info"
        title="Apply description to Google Calendar?"
        message={`This replaces the description of "${event.title}" in Google Calendar${
          proposal.original ? ' (the current description will be overwritten)' : ''
        }. The title, time, attendees, location and recurrence stay unchanged.${
          event.isRecurringInstance ? ' Only this occurrence of the recurring event is updated.' : ''
        }`}
        confirmText="Apply"
        isLoading={busy === 'apply'}
      />
    </div>
  );
}
