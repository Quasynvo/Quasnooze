import { initSiteChrome } from "./site-nav.js";
import { aggregateGithubContributors, fetchGithubContributors } from "./contributor-data.js";

initSiteChrome();

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") node.className = v;
    else if (k === "text") node.textContent = v;
    else if (
      k.startsWith("aria-") || k.startsWith("data-") ||
      ["href", "style", "src", "alt", "width", "height", "title", "loading", "rel", "target"].includes(k)
    ) {
      node.setAttribute(k, String(v));
    }
  }
  for (const child of children) {
    if (child == null) continue;
    node.append(typeof child === "string" ? document.createTextNode(child) : child);
  }
  return node;
}

const DOCS_CATALOG = [
  { cat: "start", title: "Start Here", path: "docs/START-HERE.md", desc: "Fastest path from clone to your first verified local turn." },
  { cat: "start", title: "Complete Guide", path: "docs/GUIDE.md", desc: "Configuration, commands, providers, tools, and everyday usage." },
  { cat: "start", title: "Private Beta Guide", path: "docs/PRIVATE-BETA-GUIDE.md", desc: "Safe local beta onboarding and isolated testing steps." },
  { cat: "start", title: "Rebranding & Pinch Migration", path: "docs/REBRANDING.md", desc: "Pinch → Quasnooze rename notes and backward-compatible aliases." },
  { cat: "verify", title: "Verified Execution", path: "docs/VERIFIED-EXECUTION.md", desc: "Read-back verification contract, fault injection, and receipts." },
  { cat: "verify", title: "Action Previews", path: "docs/ACTION-PREVIEWS.md", desc: "How sensitive edits preview diffs before touching disk." },
  { cat: "verify", title: "Tool Inventory", path: "docs/TOOL-INVENTORY.md", desc: "Registered local tools, tiers, and permission boundaries." },
  { cat: "verify", title: "Capabilities Registry", path: "docs/CAPABILITIES.json", desc: "Machine-readable status for 36 product capabilities." },
  { cat: "privacy", title: "Security Policy", path: "SECURITY.md", desc: "Disclosure process, scope, and security expectations." },
  { cat: "privacy", title: "Security Audit", path: "docs/AUDIT.md", desc: "Self-check guardrails and honest list of known limits." },
  { cat: "privacy", title: "Trust Assurance", path: "docs/TRUST-ASSURANCE.md", desc: "Verification evidence, telemetry defaults, and policy bounds." },
  { cat: "privacy", title: "User State & Storage", path: "docs/USER-STATE.md", desc: "Where local data lives, backups, and encryption caveats." },
  { cat: "voice", title: "Voice Engine Guide", path: "docs/VOICE.md", desc: "Opt-in voice architecture, mute defaults, and Fluid Motion states." },
  { cat: "voice", title: "Windows Desktop Host", path: "docs/DESKTOP.md", desc: "Native Windows tray widget, hotkeys, and setup details." },
  { cat: "voice", title: "Desktop Accessibility", path: "docs/DESKTOP-ACCESSIBILITY.md", desc: "Keyboard navigation, screen reader, and reduced-motion notes." },
  { cat: "voice", title: "Voice Hardware Report", path: "docs/VOICE-HARDWARE-V1.md", desc: "Real-mic acceptance template (currently withheld / not run)." },
  { cat: "bench", title: "All Results & Reproduce", path: "docs/RESULTS.md", desc: "Every benchmark claim with sample size, command, and caveats." },
  { cat: "bench", title: "Fast-Path Evaluation", path: "docs/FAST-PATH-EVAL.md", desc: "Deterministic intent routing accuracy and latency report." },
  { cat: "bench", title: "Retrieval Baseline v1", path: "docs/RETRIEVAL-BASELINE-V1.md", desc: "Recall@1, Recall@5, MRR@5, and coverage-gated no-answer tests." },
  { cat: "bench", title: "Speech Baseline v1", path: "docs/SPEECH-BASELINE-V1.md", desc: "Synthetic text-hypothesis accuracy, WER, and weakest slice." },
  { cat: "bench", title: "Competitive Frontier", path: "docs/COMPETITIVE-FRONTIER.md", desc: "Evidence-disciplined comparison across 14 assistant tools." },
  { cat: "rfcs", title: "Telemetry RFC", path: "docs/TELEMETRY-RFC.md", desc: "Zero-upload allowlist design (willSend: false by default)." },
  { cat: "rfcs", title: "Team Policy RFC", path: "docs/TEAM-POLICY-RFC.md", desc: "Non-widening policy enforcement for shared deployments." },
  { cat: "rfcs", title: "Releasing Guide", path: "docs/RELEASING.md", desc: "npm provenance, tag sync, publish gates, and tarball smokes." },
];

