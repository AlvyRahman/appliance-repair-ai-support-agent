import "server-only";

import { getBusinessClockEnv } from "./env";

const ISO_WEEKDAYS: Record<string, number> = {
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
  Sun: 7,
};

function getTimeZoneOffsetMs(timeZone: string, instant: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(instant);

  const values: Record<string, number> = {};
  for (const part of parts) {
    if (part.type !== "literal") values[part.type] = Number(part.value);
  }

  const localAsUtc = Date.UTC(
    values.year,
    values.month - 1,
    values.day,
    values.hour,
    values.minute,
    values.second,
  );
  return localAsUtc - Math.floor(instant.getTime() / 1000) * 1000;
}

/** Converts a calendar date + HH:mm wall time in `timeZone` to an exact UTC Date. */
export function zonedDateTimeToUtc(dateISO: string, timeHHmm: string, timeZone: string): Date {
  const [year, month, day] = dateISO.split("-").map(Number);
  const [hour, minute] = timeHHmm.split(":").map(Number);
  const wallClockAsUtc = Date.UTC(year, month - 1, day, hour, minute, 0, 0);

  let utcMs = wallClockAsUtc - getTimeZoneOffsetMs(timeZone, new Date(wallClockAsUtc));
  utcMs = wallClockAsUtc - getTimeZoneOffsetMs(timeZone, new Date(utcMs));
  return new Date(utcMs);
}

export interface BusinessClockSnapshot {
  now: Date;
  iso: string;
  dateISO: string;
  weekday: number;
  weekdayName: string;
  timeHHmm: string;
  timeZone: string;
}

/**
 * Fixed business reference clock: Tuesday 1 December 2026 at BUSINESS_TIME (default 09:00),
 * in BUSINESS_TIMEZONE (default UTC). All date-sensitive domain logic uses this, not wall-clock now().
 */
export function getBusinessClock(): BusinessClockSnapshot {
  const { BUSINESS_DATE, BUSINESS_TIME, BUSINESS_TIMEZONE } = getBusinessClockEnv();
  const now = zonedDateTimeToUtc(BUSINESS_DATE, BUSINESS_TIME, BUSINESS_TIMEZONE);

  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: BUSINESS_TIMEZONE,
    weekday: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);

  const values: Record<string, string> = {};
  for (const part of parts) {
    if (part.type !== "literal") values[part.type] = part.value;
  }

  const weekday = ISO_WEEKDAYS[values.weekday];
  const weekdayNames = ["", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

  return {
    now,
    iso: now.toISOString(),
    dateISO: `${values.year}-${values.month}-${values.day}`,
    weekday,
    weekdayName: weekdayNames[weekday],
    timeHHmm: `${values.hour}:${values.minute}`,
    timeZone: BUSINESS_TIMEZONE,
  };
}

export function getBusinessNow(): Date {
  return getBusinessClock().now;
}

export function getBusinessDateISO(): string {
  return getBusinessClock().dateISO;
}
