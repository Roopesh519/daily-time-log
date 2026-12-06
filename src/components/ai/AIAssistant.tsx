'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { signIn } from 'next-auth/react';
import {
  CalendarDays,
  CalendarPlus,
  CalendarSearch,
  FileText,
  Loader2,
  MessageSquarePlus,
  Send,
  ShieldAlert,
  Sparkles,
  Wand2,
  X,
} from 'lucide-react';
import type { CalendarEventView, ChatAttachment, ChatMessageView, ChatResponse, GoogleConnectionStatus } from '@/types/ai';
import { apiFetch, ApiClientError, browserTimeZone } from './api';
import ChatMessage, { type ChatMessageHandlers } from './ChatMessage';
import EventPicker from './EventPicker';

const STORAGE_KEY = 'daily-time-log:ai-conversation';
const MAX_MESSAGE_LENGTH = 4000;

const QUICK_PROMPTS: { label: string; prompt: string; icon: typeof Sparkles; prefill?: boolean }[] = [
  { label: "Improve today's event descriptions", prompt: "Improve the descriptions of today's events for my timesheet.", icon: Wand2 },
  { label: "Generate today's timesheet", prompt: "Generate my timesheet for today.", icon: FileText },
  { label: "Summarize this week's activities", prompt: "Summarize this week's activities as a weekly timesheet.", icon: CalendarDays },
  { label: "Show today's calendar events", prompt: "Show today's calendar events.", icon: CalendarSearch },
  { label: 'Improve the description of my last meeting', prompt: 'Improve the description of my last meeting.', icon: Sparkles },
  { label: 'Create a calendar event', prompt: 'Create a calendar event called ', icon: CalendarPlus, prefill: true },
];

type DescriptionProposal = Extract<ChatAttachment, { type: 'description_proposal' }>;

interface AIAssistantProps {
  /** Called after changes are applied to Google Calendar (e.g. to refresh logs). */
  onCalendarChanged?: () => void;
}

