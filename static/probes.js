// Deep zero-permission browser, hardware, rendering and fingerprint probes.
// Every probe is self-contained, timeout-guarded, leak-free and never prompts the user.

// Fast deterministic 64-bit hash (dual FNV-1a), works synchronously in HTTP and HTTPS contexts.
export function fastHash(input) {
  const s = String(input);
  let h1 = 0x811c9dc5;
  let h2 = 0xcbf29ce4;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ (c + i), 0x01000193);
  }
  return (h1 >>> 0).toString(16).padStart(8, "0") + (h2 >>> 0).toString(16).padStart(8, "0");
}

export async function sha256Prefix(text) {
  if (!globalThis.crypto?.subtle) return "";
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf).slice(0, 8), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(undefined), ms);
  });
  return Promise.race([
    Promise.resolve(promise).catch(() => undefined),
    timeout,
  ]).finally(() => clearTimeout(timer));
}

// ── WebGL / GPU ───────────────────────────────────────────────────────────────

export function probeWebGL() {
  const canvas = document.createElement("canvas");
  let gl = canvas.getContext("webgl2");
  let version = "WebGL 2";
  if (!gl) {
    gl = canvas.getContext("webgl") || canvas.getContext("experimental-webgl");
    version = gl ? "WebGL 1" : "";
  }
  if (!gl) return null;

  try {
    const dbg = gl.getExtension("WEBGL_debug_renderer_info");
    const renderer = gl.getParameter(dbg ? dbg.UNMASKED_RENDERER_WEBGL : gl.RENDERER) || "";
    const vendor = gl.getParameter(dbg ? dbg.UNMASKED_VENDOR_WEBGL : gl.VENDOR) || "";
    const maskedRenderer = gl.getParameter(gl.RENDERER) || "";
    const shading = gl.getParameter(gl.SHADING_LANGUAGE_VERSION) || "";
    const maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    const maxVp = gl.getParameter(gl.MAX_VIEWPORT_DIMS);
    const maxRb = gl.getParameter(gl.MAX_RENDERBUFFER_SIZE);
    const maxVertAttr = gl.getParameter(gl.MAX_VERTEX_ATTRIBS);
    const maxTexUnits = gl.getParameter(gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS);
    const maxSamples = version === "WebGL 2" ? gl.getParameter(gl.MAX_SAMPLES) : null;
    const anisoExt = gl.getExtension("EXT_texture_filter_anisotropic")
      || gl.getExtension("WEBKIT_EXT_texture_filter_anisotropic")
      || gl.getExtension("MOZ_EXT_texture_filter_anisotropic");
    const maxAniso = anisoExt ? gl.getParameter(anisoExt.MAX_TEXTURE_MAX_ANISOTROPY_EXT) : null;
    const exts = gl.getSupportedExtensions() || [];
    const fragHigh = gl.getShaderPrecisionFormat?.(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT);
    const precision = fragHigh ? `${fragHigh.precision}-bit highp` : "";
    const software = /swiftshader|llvmpipe|softpipe|microsoft basic render|software rasterizer|mesa offscreen/i.test(renderer);

    const sig = [
      version, vendor, renderer, shading, maxTex,
      maxVp ? `${maxVp[0]}x${maxVp[1]}` : "",
      maxRb, maxVertAttr, maxTexUnits, maxSamples, maxAniso, precision,
      exts.slice().sort().join(","),
    ].join("|");

    return {
      version,
      vendor: String(vendor),
      renderer: String(renderer),
      maskedRenderer: String(maskedRenderer),
      shading: String(shading),
      maxTexture: maxTex ? `${maxTex} × ${maxTex}` : "",
      maxViewport: maxVp ? `${maxVp[0]} × ${maxVp[1]}` : "",
      maxSamples: maxSamples ? `${maxSamples}× MSAA` : "",
      maxAnisotropy: maxAniso ? `${maxAniso}×` : "",
      precision,
      extensions: exts.length,
      software,
      hash: fastHash(sig),
    };
  } finally {
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}

export async function probeWebGPU() {
  if (!navigator.gpu?.requestAdapter) return null;
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) return null;
  const info = adapter.info || (await adapter.requestAdapterInfo?.()) || {};
  const parts = [info.vendor, info.architecture, info.description || info.device].filter(Boolean);
  return {
    summary: parts.join(" / ") || (adapter.isFallbackAdapter ? "Fallback adapter" : "Available"),
    features: adapter.features ? adapter.features.size : 0,
    maxTexture: adapter.limits?.maxTextureDimension2D || 0,
    fallback: Boolean(adapter.isFallbackAdapter),
  };
}

