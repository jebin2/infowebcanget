// Everything the browser reveals without asking the visitor, organized in groups.
// Rows without a value are omitted; any probe that throws is skipped safely.
import { aspectRatioLabel, identify, jsEngineName } from "/device.js";
import {
  computeFingerprint,
  probeAdBlocker,
  probeAudio,
  probeCanvas,
  probeCpuTier,
  probeDomRectHash,
  probeEmojiMetrics,
  probeFonts,
  probeInjectedTools,
  probeIntegrity,
  probeKeyboardLayout,
  probeLatencyJitter,
  probeLayoutMetrics,
  probeMediaCapabilities,
  probeMediaDevices,
  probePermissions,
  probeRefreshRate,
  probeSpeechVoices,
  probeSystemColors,
  probeTimerPrecision,
  probeWasmFeatures,
  probeWebGL,
  probeWebGPU,
  probeWebRTC,
  probeWebXR,
  sha256Prefix,
  withTimeout,
} from "/probes.js";

const yesNo = (value) => (value === undefined || value === null ? "" : value ? "Yes" : "No");
const matches = (query) => matchMedia(query).matches;
const firstMatch = (feature, values) => values.find((v) => matches(`(${feature}: ${v})`)) || "";
const formatBytes = (bytes) => {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(2)} GB`;
  if (bytes >= 1e6) return `${Math.round(bytes / 1e6)} MB`;
  if (bytes >= 1e3) return `${Math.round(bytes / 1e3)} KB`;
  return `${bytes} B`;
};

const formatDuration = (sec) => {
  if (!Number.isFinite(sec) || sec <= 0 || sec > 86400 * 7) return "";
  const h = Math.floor(sec / 3600);
  const m = Math.round((sec % 3600) / 60);
  return h ? `${h}h ${m}m` : `${m}m`;
};

const WEEKDAYS = ["", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

// One-time cached static detections (avoids redundant work on resize/re-render).
let staticCache = null;
function getStatic() {
  if (staticCache) return staticCache;
  const video = document.createElement("video");
  const audio = document.createElement("audio");
  const vCodecs = [
    ["H.264", 'video/mp4; codecs="avc1.42E01E"'],
    ["HEVC", 'video/mp4; codecs="hvc1.1.6.L93.B0"'],
    ["VP8", 'video/webm; codecs="vp8"'],
    ["VP9", 'video/webm; codecs="vp09.00.10.08"'],
    ["AV1", 'video/mp4; codecs="av01.0.05M.08"'],
  ].filter(([, mime]) => video.canPlayType(mime)).map(([name]) => name);

  const aCodecs = [
    ["AAC", 'audio/mp4; codecs="mp4a.40.2"'],
    ["MP3", "audio/mpeg"],
    ["Opus", 'audio/ogg; codecs="opus"'],
    ["Vorbis", 'audio/ogg; codecs="vorbis"'],
    ["FLAC", "audio/flac"],
    ["AC-3", 'audio/mp4; codecs="ac-3"'],
  ].filter(([, mime]) => audio.canPlayType(mime)).map(([name]) => name);

  const streaming = [
    "MediaSource" in window && "MSE",
    "ManagedMediaSource" in window && "ManagedMSE",
    "VideoDecoder" in window && "WebCodecs",
    "pictureInPictureEnabled" in document && document.pictureInPictureEnabled && "PiP",
    "mediaSession" in navigator && "MediaSession",
  ].filter(Boolean);

  let applePay = "";
  try {
    if (typeof window.ApplePaySession?.canMakePayments === "function") {
      applePay = window.ApplePaySession.canMakePayments() ? "Available" : "API present";
    }
  } catch { /* skip */ }

  let autoplay = "";
  try {
    if (typeof navigator.getAutoplayPolicy === "function") {
      const m = navigator.getAutoplayPolicy("mediaelement");
      const a = navigator.getAutoplayPolicy("audiocontext");
      autoplay = m === a ? m : `media: ${m}, audio: ${a}`;
    }
  } catch { /* skip */ }

  staticCache = {
    videoCodecs: vCodecs.join(", "),
    audioCodecs: aCodecs.join(", "),
    streamingApis: streaming.join(", "),
    wasm: probeWasmFeatures(),
    timerPrecision: probeTimerPrecision(),
    layout: probeLayoutMetrics(),
    adBlocker: probeAdBlocker(),
    injectedTools: probeInjectedTools(),
    autoplay,
    jsEngine: jsEngineName({
      userAgent: navigator.userAgent, vendor: navigator.vendor,
      capturesStack: typeof Error.captureStackTrace === "function",
    }),
    applePay,
  };
  return staticCache;
}

function formatUtcOffset(minutesWest) {
  const total = -minutesWest;
  const sign = total >= 0 ? "+" : "-";
  const abs = Math.abs(total);
  const h = String(Math.floor(abs / 60)).padStart(2, "0");
  const m = String(abs % 60).padStart(2, "0");
  return `UTC${sign}${h}:${m}`;
}

function dstStatus() {
  const y = new Date().getFullYear();
  const jan = new Date(y, 0, 1).getTimezoneOffset();
  const jul = new Date(y, 6, 1).getTimezoneOffset();
  if (jan === jul) return "Not observed";
  const cur = new Date().getTimezoneOffset();
  return cur < Math.max(jan, jul) ? "Active" : "Standard time";
}

function listPresent(checks) {
  return checks.filter(([, ok]) => ok).map(([label]) => label).join(", ");
}

function consistencyCheck(extra, integrity, networkMeta, net) {
  const flags = [];
  if (extra.canvas?.randomized) flags.push("Canvas noise (anti-fingerprinting)");
  if (extra.uaHashMismatch) flags.push("HTTP/JS User-Agent mismatch");
  if (integrity.uaLies.length) flags.push(...integrity.uaLies);
  if (integrity.tampered.length) flags.push(`Patched APIs: ${integrity.tampered.join(", ")}`);
  const browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (net?.["Server time zone"] && browserTz && net["Server time zone"] !== browserTz) {
    flags.push(`Timezone differs from IP (${net["Server time zone"]} vs ${browserTz})`);
  }
  if (navigator.webdriver) flags.push("WebDriver automation flag set");
  if (/HeadlessChrome|PhantomJS/i.test(navigator.userAgent || "")) flags.push("Headless browser UA");
  if (outerWidth === 0 && outerHeight === 0) flags.push("Zero outer window (headless)");
  if (extra.webgl?.software) flags.push("Software GPU rasterizer");
  const plat = (navigator.platform || "").toLowerCase();
  const ua = navigator.userAgent || "";
  if ((plat.includes("win") && /Linux|Macintosh/.test(ua)) || (plat.includes("mac") && /Windows|Linux/.test(ua))) {
    flags.push("Platform/UA mismatch");
  }
  if (networkMeta?.clockSkewMs !== undefined && Math.abs(networkMeta.clockSkewMs) > 60_000) {
    flags.push(`System clock off by ${Math.round(networkMeta.clockSkewMs / 1000)}s`);
  }
  return flags.length ? flags.join(" · ") : "Consistent (no spoofing detected)";
}

export function screenNumbers() {
  return {
    width: screen.width, height: screen.height, scale: devicePixelRatio,
    pageWidth: innerWidth, pageHeight: innerHeight, touchPoints: navigator.maxTouchPoints || 0,
  };
}

export function exposureSummary(extra = {}) {
  return computeFingerprint(extra, screenNumbers());
}

export function whoAmI(extra = {}, s = screenNumbers(), st = getStatic()) {
  return identify({
    userAgent: navigator.userAgent,
    ...s,
    hints: extra.hints || null,
    gpu: extra.webgl?.renderer || "",
    brave: Boolean(extra.brave),
    refreshRate: extra.refreshRate || 0,
    safeAreaTop: st?.layout?.safeAreaTop || 0,
  });
}

function formatBattery(b) {
  if (!b) return "";
  const parts = [`${Math.round(b.level * 100)}%`];
  if (b.charging) {
    parts.push("charging");
    const t = formatDuration(b.chargingTime);
    if (t) parts.push(`${t} to full`);
  } else {
    const t = formatDuration(b.dischargingTime);
    if (t) parts.push(`${t} left`);
  }
  return parts.join(", ");
}

function gamepadsSummary() {
  const pads = navigator.getGamepads?.();
  if (!pads) return "";
  const active = Array.from(pads).filter(Boolean);
  if (!active.length) return "";
  return `${active.length} (${active.map((p) => `${p.id.slice(0, 36)} [${p.buttons?.length || 0}btn/${p.axes?.length || 0}ax]`).join(", ")})`;
}

const GROUPS = {
  Device: (ctx) => {
    const { me, extra, st } = ctx;
    const h = extra.hints;
    const mem = performance.memory;
    const arch = h?.architecture
      ? `${h.architecture}${h.bitness ? ` ${h.bitness}-bit` : ""}${h.wow64 ? " (WoW64)" : ""}`
      : "";
    return [
      ["Likely device", () => me.device],
      ["System", () => me.system],
      ["Form factor", () => h?.formFactors?.length ? h.formFactors.join(", ") : (h?.mobile !== undefined ? (h.mobile ? "Mobile" : "Desktop") : "")],
      ["Processor cores", () => navigator.hardwareConcurrency],
      ["CPU speed tier", () => extra.cpuTier],
      ["CPU pressure", () => extra.cpuPressure],
      ["Memory", () => navigator.deviceMemory && `${navigator.deviceMemory} GB or more`],
      ["Architecture", () => arch],
      ["JS heap limit", () => mem?.jsHeapSizeLimit && `${formatBytes(mem.jsHeapSizeLimit)} (${formatBytes(mem.usedJSHeapSize)} used)`],
      ["Battery", () => formatBattery(extra.battery)],
      ["Media hardware", () => extra.mediaDevices],
      ["Keyboard layout", () => extra.keyboard],
      ["Apple Pay", () => st.applePay],
      ["Gamepads", () => gamepadsSummary()],
      ["Touch points", () => navigator.maxTouchPoints],
    ];
  },

  Screen: (ctx) => {
    const { s, extra, st } = ctx;
    const dockW = Math.max(0, s.width - screen.availWidth);
    const dockH = Math.max(0, s.height - screen.availHeight);
    const vv = window.visualViewport;
    const orient = screen.orientation?.type
      ? `${screen.orientation.type.replace("-", " ")} (${screen.orientation.angle}°)`
      : (matches("(orientation: portrait)") ? "Portrait" : "Landscape");
    const displayMode = firstMatch("display-mode", ["fullscreen", "standalone", "minimal-ui", "window-controls-overlay", "browser"]);
    const availOrigin = (screen.availLeft || screen.availTop) ? `origin (${screen.availLeft || 0}, ${screen.availTop || 0})` : "";
    return [
      ["Pixels", () => `${Math.round(s.width * s.scale)} × ${Math.round(s.height * s.scale)} (${aspectRatioLabel(s.width, s.height)})`],
      ["Page units", () => `${s.width} × ${s.height}`],
      ["Scale", () => `${+s.scale.toFixed(3)}×`],
      ["Visible page", () => `${s.pageWidth} × ${s.pageHeight}`],
      ["Visual viewport", () => vv && `${Math.round(vv.width)} × ${Math.round(vv.height)} (${+vv.scale.toFixed(2)}× zoom)`],
      ["Available screen", () => (screen.availWidth !== s.width || screen.availHeight !== s.height) && `${screen.availWidth} × ${screen.availHeight}${availOrigin ? ` · ${availOrigin}` : ""}`],
      ["Taskbar / Dock", () => (dockW || dockH ? `${dockW} px wide, ${dockH} px tall` : "")],
      ["Window outer", () => (outerWidth && outerHeight ? `${outerWidth} × ${outerHeight}` : "")],
      ["Window position", () => (screenX !== 0 || screenY !== 0) && `(${screenX}, ${screenY})`],
      ["Multi-monitor", () => typeof screen.isExtended === "boolean" ? yesNo(screen.isExtended) : ""],
      ["Orientation", () => orient],
      ["Refresh rate", () => extra.refreshRate && `About ${extra.refreshRate} Hz`],
      ["Colour depth", () => `${screen.colorDepth} bit${st.layout.channelBits ? ` · ${st.layout.channelBits}` : ""}${screen.pixelDepth && screen.pixelDepth !== screen.colorDepth ? ` (pixel ${screen.pixelDepth} bit)` : ""}`],
      ["Colour range", () => ({ rec2020: "Rec. 2020", p3: "Display P3", srgb: "sRGB" })[firstMatch("color-gamut", ["rec2020", "p3", "srgb"])]],
      ["HDR", () => {
        const ui = matches("(dynamic-range: high)");
        const vid = matches("(video-dynamic-range: high)");
        if (ui && vid) return "Yes (UI + Video)";
        if (vid) return "Video only";
        return yesNo(ui);
      }],
      ["Display mode", () => displayMode],
      ["Browser bar height", () => st.layout.browserBarHeight],
      ["Safe-area insets", () => st.layout.safeAreaInsets],
    ];
  },

  Graphics: (ctx) => {
    const gl = ctx.extra.webgl;
    const gpu = ctx.extra.webgpu;
    return [
      ["Renderer", () => gl?.renderer],
      ["Vendor", () => gl?.vendor],
      ["WebGL", () => gl && `${gl.version}${gl.shading ? ` · ${gl.shading}` : ""}`],
      ["WebGPU", () => gpu ? `${gpu.summary}${gpu.features ? ` (${gpu.features} features)` : ""}` : ("gpu" in navigator ? "API present (no adapter)" : "No")],
      ["Max texture", () => gl?.maxTexture],
      ["Max viewport", () => gl?.maxViewport],
      ["Anti-aliasing", () => gl?.maxSamples],
      ["Anisotropic filter", () => gl?.maxAnisotropy],
      ["WebGL extensions", () => (gl?.extensions ? `${gl.extensions} supported` : "")],
      ["Texture formats", () => gl?.textureFormats],
      ["Shader precision", () => gl?.precision],
      ["3D render hash", () => gl?.renderHash],
      ["Software renderer", () => gl ? yesNo(gl.software) : ""],
    ];
  },

  "Audio & Speech": (ctx) => {
    const a = ctx.extra.audio;
    return [
      ["Sample rate", () => (a?.sampleRate ? `${a.sampleRate} Hz` : "")],
      ["Max channels", () => (a?.maxChannels ? `${a.maxChannels} ch` : "")],
      ["Base latency", () => a?.baseLatencyMs !== undefined && `${a.baseLatencyMs} ms${a.outputLatencyMs ? ` (output ${a.outputLatencyMs} ms)` : ""}`],
      ["Audio fingerprint", () => a?.hash],
      ["Autoplay policy", () => ctx.st.autoplay],
      ["Speech voices", () => ctx.extra.speech?.summary],
    ];
  },

  Browser: (ctx) => {
    const { me, extra, st, integrity } = ctx;
    const nav = performance.getEntriesByType?.("navigation")?.[0];
    const brands = extra.hints?.fullVersionList
      ?.filter((b) => !/Not.?A.?Brand/i.test(b.brand))
      ?.map((b) => `${b.brand} ${b.version}`)
      ?.join(", ");
    return [
      ["Browser", () => me.browser],
      ["Rendering engine", () => me.engine],
      ["JS engine", () => st.jsEngine],
      ["In-app browser", () => me.inApp],
      ["Full brands", () => brands],
      ["Feature generation", () => integrity.featureGen],
      ["Platform", () => navigator.platform],
      ["Languages", () => (navigator.languages || [navigator.language]).join(", ")],
      ["Cookies", () => (navigator.cookieEnabled ? "Allowed" : "Blocked")],
      ["Opens PDFs", () => yesNo(navigator.pdfViewerEnabled)],
      ["Navigation", () => nav?.type],
      ["Tab history", () => history.length > 0 && `${history.length} ${history.length === 1 ? "page" : "pages"}`],
      ["Referrer", () => document.referrer],
      ["Secure context", () => yesNo(window.isSecureContext)],
      ["Cross-origin isolated", () => yesNo(window.crossOriginIsolated)],
      ["WebAssembly", () => st.wasm],
      ["Full description", () => navigator.userAgent],
    ];
  },

  "Privacy & Fingerprint": (ctx) => {
    const { extra, fp, st, integrity, networkMeta, net } = ctx;
    return [
      ["Composite ID", () => fp?.id && `#${fp.id}`],
      ["Hardware ID (cross-Incognito)", () => fp?.hardwareId && `#${fp.hardwareId}`],
      ["Estimated entropy", () => fp?.bits && `~${fp.bits} bits · ${fp.level} (1 in ${Math.round(2 ** Math.min(fp.bits, 30)).toLocaleString()}+)`],
      ["Canvas hash", () => extra.canvas?.hash],
      ["Canvas protection", () => extra.canvas ? (extra.canvas.randomized ? "Noise / spoofing active" : "None (deterministic)") : ""],
      ["WebGL hash", () => extra.webgl?.hash],
      ["Audio hash", () => extra.audio?.hash],
      ["Font hash", () => extra.fonts?.hash],
      ["DOMRect hash", () => extra.domRectHash],
      ["Emoji OS version", () => extra.emoji && `${extra.emoji.generation} (${extra.emoji.hash})`],
      ["Math / libm hash", () => fp?.mathHash],
      ["OS accent colour", () => extra.sysColors?.summary],
      ["Ad blocker", () => st.adBlocker],
      ["Detected tools / wallets", () => st.injectedTools],
      ["Hardened profile", () => integrity.profiles],
      ["Tampered APIs", () => integrity.tampered.length ? integrity.tampered.join(", ") : "None detected"],
      ["Global Privacy Control", () => yesNo(Boolean(navigator.globalPrivacyControl))],
      ["Do Not Track", () => yesNo(navigator.doNotTrack === "1")],
      ["Automated", () => yesNo(navigator.webdriver)],
      ["Consistency", () => consistencyCheck(extra, integrity, networkMeta, net)],
      ["Permissions", () => extra.permissions],
    ];
  },

  "Unlocked (with permission)": (ctx) => {
    const unlocked = ctx.extra.unlocked;
    if (!unlocked) return [];
    return Object.entries(unlocked).map(([label, value]) => [label, () => value]);
  },

  "Behavior (live)": (ctx) => {
    const b = ctx.extra.behavior;
    if (!b) return [];
    const ptr = b.pointerType
      ? `${b.pointerType}${b.pollingHz ? ` (~${b.pollingHz} Hz)` : ""}`
      : "Move pointer to sample";
    return [
      ["Pointer & rate", () => ptr],
      ["Pointer position", () => b.position || "Move the pointer, or touch the screen"],
      ["Last click or tap", () => b.lastClick || "Click or tap anywhere"],
      ["Last key pressed", () => b.lastKey || "Press any key (only the last one is kept)"],
      ["Stylus", () => b.stylus],
      ["Scroll signature", () => b.scrollStyle || "Scroll to detect wheel vs trackpad"],
      ["Typing cadence", () => b.typingCadence || "Type in filter to sample timing"],
      ["Highlighted / copied", () => b.selection || "Highlight or copy any text"],
      ["Last paste (no prompt)", () => b.lastPaste || "Press Ctrl+V / Cmd+V anywhere"],
      ["File drag-over", () => b.dragOver],
      ["Exit intent", () => b.exitIntent],
      ["Print attempt", () => b.printAttempt],
      ["Tab switches", () => b.tabSwitches > 0 ? `${b.tabSwitches} hidden${b.lastAwaySec ? ` (last away ${b.lastAwaySec}s)` : ""}` : "0 (still active)"],
      ["Focus losses", () => b.focusLosses > 0 ? `${b.focusLosses}` : "0"],
    ];
  },

  Fonts: (ctx) => {
    const f = ctx.extra.fonts;
    if (!f) return [];
    const sample = f.list.slice(0, 14).join(", ") + (f.list.length > 14 ? ` (+${f.list.length - 14} more)` : "");
    return [
      ["Detected", () => `${f.count} of ${f.total} probed`],
      ["Font fingerprint", () => f.hash],
      ["Found fonts", () => sample],
    ];
  },

  "Time and place": (ctx) => {
    const { st, networkMeta } = ctx;
    const opts = Intl.DateTimeFormat().resolvedOptions();
    let weekStart = "";
    let dir = "";
    try {
      const loc = new Intl.Locale(opts.locale);
      const wi = loc.getWeekInfo?.() || loc.weekInfo;
      if (wi?.firstDay) weekStart = WEEKDAYS[wi.firstDay] || "";
      const ti = loc.getTextInfo?.() || loc.textInfo;
      if (ti?.direction) dir = ti.direction.toUpperCase();
    } catch { /* older Intl.Locale */ }
    const skew = networkMeta?.clockSkewMs;
    const skewText = skew === undefined ? ""
      : Math.abs(skew) < 1500 ? `In sync (${skew >= 0 ? "+" : ""}${Math.round(skew)} ms)`
        : `${skew >= 0 ? "+" : ""}${(skew / 1000).toFixed(1)} s vs server`;
    return [
      ["Time zone", () => opts.timeZone],
      ["UTC offset", () => formatUtcOffset(new Date().getTimezoneOffset())],
      ["Daylight saving", () => dstStatus()],
      ["Local time", () => new Date().toLocaleString()],
      ["Clock skew", () => skewText],
      ["Region format", () => opts.locale],
      ["Calendar", () => opts.calendar],
      ["Numbering", () => opts.numberingSystem],
      ["Hour cycle", () => opts.hourCycle],
      ["Week starts", () => weekStart],
      ["Text direction", () => dir],
      ["Number sample", () => (1234567.89).toLocaleString()],
      ["Timer precision", () => st.timerPrecision],
    ];
  },

  Preferences: (ctx) => {
    const { st } = ctx;
    const contrast = firstMatch("prefers-contrast", ["more", "less", "custom", "no-preference"]);
    const update = firstMatch("update", ["fast", "slow", "none"]);
    return [
      ["Theme", () => (matches("(prefers-color-scheme: dark)") ? "Dark" : "Light")],
      ["Reduced motion", () => yesNo(matches("(prefers-reduced-motion: reduce)"))],
      ["Contrast", () => contrast && contrast !== "no-preference" ? contrast[0].toUpperCase() + contrast.slice(1) : "Normal"],
      ["Forced colours", () => yesNo(matches("(forced-colors: active)"))],
      ["Less transparency", () => yesNo(matches("(prefers-reduced-transparency: reduce)"))],
      ["Inverted colours", () => yesNo(matches("(inverted-colors: inverted)"))],
      ["Reduced data", () => yesNo(matches("(prefers-reduced-data: reduce)"))],
      ["Main pointer", () => ({ fine: "Precise (mouse/trackpad)", coarse: "Finger / touch", none: "None" })[firstMatch("pointer", ["fine", "coarse", "none"])]],
      ["Any mouse attached", () => yesNo(matches("(any-pointer: fine)"))],
      ["Hover support", () => yesNo(matches("(hover: hover)"))],
      ["Display update", () => ({ fast: "Fast (LCD/OLED)", slow: "Slow (e-ink)", none: "Static" })[update]],
      ["Base font size", () => st.layout.baseFontSize],
      ["Scrollbars", () => st.layout.scrollbarWidth],
    ];
  },

  "Media & Codecs": (ctx) => {
    const { st, extra } = ctx;
    return [
      ["Video codecs", () => st.videoCodecs],
      ["Hardware decode", () => extra.mediaCaps?.hardwareDecode],
      ["HDR video decode", () => extra.mediaCaps?.hdrDecode],
      ["Audio codecs", () => st.audioCodecs],
      ["Image export", () => extra.canvas?.imageFormats],
      ["DRM systems", () => extra.mediaCaps?.drm],
      ["Streaming APIs", () => st.streamingApis],
    ];
  },

  "Can do": (ctx) => {
    const { extra } = ctx;
    const storageApis = listPresent([
      ["localStorage", (() => { try { return Boolean(window.localStorage); } catch { return false; } })()],
      ["IndexedDB", "indexedDB" in window],
      ["Cache API", "caches" in window],
      ["OPFS", Boolean(navigator.storage?.getDirectory)],
      ["ServiceWorker", "serviceWorker" in navigator],
      ["SharedWorker", "SharedWorker" in window],
      ["BroadcastChannel", "BroadcastChannel" in window],
    ]);
    const hardwareApis = listPresent([
      ["WebGPU", "gpu" in navigator],
      ["Bluetooth", "bluetooth" in navigator],
      ["USB", "usb" in navigator],
      ["HID", "hid" in navigator],
      ["Serial", "serial" in navigator],
      ["NFC", "NDEFReader" in window],
      ["MIDI", "requestMIDIAccess" in navigator],
      ["WebXR", extra.webxr ? `WebXR (${extra.webxr})` : "xr" in navigator],
      ["Vibration", "vibrate" in navigator],
    ]);
    const sensors = listPresent([
      ["Orientation", "DeviceOrientationEvent" in window],
      ["Motion", "DeviceMotionEvent" in window],
      ["Accelerometer", "Accelerometer" in window],
      ["Gyroscope", "Gyroscope" in window],
      ["Magnetometer", "Magnetometer" in window],
      ["Ambient light", "AmbientLightSensor" in window],
      ["Geolocation", "geolocation" in navigator],
    ]);
    const auth = listPresent([
      ["Passkeys / WebAuthn", "PublicKeyCredential" in window],
      ["Biometric sign-in", Boolean(extra.platformSignIn)],
      ["Autofill passkeys", Boolean(extra.conditionalPasskey)],
      ["PaymentRequest", "PaymentRequest" in window],
    ]);
    const integration = listPresent([
      ["Share", "share" in navigator],
      ["Clipboard", "clipboard" in navigator],
      ["File picker", "showOpenFilePicker" in window],
      ["Notifications", "Notification" in window],
      ["Wake Lock", "wakeLock" in navigator],
      ["EyeDropper", "EyeDropper" in window],
      ["Badging", "setAppBadge" in navigator],
      ["Screen capture", Boolean(navigator.mediaDevices?.getDisplayMedia)],
    ]);
    const compute = listPresent([
      ["Workers", "Worker" in window],
      ["OffscreenCanvas", "OffscreenCanvas" in window],
      ["WebCrypto", Boolean(window.crypto?.subtle)],
      ["CompressionStream", "CompressionStream" in window],
      ["WebTransport", "WebTransport" in window],
      ["WebNN", "ml" in navigator],
      ["Built-in AI", "LanguageModel" in window || "ai" in window],
    ]);
    return [
      ["Web storage", () => extra.storage?.quota && `Up to ${formatBytes(extra.storage.quota)}`],
      ["Storage used", () => extra.storage?.usage !== undefined && `${formatBytes(extra.storage.usage)}${extra.storage.persisted ? " (persisted)" : ""}`],
      ["Storage APIs", () => storageApis],
      ["Hardware APIs", () => hardwareApis],
      ["Sensors", () => sensors],
      ["Auth & payments", () => auth],
      ["Integration", () => integration],
      ["Compute & net", () => compute],
    ];
  },
};

