/**
 * Deterministic timesheet arithmetic. Durations, overlaps and totals are always
 * computed here from real event times, never by the language model.
 * Isomorphic: used by the server when building a timesheet and by the client
 * when the user includes or excludes entries.
 */
import type { TimesheetEntry } from '@/types/ai';

type Interval = [number, number];

/** Total length (ms) of the union of the intervals, so overlaps count once. */
export function mergedDurationMs(intervals: Interval[]): number {
  const sorted = intervals.filter(([s, e]) => e > s).sort((a, b) => a[0] - b[0]);
  let total = 0;
  let curStart = -Infinity;
  let curEnd = -Infinity;
  for (const [start, end] of sorted) {
    if (start > curEnd) {
      if (curEnd > curStart) total += curEnd - curStart;
      curStart = start;
      curEnd = end;
    } else if (end > curEnd) {
      curEnd = end;
    }
  }
  if (curEnd > curStart) total += curEnd - curStart;
  return total;
}

interface Timed {
  eventId: string;
  startISO: string;
  endISO: string;
}

/** For each entry, the IDs of the other entries whose time ranges overlap it. */
export function findOverlaps<T extends Timed>(entries: T[]): Map<string, string[]> {
  const result = new Map<string, string[]>(entries.map((e) => [e.eventId, []]));
  const sorted = [...entries].sort((a, b) => Date.parse(a.startISO) - Date.parse(b.startISO));
  for (let i = 0; i < sorted.length; i++) {
    const aEnd = Date.parse(sorted[i].endISO);
    for (let j = i + 1; j < sorted.length; j++) {
      const bStart = Date.parse(sorted[j].startISO);
      if (bStart >= aEnd) break;
      result.get(sorted[i].eventId)!.push(sorted[j].eventId);
      result.get(sorted[j].eventId)!.push(sorted[i].eventId);
    }
  }
  return result;
}

export interface TimesheetGroup {
  key: string;
  entries: TimesheetEntry[];
  /** Union of included entries, overlaps counted once. */
  workedMinutes: number;
  /** Plain sum of included entry durations. */
  rawMinutes: number;
}

export interface TimesheetTotals {
  workedMinutes: number;
  rawMinutes: number;
  overlapMinutes: number;
  includedCount: number;
}

const toMinutes = (ms: number) => Math.round(ms / 60_000);

function intervalsOf(entries: TimesheetEntry[]): Interval[] {
  return entries.map((e) => [Date.parse(e.startISO), Date.parse(e.endISO)]);
}

export function computeTotals(entries: TimesheetEntry[]): TimesheetTotals {
  const included = entries.filter((e) => e.included);
  const workedMinutes = toMinutes(mergedDurationMs(intervalsOf(included)));
  const rawMinutes = included.reduce((sum, e) => sum + e.durationMinutes, 0);
  return {
    workedMinutes,
    rawMinutes,
    overlapMinutes: Math.max(0, rawMinutes - workedMinutes),
    includedCount: included.length,
  };
}

/** Groups entries chronologically by date or by project. */
export function groupEntries(entries: TimesheetEntry[], groupBy: 'date' | 'project'): TimesheetGroup[] {
  const sorted = [...entries].sort((a, b) => Date.parse(a.startISO) - Date.parse(b.startISO));
  const groups = new Map<string, TimesheetEntry[]>();
  for (const entry of sorted) {
    const key = groupBy === 'date' ? entry.date : entry.project || 'Unassigned';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(entry);
  }
  const keys = Array.from(groups.keys());
  if (groupBy === 'date') keys.sort();
  return keys.map((key) => {
    const groupEntriesList = groups.get(key)!;
    const included = groupEntriesList.filter((e) => e.included);
    return {
      key,
      entries: groupEntriesList,
      workedMinutes: toMinutes(mergedDurationMs(intervalsOf(included))),
      rawMinutes: included.reduce((sum, e) => sum + e.durationMinutes, 0),
    };
  });
}