// ── Canvas 2D Fingerprint + Noise Detection ───────────────────────────────────

function renderCanvasSample() {
  const c = document.createElement("canvas");
  c.width = 240;
  c.height = 60;
  const ctx = c.getContext("2d");
  if (!ctx) return null;
  ctx.textBaseline = "alphabetic";
  const grad = ctx.createLinearGradient(0, 0, 240, 60);
  grad.addColorStop(0, "#0b6e5f");
  grad.addColorStop(0.5, "#d97706");
  grad.addColorStop(1, "#2563eb");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 240, 60);
  ctx.fillStyle = "rgba(255,255,255,0.85)";
  ctx.font = "15px sans-serif";
  ctx.fillText("InfoWebCanGet \ud83d\ude80 0123", 10, 24);
  ctx.globalCompositeOperation = "multiply";
  ctx.fillStyle = "#ef4444";
  ctx.beginPath();
  ctx.arc(195, 32, 20, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "#10b981";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(10, 46);
  ctx.bezierCurveTo(70, 28, 130, 58, 225, 40);
  ctx.stroke();
  return c.toDataURL();
}

export function probeCanvas() {
  const a = renderCanvasSample();
  if (!a) return null;
  const b = renderCanvasSample();
  const randomized = a !== b;
  // Also check synchronous image export format support via 1×1 canvas.
  const tiny = document.createElement("canvas");
  tiny.width = 1;
  tiny.height = 1;
  const formats = ["PNG", "JPEG"];
  if (tiny.toDataURL("image/webp").startsWith("data:image/webp")) formats.push("WebP");
  if (tiny.toDataURL("image/avif").startsWith("data:image/avif")) formats.push("AVIF");
  return {
    hash: fastHash(a),
    randomized,
    imageFormats: formats.join(", "),
  };
}

// ── AudioContext & Silent Offline Fingerprint ─────────────────────────────────

export async function probeAudio() {
  const result = {};
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (AudioCtx) {
    let ctx;
    try {
      ctx = new AudioCtx();
      result.sampleRate = ctx.sampleRate;
      result.maxChannels = ctx.destination?.maxChannelCount || 0;
      if (typeof ctx.baseLatency === "number" && Number.isFinite(ctx.baseLatency)) {
        result.baseLatencyMs = +(ctx.baseLatency * 1000).toFixed(2);
      }
      if (typeof ctx.outputLatency === "number" && ctx.outputLatency > 0) {
        result.outputLatencyMs = +(ctx.outputLatency * 1000).toFixed(2);
      }
    } catch { /* blocked */ } finally {
      ctx?.close?.().catch(() => {});
    }
  }

  const OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (OfflineCtx) {
    try {
      const offline = new OfflineCtx(1, 4500, 44100);
      const osc = offline.createOscillator();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(10000, 0);
      const comp = offline.createDynamicsCompressor();
      comp.threshold.setValueAtTime(-50, 0);
      comp.knee.setValueAtTime(40, 0);
      comp.ratio.setValueAtTime(12, 0);
      comp.attack.setValueAtTime(0, 0);
      comp.release.setValueAtTime(0.25, 0);
      osc.connect(comp);
      comp.connect(offline.destination);
      osc.start(0);
      const rendered = await offline.startRendering();
      const ch = rendered.getChannelData(0);
      let sum = 0;
      const samples = [];
      for (let i = 4000; i < 4500; i += 10) {
        sum += Math.abs(ch[i]);
        samples.push(ch[i].toFixed(6));
      }
      result.hash = fastHash(`${sum.toFixed(8)}|${samples.join(",")}`);
    } catch { /* offline rendering unavailable */ }
  }
  return Object.keys(result).length ? result : null;
}