// Client-side network details merged with /me server details in main.js.
export function clientNetwork(extra = {}, networkMeta = {}) {
  const c = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
  const nav = performance.getEntriesByType?.("navigation")?.[0];
  const timingParts = [];
  if (nav) {
    const dns = Math.round(nav.domainLookupEnd - nav.domainLookupStart);
    const tcp = Math.round(nav.connectEnd - nav.connectStart);
    const ttfb = Math.round(nav.responseStart - nav.requestStart);
    const dom = Math.round(nav.domContentLoadedEventEnd - nav.startTime);
    if (dns > 0) timingParts.push(`DNS ${dns}ms`);
    if (tcp > 0) timingParts.push(`TCP ${tcp}ms`);
    if (ttfb > 0) timingParts.push(`TTFB ${ttfb}ms`);
    if (dom > 0) timingParts.push(`DOM ${dom}ms`);
  }
  const connType = [c?.type, c?.effectiveType].filter((v) => v && v !== "unknown").join(" · ");
  const protoMap = { h3: "HTTP/3 (QUIC)", h2: "HTTP/2", "http/1.1": "HTTP/1.1", "http/1.0": "HTTP/1.0" };
  const rtc = extra.webrtc;
  const rtcSummary = typeof rtc === "string" ? rtc : (rtc?.summary || "");
  const rtcMacs = rtc?.macs?.length ? rtc.macs.join(", ") : "";
  const raw = {
    "Public IPv4": networkMeta.publicV4 || "",
    "Public IPv6": networkMeta.publicV6 || "",
    "Online": yesNo(navigator.onLine),
    "Browser protocol": protoMap[nav?.nextHopProtocol] || nav?.nextHopProtocol || "",
    "Server latency": extra.jitter?.summary || (networkMeta.rttMs !== undefined ? `${networkMeta.rttMs} ms` : ""),
    "Page load": timingParts.join(", "),
    "Connection": connType,
    "Downlink": c?.downlink ? `~${c.downlink} Mbps` : "",
    "Estimated RTT": c?.rtt ? `~${c.rtt} ms` : "",
    "Data saver": c?.saveData !== undefined ? yesNo(c.saveData) : "",
    "WebRTC ICE": rtcSummary,
    "LAN MAC via IPv6 (EUI-64)": rtcMacs,
  };
  return Object.fromEntries(Object.entries(raw).filter(([, v]) => v));
}

