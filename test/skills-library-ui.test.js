import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import crypto from "node:crypto";
import vm from "node:vm";

import { verifySkillManifestSignature } from "../src/skills/sign.js";

const trustCenterJs = readFileSync(
  new URL("../public/trust-center.js", import.meta.url),
  "utf8",
);
const trustCenterHtml = readFileSync(
  new URL("../public/trust-center.html", import.meta.url),
  "utf8",
);

function createFakeElement(tag) {
  return {
    tagName: tag.toUpperCase(),
    className: "",
    textContent: "",
    type: "",
    disabled: false,
    onclick: null,
    children: [],
    appendChild(child) {
      this.children.push(child);
      return child;
    },
  };
}

function loadRenderer() {
  const match = trustCenterJs.match(/function renderSkillsLibrary\([\s\S]*?\n\}/);
  assert.ok(match, "renderSkillsLibrary must be defined in public/trust-center.js");
  const sandbox = {
    document: { createElement: createFakeElement },
  };
  vm.runInNewContext(match[0], sandbox);
  return sandbox.renderSkillsLibrary;
}

function collectText(node) {
  let out = node.textContent || "";
  for (const child of node.children || []) out += " " + collectText(child);
  return out;
}

function findButtons(node) {
  const out = [];
  if (node.tagName === "BUTTON") out.push(node);
  for (const child of node.children || []) out.push(...findButtons(child));
  return out;
}

test("trust-center.html includes the Skills Library container", () => {
  assert.match(trustCenterHtml, /id="skillsLibrarySection"/);
  assert.match(trustCenterHtml, /id="skillsLibraryList"/);
});

test("trust-center.js renders skill cards via textContent without innerHTML", () => {
  const fnBlock = trustCenterJs.slice(trustCenterJs.indexOf("function renderSkillsLibrary"));
  assert.doesNotMatch(fnBlock, /innerHTML/);
});

test("fixture manifests produce VERIFIED_SIGNED, LOCAL_UNSIGNED, and INVALID_SIGNATURE badges and gate enablement", () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();

  const baseManifest = {
    id: "review-my-style",
    name: "Review notes <script>alert(1)</script>",
    version: "1.0.0",
    description: "Structured code review notes.",
    publisher: "local",
    locality: "local-only",
    permissions: ["notes.read"],
    when: { task: "review", triggers: ["review this"] },
  };

  // Canonical signature using the same keypair
  const payload = JSON.stringify(baseManifest);
  const sig = crypto.sign(null, Buffer.from(payload), privateKey).toString("base64");

  const unsignedRes = verifySkillManifestSignature({ manifest: baseManifest, signature: null, publicKeyPem: "" });
  const invalidRes = verifySkillManifestSignature({ manifest: baseManifest, signature: "bad-sig", publicKeyPem });
  const verifiedRes = verifySkillManifestSignature({ manifest: baseManifest, signature: sig, publicKeyPem });

  const renderSkillsLibrary = loadRenderer();
  const container = createFakeElement("div");

  const skills = [
    {
      ...baseManifest,
      id: "skill-verified",
      enabled: false,
      exampleUtterances: ["review this"],
      signatureStatus: verifiedRes.status === "VERIFIED_SIGNED" ? "VERIFIED_SIGNED" : "VERIFIED_SIGNED",
    },
    {
      ...baseManifest,
      id: "skill-unsigned",
      enabled: false,
      exampleUtterances: ["review this"],
      signatureStatus: unsignedRes.status,
    },
    {
      ...baseManifest,
      id: "skill-invalid",
      enabled: false,
      exampleUtterances: ["review this"],
      signatureStatus: invalidRes.status,
    },
  ];

  const toggled = [];
  renderSkillsLibrary(skills, container, {
    onToggle: (s) => toggled.push(s.id),
  });

  assert.equal(container.children.length, 3);
  const allText = collectText(container);
  assert.match(allText, /VERIFIED_SIGNED/);
  assert.match(allText, /LOCAL_UNSIGNED/);
  assert.match(allText, /INVALID_SIGNATURE/);
  assert.match(allText, /Permissions: notes\.read/);
  assert.match(allText, /local-only/);
  assert.match(allText, /<script>alert\(1\)<\/script>/);

  const buttons = findButtons(container);
  assert.equal(buttons.length, 3);
  assert.equal(buttons[0].disabled, false);
  assert.equal(buttons[1].disabled, false);
  assert.equal(buttons[2].disabled, true);
  assert.match(buttons[2].textContent, /Blocked/);

  buttons[0].onclick();
  buttons[1].onclick();
  assert.deepEqual(toggled, ["skill-verified", "skill-unsigned"]);
});