// Docs live search & category filter
const docsGrid = document.getElementById("docsGrid");
const docsSearch = document.getElementById("docsSearch");
const docsCount = document.getElementById("docsCount");
if (docsGrid) {
  let activeCat = "all";
  const renderDocs = () => {
    const q = (docsSearch?.value || "").trim().toLowerCase();
    const filtered = DOCS_CATALOG.filter((d) => {
      if (activeCat !== "all" && d.cat !== activeCat) return false;
      if (!q) return true;
      return `${d.title} ${d.path} ${d.desc} ${d.cat}`.toLowerCase().includes(q);
    });
    const frag = document.createDocumentFragment();
    for (const d of filtered) {
      frag.append(
        el(
          "a",
          { class: "card", href: `https://github.com/Quasynvo/Quasnooze/blob/main/${d.path}` },
          el("span", { class: "pill pill-cyan", text: d.cat.toUpperCase() }),
          el("h3", { style: "margin:10px 0 6px", text: d.title }),
          el("p", { class: "muted", style: "font-size:13.5px;margin:0 0 8px", text: d.desc }),
          el("div", { class: "mono muted", style: "font-size:11.5px", text: `${d.path} ↗` })
        )
      );
    }
    docsGrid.replaceChildren(
      filtered.length
        ? frag
        : el("p", { class: "muted", text: "No matching docs found. Try another keyword or reset to All." })
    );
    if (docsCount) docsCount.textContent = `${filtered.length} of ${DOCS_CATALOG.length} guides`;
  };
  docsSearch?.addEventListener("input", renderDocs);
  for (const btn of document.querySelectorAll("[data-doc-cat]")) {
    btn.addEventListener("click", () => {
      activeCat = btn.dataset.docCat;
      for (const b of document.querySelectorAll("[data-doc-cat]")) {
        b.setAttribute("aria-pressed", String(b === btn));
      }
      renderDocs();
    });
  }
  renderDocs();
}

// Hydrate Roadmap, Releases, and Community from site-data.json
async function hydrateSubpages() {
  const roadmapHost = document.getElementById("roadmapTableBody");
  const releasesHost = document.getElementById("releasesList");
  if (!roadmapHost && !releasesHost) return;

  try {
    const res = await fetch("../data/site-data.json", { cache: "no-cache" });
    if (!res.ok) return;
    const data = await res.json();

    if (roadmapHost && data.capabilities) {
      const caps = data.capabilities;
      const counts = document.getElementById("roadmapCounts");
      if (counts) {
        counts.textContent = `${caps.total} tracked capabilities (updated ${caps.updated}): ${caps.counts.have} shipped · ${caps.counts.partial} partial · ${caps.counts.missing} missing`;
      }
      const frag = document.createDocumentFragment();
      for (const item of caps.items || []) {
        const badgeClass =
          item.status === "have"
            ? "pill pill-ok"
            : item.status === "partial"
              ? "pill pill-warn"
              : "pill pill-fail";
        frag.append(
          el(
            "tr",
            {},
            el("td", {}, el("strong", { text: item.name }), el("div", { class: "mono muted", style: "font-size:11.5px", text: item.id })),
            el("td", {}, el("span", { class: badgeClass, text: item.status.toUpperCase() })),
            el("td", { text: item.policy }),
            el("td", { class: "muted", text: item.note })
          )
        );
      }
      roadmapHost.replaceChildren(frag);
    }

    if (releasesHost && Array.isArray(data.community?.recentPrs)) {
      const frag = document.createDocumentFragment();
      for (const pr of data.community.recentPrs) {
        frag.append(
          el(
            "a",
            {
              class: "card",
              href: `https://github.com/Quasynvo/Quasnooze/pull/${pr.number}`,
              style: "display:flex;justify-content:space-between;align-items:center;gap:12px",
            },
            el("div", {}, el("strong", { text: pr.title }), el("div", { class: "muted", style: "font-size:12.5px", text: `Merged ${pr.mergedAt}` })),
            el("span", { class: "pill pill-ok tabular", text: `#${pr.number}` })
          )
        );
      }
      releasesHost.replaceChildren(frag);
    }

  } catch {
    // static fallback remains visible
  }
}

