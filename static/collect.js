// Everything the browser reveals without asking the visitor, in groups.
// To add something: add a row to a group, [label, value]. Rows without a value are left out,
// and one that throws is skipped, so a missing feature never breaks the page.
import { identify } from "/device.js";

const yesNo = (value) => (value === undefined || value === null ? "" : value ? "Yes" : "No");
const matches = (query) => matchMedia(query).matches;
const firstMatch = (feature, values) => values.find((v) => matches(`(${feature}: ${v})`)) || "";
const megabytes = (bytes) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`);

export function screenNumbers() {
  return {
    width: screen.width, height: screen.height, scale: devicePixelRatio,
    pageWidth: innerWidth, pageHeight: innerHeight, touchPoints: navigator.maxTouchPoints || 0,
  };
}

export function whoAmI() {
  return identify({ userAgent: navigator.userAgent, ...screenNumbers() });
}

const GROUPS = {
  Device: (extra) => {
    const me = whoAmI();
    return [
      ["Likely device", () => extra.hints?.model || me.device],
      ["System", () => (extra.hints?.platformVersion ? `${extra.hints.platform} ${extra.hints.platformVersion}` : me.system)],
      ["Processor cores", () => navigator.hardwareConcurrency],
      ["Memory", () => navigator.deviceMemory && `${navigator.deviceMemory} GB or more`],
      ["Processor type", () => extra.hints?.architecture && `${extra.hints.architecture} ${extra.hints.bitness}-bit`],
      ["Graphics", () => extra.graphics],
      ["Battery", () => extra.battery && `${Math.round(extra.battery.level * 100)}%${extra.battery.charging ? ", charging" : ""}`],
      ["Touch points", () => navigator.maxTouchPoints],
    ];
  },
  Screen: (extra) => {
    const s = screenNumbers();
    return [
      ["Pixels", () => `${Math.round(s.width * s.scale)} × ${Math.round(s.height * s.scale)}`],
      ["Page units", () => `${s.width} × ${s.height}`],
      ["Scale", () => `${+s.scale.toFixed(3)}×`],
      ["Visible page", () => `${s.pageWidth} × ${s.pageHeight}`],
      ["Direction", () => (matches("(orientation: portrait)") ? "Portrait" : "Landscape")],
      ["Refresh rate", () => extra.refreshRate && `About ${extra.refreshRate} Hz`],
      ["Colour depth", () => `${screen.colorDepth} bit`],
      ["Colour range", () => ({ rec2020: "Rec. 2020", p3: "Display P3", srgb: "sRGB" })[firstMatch("color-gamut", ["rec2020", "p3", "srgb"])]],
      ["HDR", () => yesNo(matches("(dynamic-range: high)"))],
    ];
  },
  Browser: () => [
    ["Browser", () => whoAmI().browser],
    ["Languages", () => (navigator.languages || [navigator.language]).join(", ")],
    ["Cookies", () => (navigator.cookieEnabled ? "Allowed" : "Blocked")],
    ["Asks not to be tracked", () => yesNo(navigator.globalPrivacyControl || navigator.doNotTrack === "1")],
    ["Opens PDFs", () => yesNo(navigator.pdfViewerEnabled)],
    ["Automated", () => yesNo(navigator.webdriver)],
    ["Full description", () => navigator.userAgent],
  ],
  "Time and place": () => [
    ["Time zone", () => Intl.DateTimeFormat().resolvedOptions().timeZone],
    ["Local time", () => new Date().toLocaleString()],
    ["Region format", () => Intl.DateTimeFormat().resolvedOptions().locale],
    ["Calendar", () => Intl.DateTimeFormat().resolvedOptions().calendar],
  ],
  Preferences: () => [
    ["Theme", () => (matches("(prefers-color-scheme: dark)") ? "Dark" : "Light")],
    ["Reduced motion", () => yesNo(matches("(prefers-reduced-motion: reduce)"))],
    ["More contrast", () => yesNo(matches("(prefers-contrast: more)"))],
    ["Less transparency", () => yesNo(matches("(prefers-reduced-transparency: reduce)"))],
    ["Inverted colours", () => yesNo(matches("(inverted-colors: inverted)"))],
    ["Main pointer", () => ({ fine: "Precise, like a mouse", coarse: "Finger" })[firstMatch("pointer", ["fine", "coarse"])]],
    ["Any mouse attached", () => yesNo(matches("(any-pointer: fine)"))],
  ],
  "Can do": (extra) => [
    ["Web storage", () => extra.storage && `Up to ${megabytes(extra.storage)}`],
    ["WebGPU", () => yesNo("gpu" in navigator)],
    ["Bluetooth", () => yesNo("bluetooth" in navigator)],
    ["NFC", () => yesNo("NDEFReader" in window)],
    ["Vibration", () => yesNo("vibrate" in navigator)],
    ["Sharing", () => yesNo("share" in navigator)],
    ["Notifications", () => yesNo("Notification" in window)],
    ["Fingerprint or face sign-in", () => yesNo(extra.platformSignIn)],
    ["AV1 video", () => yesNo(document.createElement("video").canPlayType('video/mp4; codecs="av01.0.05M.08"'))],
    ["HEVC video", () => yesNo(document.createElement("video").canPlayType('video/mp4; codecs="hvc1.1.6.L93.B0"'))],
  ],
};

// Values that take a moment. Each one that fails or is unsupported is left out.
const SLOW = {
  graphics: () => {
    const gl = document.createElement("canvas").getContext("webgl");
    const info = gl?.getExtension("WEBGL_debug_renderer_info");
    return gl?.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
  },
  hints: () => navigator.userAgentData?.getHighEntropyValues(["model", "platformVersion", "architecture", "bitness"]),
  battery: () => navigator.getBattery?.(),
  storage: async () => (await navigator.storage?.estimate())?.quota,
  platformSignIn: () => window.PublicKeyCredential?.isUserVerifyingPlatformAuthenticatorAvailable(),
  refreshRate: () => new Promise((resolve) => {
    const times = [];
    requestAnimationFrame(function frame(now) {
      times.push(now);
      if (times.length < 40) return requestAnimationFrame(frame);
      const gaps = times.slice(1).map((t, i) => t - times[i]).sort((a, b) => a - b);
      resolve(Math.round(1000 / gaps[gaps.length >> 1]));
    });
  }),
};

export async function collectSlow(limitMs = 1500) {
  const extra = {};
  await Promise.all(Object.entries(SLOW).map(async ([name, get]) => {
    const late = new Promise((resolve) => setTimeout(resolve, limitMs));
    try { extra[name] = await Promise.race([get(), late]); } catch { /* not available here */ }
  }));
  return extra;
}

// {group: {label: value}}
export function collect(extra = {}) {
  const result = {};
  for (const [title, rows] of Object.entries(GROUPS)) {
    result[title] = {};
    for (const [label, get] of rows(extra)) {
      let value;
      try { value = get(); } catch { continue; }
      if (value !== undefined && value !== null && value !== "" && value !== false) result[title][label] = String(value);
    }
  }
  return result;
}
