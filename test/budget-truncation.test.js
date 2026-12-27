import test from "node:test";
import assert from "node:assert/strict";
import { truncateKeepingEnds } from "../src/budget.js";

test("empty and exact-fit text are preserved even with a tiny budget", () => {
  assert.equal(truncateKeepingEnds("", 0), "");
  const text = "  hello\r\n🌊  ";
  assert.equal(truncateKeepingEnds(text, text.length), text);
});

test("the marker needs more than 40 characters of room for the ends", () => {
  const text = "H".repeat(50) + "middle" + "T".repeat(50);
  for (const marker of ["~", " [omitted for length] "]) {
    assert.equal(truncateKeepingEnds(text, marker.length + 39, marker), "");
    assert.equal(truncateKeepingEnds(text, marker.length + 40, marker), "");
    assert.equal(truncateKeepingEnds(text, marker.length + 41, marker),
      "H".repeat(25) + marker + "T".repeat(16));
    for (let limit = 0; limit <= text.length; limit++) {
      assert.ok(truncateKeepingEnds(text, limit, marker).length <= limit);
    }
  }
});

test("the default marker replaces the middle and keeps Unicode and CRLF at both ends", () => {
  const head = "🌊\r\n" + "a".repeat(26);
  const tail = "z".repeat(16) + "\r\n🌙";
  const marker = "\n[…middle omitted to fit the context window…]\n";
  const result = truncateKeepingEnds(head + "middle".repeat(15) + tail, 50 + marker.length);
  assert.equal(result, head + marker + tail);
  assert.ok(result.isWellFormed());
});

test("a cut inside markup backs up to the last newline or the opening bracket", () => {
  const end = "x".repeat(40) + ">" + "z".repeat(20);
  for (const [start, kept] of [["line\npart ", "line"], ["prefix ", "prefix "]]) {
    assert.equal(truncateKeepingEnds(start + "<section id=" + end, 51, "~"),
      kept + "~" + "z".repeat(20));
  }
});
