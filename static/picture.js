// Sends one pasted picture to the tool that asked for this address.
const box = document.getElementById("box");
const status = document.getElementById("status");
const longest = 1600; // pixels on the longer side: enough to read the text on a phone's screen
let sent = false;

async function smaller(file) {
  const picture = await createImageBitmap(file);
  const scale = Math.min(1, longest / Math.max(picture.width, picture.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(picture.width * scale);
  canvas.height = Math.round(picture.height * scale);
  canvas.getContext("2d").drawImage(picture, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("no picture"))), "image/jpeg", 0.85));
}

// Takes the picture out of the clipboard, so that a later paste cannot send it again by mistake.
// Browsers allow this only while they handle the paste itself.
function emptyClipboard() {
  const text = "Picture sent";
  const old = () => {
    const put = (event) => { event.preventDefault(); event.clipboardData.setData("text/plain", text); };
    document.addEventListener("copy", put, { once: true });
    document.execCommand("copy");
    document.removeEventListener("copy", put);
  };
  if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).catch(old);
  else old();
}

addEventListener("paste", async (event) => {
  event.preventDefault();
  if (sent) return;
  const file = [...event.clipboardData.files].find((one) => one.type.startsWith("image/"));
  if (!file) {
    status.textContent = "That was not a picture. Copy a picture, then paste again.";
    return;
  }
  sent = true;
  emptyClipboard();
  status.textContent = "Sending...";
  try {
    const answer = await fetch(location.pathname, { method: "POST", body: await smaller(file) });
    if (!answer.ok) throw new Error(answer.status);
    status.textContent = "Sent. You can close this page.";
  } catch {
    sent = false;
    status.textContent = "Could not send the picture. Copy it again, then paste.";
  }
});

box.focus();
