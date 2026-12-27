// Renders what collect.js and /me reveal progressively, supports live behavior tracking,
// inline previews, snapshot/JSON diffing, opt-in sandbox probes, and sending a report to a script.
import { clientNetwork, collect, collectSlow, exposureSummary, reportForScript, screenNumbers, verifyUaHash, whoAmI } from "/collect.js";
import { createBehaviorTracker, createPressureTracker, OPT_IN_PROBES, probeMediaDevices, probePermissions, probeWebRTC, runAllOptInProbes, runOptInProbe, withTimeout } from "/probes.js";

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
  "Composite ID", "Hardware ID (cross-Incognito)", "Canvas hash", "WebGL hash", "3D render hash", "Audio hash", "Font hash",
  "DOMRect hash", "Math / libm hash", "Audio fingerprint", "Font fingerprint",
  "Your address", "IPv6 prefix (/64)", "Public IPv4", "Public IPv6", "Local LAN IPv4", "Local LAN IPv6",
  "MAC via IPv6 (EUI-64)", "LAN MAC via IPv6 (EUI-64)", "Reverse DNS",
  "Full description", "Approximate coordinates", "OS accent colour",
]);

let regionNames = null;
try { regionNames = new Intl.DisplayNames(["en"], { type: "region" }); } catch { /* fallback */ }

let extra = {};
let serverNetwork = {};
let networkMeta = {};
let filterQuery = "";
let baselineSnapshot = null;
let scheduled = false;

function element(tag, text, ...children) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (children.length) node.append(...children);
  return node;
}

// Makes a node's children match the new ones, touching only what differs, so that
// selected text and half-finished clicks survive the frequent live updates.
function updateChildren(node, next) {
  if (node.childNodes.length !== next.length) return node.replaceChildren(...next);
  next.forEach((child, i) => {
    const old = node.childNodes[i];
    if (old.isEqualNode(child)) return;
    const sameShell = old.nodeType === Node.ELEMENT_NODE && old.cloneNode(false).isEqualNode(child.cloneNode(false));
    if (sameShell) updateChildren(old, [...child.childNodes]);
    else old.replaceWith(child);
  });
}

const slug = (title) => "sec-" + title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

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
  if (label === "Tampered APIs") {
    return value === "None detected" ? "pill pill-yes" : "pill pill-warn";
  }
  if (label === "Canvas protection" && value.includes("Noise")) return "pill pill-warn";
  if (label === "Ad blocker" && value.startsWith("Likely")) return "pill pill-yes";
  if (label === "Detected tools / wallets" && value !== "None detected") return "pill pill-warn";
  if (label === "Network hint" && value) return "pill pill-warn";
  if (label === "MAC via IPv6 (EUI-64)" || label === "LAN MAC via IPv6 (EUI-64)") return "pill pill-warn";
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

function updateMonitorGraphic(s) {
  const [width, height] = [Math.round(s.width * s.scale), Math.round(s.height * s.scale)];
  byId("screen").style.aspectRatio = `${width} / ${height}`;
  byId("screen-size").textContent = `${width}\n×\n${height}`;
  const winRect = byId("win-rect");
  if (winRect && s.width > 0 && s.height > 0) {
    const wPct = Math.min(100, Math.max(12, (outerWidth || s.pageWidth) / s.width * 100));
    const hPct = Math.min(100, Math.max(12, (outerHeight || s.pageHeight) / s.height * 100));
    const xPct = Math.min(100 - wPct, Math.max(0, (screenX || 0) / s.width * 100));
    const yPct = Math.min(100 - hPct, Math.max(0, (screenY || 0) / s.height * 100));
    winRect.style.left = `${xPct.toFixed(1)}%`;
    winRect.style.top = `${yPct.toFixed(1)}%`;
    winRect.style.width = `${wPct.toFixed(1)}%`;
    winRect.style.height = `${hPct.toFixed(1)}%`;
  }
}

function computeDiff(current, base) {
  const changes = [];
  const groups = new Set([...Object.keys(base), ...Object.keys(current)]);
  for (const g of groups) {
    const oldRows = base[g] || {};
    const newRows = current[g] || {};
    const keys = new Set([...Object.keys(oldRows), ...Object.keys(newRows)]);
    for (const k of keys) {
      if (k === "Local time" || g === "Behavior (live)") continue;
      const a = oldRows[k];
      const b = newRows[k];
      if (a === b) continue;
      changes.push({ group: g, label: k, before: a, after: b });
    }
  }
  return changes;
}

