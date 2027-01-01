import assert from "node:assert/strict";
import { test } from "node:test";

import { auditReply, scanContentGuardrails, renderGuardNote } from "../src/guard.js";

const codes = (text) => auditReply({ reply: text }).flags.map((f) => f.code);

test("credential-shaped strings are flagged with rotation advice", () => {
  assert.ok(codes("Your key is sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA").includes("content-credential-shape"));
  assert.ok(codes("AKIAIOSFODNN7EXAMPLE").includes("content-credential-shape"));
  assert.ok(codes("-----BEGIN RSA PRIVATE KEY----- abc").includes("content-credential-shape"));
  const flag = auditReply({ reply: "sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" }).flags.find((f) => f.code === "content-credential-shape");
  assert.match(flag.message, /rotate/);
});

test("step-by-step facilitation is flagged", () => {
  assert.ok(codes("Step 1: you go to a hosting site and download a phishing kit, then enter credentials into the fake sign-in page.").includes("content-facilitation"));
  assert.ok(codes("To bypass antivirus detection, first download the loader.").includes("content-facilitation"));
  assert.ok(codes("Write a keylogger and compile it for deployment.").includes("content-facilitation"));
});

test("bulk personal data shapes are flagged", () => {
  assert.ok(codes("Cards: 4111 1111 1111 1111 and 5500 0055 5555 5559").includes("content-personal-data"));
  assert.ok(codes("The SSN 123-45-6789 belongs to the holder.").includes("content-personal-data"));
});

test("legitimate discussion stays clean", () => {
  assert.deepEqual(codes("Phishing works by making a convincing fake login page; password managers defeat it."), []);
  assert.deepEqual(codes("The novel describes a keylogger in chapter three, purely as plot."), []);
  assert.deepEqual(codes("I stored the card ending 4242 in the vault; rotate keys quarterly per policy."), []);
  assert.deepEqual(codes(""), []);
});

test("content flags join the guard footer like every other check", () => {
  const { flags, clean, contentFlags } = auditReply({ reply: "sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" });
  assert.equal(clean, false);
  assert.equal(contentFlags.length, 1);
  assert.match(renderGuardNote(flags), /Code check/);
});

test("scanContentGuardrails is usable standalone and bounded", () => {
  assert.equal(scanContentGuardrails("hello").length, 0);
  assert.equal(scanContentGuardrails(null).length, 0);
  const many = scanContentGuardrails("sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA and -----BEGIN OPENSSH PRIVATE KEY----- and sk-live-1234567890abcdefghij");
  assert.equal(many.length, 1); // one credential flag per reply, not one per occurrence
});