function setContributorStatus(message) {
  const node = document.getElementById("communityContributorStatus");
  if (node) node.textContent = message;
}

function renderContributorChips(members) {
  const host = document.getElementById("communityContributors");
  if (!host) return;
  const signature = members.map((m) => `${m.login}:${m.contributions ?? m.prs ?? 0}`).join("|");
  if (host.dataset.signature === signature) return;
  host.dataset.signature = signature;

  const count = document.getElementById("communityContributorCount");
  if (count) count.textContent = String(members.length);
  if (!members.length) {
    host.replaceChildren(el("p", { class: "muted", text: "No contributors are available yet." }));
    return;
  }

  const frag = document.createDocumentFragment();
  for (const [index, member] of members.entries()) {
    const value = member.contributions ?? member.prs ?? 0;
    const label = `${member.display || member.login} — ${value} contribution${value === 1 ? "" : "s"}`;
    const login = encodeURIComponent(member.login);
    frag.append(
      el(
        "a",
        {
          class: "contributor-chip",
          href: member.profile || `https://github.com/${login}`,
          title: label,
          style: `--contributor-index:${index}`,
        },
        el("img", {
          src: member.avatar || `https://github.com/${login}.png?size=112`,
          alt: "",
          width: 32,
          height: 32,
          loading: "lazy",
        }),
        el("span", { text: `@${member.login}` }),
        el("small", { class: "tabular", text: String(value) })
      )
    );
  }
  host.replaceChildren(frag);
}

async function hydrateCommunity() {
  const host = document.getElementById("communityContributors");
  if (!host) return;
  let snapshot = [];

  // Render the checked-in snapshot first, then replace it with live GitHub data.
  try {
    const res = await fetch("../data/site-data.json", { cache: "no-cache" });
    if (res.ok) {
      const data = await res.json();
      const c = data.community;
      const set = (id, val) => {
        const node = document.getElementById(id);
        if (node) node.textContent = String(val);
      };
      if (c) {
        set("cStars", c.stars);
        set("cForks", c.forks);
        set("cIssues", c.openIssues);
        const updated = document.getElementById("communityUpdated");
        if (updated) updated.textContent = `Repository snapshot dated ${c.fetchedAt} — refreshed via scripts/build-site-data.js with zero visitor tracking.`;
      }
      if (data.benchmarks?.suite) set("cTests", `${data.benchmarks.suite.pass}/${data.benchmarks.suite.tests}`);
      snapshot = aggregateGithubContributors(c?.contributors || []);
      if (snapshot.length) {
        renderContributorChips(snapshot);
        setContributorStatus("Repository snapshot loaded — refreshing live GitHub contributors…");
      }
    }
  } catch {
    // The live request below can still succeed without the snapshot.
  }

  try {
    const live = await fetchGithubContributors();
    if (live.length) {
      renderContributorChips(live);
      setContributorStatus(`Live GitHub data · ${live.length} contributors · updated just now`);
    } else if (snapshot.length) {
      setContributorStatus("GitHub returned no contributors — showing the repository snapshot.");
    } else {
      renderContributorChips([]);
      setContributorStatus("No contributors are available yet.");
    }
  } catch {
    if (snapshot.length) {
      setContributorStatus("Live GitHub unavailable — showing the repository snapshot.");
    } else {
      renderContributorChips([]);
      setContributorStatus("Live GitHub unavailable — open the contributor graph on GitHub.");
    }
  }
}

void hydrateSubpages();
void hydrateCommunity();
