/**
 * Timezone-aware calendar helpers built on Intl (no extra dependency).
 * Report periods are computed in REPORT_TIMEZONE so a "daily" report covers
 * the local business day, not the UTC day.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

interface ZonedParts {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekday: number; // 0 = Sunday
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatterCache.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      weekday: "short",
    });
    formatterCache.set(timeZone, f);
  }
  return f;
}

export function zonedParts(date: Date, timeZone: string): ZonedParts {
  const parts = Object.fromEntries(
    formatter(timeZone)
      .formatToParts(date)
      .map((p) => [p.type, p.value]),
  );
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
    weekday: WEEKDAYS.indexOf(parts.weekday),
  };
}

/** Offset of `timeZone` from UTC at `date`, in ms (e.g. +5:30 -> 19800000). */
export function timeZoneOffsetMs(date: Date, timeZone: string): number {
  const p = zonedParts(date, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  const truncated = date.getTime() - date.getUTCMilliseconds();
  return asUtc - truncated;
}

/** The UTC instant at which the calendar day containing `date` starts in `timeZone`. */
export function startOfZonedDay(date: Date, timeZone: string): Date {
  const p = zonedParts(date, timeZone);
  const midnightAsUtc = Date.UTC(p.year, p.month - 1, p.day);
  let result = midnightAsUtc - timeZoneOffsetMs(new Date(midnightAsUtc), timeZone);
  // Correct for DST transitions between the guess and the real instant
  const corrected = midnightAsUtc - timeZoneOffsetMs(new Date(result), timeZone);
  if (corrected !== result) result = corrected;
  return new Date(result);
}

/** Start of the zoned day `days` days after the day starting at `dayStart`. */
export function addZonedDays(dayStart: Date, days: number, timeZone: string): Date {
  // Land at midday to stay clear of DST edges, then snap to the day start
  return startOfZonedDay(
    new Date(dayStart.getTime() + days * DAY_MS + DAY_MS / 2),
    timeZone,
  );
}

/** YYYY-MM-DD of `date` in `timeZone`. */
export function zonedDayKey(date: Date, timeZone: string): string {
  const p = zonedParts(date, timeZone);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

export interface Period {
  start: Date; // inclusive
  end: Date; // exclusive
}

/** The most recent complete day before `now`. */
export function previousDayPeriod(now: Date, timeZone: string): Period {
  const today = startOfZonedDay(now, timeZone);
  return { start: addZonedDays(today, -1, timeZone), end: today };
}

/** The most recent complete Monday-to-Sunday week before `now`. */
export function previousWeekPeriod(now: Date, timeZone: string): Period {
  const today = startOfZonedDay(now, timeZone);
  const weekday = zonedParts(today, timeZone).weekday; // 0 = Sunday
  const daysSinceMonday = (weekday + 6) % 7;
  const thisMonday = addZonedDays(today, -daysSinceMonday, timeZone);
  return { start: addZonedDays(thisMonday, -7, timeZone), end: thisMonday };
}

/** The day or week (so far) containing `now` - used for on-demand reports. */
export function currentPeriod(
  type: "DAILY" | "WEEKLY",
  now: Date,
  timeZone: string,
): Period {
  const today = startOfZonedDay(now, timeZone);
  if (type === "DAILY") {
    return { start: today, end: addZonedDays(today, 1, timeZone) };
  }
  const weekday = zonedParts(today, timeZone).weekday;
  const monday = addZonedDays(today, -((weekday + 6) % 7), timeZone);
  return { start: monday, end: addZonedDays(monday, 7, timeZone) };
}

export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}
