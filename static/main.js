// Shows what collect.js finds, and sends it to Floater when opened through a one-time address.
import { collect, collectSlow, screenNumbers, whoAmI } from "/collect.js";

const byId = (id) => document.getElementById(id);
const oneTime = /^\/[a-z]{6}$/.test(location.pathname);
let extra = {};
let network = {};

function element(tag, text, ...children) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  node.append(...children);
  return node;
}

function everything() {
  return Object.keys(network).length ? { ...collect(extra), Network: network } : collect(extra);
}

function show() {
  const info = everything();
  const s = screenNumbers();
  const [width, height] = [Math.round(s.width * s.scale), Math.round(s.height * s.scale)];
  byId("screen").style.aspectRatio = `${width} / ${height}`;
  byId("screen-size").textContent = `${width}\n×\n${height}`;
  byId("device").textContent = info.Device["Likely device"];
  const { browser } = whoAmI();
  byId("summary").textContent = [info.Device.System, browser].filter(Boolean).join(", ");
  byId("groups").replaceChildren(...Object.entries(info).map(([title, rows]) =>
    element("section", "", element("h2", title), element("dl", "",
      ...Object.entries(rows).map(([label, value]) => element("div", "", element("dt", label), element("dd", value)))))));
}

async function askServer() {
  try {
    const answer = await fetch("/me");
    if (answer.ok) network = await answer.json();
  } catch { /* the rest of the page works without it */ }
}

async function sendToFloater() {
  byId("status").textContent = "Sending to Floater";
  try {
    const report = { ...screenNumbers(), details: collect(extra) };
    const answer = await fetch(location.pathname, { method: "POST", body: JSON.stringify(report) });
    if (!answer.ok) throw new Error(answer.status);
    byId("status").textContent = "Sent to Floater. You can close this page.";
  } catch {
    byId("status").textContent = "Could not send to Floater. Run the command again.";
  }
}

byId("copy").addEventListener("click", async () => {
  const text = Object.entries(everything())
    .map(([title, rows]) => [title, ...Object.entries(rows).map(([label, value]) => `  ${label}: ${value}`)].join("\n"))
    .join("\n\n");
  try {
    await navigator.clipboard.writeText(text);
    byId("copy").textContent = "Copied";
  } catch {
    byId("copy").textContent = "Copying is blocked here";
  }
  setTimeout(() => { byId("copy").textContent = "Copy everything"; }, 2000);
});

show();
byId("copy").hidden = false;
addEventListener("resize", show);
await Promise.all([collectSlow().then((found) => { extra = found; }), askServer()]);
show();
if (oneTime) await sendToFloater();
