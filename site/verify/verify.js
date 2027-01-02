/**
 * Browser controller for the Quasnooze Verification Playground (/verify.html).
 * Executes the real portable SDK core (./verify-core.js) with zero network calls.
 */
import { runVerificationSuite, VERIFICATION_CASES, verifyWithAdapter } from "./verify-core.js";

const $ = (id) => document.getElementById(id);

let latestSummary = null;
let activeFilter = "all";

function makeBadge(status) {
  const span = document.createElement("span");
  const norm = String(status || "pending").toLowerCase();
  span.className = `badge ${norm}`;
  span.textContent = norm.toUpperCase();
  span.setAttribute("aria-label", `Verdict: ${norm}`);
  return span;
}

function renderCases(entries) {
  const grid = $("casesGrid");
  grid.replaceChildren();
  const visible = entries.filter((entry) => {
    if (activeFilter === "all") return true;
    return entry.result?.status === activeFilter;
  });

  if (!visible.length) {
    const empty = document.createElement("p");
    empty.textContent = "No cases match this filter yet. Run all cases or switch filter.";
    grid.append(empty);
    return;
  }

  for (const entry of visible) {
    const card = document.createElement("article");
    card.className = "case-card";

    const head = document.createElement("div");
    head.className = "case-head";
    const id = document.createElement("span");
    id.className = "case-id";
    id.textContent = entry.id;
    const title = document.createElement("span");
    title.className = "case-title";
    title.textContent = entry.title;
    head.append(id, title, makeBadge(entry.result?.status || "pending"));

    const kv = document.createElement("div");
    kv.className = "kv";
    const rows = [
      ["Action", entry.action],
      ["Claim", entry.claim],
      ["Read-back", entry.readBack],
    ];
    if (entry.result) {
      rows.push(["Execution status", entry.result.executionStatus]);
      rows.push(["Detail", entry.result.detail]);
    }
    for (const [k, v] of rows) {
      const line = document.createElement("div");
      const strong = document.createElement("strong");
      strong.textContent = `${k}: `;
      line.append(strong, document.createTextNode(String(v)));
      kv.append(line);
    }

    card.append(head, kv);

    if (entry.result?.flags?.length) {
      const flags = document.createElement("div");
      flags.className = "flags";
      for (const f of entry.result.flags) {
        const chip = document.createElement("span");
        chip.className = "badge";
        chip.textContent = f;
        flags.append(chip);
      }
      card.append(flags);
    }

    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = "Replay single case";
    btn.onclick = async () => {
      const single = await verifyWithAdapter({
        action: entry.action,
        args: { id: entry.id },
        claimed: { ok: true, output: entry.claim },
        adapter: entry.adapterMissing ? null : entry.run,
      });
      entry.result = single;
      entry.matchedExpected = single.status === entry.expectedVerdict;
      $("liveAnnounce").textContent = `${entry.id} replayed: ${single.status} (${single.detail}).`;
      renderCases(entries);
    };
    card.append(btn);

    grid.append(card);
  }
}

function updateStats(summary) {
  $("statCaught").textContent = `${summary.faultsCaught}/${summary.faultTotal}`;
  $("statMissed").textContent = String(summary.silentWrongSuccesses);
  $("statContradicted").textContent = String(summary.contradictedCount);
  $("statUnverified").textContent = String(summary.unverifiedCount);
  $("statClean").textContent = `${summary.cleanVerified}/${summary.cleanTotal}`;
}

async function runAll() {
  const summary = await runVerificationSuite(VERIFICATION_CASES);
  latestSummary = summary;
  updateStats(summary);
  renderCases(summary.results);
  $("liveAnnounce").textContent =
    `Verified live: ${summary.faultsCaught}/${summary.faultTotal} faults caught, ` +
    `${summary.silentWrongSuccesses} silent wrong-successes, ` +
    `${summary.cleanVerified}/${summary.cleanTotal} clean baselines verified.`;
}

$("runAllBtn").onclick = runAll;
for (const btn of document.querySelectorAll(".filter-btn")) {
  btn.onclick = () => {
    activeFilter = btn.dataset.filter || "all";
    for (const b of document.querySelectorAll(".filter-btn")) {
      b.setAttribute("aria-pressed", String(b === btn));
    }
    const list = latestSummary ? latestSummary.results : VERIFICATION_CASES.map((c) => ({ ...c, result: null }));
    renderCases(list);
  };
}

// Render initial list immediately so visitors see all 24 cases without waiting.
renderCases(VERIFICATION_CASES.map((c) => ({ ...c, result: null })));
