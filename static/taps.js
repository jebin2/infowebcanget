// The pointer test: reports where each tap lands, so that a tool can learn how far its pointer moves.
const status = document.getElementById("status");
const started = performance.now();
let sent = 0;
let queue = Promise.resolve(); // one at a time, so taps arrive in order

async function send(tap) {
  try {
    const answer = await fetch(location.pathname, { method: "POST", body: JSON.stringify(tap) });
    if (!answer.ok) throw new Error(answer.status);
    status.textContent = `Pointer test: ${++sent} ${sent === 1 ? "tap" : "taps"} so far. Please do not touch the screen.`;
  } catch {
    status.textContent = "Could not send the tap. Run the command again.";
  }
}

addEventListener("pointerdown", (event) => {
  const dot = document.createElement("div");
  dot.className = "tap";
  dot.style.left = `${event.clientX}px`;
  dot.style.top = `${event.clientY}px`;
  document.body.append(dot);
  const tap = {
    x: event.clientX,
    y: event.clientY,
    pageWidth: innerWidth,
    pageHeight: innerHeight,
    width: screen.width,
    height: screen.height,
    scale: devicePixelRatio || 1,
    pointerType: event.pointerType || "",
    pressure: Number.isFinite(event.pressure) ? +event.pressure.toFixed(3) : 0,
    contactWidth: Number.isFinite(event.width) ? +event.width.toFixed(1) : 0,
    contactHeight: Number.isFinite(event.height) ? +event.height.toFixed(1) : 0,
    t: Math.round(performance.now() - started),
  };
  queue = queue.then(() => send(tap));
});

// Keeps the browser from zooming, scrolling or selecting on a tap.
for (const kind of ["touchstart", "touchend", "dblclick", "contextmenu"]) {
  addEventListener(kind, (event) => event.preventDefault(), { passive: false });
}
