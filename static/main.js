// Renders what collect.js and /me reveal progressively, supports search/copy,
// and sends the report to Floater when opened through a one-time address.
import { clientNetwork, collect, collectSlow, floaterReport, screenNumbers, verifyUaHash, whoAmI } from "/collect.js";

const byId = (id) => document.getElementById(id);
const oneTime = /^\/[a-z]{6}$/.test(location.pathname);

const CF_POPS = {
  AMS: "Amsterdam", ATL: "Atlanta", BLR: "Bengaluru", BOM: "Mumbai", CDG: "Paris",
  DEL: "New Delhi", DFW: "Dallas", DXB: "Dubai", EWR: "Newark", FRA: "Frankfurt",
  GRU: "São Paulo", HKG: "Hong Kong", HYD: "Hyderabad", IAD: "Ashburn", ICN: "Seoul",
  LAX: "Los Angeles", LHR: "London", MAA: "Chennai", MIA: "Miami", NRT: "Tokyo",
  ORD: "Chicago", SEA: "Seattle", SIN: "Singapore", SJC: "San Jose", SYD: "Sydney", YYZ: "Toronto",
};

const MONO_LABELS = new Set([
  "Composite ID", "Canvas hash", "WebGL hash", "Audio hash", "Font hash", "Math / libm hash",
  "Audio fingerprint", "Font fingerprint", "Your address", "Full description", "Approximate coordinates",
]);

let regionNames = null;
try { regionNames = new Intl.DisplayNames(["en"], { type: "region" }); } catch { /* fallback */ }

let extra = {};
let serverNetwork = {};
let networkMeta = {};
let filterQuery = "";
let scheduled = false;

function element(tag, text, ...children) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (children.length) node.append(...children);
  return node;
}

function enrichServerNetwork(raw) {
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (k === "Country" && regionNames && /^[A-Z]{2}$/.test(v)) {
      const name = regionNames.of(v);
      out[k] = name && name !== v ? `${name} (${v})` : v;
    } else if (k === "Reached through" && CF_POPS[v]) {
      out[k] = `${v} (${CF_POPS[v]})`;
    } else {
      out[k] = v;
    }
  }
  return out;
}

function everything() {
  const base = collect(extra, networkMeta, serverNetwork);
  const net = { ...enrichServerNetwork(serverNetwork), ...clientNetwork(extra, networkMeta) };
  return Object.keys(net).length ? { ...base, Network: net } : base;
}

function badgeClass(label, value) {
  if (value === "Yes") return "pill pill-yes";
  if (value === "No") return "pill pill-no";
  if (label === "Consistency") {
    return value.startsWith("Consistent") ? "pill pill-yes" : "pill pill-warn";
  }
  if (label === "Canvas protection" && value.includes("Noise")) return "pill pill-warn";
  return "";
}

function scheduleRender() {
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(() => {
    scheduled = false;
    show();
  });
}

function show() {
  const info = everything();
  const s = screenNumbers();
  const [width, height] = [Math.round(s.width * s.scale), Math.round(s.height * s.scale)];
  byId("screen").style.aspectRatio = `${width} / ${height}`;
  byId("screen-size").textContent = `${width}\n×\n${height}`;

  const me = whoAmI(extra, s);
  byId("device").textContent = info.Device?.["Likely device"] || me.device;
  byId("summary").textContent = [info.Device?.System || me.system, me.browser, me.engine].filter(Boolean).join(" · ");

  // Update header stats strip.
  let totalRows = 0;
  for (const rows of Object.values(info)) totalRows += Object.keys(rows).length;
  const stats = byId("stats");
  const statItems = [
    element("span", `${totalRows} signals`),
  ];
  const fpId = info["Privacy & Fingerprint"]?.["Composite ID"];
  if (fpId) statItems.push(element("span", `ID ${fpId}`));
  if (networkMeta.rttMs !== undefined) statItems.push(element("span", `${networkMeta.rttMs} ms RTT`));
  const consistency = info["Privacy & Fingerprint"]?.Consistency;
  if (consistency && !consistency.startsWith("Consistent")) {
    const warn = element("span", "Anomaly detected");
    warn.className = "stat-warn";
    statItems.push(warn);
  }
  stats.replaceChildren(...statItems);

  // Filter and render sections.
  const q = filterQuery.trim().toLowerCase();
  const frag = document.createDocumentFragment();
  let shownRows = 0;

  for (const [title, rows] of Object.entries(info)) {
    const titleMatch = q && title.toLowerCase().includes(q);
    const entries = q && !titleMatch
      ? Object.entries(rows).filter(([label, value]) => label.toLowerCase().includes(q) || value.toLowerCase().includes(q))
      : Object.entries(rows);
    if (!entries.length) continue;

    shownRows += entries.length;
    const h2 = element("h2", "");
    h2.append(document.createTextNode(title), element("span", String(entries.length)));
    const dl = element("dl", "");
    for (const [label, value] of entries) {
      const dd = element("dd", "");
      const cls = badgeClass(label, value);
      if (cls) {
        const pill = element("span", value);
        pill.className = cls;
        dd.append(pill);
      } else {
        dd.textContent = value;
      }
      if (MONO_LABELS.has(label)) dd.classList.add("mono");
      dl.append(element("div", "", element("dt", label), dd));
    }
    frag.append(element("section", "", h2, dl));
  }

  if (!shownRows && q) {
    const empty = element("p", `No signals matching "${filterQuery.trim()}".`);
    empty.className = "empty";
    frag.append(empty);
  }
  byId("groups").replaceChildren(frag);
}