const newId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`);

export default function AIAssistant({ onCalendarChanged }: AIAssistantProps) {
  const [conversationId, setConversationId] = useState<string | undefined>();
  const [messages, setMessages] = useState<ChatMessageView[]>([]);
  const [input, setInput] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [isRestoring, setIsRestoring] = useState(true);
  const [selectedEvent, setSelectedEvent] = useState<CalendarEventView | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [google, setGoogle] = useState<{ status: GoogleConnectionStatus; message?: string }>({ status: 'connected' });
  const [lastFailed, setLastFailed] = useState<{ text: string; selected: CalendarEventView | null } | null>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  // Restore the conversation from this browser session.
  useEffect(() => {
    const stored = typeof window !== 'undefined' ? sessionStorage.getItem(STORAGE_KEY) : null;
    if (!stored) {
      setIsRestoring(false);
      return;
    }
    apiFetch<{ conversationId: string; messages: ChatMessageView[] }>(`/api/ai/chat?conversationId=${encodeURIComponent(stored)}`)
      .then((data) => {
        setConversationId(data.conversationId);
        setMessages(data.messages);
      })
      .catch(() => sessionStorage.removeItem(STORAGE_KEY))
      .finally(() => setIsRestoring(false));
  }, []);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages.length, isSending]);

  const handleApiError = useCallback((error: ApiClientError) => {
    if (error.needsReauth) {
      setGoogle({ status: error.code === 'NOT_CONNECTED' ? 'not_connected' : 'reauth_required', message: error.message });
    }
  }, []);

  const send = useCallback(
    async (text: string, selected: CalendarEventView | null = selectedEvent, options: { isRetry?: boolean } = {}) => {
      const message = text.trim();
      if (!message || isSending) return;

      setIsSending(true);
      setLastFailed(null);
      setInput('');
      setSelectedEvent(null);
      setPickerOpen(false);

      // Optimistic user message (replaced by the server copy on success).
      const tempId = newId();
      setMessages((prev) => [
        ...prev.filter((m) => !m.isError),
        ...(options.isRetry
          ? []
          : [
              {
                id: tempId,
                role: 'user' as const,
                text: message,
                createdAt: new Date().toISOString(),
                selectedEvent: selected ? { id: selected.id, title: selected.title } : undefined,
              },
            ]),
      ]);

      try {
        const data = await apiFetch<ChatResponse>('/api/ai/chat', {
          method: 'POST',
          body: {
            conversationId,
            message,
            selectedEvent: selected ? { id: selected.id, title: selected.title } : undefined,
            timeZone: browserTimeZone(),
          },
        });
        setConversationId(data.conversationId);
        sessionStorage.setItem(STORAGE_KEY, data.conversationId);
        setGoogle(data.google);
        setMessages((prev) => {
          // Drop the optimistic copy of this message (for retries it is the last user message).
          const withoutOptimistic = options.isRetry
            ? prev.slice(0, prev.map((m) => m.role).lastIndexOf('user'))
            : prev.filter((m) => m.id !== tempId);
          return [...withoutOptimistic, data.userMessage, data.reply];
        });
      } catch (err) {
        const apiError = err instanceof ApiClientError ? err : new ApiClientError('Something went wrong.', 500);
        handleApiError(apiError);
        if (apiError.status === 404 && conversationId) {
          // Conversation expired: start a fresh one next time.
          sessionStorage.removeItem(STORAGE_KEY);
          setConversationId(undefined);
        }
        setLastFailed({ text: message, selected });
        setMessages((prev) => [
          ...prev,
          { id: newId(), role: 'assistant', text: apiError.message, createdAt: new Date().toISOString(), isError: true },
        ]);
      } finally {
        setIsSending(false);
        inputRef.current?.focus();
      }
    },
    [conversationId, handleApiError, isSending, selectedEvent]
  );

  const newChat = async () => {
    if (isSending) return;
    const id = conversationId;
    setMessages([]);
    setConversationId(undefined);
    setSelectedEvent(null);
    setLastFailed(null);
    sessionStorage.removeItem(STORAGE_KEY);
    if (id) {
      await apiFetch(`/api/ai/chat?conversationId=${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => undefined);
    }
  };

  const patchAttachment = useCallback((actionId: string, patch: Partial<ChatAttachment>) => {
    setMessages((prev) =>
      prev.map((m) =>
        m.attachments?.some((a) => 'actionId' in a && a.actionId === actionId)
          ? {
              ...m,
              attachments: m.attachments.map((a) =>
                'actionId' in a && a.actionId === actionId ? ({ ...a, ...patch } as ChatAttachment) : a
              ),
            }
          : m
      )
    );
  }, []);

  const replaceProposal = useCallback((oldActionId: string, next: DescriptionProposal) => {
    setMessages((prev) =>
      prev.map((m) =>
        m.attachments?.some((a) => 'actionId' in a && a.actionId === oldActionId)
          ? { ...m, attachments: m.attachments.map((a) => ('actionId' in a && a.actionId === oldActionId ? next : a)) }
          : m
      )
    );
  }, []);

  const handlers: ChatMessageHandlers = {
    conversationId,
    busy: isSending,
    onImproveEvent: (event) => send('Improve the description of this event for timesheet purposes.', event),
    onSelectEvent: (event) => {
      setSelectedEvent(event);
      inputRef.current?.focus();
    },
    onReplaceProposal: replaceProposal,
    onPatchAttachment: patchAttachment,
    onApiError: handleApiError,
    onCalendarChanged,
    onRetry: lastFailed ? () => send(lastFailed.text, lastFailed.selected, { isRetry: true }) : undefined,
  };

  const onQuickPrompt = (prompt: (typeof QUICK_PROMPTS)[number]) => {
    if (prompt.prefill) {
      setInput(prompt.prompt);
      inputRef.current?.focus();
    } else {
      void send(prompt.prompt, null);
    }
  };

  return (
    <div className="flex flex-col h-[calc(100vh-13rem)] min-h-[520px] bg-white dark:bg-gray-800 rounded-lg shadow-sm border border-gray-200 dark:border-gray-700 overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between gap-2 px-3 py-3 sm:px-4 border-b border-gray-200 dark:border-gray-700">
        <div className="flex items-center min-w-0">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-gradient-to-br from-blue-500 to-indigo-600 mr-3 flex-shrink-0">
            <Sparkles className="h-5 w-5 text-white" />
          </div>
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-gray-900 dark:text-white truncate">AI Timesheet Assistant</h2>
            <p className="text-xs text-gray-500 dark:text-gray-400 truncate">
              Improves event descriptions, manages your calendar and builds timesheets. Changes always need your confirmation.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={newChat}
          disabled={isSending || messages.length === 0}
          className="inline-flex items-center px-2.5 py-1.5 text-sm rounded-md border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-50 flex-shrink-0"
          title="Start a new conversation"
        >
          <MessageSquarePlus className="h-4 w-4 sm:mr-1.5" />
          <span className="hidden sm:inline">New chat</span>
        </button>
      </div>

      {google.status !== 'connected' && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 sm:px-4 bg-amber-50 dark:bg-amber-900/20 border-b border-amber-200 dark:border-amber-800">
          <p className="flex items-center text-sm text-amber-800 dark:text-amber-200">
            <ShieldAlert className="h-4 w-4 mr-1.5 flex-shrink-0" />
            {google.message ?? 'Google Calendar access is needed for this feature.'}
          </p>
          <button
            type="button"
            onClick={() => signIn('google', { callbackUrl: '/dashboard?tab=assistant' })}
            className="px-3 py-1 text-sm font-medium rounded-md bg-amber-600 text-white hover:bg-amber-700"
          >
            {google.status === 'not_connected' ? 'Connect Google' : 'Reconnect Google'}
          </button>
        </div>
      )}

      {/* Messages */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto px-3 py-4 sm:px-4 space-y-4">
        {isRestoring ? (
          <div className="flex h-full items-center justify-center">
            <Loader2 className="h-6 w-6 animate-spin text-blue-600" />
          </div>
        ) : messages.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center text-center px-2">
            <Sparkles className="h-10 w-10 text-blue-500 mb-3" />
            <p className="text-lg font-medium text-gray-900 dark:text-white">How can I help with your timesheet?</p>
            <p className="mt-1 max-w-md text-sm text-gray-500 dark:text-gray-400">
              Ask about your Google Calendar, turn short event notes into professional descriptions, or generate a timesheet.
            </p>
            <div className="mt-6 grid w-full max-w-2xl grid-cols-1 sm:grid-cols-2 gap-2">
              {QUICK_PROMPTS.map((prompt) => {
                const Icon = prompt.icon;
                return (
                  <button
                    key={prompt.label}
                    type="button"
                    onClick={() => onQuickPrompt(prompt)}
                    disabled={isSending}
                    className="flex items-center rounded-lg border border-gray-200 dark:border-gray-700 px-3 py-2.5 text-left text-sm text-gray-700 dark:text-gray-300 hover:border-blue-300 hover:bg-blue-50 dark:hover:border-blue-700 dark:hover:bg-blue-900/20 disabled:opacity-50"
                  >
                    <Icon className="h-4 w-4 mr-2 text-blue-600 dark:text-blue-400 flex-shrink-0" />
                    {prompt.label}
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          messages.map((message) => <ChatMessage key={message.id} message={message} handlers={handlers} />)
        )}

        {isSending && (
          <div className="flex items-center gap-2 text-sm text-gray-500 dark:text-gray-400">
            <div className="hidden sm:flex h-8 w-8 items-center justify-center rounded-full bg-blue-100 dark:bg-blue-900/40">
              <Loader2 className="h-4 w-4 animate-spin text-blue-600 dark:text-blue-400" />
            </div>
            <span className="inline-flex items-center rounded-2xl bg-gray-100 dark:bg-gray-700/60 px-3.5 py-2">
              <Loader2 className="h-4 w-4 mr-2 animate-spin sm:hidden" />
              Working on it…
            </span>
          </div>
        )}
      </div>

      {/* Composer */}
      <div className="relative border-t border-gray-200 dark:border-gray-700 p-3 sm:p-4">
        {pickerOpen && (
          <EventPicker
            onSelect={(event) => {
              setSelectedEvent(event);
              setPickerOpen(false);
              inputRef.current?.focus();
            }}
            onClose={() => setPickerOpen(false)}
            onError={handleApiError}
          />
        )}
        {selectedEvent && (
          <div className="mb-2 inline-flex max-w-full items-center rounded-full bg-blue-50 dark:bg-blue-900/30 px-3 py-1 text-xs text-blue-800 dark:text-blue-200">
            <span className="truncate">Selected event: {selectedEvent.title}</span>
            <button
              type="button"
              onClick={() => setSelectedEvent(null)}
              className="ml-1.5 text-blue-500 hover:text-blue-700 dark:hover:text-blue-100"
              aria-label="Clear selected event"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void send(input);
          }}
          className="flex items-end gap-2"
        >
          <button
            type="button"
            onClick={() => setPickerOpen((v) => !v)}
            className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg border border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700"
            title="Select a calendar event"
          >
            <CalendarSearch className="h-5 w-5" />
          </button>
          <textarea
            ref={inputRef}
            value={input}
            onChange={(e) => setInput(e.target.value.slice(0, MAX_MESSAGE_LENGTH))}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send(input);
              }
            }}
            rows={1}
            placeholder={selectedEvent ? 'What should I do with this event?' : 'Ask about your calendar or timesheet…'}
            className="min-h-[2.5rem] max-h-40 flex-1 resize-y rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 px-3 py-2 text-sm text-gray-900 dark:text-gray-100 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-blue-500"
            disabled={isSending}
            aria-label="Message the AI assistant"
          />
          <button
            type="submit"
            disabled={isSending || !input.trim()}
            className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50"
            aria-label="Send"
          >
            {isSending ? <Loader2 className="h-5 w-5 animate-spin" /> : <Send className="h-5 w-5" />}
          </button>
        </form>
        <p className="mt-1.5 text-[11px] text-gray-400 dark:text-gray-500">
          AI output can be inaccurate. Review drafts before applying; nothing changes in your calendar without your confirmation.
        </p>
      </div>
    </div>
  );
}