// Progressive collection: runs sync probes immediately, then all async probes in parallel.
export async function collectSlow(onUpdate, limitMs = 1500) {
  const extra = {};
  const emit = () => { if (typeof onUpdate === "function") onUpdate(extra); };

  // Fast synchronous probes first (<20ms total).
  try { extra.webgl = probeWebGL(); } catch { /* skip */ }
  try { extra.canvas = probeCanvas(); } catch { /* skip */ }
  try { extra.fonts = probeFonts(); } catch { /* skip */ }
  try { extra.emoji = probeEmojiMetrics(); } catch { /* skip */ }
  try { extra.sysColors = probeSystemColors(); } catch { /* skip */ }
  try { extra.domRectHash = probeDomRectHash(); } catch { /* skip */ }
  emit();

  const asyncProbes = {
    hints: () => navigator.userAgentData?.getHighEntropyValues([
      "model", "platform", "platformVersion", "architecture", "bitness", "fullVersionList", "mobile", "wow64", "formFactors",
    ]),
    battery: () => navigator.getBattery?.(),
    storage: async () => {
      const est = await navigator.storage?.estimate?.();
      if (!est) return null;
      const persisted = await navigator.storage?.persisted?.().catch(() => false);
      return { quota: est.quota, usage: est.usage, persisted };
    },
    platformSignIn: () => window.PublicKeyCredential?.isUserVerifyingPlatformAuthenticatorAvailable?.(),
    conditionalPasskey: () => window.PublicKeyCredential?.isConditionalMediationAvailable?.(),
    brave: () => navigator.brave?.isBrave?.(),
    webgpu: () => probeWebGPU(),
    audio: () => probeAudio(),
    speech: () => probeSpeechVoices(),
    mediaDevices: () => probeMediaDevices(),
    mediaCaps: () => probeMediaCapabilities(),
    permissions: () => probePermissions(),
    webrtc: () => probeWebRTC(),
    keyboard: () => probeKeyboardLayout(),
    webxr: () => probeWebXR(),
    jitter: () => probeLatencyJitter(3),
    cpuTier: () => probeCpuTier(),
    refreshRate: () => probeRefreshRate(),
  };

  await Promise.all(Object.entries(asyncProbes).map(async ([name, run]) => {
    try {
      const value = await withTimeout(run(), limitMs);
      if (value !== undefined && value !== null) {
        extra[name] = value;
        emit();
      }
    } catch { /* unsupported */ }
  }));

  return extra;
}

