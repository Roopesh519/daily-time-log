'use client';

import { useMemo, useState } from 'react';
import { AlertTriangle, Check, ChevronDown, ChevronRight, ClipboardCopy, Download, Edit3, FileText, Layers } from 'lucide-react';
import { formatDateLabel, formatMinutes } from '@/lib/calendar/timezone';
import { computeTotals, groupEntries } from '@/lib/timesheet/compute';
import type { TimesheetData, TimesheetEntry } from '@/types/ai';

interface TimesheetPreviewProps {
  timesheet: TimesheetData;
}

const csvCell = (value: string | number) => {
  const s = String(value);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const BTN =
  'inline-flex items-center px-2.5 py-1 text-xs font-medium rounded-md border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700';
const mdCell = (value: string) => value.replace(/\|/g, '\\|').replace(/\n+/g, ' ');

export default function TimesheetPreview({ timesheet }: TimesheetPreviewProps) {
  const [entries, setEntries] = useState<TimesheetEntry[]>(timesheet.entries);
  const [summary, setSummary] = useState(timesheet.summary);
  const [groupBy, setGroupBy] = useState<'date' | 'project'>(timesheet.groupBy);
  const [isEditing, setIsEditing] = useState(false);
  const [showExcluded, setShowExcluded] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const totals = useMemo(() => computeTotals(entries), [entries]);
  const groups = useMemo(() => groupEntries(entries, groupBy), [entries, groupBy]);
  const includedIds = useMemo(() => new Set(entries.filter((e) => e.included).map((e) => e.eventId)), [entries]);

  const updateEntry = (eventId: string, patch: Partial<TimesheetEntry>) =>
    setEntries((prev) => prev.map((e) => (e.eventId === eventId ? { ...e, ...patch } : e)));

  const flash = (text: string) => {
    setFeedback(text);
    setTimeout(() => setFeedback(null), 2000);
  };

  const exportRows = () =>
    groups.flatMap((g) =>
      g.entries
        .filter((e) => e.included)
        .map((e) => ({
          date: e.date,
          start: e.startTime,
          end: e.endTime,
          duration: formatMinutes(e.durationMinutes),
          hours: (e.durationMinutes / 60).toFixed(2),
          project: e.project,
          activity: e.activity,
          description: e.description,
        }))
    );

  const copyTsv = async () => {
    const header = ['Date', 'Start', 'End', 'Duration', 'Project', 'Activity', 'Description'];
    const rows = exportRows().map((r) => [r.date, r.start, r.end, r.duration, r.project, r.activity, r.description.replace(/\s+/g, ' ')]);
    const footer = ['', '', '', formatMinutes(totals.workedMinutes), '', 'Total (overlaps counted once)', ''];
    try {
      await navigator.clipboard.writeText([header, ...rows, footer].map((r) => r.join('\t')).join('\n'));
      flash('Copied. Paste into a spreadsheet.');
    } catch {
      flash('Copy failed.');
    }
  };

  const copyMarkdown = async () => {
    const lines: string[] = [];
    for (const g of groups) {
      const included = g.entries.filter((e) => e.included);
      if (!included.length) continue;
      lines.push(groupBy === 'date' ? `**Date:** ${formatDateLabel(g.key, 'long')}` : `**Project:** ${g.key}`, '');
      lines.push('| Time | Activity | Description | Duration |', '|---|---|---|---|');
      for (const e of included) {
        const time = groupBy === 'date' ? `${e.startTime}–${e.endTime}` : `${e.date} ${e.startTime}–${e.endTime}`;
        lines.push(`| ${time} | ${mdCell(e.activity)} | ${mdCell(e.description)} | ${formatMinutes(e.durationMinutes)} |`);
      }
      lines.push('', `Total: ${formatMinutes(g.workedMinutes)}`, '');
    }
    lines.push(`**Total worked:** ${formatMinutes(totals.workedMinutes)}`);
    if (summary) lines.push('', summary);
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      flash('Copied as Markdown.');
    } catch {
      flash('Copy failed.');
    }
  };

  const downloadCsv = () => {
    const header = ['Date', 'Start', 'End', 'Duration', 'Hours', 'Project', 'Activity', 'Description'];
    const rows = exportRows().map((r) => [r.date, r.start, r.end, r.duration, r.hours, r.project, r.activity, r.description]);
    rows.push(['', '', '', formatMinutes(totals.workedMinutes), (totals.workedMinutes / 60).toFixed(2), '', 'Total (overlaps counted once)', '']);
    const csv = [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `timesheet_${timesheet.startDate}_${timesheet.endDate}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const period =
    timesheet.startDate === timesheet.endDate
      ? formatDateLabel(timesheet.startDate, 'long')
      : `${formatDateLabel(timesheet.startDate)} – ${formatDateLabel(timesheet.endDate)}`;

  const clarificationCount = entries.filter((e) => e.included && e.needsClarification).length;

  return (
    <div className="rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 overflow-hidden">
      {/* Header */}
      <div className="px-3 py-3 sm:px-4 border-b border-gray-100 dark:border-gray-700">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <p className="flex items-center text-xs font-medium uppercase tracking-wide text-blue-700 dark:text-blue-300">
              <FileText className="h-3.5 w-3.5 mr-1" />
              Timesheet
            </p>
            <p className="font-semibold text-gray-900 dark:text-white">{period}</p>
            <p className="text-xs text-gray-500 dark:text-gray-400">Times in {timesheet.timeZone}</p>
          </div>
          <div className="text-right">
            <p className="text-2xl font-bold text-gray-900 dark:text-white">{formatMinutes(totals.workedMinutes)}</p>
            <p className="text-xs text-gray-500 dark:text-gray-400">
              {totals.includedCount} entr{totals.includedCount === 1 ? 'y' : 'ies'}
              {totals.overlapMinutes > 0 && ` · ${formatMinutes(totals.overlapMinutes)} overlap not double-counted`}
            </p>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-md border border-gray-300 dark:border-gray-600 overflow-hidden text-xs">
            {(['date', 'project'] as const).map((key) => (
              <button
                key={key}
                type="button"
                onClick={() => setGroupBy(key)}
                className={`px-2.5 py-1 ${
                  groupBy === key
                    ? 'bg-blue-600 text-white'
                    : 'bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700'
                }`}
              >
                <Layers className="inline h-3 w-3 mr-1" />
                By {key}
              </button>
            ))}
          </div>
          <button type="button" onClick={() => setIsEditing((v) => !v)} className={BTN}>
            {isEditing ? <Check className="h-3.5 w-3.5 mr-1" /> : <Edit3 className="h-3.5 w-3.5 mr-1" />}
            {isEditing ? 'Done' : 'Edit'}
          </button>
          <button type="button" onClick={copyTsv} className={BTN}>
            <ClipboardCopy className="h-3.5 w-3.5 mr-1" />
            Copy table
          </button>
          <button type="button" onClick={copyMarkdown} className={BTN}>
            <ClipboardCopy className="h-3.5 w-3.5 mr-1" />
            Copy Markdown
          </button>
          <button type="button" onClick={downloadCsv} className={BTN}>
            <Download className="h-3.5 w-3.5 mr-1" />
            CSV
          </button>
          {feedback && <span className="text-xs text-green-700 dark:text-green-400">{feedback}</span>}
        </div>
      </div>

      {clarificationCount > 0 && (
        <p className="mx-3 sm:mx-4 mt-3 flex items-start rounded-md bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 p-2 text-xs text-amber-800 dark:text-amber-200">
          <AlertTriangle className="h-3.5 w-3.5 mr-1.5 mt-0.5 flex-shrink-0" />
          {clarificationCount} entr{clarificationCount === 1 ? 'y needs' : 'ies need'} clarification: the calendar details were too
          vague to describe the work confidently. Review entries marked “Needs detail”.
        </p>
      )}

      {entries.length === 0 ? (
        <p className="p-4 text-sm text-gray-500 dark:text-gray-400">{summary || 'No timed events found for this period.'}</p>
      ) : (
        <div className="p-3 sm:p-4 space-y-4">
          {groups.map((group) => (
            <div key={group.key}>
              <div className="flex items-baseline justify-between mb-1.5">
                <p className="text-sm font-semibold text-gray-900 dark:text-white">
                  {groupBy === 'date' ? formatDateLabel(group.key, 'long') : group.key}
                </p>
                <p className="text-xs text-gray-500 dark:text-gray-400">
                  {formatMinutes(group.workedMinutes)}
                  {group.rawMinutes > group.workedMinutes && ` (${formatMinutes(group.rawMinutes)} scheduled)`}
                </p>
              </div>
              <div className="overflow-x-auto rounded-md border border-gray-200 dark:border-gray-700">
                <table className="min-w-full text-sm">
                  <thead className="bg-gray-50 dark:bg-gray-900/40 text-xs text-gray-500 dark:text-gray-400">
                    <tr>
                      <th className="px-2 py-1.5 text-left font-medium w-8" title="Include in timesheet">✓</th>
                      <th className="px-2 py-1.5 text-left font-medium whitespace-nowrap">Time</th>
                      <th className="px-2 py-1.5 text-left font-medium">Activity</th>
                      <th className="px-2 py-1.5 text-left font-medium min-w-[16rem]">Description</th>
                      <th className="px-2 py-1.5 text-right font-medium whitespace-nowrap">Duration</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100 dark:divide-gray-700">
                    {group.entries.map((entry) => {
                      const overlapping = entry.included && entry.overlapsWith.some((id) => includedIds.has(id));
                      return (
                        <tr
                          key={entry.eventId}
                          className={entry.included ? 'text-gray-900 dark:text-gray-100' : 'text-gray-400 dark:text-gray-500 bg-gray-50/60 dark:bg-gray-900/20'}
                        >
                          <td className="px-2 py-2 align-top">
                            <input
                              type="checkbox"
                              checked={entry.included}
                              onChange={(e) => updateEntry(entry.eventId, { included: e.target.checked })}
                              className="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                              aria-label={`Include ${entry.activity}`}
                            />
                          </td>
                          <td className="px-2 py-2 align-top whitespace-nowrap text-xs">
                            {groupBy === 'project' && <span className="block text-gray-500 dark:text-gray-400">{entry.date}</span>}
                            {entry.startTime}–{entry.endTime}
                          </td>
                          <td className="px-2 py-2 align-top">
                            {isEditing ? (
                              <input
                                value={entry.activity}
                                onChange={(e) => updateEntry(entry.eventId, { activity: e.target.value })}
                                className="w-full min-w-[8rem] rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 px-1.5 py-1 text-sm"
                              />
                            ) : (
                              <span className="font-medium">{entry.activity}</span>
                            )}
                            <div className="mt-1 flex flex-wrap gap-1">
                              {groupBy === 'date' && entry.project !== 'General' && (
                                <span className="px-1.5 py-0.5 rounded bg-gray-100 dark:bg-gray-700 text-[10px] text-gray-600 dark:text-gray-300">
                                  {entry.project}
                                </span>
                              )}
                              {entry.likelyPersonal && (
                                <span className="px-1.5 py-0.5 rounded bg-purple-100 dark:bg-purple-900/40 text-[10px] text-purple-700 dark:text-purple-300">
                                  Personal?
                                </span>
                              )}
                              {overlapping && (
                                <span className="px-1.5 py-0.5 rounded bg-orange-100 dark:bg-orange-900/40 text-[10px] text-orange-700 dark:text-orange-300">
                                  Overlaps
                                </span>
                              )}
                              {entry.needsClarification && (
                                <span
                                  className="px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-900/40 text-[10px] text-amber-800 dark:text-amber-200"
                                  title={entry.clarificationNote}
                                >
                                  Needs detail
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-2 py-2 align-top">
                            {isEditing ? (
                              <textarea
                                value={entry.description}
                                onChange={(e) => updateEntry(entry.eventId, { description: e.target.value })}
                                rows={3}
                                className="w-full rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 px-1.5 py-1 text-sm"
                              />
                            ) : (
                              <span className="whitespace-pre-wrap">{entry.description}</span>
                            )}
                            {entry.needsClarification && entry.clarificationNote && (
                              <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">{entry.clarificationNote}</p>
                            )}
                          </td>
                          <td className="px-2 py-2 align-top text-right whitespace-nowrap">{formatMinutes(entry.durationMinutes)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ))}

          <div>
            <p className="text-xs font-medium text-gray-500 dark:text-gray-400 mb-1">Summary</p>
            {isEditing ? (
              <textarea
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
                rows={3}
                className="w-full rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 px-2 py-1.5 text-sm text-gray-900 dark:text-gray-100"
              />
            ) : (
              <p className="text-sm text-gray-700 dark:text-gray-300 whitespace-pre-wrap">{summary}</p>
            )}
          </div>
        </div>
      )}

      {(timesheet.excluded.length > 0 || timesheet.truncated) && (
        <div className="px-3 pb-3 sm:px-4 text-xs text-gray-500 dark:text-gray-400">
          {timesheet.truncated && <p className="mb-1">Only the first events in this period were included (limit reached).</p>}
          {timesheet.excluded.length > 0 && (
            <>
              <button type="button" onClick={() => setShowExcluded((v) => !v)} className="inline-flex items-center hover:text-gray-700 dark:hover:text-gray-200">
                {showExcluded ? <ChevronDown className="h-3.5 w-3.5 mr-0.5" /> : <ChevronRight className="h-3.5 w-3.5 mr-0.5" />}
                {timesheet.excluded.length} event(s) not counted
              </button>
              {showExcluded && (
                <ul className="mt-1 pl-5 list-disc space-y-0.5">
                  {timesheet.excluded.map((e) => (
                    <li key={e.eventId}>
                      {e.title} — {e.reason}
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
