'use client';

import { CalendarClock, ExternalLink, MapPin, Repeat, Sparkles, Users } from 'lucide-react';
import type { CalendarEventView } from '@/types/ai';
import { eventDurationLabel, formatEventWhen } from './format';

interface EventCardProps {
  event: CalendarEventView;
  onImprove?: (event: CalendarEventView) => void;
  onSelect?: (event: CalendarEventView) => void;
  disabled?: boolean;
}

export default function EventCard({ event, onImprove, onSelect, disabled }: EventCardProps) {
  return (
    <div className="rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-medium text-gray-900 dark:text-white truncate" title={event.title}>
            {event.title}
          </p>
          <p className="mt-0.5 flex items-center text-xs text-gray-500 dark:text-gray-400">
            <CalendarClock className="h-3.5 w-3.5 mr-1 flex-shrink-0" />
            <span className="truncate">
              {formatEventWhen(event)} · {eventDurationLabel(event)}
            </span>
          </p>
        </div>
        {event.htmlLink && (
          <a
            href={event.htmlLink}
            target="_blank"
            rel="noopener noreferrer"
            className="text-gray-400 hover:text-blue-600 dark:hover:text-blue-400 flex-shrink-0"
            title="Open in Google Calendar"
          >
            <ExternalLink className="h-4 w-4" />
          </a>
        )}
      </div>

      {event.description ? (
        <p className="mt-2 text-sm text-gray-600 dark:text-gray-300 whitespace-pre-wrap line-clamp-3">{event.description}</p>
      ) : (
        <p className="mt-2 text-sm italic text-gray-400 dark:text-gray-500">No description</p>
      )}

      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-500 dark:text-gray-400">
        {event.location && (
          <span className="flex items-center min-w-0">
            <MapPin className="h-3.5 w-3.5 mr-1 flex-shrink-0" />
            <span className="truncate max-w-[12rem]">{event.location}</span>
          </span>
        )}
        {event.attendeesCount > 0 && (
          <span className="flex items-center">
            <Users className="h-3.5 w-3.5 mr-1" />
            {event.attendeesCount}
          </span>
        )}
        {event.isRecurringInstance && (
          <span className="flex items-center">
            <Repeat className="h-3.5 w-3.5 mr-1" />
            Recurring
          </span>
        )}
      </div>

      {(onImprove || onSelect) && (
        <div className="mt-3 flex flex-wrap gap-2">
          {onImprove && (
            <button
              type="button"
              disabled={disabled}
              onClick={() => onImprove(event)}
              className="inline-flex items-center px-2.5 py-1 text-xs font-medium rounded-md bg-blue-50 text-blue-700 hover:bg-blue-100 dark:bg-blue-900/30 dark:text-blue-300 dark:hover:bg-blue-900/50 disabled:opacity-50"
            >
              <Sparkles className="h-3.5 w-3.5 mr-1" />
              Improve description
            </button>
          )}
          {onSelect && (
            <button
              type="button"
              disabled={disabled}
              onClick={() => onSelect(event)}
              className="inline-flex items-center px-2.5 py-1 text-xs font-medium rounded-md border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-50"
            >
              Select
            </button>
          )}
        </div>
      )}
    </div>
  );
}