// ── Speech Synthesis Voices ───────────────────────────────────────────────────

export async function probeSpeechVoices() {
  if (!("speechSynthesis" in window)) return null;
  let voices = speechSynthesis.getVoices();
  if (!voices.length) {
    voices = await new Promise((resolve) => {
      const done = () => resolve(speechSynthesis.getVoices());
      speechSynthesis.addEventListener("voiceschanged", done, { once: true });
      setTimeout(done, 250);
    });
  }
  if (!voices.length) return { count: 0, summary: "0 voices" };
  const local = voices.filter((v) => v.localService).length;
  const def = voices.find((v) => v.default);
  const parts = [`${voices.length} (${local} local)`];
  if (def?.lang) parts.push(`default ${def.lang}`);
  return {
    count: voices.length,
    local,
    summary: parts.join(", "),
  };
}

// ── Zero-Reflow Canvas Font Detection ─────────────────────────────────────────

const FONT_CANDIDATES = [
  // Apple / macOS / iOS
  "SF Pro", "SF Pro Display", "Helvetica Neue", "Menlo", "Monaco", "Avenir", "Avenir Next",
  "Optima", "Geneva", "Apple Color Emoji", "Apple SD Gothic Neo", "Hiragino Sans", "PingFang SC",
  // Windows
  "Segoe UI", "Segoe UI Emoji", "Consolas", "Calibri", "Cambria", "Bahnschrift",
  "Cascadia Code", "Cascadia Mono", "Candara", "Corbel", "Gabriola", "Franklin Gothic Medium",
  "Malgun Gothic", "Meiryo", "Microsoft YaHei", "MS Gothic",
  // Linux / Android
  "Ubuntu", "Ubuntu Mono", "DejaVu Sans", "DejaVu Sans Mono", "Liberation Sans", "Liberation Mono",
  "Noto Sans", "Noto Color Emoji", "Cantarell", "Droid Sans", "Roboto", "Fira Sans",
  // Cross-platform / Web / Dev / Office
  "Arial", "Arial Black", "Verdana", "Tahoma", "Trebuchet MS", "Georgia", "Times New Roman",
  "Courier New", "Comic Sans MS", "Impact", "Palatino", "Garamond", "Bookman", "Lucida Console",
  "Lucida Sans Unicode", "Inter", "Fira Code", "JetBrains Mono", "Source Code Pro", "IBM Plex Mono",
];

export function probeFonts() {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const sample = "mmmmmmmmmmlliWW0123456789@#%&";
  const bases = ["monospace", "sans-serif", "serif"];
  const baseWidths = {};
  for (const base of bases) {
    ctx.font = `72px ${base}`;
    baseWidths[base] = ctx.measureText(sample).width;
  }
  const detected = [];
  for (const font of FONT_CANDIDATES) {
    for (const base of bases) {
      ctx.font = `72px "${font}", ${base}`;
      if (ctx.measureText(sample).width !== baseWidths[base]) {
        detected.push(font);
        break;
      }
    }
  }
  return {
    count: detected.length,
    total: FONT_CANDIDATES.length,
    list: detected,
    hash: fastHash(detected.join(",")),
  };
}

// ── Refresh Rate (Fast, Hidden-Tab Safe) ──────────────────────────────────────

export function probeRefreshRate() {
  if (document.hidden) return Promise.resolve(null);
  return new Promise((resolve) => {
    const times = [];
    let active = true;
    const onVis = () => {
      if (document.hidden && active) {
        active = false;
        resolve(null);
      }
    };
    document.addEventListener("visibilitychange", onVis, { once: true });
    requestAnimationFrame(function frame(now) {
      if (!active) return;
      times.push(now);
      if (times.length < 24) return requestAnimationFrame(frame);
      active = false;
      document.removeEventListener("visibilitychange", onVis);
      const gaps = times.slice(1).map((t, i) => t - times[i]).filter((g) => g > 0).sort((a, b) => a - b);
      if (!gaps.length) return resolve(null);
      const hz = Math.round(1000 / gaps[gaps.length >> 1]);
      resolve(hz >= 15 && hz <= 500 ? hz : null);
    });
  });
}

