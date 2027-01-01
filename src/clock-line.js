/**
 * clock-line.js — the host machine clock, spelled out for small models.
 *
 * A local model's training data ends whenever its vendor stopped, so
 * "what is today's date" gets answered from that stale prior unless the
 * prompt carries the machine's own clock. The numeric en-GB stamp older
 * prompts used ("01/01/2027, 13:05:30") is easy for a 1.5B model to
 * misread or ignore, so every prompt builder shares this spelled-out
 * sentence instead. The machine is the source of truth, in the owner's
 * configured timezone when the caller has one.
 */
export function localDateTimeLine(
  now = new Date(),
  timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone,
) {
  const date = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(now);
  const time = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(now);
  return `Today is ${date}, and the current time is ${time} (${timeZone}).`;
}
