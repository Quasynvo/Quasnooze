/**
 * timeparse.js — turn "in 30 minutes" / "at 6pm" / "tomorrow 9am" into a Date.
 *
 * Pure and dependency-free so it can be unit-tested without a clock: every
 * function takes the "now" it should reason from. If it cannot understand the
 * phrase it returns null, and the caller must say so rather than guessing —
 * a silently wrong reminder is worse than a refused one.
 */

import { validateTimeZone, zonedOffsetLabel, zonedWallParts, zonedWallToUtcDetailed } from "./timezone.js";

const UNIT_MS = {
  s: 1000, sec: 1000, secs: 1000, second: 1000, seconds: 1000,
  m: 60_000, min: 60_000, mins: 60_000, minute: 60_000, minutes: 60_000,
  h: 3_600_000, hr: 3_600_000, hrs: 3_600_000, hour: 3_600_000, hours: 3_600_000,
  d: 86_400_000, day: 86_400_000, days: 86_400_000,
  w: 604_800_000, week: 604_800_000, weeks: 604_800_000,
};

const NUMBER_WORDS = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6,
  seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  fifteen: 15, twenty: 20, thirty: 30, forty: 40, fortyfive: 45,
  sixty: 60, ninety: 90, half: 0.5, quarter: 0.25,
};

const CLOCK_WORDS = Object.freeze({
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6,
  seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
});

const WEEKDAYS = Object.freeze({
  sunday: 0, sun: 0,
  monday: 1, mon: 1,
  tuesday: 2, tue: 2, tues: 2,
  wednesday: 3, wed: 3,
  thursday: 4, thu: 4, thurs: 4,
  friday: 5, fri: 5,
  saturday: 6, sat: 6,
});

function applyDayPartQualifier(h, t) {
  if (/\b(?:evening|night|tonight|afternoon)\b/.test(t) && h >= 1 && h < 12) {
    if (/\bafternoon\b/.test(t)) return h <= 6 ? h + 12 : h;
    return h + 12;
  }
  if (/\bmorning\b/.test(t) && h === 12) return 0;
  return h;
}

