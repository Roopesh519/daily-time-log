'use client';

import { useState } from 'react';
import { AlertCircle, Bot, CalendarCheck, RotateCcw, User } from 'lucide-react';
import type { CalendarEventView, ChatAttachment, ChatMessageView } from '@/types/ai';
import type { ApiClientError } from './api';
import ActionProposalCard from './ActionProposalCard';
import DescriptionComparison from './DescriptionComparison';
import EventCard from './EventCard';
import MarkdownText from './MarkdownText';
import TimesheetPreview from './TimesheetPreview';

type DescriptionProposal = Extract<ChatAttachment, { type: 'description_proposal' }>;

export interface ChatMessageHandlers {
  conversationId?: string;
  busy: boolean;
  onImproveEvent: (event: CalendarEventView) => void;
  onSelectEvent: (event: CalendarEventView) => void;
  onReplaceProposal: (oldActionId: string, next: DescriptionProposal) => void;
  onPatchAttachment: (actionId: string, patch: Partial<ChatAttachment>) => void;
  onApiError: (error: ApiClientError) => void;
  onCalendarChanged?: () => void;
  onRetry?: () => void;
}

const COLLAPSED_EVENT_COUNT = 6;

function EventList({ attachment, handlers }: { attachment: Extract<ChatAttachment, { type: 'events' }>; handlers: ChatMessageHandlers }) {
  const [expanded, setExpanded] = useState(false);
  const visible = expanded ? attachment.events : attachment.events.slice(0, COLLAPSED_EVENT_COUNT);
  return (
    <div>
      <p className="flex items-center text-xs font-medium text-gray-500 dark:text-gray-400 mb-2">
        <CalendarCheck className="h-3.5 w-3.5 mr-1" />
        {attachment.heading} · {attachment.events.length} event{attachment.events.length === 1 ? '' : 's'}
      </p>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-2">
        {visible.map((event) => (
          <EventCard
            key={event.id}
            event={event}
            disabled={handlers.busy}
            onImprove={handlers.onImproveEvent}
            onSelect={handlers.onSelectEvent}
          />
        ))}
      </div>
      {attachment.events.length > COLLAPSED_EVENT_COUNT && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="mt-2 text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline"
        >
          {expanded ? 'Show fewer' : `Show all ${attachment.events.length} events`}
        </button>
      )}
    </div>
  );
}

function Attachment({ attachment, handlers }: { attachment: ChatAttachment; handlers: ChatMessageHandlers }) {
  switch (attachment.type) {
    case 'events':
      return <EventList attachment={attachment} handlers={handlers} />;
    case 'description_proposal':
      return (
        <DescriptionComparison
          proposal={attachment}
          conversationId={handlers.conversationId}
          onReplace={handlers.onReplaceProposal}
          onPatch={handlers.onPatchAttachment}
          onError={handlers.onApiError}
          onCalendarChanged={handlers.onCalendarChanged}
        />
      );
    case 'action_proposal':
      return (
        <ActionProposalCard
          proposal={attachment}
          onPatch={handlers.onPatchAttachment}
          onError={handlers.onApiError}
          onCalendarChanged={handlers.onCalendarChanged}
        />
      );
    case 'timesheet':
      return <TimesheetPreview timesheet={attachment.timesheet} />;
    default:
      return null;
  }
}

export default function ChatMessage({ message, handlers }: { message: ChatMessageView; handlers: ChatMessageHandlers }) {
  const isUser = message.role === 'user';

  if (isUser) {
    return (
      <div className="flex justify-end gap-2">
        <div className="max-w-[85%] sm:max-w-[75%]">
          {message.selectedEvent && (
            <p className="mb-1 text-right text-xs text-gray-500 dark:text-gray-400 truncate">
              Selected: {message.selectedEvent.title}
            </p>
          )}
          <div className="rounded-2xl rounded-tr-sm bg-blue-600 px-3.5 py-2 text-sm text-white whitespace-pre-wrap break-words">
            {message.text}
          </div>
        </div>
        <div className="hidden sm:flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full bg-gray-200 dark:bg-gray-700">
          <User className="h-4 w-4 text-gray-600 dark:text-gray-300" />
        </div>
      </div>
    );
  }

  return (
    <div className="flex gap-2">
      <div
        className={`hidden sm:flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full ${
          message.isError ? 'bg-red-100 dark:bg-red-900/40' : 'bg-blue-100 dark:bg-blue-900/40'
        }`}
      >
        {message.isError ? (
          <AlertCircle className="h-4 w-4 text-red-600 dark:text-red-400" />
        ) : (
          <Bot className="h-4 w-4 text-blue-600 dark:text-blue-400" />
        )}
      </div>
      <div className="min-w-0 flex-1 space-y-3">
        <div
          className={`inline-block max-w-full rounded-2xl rounded-tl-sm px-3.5 py-2 ${
            message.isError
              ? 'bg-red-50 dark:bg-red-900/20 text-red-800 dark:text-red-200 border border-red-200 dark:border-red-800'
              : 'bg-gray-100 dark:bg-gray-700/60 text-gray-900 dark:text-gray-100'
          }`}
        >
          <MarkdownText text={message.text} />
          {message.isError && handlers.onRetry && (
            <button
              type="button"
              onClick={handlers.onRetry}
              disabled={handlers.busy}
              className="mt-2 inline-flex items-center text-xs font-medium text-red-700 dark:text-red-300 hover:underline disabled:opacity-50"
            >
              <RotateCcw className="h-3.5 w-3.5 mr-1" />
              Retry
            </button>
          )}
        </div>
        {message.attachments?.map((attachment, i) => (
          <Attachment key={'actionId' in attachment ? attachment.actionId : `${attachment.type}-${i}`} attachment={attachment} handlers={handlers} />
        ))}
      </div>
    </div>
  );
}
