'use client';

import { useCallback, useEffect, useState } from 'react';
import { Loader2, X } from 'lucide-react';
import { toLocalDate } from '@/lib/calendar/timezone';
import type { CalendarEventView } from '@/types/ai';
import { apiFetch, ApiClientError, browserTimeZone } from './api';
import { formatEventWhen } from './format';

interface EventPickerProps {
  onSelect: (event: CalendarEventView) => void;
  onClose: () => void;
  onError: (error: ApiClientError) => void;
}

/** Lets the user pick the exact calendar event "this event" refers to. */
export default function EventPicker({ onSelect, onClose, onError }: EventPickerProps) {
  const [date, setDate] = useState(() => toLocalDate(new Date(), browserTimeZone() ?? 'UTC'));
  const [events, setEvents] = useState<CalendarEventView[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!date) return;
    setLoading(true);
    setError(null);
    try {
      const tz = browserTimeZone();
      const data = await apiFetch<{ events: CalendarEventView[] }>(
        `/api/calendar/events?startDate=${date}${tz ? `&timeZone=${encodeURIComponent(tz)}` : ''}`
      );
      setEvents(data.events);
    } catch (err) {
      const apiError = err instanceof ApiClientError ? err : new ApiClientError('Failed to load events.', 500);
      setError(apiError.message);
      onError(apiError);
    } finally {
      setLoading(false);
    }
  }, [date, onError]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="absolute bottom-full left-0 right-0 mb-2 z-20 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 shadow-lg">
      <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-gray-100 dark:border-gray-700">
        <p className="text-sm font-medium text-gray-900 dark:text-white">Select an event</p>
        <div className="flex items-center gap-2">
          <input
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className="rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 px-2 py-1 text-sm text-gray-900 dark:text-gray-100"
          />
          <button type="button" onClick={onClose} className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200" aria-label="Close">
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>
      <div className="max-h-64 overflow-y-auto p-2">
        {loading ? (
          <div className="flex justify-center py-6">
            <Loader2 className="h-5 w-5 animate-spin text-blue-600" />
          </div>
        ) : error ? (
          <p className="p-3 text-sm text-red-600 dark:text-red-400">{error}</p>
        ) : events.length === 0 ? (
          <p className="p-3 text-sm text-gray-500 dark:text-gray-400">No events on this date.</p>
        ) : (
          <ul className="space-y-1">
            {events.map((event) => (
              <li key={event.id}>
                <button
                  type="button"
                  onClick={() => onSelect(event)}
                  className="w-full text-left rounded-md px-3 py-2 hover:bg-blue-50 dark:hover:bg-blue-900/30"
                >
                  <p className="text-sm font-medium text-gray-900 dark:text-white truncate">{event.title}</p>
                  <p className="text-xs text-gray-500 dark:text-gray-400 truncate">
                    {formatEventWhen(event)}
                    {event.description ? ` · ${event.description.slice(0, 80)}` : ''}
                  </p>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