/** "6pm", "6:30 pm", "18:30", "evening at six", "half past six", "noon", "midnight" → {h, m} */
export function parseClock(text) {
  const t = String(text).toLowerCase().trim();
  if (/\bnoon\b/.test(t)) return { h: 12, m: 0 };
  if (/\bmidnight\b/.test(t)) return { h: 0, m: 0 };

  // "half past six", "quarter past 4", "quarter to 5"
  const relClock = /\b(half|quarter)\s+(past|to)\s+(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s*(am|pm)?\b/.exec(t);
  if (relClock) {
    const rawH = /^\d/.test(relClock[3]) ? Number(relClock[3]) : CLOCK_WORDS[relClock[3]];
    const mer = relClock[4];
    if (mer && (rawH < 1 || rawH > 12)) return null;
    if (!mer && rawH > 23) return null;
    let h = rawH;
    if (mer === "pm" && h < 12) h += 12;
    else if (mer === "am" && h === 12) h = 0;
    else if (!mer) h = applyDayPartQualifier(h, t);
    if (relClock[2] === "past") {
      return { h, m: relClock[1] === "half" ? 30 : 15 };
    }
    return { h: (h + 23) % 24, m: relClock[1] === "quarter" ? 45 : 30 };
  }

  const m = /(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/.exec(t);
  if (m) {
    let h = Number(m[1]);
    const min = m[2] ? Number(m[2]) : 0;
    const mer = m[3];
    if (min > 59) return null;
    // "13pm" and "99pm" used to survive this parse and become 13:00 and +4 days,
    // because setHours() rolls over silently. A time nobody said is worse than a
    // time we admit we could not read.
    if (mer && (h < 1 || h > 12)) return null;
    if (mer === "pm" && h < 12) h += 12;
    else if (mer === "am" && h === 12) h = 0;
    else if (!mer && h <= 23) h = applyDayPartQualifier(h, t);
    if (!mer && h > 23) return null;
    return { h, m: min };
  }

  // Spoken hour-minute clock: "five thirty pm", "nine fifteen", "six forty five in the evening"
  const MIN_WORDS = {
    ten: 10, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50,
    "twenty five": 25, "thirty five": 35, "forty five": 45, "fifty five": 55,
  };
  const hmMatch = /\b(?:at\s+|by\s+)?(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+(forty\s+five|thirty\s+five|twenty\s+five|fifty\s+five|fifteen|twenty|thirty|forty|fifty|ten)\s*(am|pm)?\b/.exec(t);
  if (hmMatch) {
    let h = CLOCK_WORDS[hmMatch[1]];
    const minKey = hmMatch[2].replace(/\s+/g, " ");
    const min = MIN_WORDS[minKey];
    const mer = hmMatch[3];
    if (mer === "pm" && h < 12) h += 12;
    else if (mer === "am" && h === 12) h = 0;
    else if (!mer) h = applyDayPartQualifier(h, t);
    return { h, m: min };
  }

  // Word-number clock: "at six", "evening at six", "morning at nine"
  const wordMatch = /\b(?:at\s+|by\s+)?(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s*(am|pm)?\b/.exec(t);
  if (wordMatch) {
    let h = CLOCK_WORDS[wordMatch[1]];
    const mer = wordMatch[2];
    if (mer === "pm" && h < 12) h += 12;
    else if (mer === "am" && h === 12) h = 0;
    else if (!mer) h = applyDayPartQualifier(h, t);
    return { h, m: 0 };
  }

  return null;
}

function isValidGregorianYmd(year, month, day) {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const daysInMonth = [31, isLeap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= daysInMonth[month - 1];
}

function parseStrictOffsetMinutes(offsetRaw) {
  const clean = String(offsetRaw || "").trim().toUpperCase();
  if (clean === "Z") return 0;
  const m = /^([+-])(\d{2}):?(\d{2})$/.exec(clean);
  if (!m) return null;
  const sign = m[1] === "-" ? -1 : 1;
  const offH = Number(m[2]);
  const offM = Number(m[3]);
  if (offM > 59) return null;
  const total = sign * (offH * 60 + offM);
  // Real-world civil UTC offsets span UTC-12:00 through UTC+14:00 inclusive.
  if (total < -12 * 60 || total > 14 * 60) return null;
  return total;
}

/**
 * Strict validation for explicit-offset ISO-8601 timestamps (e.g.
 * "2032-02-29T10:00Z", "2030-04-30T09:00:00+05:30", or PowerShell's
 * 7-digit round-trip format "2030-01-10T10:00:00.1234567Z").
 * Never uses native `new Date(str)` rollover parsing.
 * Supports 1–9 fractional-second digits and truncates deterministically to JS ms precision.
 * Pass `{ exact: true }` for API fields so trailing/leading text is rejected.
 */
export function parseStrictIsoOffset(text, { exact = false } = {}) {
  const input = String(text || "");
  if (exact) {
    const trimmed = input.trim();
    if (!trimmed) return null;
    const m = /^(\d{4})-(\d{2})-(\d{2})[t ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(z|[+-]\d{2}:?\d{2})$/i.exec(trimmed);
    if (!m) {
      // Distinguish malformed timestamps (bad fractional digits, extra text, missing offset) cleanly
      return { valid: false, reason: "invalid_format" };
    }
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    const hour = Number(m[4]);
    const minute = Number(m[5]);
    const second = m[6] !== undefined ? Number(m[6]) : 0;
    const ms = m[7] !== undefined ? Number(m[7].slice(0, 3).padEnd(3, "0")) : 0;
    if (!isValidGregorianYmd(year, month, day)) return { valid: false, reason: "invalid_date" };
    if (hour > 23 || minute > 59 || second > 59 || ms > 999) return { valid: false, reason: "invalid_time" };
    const offsetMinutes = parseStrictOffsetMinutes(m[8]);
    if (offsetMinutes === null) return { valid: false, reason: "invalid_offset" };
    const utcMs = Date.UTC(year, month - 1, day, hour, minute, second, ms) - offsetMinutes * 60_000;
    if (!Number.isFinite(utcMs)) return { valid: false, reason: "invalid_timestamp" };
    return { valid: true, utcMs, year, month, day, hour, minute, second, ms, offsetMinutes };
  }
  const m = /\b(\d{4})-(\d{2})-(\d{2})[t ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(z|[+-]\d{2}:?\d{2})\b/i.exec(input);
  if (!m) return null;
  if (m[7] !== undefined && m[7].length > 9) return { valid: false, reason: "invalid_fractional_seconds" };
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = m[6] !== undefined ? Number(m[6]) : 0;
  const ms = m[7] !== undefined ? Number(m[7].slice(0, 3).padEnd(3, "0")) : 0;
  if (!isValidGregorianYmd(year, month, day)) return { valid: false, reason: "invalid_date" };
  if (hour > 23 || minute > 59 || second > 59 || ms > 999) return { valid: false, reason: "invalid_time" };
  const offsetMinutes = parseStrictOffsetMinutes(m[8]);
  if (offsetMinutes === null) return { valid: false, reason: "invalid_offset" };
  const utcMs = Date.UTC(year, month - 1, day, hour, minute, second, ms) - offsetMinutes * 60_000;
  if (!Number.isFinite(utcMs)) return { valid: false, reason: "invalid_timestamp" };
  return { valid: true, utcMs, year, month, day, hour, minute, second, ms, offsetMinutes };
}

function addCalendarDays(ymd, delta) {
  const dt = new Date(Date.UTC(ymd.year, ymd.month - 1, ymd.day + delta));
  return { year: dt.getUTCFullYear(), month: dt.getUTCMonth() + 1, day: dt.getUTCDate() };
}

function buildResult({ year, month, day, h, m }, kind, raw, tz) {
  if (!tz) {
    const at = new Date(year, month - 1, day, h, m, 0, 0);
    return { at, kind, phrase: raw };
  }
  const det = zonedWallToUtcDetailed(year, month, day, h, m, 0, tz);
  if (det.dstGap) return null; // Refuse nonexistent DST spring-forward wall times
  return {
    at: new Date(det.utcMs),
    kind,
    phrase: raw,
    timeZone: tz,
    ...(det.dstAmbiguous ? { ambiguous: true, secondAt: new Date(det.secondUtcMs) } : {}),
  };
}

function hasExplicitClockAttempt(text) {
  return /\b(?:at|by)\s+(\S+)|\d{1,2}:\d{2}|\d{1,2}\s*(?:am|pm)\b|\b(?:half|quarter)\s+(?:past|to)\b|\b(?:noon|midnight)\b/i.test(text);
}

/**
 * @param {string} phrase e.g. "in 30 minutes", "tomorrow at 9", "18:30"
 * @param {Date} now reference point (defaults to real now)
 * @param {{timeZone?: string}} [opts] optional explicit IANA timezone (fails closed if invalid)
 * @returns {{at: Date, kind: string, phrase: string, timeZone?: string, ambiguous?: boolean, secondAt?: Date}|null}
 */
export function parseWhen(phrase, now = new Date(), opts = {}) {
  const raw = String(phrase || "").toLowerCase().replace(/\s+/g, " ").trim();
  if (!raw) return null;

  let tz = undefined;
  if (opts && opts.timeZone !== undefined && opts.timeZone !== null && opts.timeZone !== "") {
    const valid = validateTimeZone(opts.timeZone);
    if (!valid) return null;
    tz = valid;
  }

  const nowParts = tz
    ? zonedWallParts(now.getTime(), tz)
    : {
      year: now.getFullYear(),
      month: now.getMonth() + 1,
      day: now.getDate(),
      hour: now.getHours(),
      minute: now.getMinutes(),
      second: now.getSeconds(),
      weekday: now.getDay(),
    };
  const nowYmd = { year: nowParts.year, month: nowParts.month, day: nowParts.day };

  // ── explicit offset ISO timestamp first: "2026-11-01T01:30-04:00", "2026-11-01T05:30:00Z" ──
  // Strictly validates Gregorian leap years, days-per-month, clock ranges and civil UTC offsets
  // (-12:00 to +14:00) instead of relying on JS Date rollover.
  const strictOffset = parseStrictIsoOffset(raw);
  if (strictOffset !== null) {
    if (!strictOffset.valid) return null;
    if (strictOffset.utcMs <= now.getTime()) return null;
    return { at: new Date(strictOffset.utcMs), kind: "absolute_offset", phrase: raw, ...(tz ? { timeZone: tz } : {}) };
  }

  // ── absolute ISO-ish first: "2026-11-05", "2026-11-05 14:30" ──
  // Must be checked before the loose clock matcher, which would otherwise read
  // the year "2026" as the hour "20". Also validate exact Y/M/D so JS does not
  // silently roll "2026-02-29" into March 1, and reject past deadlines outright.
  const iso = /(\d{4})-(\d{2})-(\d{2})(?:[ t](\d{1,2}):(\d{2}))?/.exec(raw);
  if (iso) {
    const year = Number(iso[1]);
    const month = Number(iso[2]);
    const day = Number(iso[3]);
    const hour = iso[4] !== undefined ? Number(iso[4]) : 9;
    const min = iso[5] !== undefined ? Number(iso[5]) : 0;
    if (!isValidGregorianYmd(year, month, day) || hour < 0 || hour > 23 || min < 0 || min > 59) return null;
    const res = buildResult({ year, month, day, h: hour, m: min }, "absolute", raw, tz);
    if (!res || Number.isNaN(res.at.getTime())) return null;
    if (res.at.getTime() <= now.getTime()) return null;
    return res;
  }

  // ── relative: "in 30 minutes", "in 2h", "in an hour", "in half an hour" ──
  if (/\bin\b/.test(raw)) {
    const half = /\bin\s+(?:an?\s+)?half\s+(?:an?\s+)?(hours?|minutes?|mins?|days?|weeks?)\b/.exec(raw);
    if (half) {
      const unit = UNIT_MS[half[1]] || UNIT_MS[half[1].replace(/s$/, "")];
      if (unit) return { at: new Date(now.getTime() + 0.5 * unit), kind: "relative", phrase: raw, ...(tz ? { timeZone: tz } : {}) };
    }
    const rel = /\bin\s+(\d+(?:\.\d+)?|an?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|sixty|ninety)\s*([a-z]+)\b/.exec(raw);
    if (rel) {
      const amount = /^\d/.test(rel[1]) ? Number(rel[1]) : NUMBER_WORDS[rel[1]];
      const unit = UNIT_MS[rel[2]] || UNIT_MS[rel[2].replace(/s$/, "")];
      if (amount && unit) {
        return { at: new Date(now.getTime() + amount * unit), kind: "relative", phrase: raw, ...(tz ? { timeZone: tz } : {}) };
      }
    }
  }

  // ── "day after tomorrow" (Indian English everyday staple) ──
  if (/\bday after tomorrow\b/.test(raw)) {
    const rest = raw.replace(/\bday after tomorrow\b/, "");
    const clock = parseClock(rest);
    if (!clock && hasExplicitClockAttempt(rest)) return null;
    const defaultClock = /\bevening\b/.test(rest) ? { h: 18, m: 0 }
      : /\bafternoon\b/.test(rest) ? { h: 14, m: 0 }
        : /\bnight\b/.test(rest) ? { h: 21, m: 0 }
          : { h: 9, m: 0 };
    const ymd = addCalendarDays(nowYmd, 2);
    return buildResult({ ...ymd, ...(clock || defaultClock) }, "day_after_tomorrow", raw, tz);
  }

  // ── "tomorrow", "tomorrow at 9am", "tomorrow evening at six" ──
  if (/\btomorrow\b/.test(raw)) {
    const rest = raw.replace(/\btomorrow\b/, "");
    const clock = parseClock(rest);
    if (!clock && hasExplicitClockAttempt(rest)) return null;
    const defaultClock = /\bevening\b/.test(rest) ? { h: 18, m: 0 }
      : /\bafternoon\b/.test(rest) ? { h: 14, m: 0 }
        : /\bnight\b/.test(rest) ? { h: 21, m: 0 }
          : { h: 9, m: 0 };
    const ymd = addCalendarDays(nowYmd, 1);
    return buildResult({ ...ymd, ...(clock || defaultClock) }, "tomorrow", raw, tz);
  }

  // ── "tonight", "tonight at 8", "this evening at six" ──
  if (/\b(?:tonight|this evening|this afternoon|this morning)\b/.test(raw)) {
    const clock = parseClock(raw);
    if (!clock && hasExplicitClockAttempt(raw)) return null;
    const defaultClock = /\bafternoon\b/.test(restOr(raw)) ? { h: 14, m: 0 }
      : /\bmorning\b/.test(raw) ? { h: 9, m: 0 }
        : /\btonight\b/.test(raw) ? { h: 20, m: 0 }
          : { h: 18, m: 0 };
    const chosen = clock || defaultClock;
    let res = buildResult({ ...nowYmd, ...chosen }, "daypart", raw, tz);
    if (res && res.at.getTime() <= now.getTime()) {
      res = buildResult({ ...addCalendarDays(nowYmd, 1), ...chosen }, "daypart", raw, tz);
    }
    return res;
  }

  // Refuse explicit past-day markers rather than silently rewriting "yesterday at 5 PM"
  // or "last Monday at 9 AM" into a future reminder/deadline.
  if (/\b(?:yesterday|last\s+(?:week|month|year|night|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|\d+\s+(?:minutes?|hours?|days?|weeks?|months?)\s+ago)\b/.test(raw)) {
    return null;
  }

  // ── weekdays: "next Friday at 10 AM", "this Monday", "on Wednesday at 4pm", "Friday" ──
  const wdMatch = /\b(?:(next|this|on)\s+)?(sunday|sun|monday|mon|tuesday|tues?|wednesday|wed|thursday|thurs?|friday|fri|saturday|sat)\b/.exec(raw);
  if (wdMatch) {
    const qualifier = wdMatch[1] || "";
    const targetDow = WEEKDAYS[wdMatch[2]];
    let delta = (targetDow - nowParts.weekday + 7) % 7;
    if (delta === 0) delta = 7;
    if (qualifier === "next" && delta <= 2) delta += 7;
    const rest = raw.replace(wdMatch[0], "");
    const clock = parseClock(rest);
    if (!clock && hasExplicitClockAttempt(rest)) return null;
    const defaultClock = /\bevening\b/.test(rest) ? { h: 18, m: 0 }
      : /\bafternoon\b/.test(rest) ? { h: 14, m: 0 }
        : /\bnight\b/.test(rest) ? { h: 21, m: 0 }
          : { h: 9, m: 0 };
    const ymd = addCalendarDays(nowYmd, delta);
    return buildResult({ ...ymd, ...(clock || defaultClock) }, "weekday", raw, tz);
  }

  // ── "at 6pm", "by 18:30", bare "6pm", "noon", "half past six", "quarter to seven" ──
  const atMatch = /\b(?:at|by)\s+(\S.*)$/.exec(raw);
  const clockSource = atMatch ? atMatch[1] : raw;
  const looksLikeTime = /(\d{1,2}:\d{2})|(\d{1,2}\s*(?:am|pm))\b|\b(noon|midnight)\b|\b(half|quarter)\s+(past|to)\b|\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+(forty\s+five|thirty\s+five|twenty\s+five|fifty\s+five|fifteen|twenty|thirty|forty|fifty|ten)\b/.test(clockSource);
  if (looksLikeTime) {
    const clock = parseClock(clockSource);
    if (clock) {
      let res = buildResult({ ...nowYmd, ...clock }, "clock", raw, tz);
      if (!res) return null;
      if (res.at.getTime() <= now.getTime()) {
        res = buildResult({ ...addCalendarDays(nowYmd, 1), ...clock }, "clock", raw, tz);
      }
      return res;
    }
  }

  return null;
}

function restOr(s) {
  return s;
}

/** "in 2 hours 15 minutes" for a human-facing confirmation. */
export function humaniseDuration(ms) {
  const abs = Math.max(0, ms);
  const mins = Math.round(abs / 60_000);
  if (mins < 1) return `${Math.round(abs / 1000)} seconds`;
  if (mins < 60) return `${mins} minute${mins === 1 ? "" : "s"}`;
  const hours = Math.floor(mins / 60);
  const rest = mins % 60;
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"}${rest ? ` ${rest} min` : ""}`;
  const days = Math.floor(hours / 24);
  return `${days} day${days === 1 ? "" : "s"}${hours % 24 ? ` ${hours % 24} hr` : ""}`;
}

/** "6:30 pm" in a given timezone, for confirmations. */
export function formatClock(date, timeZone) {
  try {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hour: "numeric",
      minute: "2-digit",
      day: "numeric",
      month: "short",
    }).format(date);
  } catch {
    return date.toISOString();
  }
}

/** "1 Nov, 1:30 am (UTC-04:00)" — unambiguously differentiates DST repeated times. */
export function formatClockWithOffset(date, timeZone) {
  try {
    const base = formatClock(date, timeZone);
    const offset = zonedOffsetLabel(date.getTime(), timeZone);
    const label = offset === "Z" ? "UTC" : `UTC${offset.slice(0, 3)}:${offset.slice(3)}`;
    return `${base} (${label})`;
  } catch {
    return date.toISOString();
  }
}

/**
 * Detect whether a phrase targeted a nonexistent wall-clock time inside a DST
 * spring-forward gap in `opts.timeZone`, so callers can offer actionable
 * alternatives rather than a generic "could not understand" message.
 */
export function detectDstGap(phrase, now = new Date(), opts = {}) {
  const tz = validateTimeZone(opts?.timeZone);
  if (!tz) return null;
  const raw = String(phrase || "").toLowerCase().replace(/\s+/g, " ").trim();
  if (!raw) return null;

  const nowParts = zonedWallParts(now.getTime(), tz);
  const nowYmd = { year: nowParts.year, month: nowParts.month, day: nowParts.day };

  let target = null;
  const iso = /(\d{4})-(\d{2})-(\d{2})(?:[ t](\d{1,2}):(\d{2}))?/.exec(raw);
  if (iso && iso[4] !== undefined) {
    target = { year: Number(iso[1]), month: Number(iso[2]), day: Number(iso[3]), h: Number(iso[4]), m: Number(iso[5]) };
  } else if (/\btomorrow\b/.test(raw)) {
    const clock = parseClock(raw.replace(/\btomorrow\b/, ""));
    if (clock) target = { ...addCalendarDays(nowYmd, 1), ...clock };
  } else if (/\bday after tomorrow\b/.test(raw)) {
    const clock = parseClock(raw.replace(/\bday after tomorrow\b/, ""));
    if (clock) target = { ...addCalendarDays(nowYmd, 2), ...clock };
  } else {
    const atMatch = /\b(?:at|by)\s+(\S.*)$/.exec(raw);
    const src = atMatch ? atMatch[1] : raw;
    if (/(\d{1,2}:\d{2})|(\d{1,2}\s*(?:am|pm))\b/.test(src)) {
      const clock = parseClock(src);
      if (clock) target = { ...nowYmd, ...clock };
    }
  }
  if (!target) return null;
  const det = zonedWallToUtcDetailed(target.year, target.month, target.day, target.h, target.m, 0, tz);
  if (!det.dstGap) return null;
  const earlierMs = det.utcMs - 30 * 60_000;
  const laterMs = det.utcMs + 60 * 60_000;
  return {
    timeZone: tz,
    wallTime: `${String(target.h).padStart(2, "0")}:${String(target.m).padStart(2, "0")}`,
    date: `${target.year}-${String(target.month).padStart(2, "0")}-${String(target.day).padStart(2, "0")}`,
    suggestedEarlier: formatClockWithOffset(new Date(earlierMs), tz),
    suggestedLater: formatClockWithOffset(new Date(laterMs), tz),
  };
}