// ── Media Devices (Zero-Permission Count Only) ────────────────────────────────

export async function probeMediaDevices() {
  if (!navigator.mediaDevices?.enumerateDevices) return null;
  const list = await navigator.mediaDevices.enumerateDevices();
  const counts = { videoinput: 0, audioinput: 0, audiooutput: 0 };
  for (const d of list) {
    if (d.kind in counts) counts[d.kind]++;
  }
  const parts = [];
  if (counts.videoinput) parts.push(`${counts.videoinput} camera${counts.videoinput > 1 ? "s" : ""}`);
  if (counts.audioinput) parts.push(`${counts.audioinput} mic${counts.audioinput > 1 ? "s" : ""}`);
  if (counts.audiooutput) parts.push(`${counts.audiooutput} speaker${counts.audiooutput > 1 ? "s" : ""}`);
  return parts.length ? parts.join(", ") : "None detected (or hidden)";
}

// ── Media Capabilities, Hardware Video Decode & DRM ───────────────────────────

export async function probeMediaCapabilities() {
  const hw = [];
  if (navigator.mediaCapabilities?.decodingInfo) {
    const codecs = [
      ["H.264", 'video/mp4; codecs="avc1.640028"'],
      ["HEVC", 'video/mp4; codecs="hvc1.1.6.L93.B0"'],
      ["VP9", 'video/webm; codecs="vp09.00.41.08"'],
      ["AV1", 'video/mp4; codecs="av01.0.08M.08"'],
    ];
    await Promise.all(codecs.map(async ([label, contentType]) => {
      try {
        const res = await navigator.mediaCapabilities.decodingInfo({
          type: "file",
          video: { contentType, width: 1920, height: 1080, bitrate: 5_000_000, framerate: 30 },
        });
        if (res.supported) hw.push(res.powerEfficient ? `${label} (HW)` : `${label} (SW)`);
      } catch { /* skip */ }
    }));
  }

  const drm = [];
  if (navigator.requestMediaKeySystemAccess) {
    const systems = [
      ["Widevine", "com.widevine.alpha", [{ videoCapabilities: [{ contentType: 'video/mp4; codecs="avc1.42E01E"' }] }]],
      ["PlayReady", "com.microsoft.playready.recommendation", [{ videoCapabilities: [{ contentType: 'video/mp4; codecs="avc1.42E01E"' }] }]],
      ["FairPlay", "com.apple.fps.1_0", [{ initDataTypes: ["skd"] }]],
      ["ClearKey", "org.w3.clearkey", [{ initDataTypes: ["cenc"] }]],
    ];
    await Promise.all(systems.map(async ([label, id, cfg]) => {
      try {
        await navigator.requestMediaKeySystemAccess(id, cfg);
        drm.push(label);
      } catch { /* unsupported */ }
    }));
  }

  return {
    hardwareDecode: hw.join(", "),
    drm: drm.join(", "),
  };
}

// ── Permissions Snapshot (Read-Only, Never Prompts) ───────────────────────────

const PERMISSION_NAMES = [
  ["geolocation", "Location"],
  ["notifications", "Notifications"],
  ["camera", "Camera"],
  ["microphone", "Mic"],
  ["clipboard-read", "Clipboard"],
  ["midi", "MIDI"],
  ["persistent-storage", "Storage"],
];