export async function verifyUaHash(serverUaHash) {
  if (!serverUaHash || !navigator.userAgent) return false;
  const localHash = await sha256Prefix(navigator.userAgent);
  return Boolean(localHash && localHash !== serverUaHash);
}

// {group: {label: value}}
export function collect(extra = {}, networkMeta = {}, net = {}) {
  const s = screenNumbers();
  const st = getStatic();
  const me = whoAmI(extra, s, st);
  const fp = computeFingerprint(extra, s);
  const integrity = probeIntegrity(me, extra);
  const ctx = { s, me, st, extra, fp, integrity, networkMeta, net };
  const result = {};
  for (const [title, rows] of Object.entries(GROUPS)) {
    const group = {};
    for (const [label, get] of rows(ctx)) {
      let value;
      try { value = get(); } catch { continue; }
      if (value !== undefined && value !== null && value !== "" && value !== false) {
        group[label] = String(value);
      }
    }
    if (Object.keys(group).length) result[title] = group;
  }
  return result;
}

// What a one-time page sends to the script that asked for it, kept within the limits of main.go.
export function reportForScript(extra = {}) {
  const details = collect(extra);
  delete details["Behavior (live)"];
  delete details["Unlocked (with permission)"];
  for (const rows of Object.values(details)) {
    for (const [k, v] of Object.entries(rows)) {
      if (v.length > 390) rows[k] = v.slice(0, 387) + "...";
    }
  }
  const report = { ...screenNumbers(), details };
  const enc = new TextEncoder();
  if (enc.encode(JSON.stringify(report)).length > 15500) {
    for (const rows of Object.values(report.details)) {
      for (const [k, v] of Object.entries(rows)) {
        if (v.length > 140) rows[k] = v.slice(0, 137) + "...";
      }
    }
  }
  return report;
}