function show() {
  const info = everything();
  const s = screenNumbers();
  updateMonitorGraphic(s);

  const me = whoAmI(extra, s);
  byId("device").textContent = info.Device?.["Likely device"] || me.device;
  byId("summary").textContent = [info.Device?.System || me.system, me.browser, me.engine].filter(Boolean).join(" · ");

  let totalRows = 0;
  for (const rows of Object.values(info)) totalRows += Object.keys(rows).length;
  const stats = byId("stats");
  const statItems = [element("span", `${totalRows} signals`)];
  const fpId = info["Privacy & Fingerprint"]?.["Composite ID"];
  if (fpId) statItems.push(element("span", `ID ${fpId}`));
  const rtt = extra.jitter?.avg ?? networkMeta.rttMs;
  if (rtt !== undefined) statItems.push(element("span", `${rtt} ms RTT`));
  const consistency = info["Privacy & Fingerprint"]?.Consistency;
  if (consistency && !consistency.startsWith("Consistent")) {
    const warn = element("span", "Anomaly detected");
    warn.className = "stat-warn";
    statItems.push(warn);
  }
  const diffList = baselineSnapshot ? computeDiff(info, baselineSnapshot) : null;
  const diffLookup = new Map();
  if (diffList) {
    for (const c of diffList) diffLookup.set(`${c.group}::${c.label}`, c);
    const pill = element("span", `${diffList.length} change${diffList.length === 1 ? "" : "s"}`);
    pill.className = diffList.length ? "stat-warn" : "";
    statItems.push(pill);
  }
  updateChildren(stats, statItems);

  // Update visual privacy exposure bar + top identifying factors.
  const exp = exposureSummary(extra);
  const expEl = byId("exposure");
  if (expEl && exp.bits > 0) {
    expEl.hidden = false;
    const fill = byId("exposure-fill");
    fill.style.width = `${exp.pct}%`;
    fill.dataset.level = exp.level.toLowerCase();
    const top = exp.topFactors.length ? ` · Top signals: ${exp.topFactors.join(", ")}` : "";
    byId("exposure-text").textContent = `${exp.level} trackability (~${exp.bits} bits)${top}`;
  }

  // Category jump pills.
  const q = filterQuery.trim().toLowerCase();
  const jumps = byId("jumps");
  const jumpLinks = [];
  const frag = document.createDocumentFragment();
  let shownRows = 0;

  for (const [title, rows] of Object.entries(info)) {
    const titleMatch = q && title.toLowerCase().includes(q);
    const entries = q && !titleMatch
      ? Object.entries(rows).filter(([label, value]) => label.toLowerCase().includes(q) || value.toLowerCase().includes(q))
      : Object.entries(rows);
    if (!entries.length) continue;

    const secId = slug(title);
    const chip = element("a", title);
    chip.href = `#${secId}`;
    jumpLinks.push(chip);

    shownRows += entries.length;
    const h2 = element("h2", "");
    h2.append(document.createTextNode(title), element("span", String(entries.length)));
    const dl = element("dl", "");
    for (const [label, value] of entries) {
      const dd = element("dd", "");
      if (label === "OS accent colour" && extra.sysColors?.accent) {
        const sw = element("span", "");
        sw.className = "swatch";
        sw.style.backgroundColor = extra.sysColors.accent;
        dd.append(sw);
      }
      const cls = badgeClass(label, value);
      if (cls) {
        const pill = element("span", value);
        pill.className = cls;
        dd.append(pill);
      } else {
        dd.append(document.createTextNode(value));
      }
      if (label === "Canvas hash" && extra.canvas?.dataUrl) {
        const img = document.createElement("img");
        img.src = extra.canvas.dataUrl;
        img.alt = "Rendered Canvas 2D fingerprint sample";
        img.className = "canvas-preview";
        dd.append(img);
      }
      const diff = diffLookup.get(`${title}::${label}`);
      if (diff) {
        const note = element("div", diff.before === undefined ? "New" : `Was: ${diff.before}`);
        note.className = "diff-note";
        dd.append(note);
      }
      if (MONO_LABELS.has(label)) dd.classList.add("mono");
      const row = element("div", "", element("dt", label), dd);
      if (diff) row.classList.add("row-changed");
      dl.append(row);
    }
    const sec = element("section", "", h2, dl);
    sec.id = secId;
    frag.append(sec);
  }

  updateChildren(jumps, jumpLinks);
  jumps.hidden = jumpLinks.length < 2;

  if (!shownRows && q) {
    const empty = element("p", `No signals matching "${filterQuery.trim()}".`);
    empty.className = "empty";
    frag.append(empty);
  }
  updateChildren(byId("groups"), [...frag.childNodes]);
}

