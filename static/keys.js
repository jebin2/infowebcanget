// The keyboard test: reports which keys reach the page, what gets the focus and which button is pressed.
const status = document.getElementById("status");
let sent = 0;
let queue = Promise.resolve(); // one at a time, so events arrive in order

async function send(text) {
  try {
    const answer = await fetch(location.pathname, { method: "POST", body: JSON.stringify(text) });
    if (!answer.ok) throw new Error(answer.status);
    status.textContent = `Keyboard test: ${++sent} reported, last "${text}".`;
  } catch {
    status.textContent = "Could not report. Run the command again.";
  }
}

const report = (text) => { queue = queue.then(() => send(text)); };
const name = (target) => target?.id || target?.localName || "page";

addEventListener("keydown", (event) => report(`key ${event.key === " " ? "Space" : event.key}`), true);
addEventListener("focusin", (event) => report(`focus ${name(event.target)}`));
addEventListener("click", (event) => report(`press ${name(event.target)}`));