export async function probePermissions() {
  if (!navigator.permissions?.query) return null;
  const states = { granted: [], denied: [], prompt: [] };
  await Promise.all(PERMISSION_NAMES.map(async ([name, label]) => {
    try {
      const status = await navigator.permissions.query({ name });
      if (status.state in states) states[status.state].push(label);
    } catch { /* unsupported permission name */ }
  }));
  const parts = [];
  if (states.granted.length) parts.push(`Granted: ${states.granted.join(", ")}`);
  if (states.denied.length) parts.push(`Denied: ${states.denied.join(", ")}`);
  if (states.prompt.length) parts.push(`Prompt: ${states.prompt.length}`);
  return parts.length ? parts.join(" · ") : null;
}

// ── WebRTC Local ICE Check (Zero External Servers!) ───────────────────────────

export function probeWebRTC() {
  const PC = window.RTCPeerConnection || window.webkitRTCPeerConnection;
  if (!PC) return Promise.resolve("Disabled / Unsupported");
  return new Promise((resolve) => {
    let pc;
    let settled = false;
    const candidates = new Set();
    const finish = () => {
      if (settled) return;
      settled = true;
      try { pc?.close(); } catch { /* ignore */ }
      if (!candidates.size) return resolve("Enabled (no local candidates exposed)");
      const mdns = [...candidates].filter((c) => c.endsWith(".local"));
      const ips = [...candidates].filter((c) => !c.endsWith(".local"));
      const parts = [];
      if (ips.length) parts.push(`Local IP: ${ips.slice(0, 3).join(", ")}`);
      if (mdns.length) parts.push(`mDNS masked (${mdns.length})`);
      resolve(parts.join(" · "));
    };
    try {
      pc = new PC({ iceServers: [] });
      pc.createDataChannel("p");
      pc.onicecandidate = (ev) => {
        if (!ev.candidate) return finish();
        const m = ev.candidate.candidate.match(/candidate:\S+ \d+ \S+ \d+ (\S+) \d+ typ (\S+)/);
        if (m) candidates.add(m[1]);
      };
      pc.createOffer().then((o) => pc.setLocalDescription(o)).catch(finish);
      setTimeout(finish, 450);
    } catch {
      resolve("Blocked");
    }
  });
}

// ── Keyboard Layout, WebAssembly, Timer Precision, Safe Area, Scrollbar ───────

export async function probeKeyboardLayout() {
  if (!navigator.keyboard?.getLayoutMap) return null;
  const map = await navigator.keyboard.getLayoutMap();
  const seq = ["KeyQ", "KeyW", "KeyE", "KeyR", "KeyT", "KeyY"].map((k) => (map.get(k) || "").toUpperCase()).join("");
  if (!seq) return null;
  const known = { QWERTY: "QWERTY", AZERTY: "AZERTY", QWERTZ: "QWERTZ", "',.PYF": "Dvorak", QWFPGJ: "Colemak" };
  return known[seq] || `Custom (${seq})`;
}

export function probeWasmFeatures() {
  if (typeof WebAssembly !== "object") return "";
  const features = ["Core"];
  const valid = (bytes) => {
    try { return WebAssembly.validate(new Uint8Array(bytes)); } catch { return false; }
  };
  // Official minimal WASM feature probes:
  // SIMD v128
  if (valid([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11])) {
    features.push("SIMD");
  }
  // Bulk memory
  if (valid([0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 3, 2, 1, 0, 5, 3, 1, 0, 1, 10, 14, 1, 12, 0, 65, 0, 65, 0, 65, 0, 252, 11, 0, 11])) {
    features.push("Bulk memory");
  }
  // Exception handling
  if (valid([0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 3, 2, 1, 0, 10, 8, 1, 6, 0, 6, 64, 25, 11, 11])) {
    features.push("Exceptions");
  }
  if (typeof SharedArrayBuffer !== "undefined" && typeof Atomics !== "undefined") {
    features.push("Threads");
  }
  if (typeof BigInt64Array !== "undefined") {
    features.push("BigInt");
  }
  return features.join(", ");
}