async function askServer() {
  const t0 = performance.now();
  try {
    const answer = await fetch("/me", { cache: "no-store" });
    const rttMs = Math.max(1, Math.round(performance.now() - t0));
    const serverTime = Number(answer.headers.get("X-Server-Time"));
    const uaHash = answer.headers.get("X-UA-Hash") || "";
    networkMeta = {
      rttMs,
      clockSkewMs: Number.isFinite(serverTime) && serverTime > 0
        ? Date.now() - (serverTime + rttMs / 2)
        : undefined,
    };
    if (answer.ok) serverNetwork = await answer.json();
    if (uaHash) {
      extra.uaHashMismatch = await verifyUaHash(uaHash);
    }
    scheduleRender();
  } catch { /* the rest of the page works without it */ }
}

async function sendToFloater() {
  byId("status").textContent = "Sending to Floater";
  try {
    const report = floaterReport(extra);
    const answer = await fetch(location.pathname, { method: "POST", body: JSON.stringify(report) });
    if (!answer.ok) throw new Error(answer.status);
    byId("status").textContent = "Sent to Floater. You can close this page.";
  } catch {
    byId("status").textContent = "Could not send to Floater. Run the command again.";
  }
}

async function copyWithFeedback(button, text, idleLabel) {
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = "Copied";
  } catch {
    button.textContent = "Blocked";
  }
  setTimeout(() => { button.textContent = idleLabel; }, 1800);
}

byId("copy").addEventListener("click", () => {
  const text = Object.entries(everything())
    .map(([title, rows]) => [title, ...Object.entries(rows).map(([label, value]) => `  ${label}: ${value}`)].join("\n"))
    .join("\n\n");
  copyWithFeedback(byId("copy"), text, "Copy text");
});

byId("copy-json").addEventListener("click", () => {
  copyWithFeedback(byId("copy-json"), JSON.stringify(everything(), null, 2), "Copy JSON");
});

const filterInput = byId("filter");
filterInput.addEventListener("input", () => {
  filterQuery = filterInput.value;
  scheduleRender();
});

addEventListener("keydown", (e) => {
  if (e.key === "/" && document.activeElement !== filterInput && !e.metaKey && !e.ctrlKey && !e.altKey) {
    e.preventDefault();
    filterInput.focus();
  } else if (e.key === "Escape" && document.activeElement === filterInput) {
    filterInput.value = "";
    filterQuery = "";
    filterInput.blur();
    scheduleRender();
  }
});

// Initial instant paint.
show();
byId("controls").hidden = false;

// Live updates when display, theme, orientation, connectivity or battery changes.
addEventListener("resize", scheduleRender, { passive: true });
addEventListener("online", scheduleRender);
addEventListener("offline", scheduleRender);
screen.orientation?.addEventListener?.("change", scheduleRender);
navigator.connection?.addEventListener?.("change", scheduleRender);
matchMedia("(prefers-color-scheme: dark)").addEventListener?.("change", scheduleRender);

let batteryBound = false;
// Run deep probes and /me in parallel, rendering progressively as results arrive.
await Promise.all([
  collectSlow((found) => {
    extra = { ...extra, ...found };
    if (extra.battery && !batteryBound) {
      batteryBound = true;
      extra.battery.addEventListener?.("levelchange", scheduleRender);
      extra.battery.addEventListener?.("chargingchange", scheduleRender);
    }
    scheduleRender();
  }),
  askServer(),
]);
show();
if (oneTime) await sendToFloater();
