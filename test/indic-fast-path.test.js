/**
 * Tamil/Hindi deterministic turns: the same closed-shape contract as the
 * English fast path, in native script and in Tanglish/Hinglish.
 * Positives must route without a model; look-alikes must fall through
 * (null) rather than guess, because a wrong route performs an action
 * nobody asked for.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const { matchFastIntent } = await import("../src/fast-path.js");
const { parseWhen } = await import("../src/timeparse.js");

// Expanded labelled corpus (author-written; see the fixture's `about`).
const corpus = JSON.parse(readFileSync(new URL("../test-fixtures/indic-fast-path-corpus.json", import.meta.url), "utf8"));

const POSITIVES = [
  // clock — Tamil (Tanglish + native)
  ["ippo mani enna", "time_now", {}],
  ["இப்போது மணி என்ன", "time_now", {}],
  ["இன்றைய தேதி என்ன", "time_now", {}],
  // clock — Hindi (Hinglish + native)
  ["abhi time kya hai", "time_now", {}],
  ["अभी समय क्या है", "time_now", {}],
  ["आज की तारीख क्या है", "time_now", {}],
  // calculator
  ["2+2 evlo", "calculator", { expression: "2+2" }],
  ["2+2 kitna hota hai", "calculator", { expression: "2+2" }],
  ["200 ka 12 percent kitna hota hai", "calculator", { expression: "12/100*200" }],
  // lists
  ["en tasks kaattu", "list_tasks", {}],
  ["मेरी टास्क सूची दिखाओ", "list_tasks", {}],
  ["mere reminders dikhao", "list_reminders", {}],
  ["எனது நினைவூட்டல்களைக் காட்டு", "list_reminders", {}],
  // tasks
  ["pudhu task add pannu paal vaangu", "add_task", { title: "paal vaangu" }],
  ["naya task add karo bijli bill bharo", "add_task", { title: "bijli bill bharo" }],
  ["புதிய பணியைச் சேர்: பால் வாங்கு", "add_task", { title: "பால் வாங்கு" }],
  ["नया टास्क जोड़ो: पासपोर्ट नवीनीकृत करो", "add_task", { title: "पासपोर्ट नवीनीकृत करो" }],
  // memory — a separator / explicit clause is required (see indic-fast-path.js)
  ["nyabagam vai: en wifi password 1234", "remember", { fact: "en wifi password 1234" }],
  ["yaad rakho ki mera password 1234", "remember", { fact: "mera password 1234" }],
  ["நினைவில் வை: என் கடவுச்சொல் 1234", "remember", { fact: "என் கடவுச்சொல் 1234" }],
  ["याद रखो कि मेरा पासवर्ड 1234 है", "remember", { fact: "मेरा पासवर्ड 1234 है" }],
  // reminders — event-first and time-first, romanised and native
  ["amma va call panna 20 nimishathula remind pannu", "remind", { text: "amma va call panna", when: "in 20 minutes" }],
  ["20 nimishathula amma va call panna remind pannu", "remind", { text: "amma va call panna", when: "in 20 minutes" }],
  ["naalaikku kaalai 9 mani ku amma va call panna remind pannu", "remind", { text: "amma va call panna", when: "tomorrow morning at 9" }],
  ["20 minute mein amma ko call karne ke liye remind karo", "remind", { text: "amma ko call karne", when: "in 20 minutes" }],
  ["kal subah 9 baje amma ko call karne ke liye remind karo", "remind", { text: "amma ko call karne", when: "tomorrow morning at 9" }],
  ["அம்மாவை அழைக்க 20 நிமிடங்களில் நினைவூட்டு", "remind", { text: "அம்மாவை அழைக்க", when: "in 20 minutes" }],
  ["20 मिनट में अम्मा को कॉल करने के लिए याद दिलाओ", "remind", { text: "अम्मा को कॉल करने", when: "in 20 minutes" }],
  ["कल सुबह 9 बजे कॉल करने के लिए याद दिलाओ", "remind", { text: "कॉल करने", when: "tomorrow morning at 9" }],
];

test("Tamil/Hindi deterministic phrasings route to the same allowlist", () => {
  const missed = [];
  for (const [text, intent, args] of POSITIVES) {
    const match = matchFastIntent(text);
    if (match?.name !== intent || JSON.stringify(match?.args) !== JSON.stringify(args)) {
      missed.push(`${text} → ${JSON.stringify(match)} (expected ${intent} ${JSON.stringify(args)})`);
    }
  }
  for (const item of corpus.items) {
    if (!item.intent) continue;
    const match = matchFastIntent(item.text);
    if (match?.name !== item.intent || JSON.stringify(match?.args) !== JSON.stringify(item.args)) {
      missed.push(`${item.text} → ${JSON.stringify(match)} (expected ${item.intent} ${JSON.stringify(item.args)})`);
    }
  }
  assert.deepEqual(missed, [], "Indic coverage regressed");
});

test("canonicalised reminder times parse on the existing verified remind path", () => {
  const now = new Date(2026, 0, 15, 10, 0, 0); // local time, fixed reference
  const in20 = POSITIVES.find(([t]) => t.startsWith("amma va call panna 20"));
  const when = matchFastIntent(in20[0]).args.when;
  const parsed = parseWhen(when, now);
  assert.ok(parsed, `parseWhen(${JSON.stringify(when)}) refused`);
  assert.equal(parsed.at.getTime() - now.getTime(), 20 * 60_000);

  const tomorrow = POSITIVES.find(([t]) => t.startsWith("naalaikku"));
  const parsedTomorrow = parseWhen(matchFastIntent(tomorrow[0]).args.when, now);
  assert.ok(parsedTomorrow, "tomorrow-morning canonical phrase refused");
  assert.equal(parsedTomorrow.at.getDate(), 16);
  assert.equal(parsedTomorrow.at.getHours(), 9);

  // Weekday canonicalisations from the corpus must land on the right day:
  // 2026-01-15 is a Thursday, so 2026-01-16 is Friday, 2026-01-19 Monday.
  const weekdayCases = [
    ["friday morning at 9", 16, 9],
    ["this friday", 16, 9],
    ["next monday", 19, 9],
  ];
  for (const [when, day, hour] of weekdayCases) {
    const parsedWeekday = parseWhen(when, now);
    assert.ok(parsedWeekday, `parseWhen(${JSON.stringify(when)}) refused`);
    assert.equal(parsedWeekday.at.getDate(), day, `${when} should land on Jan ${day}`);
    assert.equal(parsedWeekday.at.getHours(), hour, `${when} should be at ${hour}:00`);
  }
});

const NEGATIVES = [
  ["nyabagam vai paal vaangidu", "bare imperative after 'remember' is a task/reminder guess"],
  ["pudhu task add pannu", "no title"],
  ["amma va call panna remind pannu", "no time"],
  ["ippo mani enna apram velai enna", "sequenced compound request"],
  ["abhi time kya hai aur kal ka plan batao", "two requests in one sentence"],
  ["what time is it in Tokyo", "English neighbour still falls through"],
  ["remind me to call mom", "no time (English)"],
];

test("ambiguous Indic phrasings fall through instead of guessing", () => {
  const wrong = [];
  for (const [text, why] of NEGATIVES) {
    const match = matchFastIntent(text);
    if (match) wrong.push(`${text} → ${match.name} (${why})`);
  }
  for (const item of corpus.items) {
    if (item.intent) continue;
    const match = matchFastIntent(item.text);
    if (match) wrong.push(`${item.text} → ${match.name} (${item.why ?? "corpus negative"})`);
  }
  assert.deepEqual(wrong, []);
});