async function fetchStackIP(origin) {
  if (!origin) return "";
  try {
    const res = await withTimeout(fetch(`${origin}/ip`, { mode: "cors", credentials: "omit", cache: "no-store" }), 2500);
    if (!res?.ok) return "";
    return (await res.text()).trim();
  } catch {
    return "";
  }
}

async function askServer() {
  const t0 = performance.now();
  try {
    const answer = await fetch("/me", { cache: "no-store" });
    const rttMs = Math.max(1, Math.round(performance.now() - t0));
    const serverTime = Number(answer.headers.get("X-Server-Time"));
    const uaHash = answer.headers.get("X-UA-Hash") || "";
    const v4Origin = answer.headers.get("X-V4-Origin") || "";
    const v6Origin = answer.headers.get("X-V6-Origin") || "";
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
    if (v4Origin || v6Origin) {
      const [v4, v6] = await Promise.all([fetchStackIP(v4Origin), fetchStackIP(v6Origin)]);
      if (v4) networkMeta.publicV4 = v4;
      if (v6) networkMeta.publicV6 = v6;
      if (v4 || v6) scheduleRender();
    }
  } catch { /* the rest of the page works without it */ }
}

async function sendReport() {
  byId("status").textContent = "Sending the report";
  try {
    const report = reportForScript(extra);
    const answer = await fetch(location.pathname, { method: "POST", body: JSON.stringify(report) });
    if (!answer.ok) throw new Error(answer.status);
    byId("status").textContent = "Report sent. You can close this page.";
  } catch {
    byId("status").textContent = "Could not send the report. Ask for a new address and try again.";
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

byId("download-json")?.addEventListener("click", () => {
  const data = everything();
  const deviceSlug = (data.Device?.["Likely device"] || "device").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 32) || "device";
  const stamp = new Date().toISOString().slice(0, 10);
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `infowebcanget-${deviceSlug}-${stamp}.json`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

const snapBtn = byId("snapshot");
snapBtn.addEventListener("click", () => {
  if (baselineSnapshot) {
    baselineSnapshot = null;
    snapBtn.textContent = "Track changes";
  } else {
    baselineSnapshot = everything();
    snapBtn.textContent = "Stop comparing";
  }
  scheduleRender();
});

const diffToggle = byId("diff-toggle");
const diffPanel = byId("diff-panel");
diffToggle.addEventListener("click", () => {
  diffPanel.hidden = !diffPanel.hidden;
  if (!diffPanel.hidden) byId("diff-input").focus();
});

byId("diff-run").addEventListener("click", () => {
  const out = byId("diff-output");
  try {
    const parsed = JSON.parse(byId("diff-input").value);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Expected a JSON object.");
    baselineSnapshot = parsed;
    snapBtn.textContent = "Stop comparing";
    const changes = computeDiff(everything(), parsed);
    if (!changes.length) {
      out.textContent = "Identical! No differences found vs pasted JSON.";
    } else {
      out.replaceChildren(
        element("p", `${changes.length} difference${changes.length === 1 ? "" : "s"} found (also highlighted inline below):`),
        element("ul", "", ...changes.slice(0, 40).map((c) => {
          const text = c.before === undefined
            ? `[+] ${c.group} → ${c.label}: ${c.after}`
            : c.after === undefined
              ? `[-] ${c.group} → ${c.label}: removed (was ${c.before})`
              : `[~] ${c.group} → ${c.label}: ${c.before}  ⇒  ${c.after}`;
          return element("li", text);
        }))
      );
    }
    scheduleRender();
  } catch (err) {
    out.textContent = `Could not parse JSON: ${err.message}`;
  }
});

// Wire opt-in permission sandbox buttons (NEVER triggered automatically).
function applyOptInResult(kind, res) {
  const resultEl = byId(`optin-${kind}`);
  if (resultEl) {
    resultEl.textContent = res.text;
    resultEl.classList.toggle("sandbox-ok", Boolean(res.ok));
  }
  if (res.rows && Object.keys(res.rows).length) {
    extra.unlocked = { ...(extra.unlocked || {}), ...res.rows };
    scheduleRender();
  }
}

async function refreshPermissionRows() {
  const [perms, devs, rtc] = await Promise.all([
    probePermissions().catch(() => null),
    probeMediaDevices().catch(() => null),
    withTimeout(probeWebRTC(), 800).catch(() => null),
  ]);
  if (perms) extra.permissions = perms;
  if (devs) extra.mediaDevices = devs;
  if (rtc) {
    extra.webrtc = rtc;
    // Once camera/mic permission is granted, browsers lift WebRTC mDNS masking and reveal real LAN IPs.
    const lanRows = {};
    if (rtc.ipv4?.length) lanRows["Local LAN IPv4"] = rtc.ipv4.join(", ");
    if (rtc.ipv6?.length) lanRows["Local LAN IPv6"] = rtc.ipv6.join(", ");
    if (rtc.macs?.length) lanRows["LAN MAC via IPv6 (EUI-64)"] = rtc.macs.join(", ");
    if (Object.keys(lanRows).length) {
      extra.unlocked = { ...(extra.unlocked || {}), ...lanRows };
    }
  }
  scheduleRender();
}

for (const btn of document.querySelectorAll("[data-optin]")) {
  btn.addEventListener("click", async () => {
    const kind = btn.dataset.optin;
    const resultEl = byId(`optin-${kind}`);
    resultEl.textContent = "Requesting…";
    try {
      const res = await runOptInProbe(kind);
      applyOptInResult(kind, res);
    } catch (err) {
      applyOptInResult(kind, { ok: false, text: `Blocked or failed (${err?.message || err})` });
    }
    refreshPermissionRows();
  });
}

let unlockingAll = false;
async function unlockAllHandler() {
  if (unlockingAll) return;
  unlockingAll = true;
  const headerBtn = byId("unlock-all");
  const drawerBtn = byId("unlock-all-drawer");
  const sandbox = byId("sandbox");
  sandbox.open = true;

  for (const { id } of OPT_IN_PROBES) {
    const el = byId(`optin-${id}`);
    if (el) el.textContent = "Requesting…";
  }

  let done = 0;
  let granted = 0;
  const total = OPT_IN_PROBES.length;
  const setLabels = (text) => {
    if (headerBtn) headerBtn.textContent = text;
    if (drawerBtn) drawerBtn.textContent = text;
  };
  setLabels(`Unlocking 0/${total}…`);

  // Must invoke synchronously inside the click handler to keep browser user activation.
  await runAllOptInProbes((id, res) => {
    done++;
    if (res.ok) granted++;
    applyOptInResult(id, res);
    setLabels(done < total ? `Unlocking ${done}/${total}…` : `Unlocked (${granted}/${total})`);
  });

  await refreshPermissionRows();
  unlockingAll = false;
  if (granted > 0) {
    const sec = byId("sec-unlocked-with-permission");
    sec?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
}

byId("unlock-all")?.addEventListener("click", unlockAllHandler);
byId("unlock-all-drawer")?.addEventListener("click", unlockAllHandler);

const filterInput = byId("filter");
filterInput.addEventListener("input", () => {
  filterQuery = filterInput.value;
  scheduleRender();
});

addEventListener("keydown", (e) => {
  if (e.key === "/" && !["INPUT", "TEXTAREA"].includes(document.activeElement?.tagName) && !e.metaKey && !e.ctrlKey && !e.altKey) {
    e.preventDefault();
    filterInput.focus();
  } else if (e.key === "Escape" && document.activeElement === filterInput) {
    filterInput.value = "";
    filterQuery = "";
    filterInput.blur();
    scheduleRender();
  }
});

// Start passive live behavioral tracker (zero permission, keeps only the last key).
extra.behavior = createBehaviorTracker((b) => {
  extra.behavior = b;
  scheduleRender();
});

// Observe live CPU pressure when supported by the browser (zero permission).
createPressureTracker((state) => {
  extra.cpuPressure = state;
  scheduleRender();
});

// Initial instant paint.
show();
byId("controls").hidden = false;

// Live updates when display, theme, orientation, connectivity, gamepad or battery changes.
addEventListener("resize", scheduleRender, { passive: true });
addEventListener("online", scheduleRender);
addEventListener("offline", scheduleRender);
addEventListener("gamepadconnected", scheduleRender);
addEventListener("gamepaddisconnected", scheduleRender);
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
if (oneTime) await sendReport();