export function probeTimerPrecision() {
  if (typeof performance?.now !== "function") return "";
  let minDelta = Infinity;
  let prev = performance.now();
  for (let i = 0; i < 600 && minDelta > 0.005; i++) {
    const cur = performance.now();
    const d = cur - prev;
    if (d > 0 && d < minDelta) minDelta = d;
    prev = cur;
  }
  if (!Number.isFinite(minDelta)) return "";
  if (minDelta >= 0.9) return `~${Math.round(minDelta)} ms (coarsened)`;
  if (minDelta >= 0.08) return `~${+(minDelta * 1000).toFixed(0)} µs (clamped)`;
  return `~${+(minDelta * 1000).toFixed(1)} µs (high-res)`;
}

export function probeLayoutMetrics() {
  const probe = document.createElement("div");
  probe.style.cssText = [
    "position:fixed;visibility:hidden;pointer-events:none;top:0;left:0;width:100px;height:100px;overflow:scroll;",
    "padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);",
  ].join("");
  document.body?.appendChild(probe);
  if (!probe.parentNode) return {};
  const scrollbarWidth = Math.max(0, probe.offsetWidth - probe.clientWidth);
  const cs = getComputedStyle(probe);
  const insets = [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft].map((v) => Math.round(parseFloat(v) || 0));
  const baseFontSize = getComputedStyle(document.documentElement).fontSize;
  probe.remove();
  const hasInset = insets.some((n) => n > 0);
  return {
    scrollbarWidth: scrollbarWidth ? `${scrollbarWidth} px (classic)` : "0 px (overlay)",
    safeAreaInsets: hasInset ? `top ${insets[0]}, right ${insets[1]}, bottom ${insets[2]}, left ${insets[3]} px` : "",
    baseFontSize,
  };
}

export async function probeWebXR() {
  if (!navigator.xr?.isSessionSupported) return null;
  const modes = [];
  if (await navigator.xr.isSessionSupported("immersive-vr").catch(() => false)) modes.push("VR");
  if (await navigator.xr.isSessionSupported("immersive-ar").catch(() => false)) modes.push("AR");
  return modes.length ? modes.join(", ") : null;
}

// ── Composite Fingerprint & Entropy Estimate ──────────────────────────────────

export function probeMathFingerprint() {
  // Subtle libm / CPU floating-point differences across OSes and JS engines.
  const vals = [
    Math.tan(-1e300),
    Math.acos(0.123456789),
    Math.asin(0.123456789),
    Math.atanh(0.5),
    Math.cbrt(100),
    Math.expm1(1),
    Math.log1p(10),
    Math.sinh(1),
    Math.cosh(10),
  ];
  return fastHash(vals.map((v) => v.toPrecision(17)).join(",")).slice(0, 12);
}

export function computeFingerprint(extra, screenNums) {
  const mathHash = probeMathFingerprint();
  const parts = [
    extra.canvas?.hash,
    extra.webgl?.hash,
    extra.audio?.hash,
    extra.fonts?.hash,
    mathHash,
    `${screenNums.width}x${screenNums.height}@${screenNums.scale}`,
    `${navigator.hardwareConcurrency || ""}/${navigator.deviceMemory || ""}`,
    Intl.DateTimeFormat().resolvedOptions().timeZone,
    navigator.platform || "",
    (navigator.languages || [navigator.language]).join(","),
  ];
  const id = fastHash(parts.join("::")).slice(0, 12);

  // Conservative rough identifying entropy estimate (bits) based on actually exposed surfaces.
  let bits = 0;
  if (navigator.userAgent) bits += 7;
  if (screenNums.width && screenNums.height) bits += 4.5;
  if (navigator.hardwareConcurrency) bits += 2;
  if (navigator.deviceMemory) bits += 1.5;
  if (Intl.DateTimeFormat().resolvedOptions().timeZone) bits += 3;
  if (extra.webgl?.renderer) bits += 6;
  if (extra.canvas?.hash && !extra.canvas?.randomized) bits += 5.5;
  if (extra.audio?.hash) bits += 3.5;
  if (extra.fonts?.count > 5) bits += 4.5;
  if (extra.speech?.count > 0) bits += 2.5;
  if (extra.hints?.model) bits += 3;
  bits = Math.round(bits * 10) / 10;

  return { id, bits, mathHash };
}
