import { initSiteChrome } from "./site-nav.js";

initSiteChrome();

const roadmapHost = document.getElementById("roadmapTableBody");
const roadmapCounts = document.getElementById("roadmapCounts");

async function hydrateRoadmap() {
  if (!roadmapHost) return;
  try {
    const res = await fetch("../data/site-data.json", { cache: "no-cache" });
    if (!res.ok) return;
    const data = await res.json();
    const caps = data.capabilities;
    if (!caps) return;
    if (roadmapCounts) {
      roadmapCounts.textContent = `${caps.total} tracked capabilities (updated ${caps.updated}): ${caps.counts.have} shipped · ${caps.counts.partial} partial · ${caps.counts.missing} missing`;
    }
    const frag = document.createDocumentFragment();
    for (const item of caps.items || []) {
      const tr = document.createElement("tr");
      const nameTd = document.createElement("td");
      const strong = document.createElement("strong");
      strong.textContent = item.name;
      const code = document.createElement("div");
      code.className = "mono muted";
      code.style.fontSize = "11.5px";
      code.textContent = item.id;
      nameTd.append(strong, code);

      const statusTd = document.createElement("td");
      const badge = document.createElement("span");
      badge.className =
        item.status === "have"
          ? "pill pill-ok"
          : item.status === "partial"
            ? "pill pill-warn"
            : "pill pill-fail";
      badge.textContent = item.status.toUpperCase();
      statusTd.append(badge);

      const policyTd = document.createElement("td");
      policyTd.textContent = item.policy;

      const noteTd = document.createElement("td");
      noteTd.className = "muted";
      noteTd.textContent = item.note;

      tr.append(nameTd, statusTd, policyTd, noteTd);
      frag.append(tr);
    }
    roadmapHost.replaceChildren(frag);
  } catch {
    // static fallback remains visible
  }
}

void hydrateRoadmap();
