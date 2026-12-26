// Deep zero-permission browser, hardware, rendering, behavioral and fingerprint probes.
// Every passive probe is self-contained, timeout-guarded, leak-free and never prompts the user.
// Permission-gated probes live exclusively in runOptInProbe() and run ONLY when clicked.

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

function rgbToHex(rgb) {
  const m = String(rgb || "").match(/rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)/i);
  if (!m) return "";
  return "#" + m.slice(1, 4).map((n) => Number(n).toString(16).padStart(2, "0")).join("");
}

// ── WebGL / GPU (Parameters + Rendered 3D Pixel Hash) ─────────────────────────

function renderWebGLTriangleHash(gl) {
  try {
    const vsSrc = "attribute vec2 p;attribute vec3 c;varying vec3 v;void main(){v=c;gl_Position=vec4(p,0.0,1.0);}";
    const fsSrc = "precision mediump float;varying vec3 v;void main(){gl_FragColor=vec4(v,1.0);}";
    const compile = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null;
    };
    const vs = compile(gl.VERTEX_SHADER, vsSrc);
    const fs = compile(gl.FRAGMENT_SHADER, fsSrc);
    if (!vs || !fs) return "";
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return "";
    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
      -0.8, -0.7, 0.95, 0.25, 0.15,
       0.85, -0.5, 0.1, 0.75, 0.65,
       0.05,  0.85, 0.18, 0.35, 0.95,
    ]), gl.STATIC_DRAW);
    const pLoc = gl.getAttribLocation(prog, "p");
    const cLoc = gl.getAttribLocation(prog, "c");
    gl.enableVertexAttribArray(pLoc);
    gl.vertexAttribPointer(pLoc, 2, gl.FLOAT, false, 20, 0);
    gl.enableVertexAttribArray(cLoc);
    gl.vertexAttribPointer(cLoc, 3, gl.FLOAT, false, 20, 8);
    gl.viewport(0, 0, 64, 64);
    gl.clearColor(0.05, 0.08, 0.08, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    const pixels = new Uint8Array(64 * 64 * 4);
    gl.readPixels(0, 0, 64, 64, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    let acc = "";
    for (let i = 0; i < pixels.length; i += 16) acc += String.fromCharCode(pixels[i] ^ pixels[i + 1]);
    return fastHash(acc).slice(0, 12);
  } catch {
    return "";
  }
}

export function probeWebGL() {
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 64;
  let gl = canvas.getContext("webgl2", { preserveDrawingBuffer: true });
  let version = "WebGL 2";
  if (!gl) {
    gl = canvas.getContext("webgl", { preserveDrawingBuffer: true })
      || canvas.getContext("experimental-webgl");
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
    const renderHash = renderWebGLTriangleHash(gl);
    const extJoined = exts.join(" ");
    const texFormats = [
      ["S3TC", /compressed_texture_s3tc/i],
      ["BPTC", /texture_compression_bptc/i],
      ["RGTC", /texture_compression_rgtc/i],
      ["ASTC", /compressed_texture_astc/i],
      ["ETC2", /compressed_texture_etc\b/i],
      ["PVRTC", /compressed_texture_pvrtc/i],
    ].filter(([, re]) => re.test(extJoined)).map(([name]) => name).join(", ");

    const sig = [
      version, vendor, renderer, shading, maxTex,
      maxVp ? `${maxVp[0]}x${maxVp[1]}` : "",
      maxRb, maxVertAttr, maxTexUnits, maxSamples, maxAniso, precision, renderHash,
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
      textureFormats: texFormats,
      software,
      renderHash,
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

// ── Canvas 2D Fingerprint + Noise Detection + Inline Preview ──────────────────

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
  ctx.fillStyle = "rgba(255,255,255,0.88)";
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
  const tiny = document.createElement("canvas");
  tiny.width = 1;
  tiny.height = 1;
  const formats = ["PNG", "JPEG"];
  if (tiny.toDataURL("image/webp").startsWith("data:image/webp")) formats.push("WebP");
  if (tiny.toDataURL("image/avif").startsWith("data:image/avif")) formats.push("AVIF");
  return {
    hash: fastHash(a),
    randomized,
    dataUrl: a,
    imageFormats: formats.join(", "),
  };
}

// ── Emoji / Unicode OS Version Probe ──────────────────────────────────────────

export function probeEmojiMetrics() {
  const c = document.createElement("canvas");
  c.width = 64;
  c.height = 32;
  const ctx = c.getContext("2d");
  if (!ctx) return null;
  ctx.font = "24px sans-serif";
  const singleWidth = ctx.measureText("\ud83d\ude00").width; // 😀 baseline
  // ZWJ sequences render as a single glyph (~singleWidth) only if OS supports that Unicode release.
  const u151 = ctx.measureText("\ud83d\udc26\u200d\ud83d\udd25").width; // 🐦‍🔥 Unicode 15.1 (iOS 17.4 / Win11 23H2 / Android 14+)
  const u14 = ctx.measureText("\ud83e\udee0").width; // 🫠 Unicode 14.0
  const u15 = ctx.measureText("\ud83e\udee8").width; // 🫨 Unicode 15.0
  const u16 = ctx.measureText("\ud83e\udee9").width; // 🫩 Unicode 16.0 (2024/2025 OSes)
  const samples = ["\ud83d\ude00", "\ud83e\udee0", "\ud83e\udee8", "\ud83d\udc26\u200d\ud83d\udd25", "\ud83e\udee9"].map((e) => {
    const m = ctx.measureText(e);
    return `${m.width.toFixed(2)}:${(m.actualBoundingBoxAscent || 0).toFixed(2)}:${(m.actualBoundingBoxDescent || 0).toFixed(2)}`;
  });
  const supports151 = singleWidth > 0 && u151 <= singleWidth * 1.45;
  const generation = supports151
    ? (u16 > 0 && Math.abs(u16 - singleWidth) < singleWidth * 0.3 ? "Unicode 15.1–16 (modern OS)" : "Unicode 15.1+")
    : (u15 > 0 && u14 > 0 ? "Unicode 14–15" : "Older Unicode");
  return {
    generation,
    hash: fastHash(samples.join("|")).slice(0, 12),
  };
}

// ── OS Accent Color & System Palette Leak ─────────────────────────────────────

export function probeSystemColors() {
  if (!document.body) return null;
  const el = document.createElement("div");
  el.style.cssText = "position:fixed;visibility:hidden;pointer-events:none;accent-color:AccentColor;color:Highlight;background-color:Canvas;border-color:AccentColor;";
  document.body.appendChild(el);
  const cs = getComputedStyle(el);
  const accent = rgbToHex(cs.borderTopColor);
  const highlight = rgbToHex(cs.color);
  const canvas = rgbToHex(cs.backgroundColor);
  el.remove();
  const primary = accent || highlight;
  if (!primary) return null;
  return {
    accent: primary,
    highlight,
    canvas,
    summary: [accent && `Accent ${accent}`, highlight && highlight !== accent && `Highlight ${highlight}`].filter(Boolean).join(" · "),
  };
}

// ── DOMRect Sub-Pixel Layout Hash ─────────────────────────────────────────────

export function probeDomRectHash() {
  if (!document.body) return "";
  const el = document.createElement("div");
  el.style.cssText = "position:fixed;top:-9999px;left:-9999px;font:13.37px/1.19 serif;transform:rotate(1.37deg) scale(1.03);white-space:nowrap;";
  el.textContent = "mmlliWW0123456789@#%&";
  document.body.appendChild(el);
  const r = el.getBoundingClientRect();
  el.remove();
  const sig = [r.width, r.height, r.top, r.left, r.right, r.bottom].map((n) => n.toFixed(6)).join(",");
  return fastHash(sig).slice(0, 12);
}

// ── Spoofing, Lie Detector, Hardened Profiles ────────

export function probeIntegrity(me, extra) {
  const tampered = [];
  const checkNative = (label, fn) => {
    if (typeof fn !== "function") return;
    try {
      const s = Function.prototype.toString.call(fn);
      if (!s.includes("[native code]")) tampered.push(label);
    } catch {
      tampered.push(label);
    }
  };
  checkNative("Canvas.toDataURL", HTMLCanvasElement.prototype?.toDataURL);
  checkNative("Canvas.measureText", CanvasRenderingContext2D.prototype?.measureText);
  checkNative("WebGL.getParameter", window.WebGLRenderingContext?.prototype?.getParameter);
  checkNative("Audio.getChannelData", window.AudioBuffer?.prototype?.getChannelData);
  checkNative("Date.getTimezoneOffset", Date.prototype?.getTimezoneOffset);

  // Feature-generation probe (detects real engine generation even under spoofed UA).
  const features = [];
  if (typeof Promise.withResolvers === "function") features.push("ES2024");
  if (typeof Set.prototype.union === "function") features.push("Set-ops");
  if (typeof globalThis.Iterator?.prototype?.map === "function") features.push("Iterator-helpers");
  if (globalThis.CSS?.supports?.("anchor-name: --a")) features.push("CSS-Anchor");
  if (globalThis.CSS?.supports?.("light-dark(#000, #fff)")) features.push("light-dark()");
  if (globalThis.CSS?.supports?.("field-sizing: content")) features.push("field-sizing");

  const uaLies = [];
  const chromeMatch = (navigator.userAgent || "").match(/(?:Chrome|CriOS)\/(\d+)/);
  if (chromeMatch && Number(chromeMatch[1]) < 119 && typeof Promise.withResolvers === "function") {
    uaLies.push(`Claims Chrome ${chromeMatch[1]} but has ES2024+`);
  }
  const ffMatch = (navigator.userAgent || "").match(/Firefox\/(\d+)/);
  if (ffMatch && Number(ffMatch[1]) < 121 && typeof Promise.withResolvers === "function") {
    uaLies.push(`Claims Firefox ${ffMatch[1]} but has ES2024+`);
  }

  // Hardened privacy profile heuristics.
  const profiles = [];
  if (extra.brave) profiles.push("Brave Shields");
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const rfpLikely = tz === "UTC"
    && Number.isInteger(devicePixelRatio)
    && (innerWidth % 200 === 0 || innerHeight % 100 === 0)
    && Boolean(extra.canvas?.randomized || /Firefox/.test(navigator.userAgent));
  if (rfpLikely) profiles.push("Firefox resistFingerprinting / Tor-like");
  const lockdownLikely = /iPhone|iPad|Macintosh/.test(navigator.userAgent)
    && me.engine === "WebKit"
    && !extra.webgl
    && !("getGamepads" in navigator);
  if (lockdownLikely) profiles.push("Safari Lockdown Mode");

  return {
    tampered,
    featureGen: features.join(", "),
    uaLies,
    profiles: profiles.join(", "),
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
  return { count: voices.length, local, summary: parts.join(", ") };
}

// ── Zero-Reflow Canvas Font Detection ─────────────────────────────────────────

const FONT_CANDIDATES = [
  "SF Pro", "SF Pro Display", "Helvetica Neue", "Menlo", "Monaco", "Avenir", "Avenir Next",
  "Optima", "Geneva", "Apple Color Emoji", "Apple SD Gothic Neo", "Hiragino Sans", "PingFang SC",
  "Segoe UI", "Segoe UI Emoji", "Consolas", "Calibri", "Cambria", "Bahnschrift",
  "Cascadia Code", "Cascadia Mono", "Candara", "Corbel", "Gabriola", "Franklin Gothic Medium",
  "Malgun Gothic", "Meiryo", "Microsoft YaHei", "MS Gothic",
  "Ubuntu", "Ubuntu Mono", "DejaVu Sans", "DejaVu Sans Mono", "Liberation Sans", "Liberation Mono",
  "Noto Sans", "Noto Color Emoji", "Cantarell", "Droid Sans", "Roboto", "Fira Sans",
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

// ── Media Capabilities, Hardware & HDR Video Decode, DRM ──────────────────────

export async function probeMediaCapabilities() {
  const hw = [];
  const hdr = [];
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

    const hdrChecks = [
      ["HDR10 (PQ)", "pq"],
      ["HLG", "hlg"],
    ];
    await Promise.all(hdrChecks.map(async ([label, transferFunction]) => {
      try {
        const res = await navigator.mediaCapabilities.decodingInfo({
          type: "file",
          video: {
            contentType: 'video/mp4; codecs="av01.0.09M.10"',
            width: 3840, height: 2160, bitrate: 15_000_000, framerate: 30,
            hdrMetadataType: "smpteSt2086", colorGamut: "rec2020", transferFunction,
          },
        });
        if (res.supported) hdr.push(res.powerEfficient ? `${label} (HW)` : label);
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
    hdrDecode: hdr.join(", "),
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

// ── WebRTC Local ICE Check (Zero External Servers!) & IPv6 EUI-64 MAC Leak ────

export function extractEui64Mac(ipv6) {
  const clean = String(ipv6 || "").split("%")[0].trim().toLowerCase();
  if (!clean.includes(":") || clean.includes(".")) return "";
  const halves = clean.split("::");
  if (halves.length > 2) return "";
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - (left.length + right.length);
  if ((halves.length === 1 && missing !== 0) || (halves.length === 2 && missing < 1)) return "";
  const groups = [...left, ...Array(Math.max(0, missing)).fill("0"), ...right];
  if (groups.length !== 8) return "";
  const bytes = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return "";
    const val = parseInt(g, 16);
    bytes.push((val >> 8) & 0xff, val & 0xff);
  }
  if (bytes[11] !== 0xff || bytes[12] !== 0xfe) return "";
  const mac = [bytes[8] ^ 0x02, bytes[9], bytes[10], bytes[13], bytes[14], bytes[15]];
  if (mac.every((b) => b === 0)) return "";
  return mac.map((b) => b.toString(16).padStart(2, "0")).join(":");
}

export function probeWebRTC() {
  const PC = window.RTCPeerConnection || window.webkitRTCPeerConnection;
  if (!PC) return Promise.resolve({ summary: "Disabled / Unsupported", ipv4: [], ipv6: [], mdns: [], macs: [] });
  return new Promise((resolve) => {
    let pc;
    let settled = false;
    const candidates = new Set();
    const finish = () => {
      if (settled) return;
      settled = true;
      try { pc?.close(); } catch { /* ignore */ }
      if (!candidates.size) {
        return resolve({ summary: "Enabled (no local candidates exposed)", ipv4: [], ipv6: [], mdns: [], macs: [] });
      }
      const mdns = [];
      const ipv4 = [];
      const ipv6 = [];
      const macs = [];
      for (const c of candidates) {
        if (c.endsWith(".local")) {
          mdns.push(c);
        } else if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(c)) {
          ipv4.push(c);
        } else if (c.includes(":")) {
          ipv6.push(c);
          const mac = extractEui64Mac(c);
          if (mac && !macs.includes(mac)) macs.push(mac);
        }
      }
      const parts = [];
      if (ipv4.length) parts.push(`IPv4: ${ipv4.slice(0, 3).join(", ")}`);
      if (ipv6.length) parts.push(`IPv6: ${ipv6.slice(0, 2).join(", ")}`);
      if (mdns.length) parts.push(`mDNS masked (${mdns.length})`);
      resolve({
        summary: parts.join(" · ") || "Enabled",
        ipv4,
        ipv6,
        mdns,
        macs,
      });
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
      setTimeout(finish, 500);
    } catch {
      resolve({ summary: "Blocked", ipv4: [], ipv6: [], mdns: [], macs: [] });
    }
  });
}

// ── Lightweight /ping Latency & Jitter Probe ──────────────────────────────────

export async function probeLatencyJitter(samples = 3) {
  const rtts = [];
  for (let i = 0; i < samples; i++) {
    const t0 = performance.now();
    const res = await fetch("/ping", { cache: "no-store" });
    if (!res.ok) return null;
    rtts.push(Math.max(0.5, performance.now() - t0));
  }
  const min = Math.round(Math.min(...rtts));
  const avg = Math.round(rtts.reduce((a, b) => a + b, 0) / rtts.length);
  let jitterSum = 0;
  for (let i = 1; i < rtts.length; i++) jitterSum += Math.abs(rtts[i] - rtts[i - 1]);
  const jitter = Math.round(jitterSum / Math.max(1, rtts.length - 1));
  return { min, avg, jitter, summary: `${avg} ms avg (min ${min} ms, ±${jitter} ms jitter)` };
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
  if (valid([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11])) {
    features.push("SIMD");
  }
  if (valid([0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 3, 2, 1, 0, 5, 3, 1, 0, 1, 10, 14, 1, 12, 0, 65, 0, 65, 0, 65, 0, 252, 11, 0, 11])) {
    features.push("Bulk memory");
  }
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

  // Measure collapsible mobile browser bar height (100lvh - 100svh).
  let browserBarHeight = "";
  if (globalThis.CSS?.supports?.("height: 100lvh") && globalThis.CSS?.supports?.("height: 100svh")) {
    const bar = document.createElement("div");
    bar.style.cssText = "position:fixed;visibility:hidden;pointer-events:none;top:0;left:0;height:100lvh;max-height:none;";
    document.body.appendChild(bar);
    const lvh = bar.getBoundingClientRect().height;
    bar.style.height = "100svh";
    const svh = bar.getBoundingClientRect().height;
    bar.remove();
    const diff = Math.round(lvh - svh);
    if (diff > 2 && diff < 300) browserBarHeight = `${diff} px (100lvh − 100svh)`;
  }

  let channelBits = "";
  if (typeof matchMedia === "function") {
    if (matchMedia("(min-color: 12)").matches) channelBits = "12-bit/channel (HDR)";
    else if (matchMedia("(min-color: 10)").matches) channelBits = "10-bit/channel (HDR)";
    else if (matchMedia("(min-color: 8)").matches) channelBits = "8-bit/channel";
  }

  const hasInset = insets.some((n) => n > 0);
  const topHint = insets[0] >= 54 ? " (Dynamic Island)" : insets[0] >= 40 ? " (Notch)" : "";
  return {
    scrollbarWidth: scrollbarWidth ? `${scrollbarWidth} px (classic)` : "0 px (overlay)",
    safeAreaTop: insets[0],
    safeAreaInsets: hasInset ? `top ${insets[0]}, right ${insets[1]}, bottom ${insets[2]}, left ${insets[3]} px${topHint}` : "",
    browserBarHeight,
    channelBits,
    baseFontSize,
  };
}

// ── Cosmetic Ad-Blocker & Injected Extensions / Crypto Wallets / DevTools ─────

export function probeAdBlocker() {
  if (!document.body) return "";
  const bait = document.createElement("div");
  bait.className = "adsbox ad-banner ad-slot pub_300x250 sponsored-ad";
  bait.setAttribute("aria-hidden", "true");
  bait.style.cssText = "position:fixed;top:-9999px;left:-9999px;width:1px;height:1px;pointer-events:none;";
  document.body.appendChild(bait);
  const cs = getComputedStyle(bait);
  const blocked = bait.offsetHeight === 0 || cs.display === "none" || cs.visibility === "hidden" || cs.opacity === "0";
  bait.remove();
  return blocked ? "Likely active (cosmetic filter hid bait)" : "Not detected";
}

export function probeInjectedTools() {
  const found = [];
  const w = globalThis;
  try {
    if (w.ethereum) {
      const wallets = [
        w.ethereum.isMetaMask && "MetaMask",
        w.ethereum.isRabby && "Rabby",
        w.ethereum.isCoinbaseWallet && "Coinbase Wallet",
        w.ethereum.isBraveWallet && "Brave Wallet",
      ].filter(Boolean);
      found.push(wallets.length ? `Web3 (${wallets.join("/")})` : "Web3 / Ethereum wallet");
    }
  } catch { /* skip */ }
  if ("solana" in w) found.push("Solana / Phantom wallet");
  if ("keplr" in w) found.push("Keplr wallet");
  if ("tronWeb" in w) found.push("TronLink wallet");
  if ("__REACT_DEVTOOLS_GLOBAL_HOOK__" in w) found.push("React DevTools");
  if ("__VUE_DEVTOOLS_GLOBAL_HOOK__" in w) found.push("Vue DevTools");
  if ("__REDUX_DEVTOOLS_EXTENSION__" in w) found.push("Redux DevTools");
  if ("__APOLLO_DEVTOOLS_GLOBAL_HOOK__" in w) found.push("Apollo DevTools");
  if (w.document?.documentElement?.hasAttribute?.("data-gr-ext-installed") || "grammarly" in w) {
    found.push("Grammarly");
  }
  if ("Cypress" in w || "__playwright" in w || "callPhantom" in w || "_selenium" in w) {
    found.push("Test automation hook");
  }
  return found.length ? found.join(", ") : "None detected";
}

export async function probeWebXR() {
  if (!navigator.xr?.isSessionSupported) return null;
  const modes = [];
  if (await navigator.xr.isSessionSupported("immersive-vr").catch(() => false)) modes.push("VR");
  if (await navigator.xr.isSessionSupported("immersive-ar").catch(() => false)) modes.push("AR");
  return modes.length ? modes.join(", ") : null;
}

// ── Compute Pressure Observer & Idle CPU Speed Micro-Probe ───────────────────

export function createPressureTracker(onUpdate) {
  if (typeof globalThis.PressureObserver !== "function") return null;
  try {
    const observer = new PressureObserver((records) => {
      const last = records[records.length - 1];
      if (last?.state) onUpdate(last.state);
    });
    observer.observe("cpu", { sampleInterval: 2000 }).catch(() => {});
    return observer;
  } catch {
    return null;
  }
}

// Runs a tiny ~6 ms math loop when the browser is idle to estimate single-thread speed tier.
export function probeCpuTier() {
  return new Promise((resolve) => {
    const run = () => {
      const start = performance.now();
      let ops = 0;
      let acc = 1.0001;
      while (performance.now() - start < 6) {
        for (let i = 0; i < 4000; i++) {
          acc = (acc * 1.000001 + i) % 999983;
        }
        ops += 4; // thousands of ops
      }
      const elapsed = Math.max(1, performance.now() - start);
      const kopsPerMs = Math.round(ops / elapsed);
      const tier = kopsPerMs >= 350 ? "High-speed" : kopsPerMs >= 140 ? "Mid-range" : "Throttled / low-power";
      resolve(`${tier} (~${kopsPerMs}k ops/ms${acc < 0 ? "!" : ""})`);
    };
    if (typeof requestIdleCallback === "function") {
      requestIdleCallback(run, { timeout: 400 });
    } else {
      setTimeout(run, 30);
    }
  });
}

// ── Live Passive Behavioral Tracker (Zero Permission, Keeps Only the Last Key!) ─

export function createBehaviorTracker(onUpdate) {
  const state = {
    pointerType: "",
    position: "",
    lastClick: "",
    lastKey: "",
    pollingHz: 0,
    stylus: "",
    scrollStyle: "",
    typingCadence: "",
    selection: "",
    lastPaste: "",
    dragOver: "",
    exitIntent: "",
    printAttempt: "",
    tabSwitches: 0,
    lastAwaySec: 0,
    focusLosses: 0,
  };
  const ptrDeltas = [];
  let lastPtrTime = 0;
  let lastEmit = 0;
  let clicks = 0;
  let later = 0;
  let hiddenAt = 0;
  const keyDownAt = new Map();
  const dwells = [];
  const flights = [];
  let lastKeyUp = 0;

  const notify = (force = false) => {
    const now = performance.now();
    if (!force && now - lastEmit < 150) {
      // Show the last change too, so the position is right once the pointer stops.
      later ||= setTimeout(() => notify(true), 150);
      return;
    }
    clearTimeout(later);
    later = 0;
    lastEmit = now;
    onUpdate({ ...state });
  };

  // From the page's top-left corner, and from the screen's.
  const where = (e) => `${Math.round(e.clientX)}, ${Math.round(e.clientY)} on page · ${Math.round(e.screenX)}, ${Math.round(e.screenY)} on screen`;

  addEventListener("pointerdown", (e) => {
    state.pointerType = e.pointerType || state.pointerType;
    state.position = where(e);
    const what = e.pointerType === "mouse" ? ["Left", "Middle", "Right", "Back", "Forward"][e.button] || "Other" : "Tap";
    state.lastClick = `${what} at ${where(e)} (${++clicks} so far)`;
    notify(true);
  }, { passive: true });

  addEventListener("pointermove", (e) => {
    state.pointerType = e.pointerType || state.pointerType;
    state.position = where(e);
    if (e.pointerType === "pen") {
      state.stylus = `pressure ${e.pressure.toFixed(2)}, tilt (${e.tiltX}°, ${e.tiltY}°)`;
    }
    const events = e.getCoalescedEvents?.() || [e];
    for (const ev of events) {
      if (lastPtrTime > 0) {
        const dt = ev.timeStamp - lastPtrTime;
        if (dt > 0.3 && dt < 50) {
          ptrDeltas.push(dt);
          if (ptrDeltas.length > 40) ptrDeltas.shift();
        }
      }
      lastPtrTime = ev.timeStamp;
    }
    if (ptrDeltas.length >= 8) {
      const sorted = ptrDeltas.slice().sort((a, b) => a - b);
      const med = sorted[sorted.length >> 1];
      const hz = Math.round(1000 / med);
      if (hz >= 20 && hz <= 4000) state.pollingHz = hz;
    }
    notify();
  }, { passive: true });

  addEventListener("wheel", (e) => {
    const ay = Math.abs(e.deltaY);
    if (!ay) return;
    const isDiscrete = e.deltaMode === 1 || (Number.isInteger(ay) && (ay % 100 === 0 || ay % 120 === 0 || ay >= 40));
    state.scrollStyle = isDiscrete ? `Discrete wheel (${Math.round(ay)}px step)` : "Smooth trackpad / precision scroll";
    notify();
  }, { passive: true });

  addEventListener("keydown", (e) => {
    if (e.repeat) return;
    const now = performance.now();
    // Only the last key is kept, to show it. Phone keyboards often hide which one it was.
    const key = e.key === " " ? "Space" : e.key;
    const hidden = !key || key === "Unidentified" || key === "Process";
    const held = [["Control", e.ctrlKey], ["Alt", e.altKey], ["Shift", e.shiftKey], ["Meta", e.metaKey]]
      .filter(([name, down]) => down && name !== key).map(([name]) => name);
    state.lastKey = hidden ? "Pressed, but the keyboard hides which" : [...held, key].join(" + ") + (e.code ? ` (${e.code})` : "");
    notify(true);
    keyDownAt.set(e.code, now);
    if (lastKeyUp > 0 && now - lastKeyUp < 1500) {
      flights.push(now - lastKeyUp);
      if (flights.length > 20) flights.shift();
    }
  }, { passive: true });

  addEventListener("keyup", (e) => {
    const now = performance.now();
    const t0 = keyDownAt.get(e.code);
    keyDownAt.delete(e.code);
    if (t0 !== undefined) {
      const d = now - t0;
      if (d > 5 && d < 800) {
        dwells.push(d);
        if (dwells.length > 20) dwells.shift();
      }
    }
    lastKeyUp = now;
    if (dwells.length >= 3) {
      const avgDwell = Math.round(dwells.reduce((a, b) => a + b, 0) / dwells.length);
      const avgFlight = flights.length ? Math.round(flights.reduce((a, b) => a + b, 0) / flights.length) : 0;
      state.typingCadence = avgFlight
        ? `${avgDwell} ms key hold, ${avgFlight} ms gap`
        : `${avgDwell} ms key hold`;
      notify();
    }
  }, { passive: true });

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      hiddenAt = performance.now();
      state.tabSwitches++;
      notify(true);
    } else if (hiddenAt > 0) {
      state.lastAwaySec = Math.max(1, Math.round((performance.now() - hiddenAt) / 1000));
      hiddenAt = 0;
      notify(true);
    }
  });

  document.addEventListener("selectionchange", () => {
    const sel = String(window.getSelection?.() || "").trim();
    if (sel) {
      state.selection = `${sel.length} chars: "${sel.slice(0, 48)}${sel.length > 48 ? "…" : ""}"`;
      notify();
    }
  });

  document.addEventListener("copy", () => {
    const sel = String(window.getSelection?.() || "").trim();
    if (sel) {
      state.selection = `Copied ${sel.length} chars: "${sel.slice(0, 48)}${sel.length > 48 ? "…" : ""}"`;
      notify(true);
    }
  });

  // Pressing Ctrl+V / Cmd+V anywhere lets websites read pasted text or file metadata with ZERO permission.
  document.addEventListener("paste", (e) => {
    const dt = e.clipboardData;
    if (!dt) return;
    const files = dt.files ? [...dt.files] : [];
    if (files.length) {
      state.lastPaste = `${files.length} file(s): ${files.slice(0, 3).map((f) => `${f.name || "unnamed"} (${f.type || "unknown"}, ${Math.round(f.size / 1024)} KB)`).join(", ")}`;
    } else {
      const text = dt.getData("text/plain") || "";
      state.lastPaste = text
        ? `${text.length} chars (no prompt!): "${text.slice(0, 60)}${text.length > 60 ? "…" : ""}"`
        : `Types: ${[...(dt.types || [])].join(", ") || "empty"}`;
    }
    notify(true);
  });

  // Even hovering a dragged file over the page exposes count & MIME types before dropping.
  addEventListener("dragenter", (e) => {
    const items = e.dataTransfer?.items ? [...e.dataTransfer.items] : [];
    if (!items.length) return;
    const types = items.map((it) => it.type || it.kind).slice(0, 4).join(", ");
    state.dragOver = `${items.length} item(s) dragged over page (${types})`;
    notify(true);
  }, { passive: true });

  document.addEventListener("mouseleave", (e) => {
    const edge = e.clientY <= 0 ? "Top edge (tabs / address bar)"
      : e.clientY >= innerHeight ? "Bottom edge"
        : e.clientX <= 0 ? "Left edge" : "Right edge";
    state.exitIntent = `Exited via ${edge}`;
    notify(true);
  });

  addEventListener("beforeprint", () => {
    state.printAttempt = `Print / Save-PDF triggered at ${new Date().toLocaleTimeString()}`;
    notify(true);
  });

  addEventListener("blur", () => {
    state.focusLosses++;
    notify(true);
  });

  return state;
}

// ── Opt-In Permission-Gated Sandbox (ONLY runs when user explicitly clicks!) ──

export const OPT_IN_PROBES = [
  { id: "geolocation", label: "Location (GPS)" },
  { id: "localFonts", label: "All installed fonts" },
  { id: "multiScreen", label: "All monitors" },
  { id: "mediaLabels", label: "Camera & mic details" },
  { id: "clipboard", label: "Clipboard text" },
  { id: "motion", label: "Gyroscope / compass" },
  { id: "midi", label: "MIDI devices" },
  { id: "notifications", label: "Notifications" },
];

export async function runOptInProbe(kind) {
  if (kind === "geolocation") {
    if (!navigator.geolocation) return { ok: false, text: "Geolocation API unavailable here." };
    return new Promise((resolve) => {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const c = pos.coords;
          const parts = [
            `${c.latitude.toFixed(5)}, ${c.longitude.toFixed(5)}`,
            `±${Math.round(c.accuracy)} m`,
          ];
          if (c.altitude !== null) parts.push(`alt ${Math.round(c.altitude)} m`);
          if (c.heading !== null && !Number.isNaN(c.heading)) parts.push(`heading ${Math.round(c.heading)}°`);
          if (c.speed !== null && c.speed > 0) parts.push(`${(c.speed * 3.6).toFixed(1)} km/h`);
          const text = parts.join(" · ");
          resolve({ ok: true, text, rows: { "GPS location": text } });
        },
        (err) => resolve({ ok: false, text: `Denied or failed (${err.message})` }),
        { enableHighAccuracy: true, timeout: 15000 }
      );
    });
  }

  if (kind === "localFonts") {
    if (!window.queryLocalFonts) return { ok: false, text: "Local Font Access API not supported in this browser (Chromium desktop only)." };
    const fonts = await window.queryLocalFonts();
    if (!fonts.length) return { ok: false, text: "Permission denied or 0 fonts returned." };
    const families = [...new Set(fonts.map((f) => f.family))];
    const text = `${fonts.length} font faces across ${families.length} families: ${families.slice(0, 14).join(", ")}${families.length > 14 ? ` (+${families.length - 14} more)` : ""}`;
    return { ok: true, text, rows: { "All installed fonts": text } };
  }

  if (kind === "multiScreen") {
    if (!window.getScreenDetails) return { ok: false, text: "Window Management API not supported in this browser (Chromium desktop only)." };
    const details = await window.getScreenDetails();
    const text = details.screens.map((sc, i) => {
      const tags = [sc.isPrimary && "primary", sc.isInternal && "built-in"].filter(Boolean).join(", ");
      return `#${i + 1} ${sc.label || "Display"}: ${sc.width}×${sc.height} @${sc.devicePixelRatio}×${tags ? ` (${tags})` : ""}`;
    }).join(" · ");
    return { ok: true, text, rows: { "Connected monitors": text } };
  }

  if (kind === "mediaLabels") {
    if (!navigator.mediaDevices?.getUserMedia) return { ok: false, text: "MediaDevices API unavailable." };
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
    } catch {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    }
    try {
      const rows = {};
      const vTrack = stream.getVideoTracks()[0];
      if (vTrack) {
        const st = vTrack.getSettings?.() || {};
        const spec = [
          st.width && st.height && `${st.width}×${st.height}`,
          st.frameRate && `${Math.round(st.frameRate)} fps`,
          st.facingMode,
        ].filter(Boolean).join(", ");
        rows["Active camera"] = `${vTrack.label || "Camera"}${spec ? ` (${spec})` : ""}`;
      }
      const aTrack = stream.getAudioTracks()[0];
      if (aTrack) {
        const st = aTrack.getSettings?.() || {};
        const spec = [
          st.sampleRate && `${st.sampleRate} Hz`,
          st.channelCount && `${st.channelCount} ch`,
        ].filter(Boolean).join(", ");
        rows["Active microphone"] = `${aTrack.label || "Microphone"}${spec ? ` (${spec})` : ""}`;
      }
      const devices = await navigator.mediaDevices.enumerateDevices();
      const named = devices.filter((d) => d.label).map((d) => `${d.kind.replace("input", "").replace("output", " out")}: ${d.label}`);
      if (named.length) rows["All media devices"] = named.join(" · ");
      const text = named.length ? named.join(" · ") : "Granted, no labeled devices returned.";
      return { ok: true, text, rows };
    } finally {
      stream?.getTracks().forEach((t) => t.stop());
    }
  }

  if (kind === "clipboard") {
    if (!navigator.clipboard?.readText) return { ok: false, text: "Clipboard readText unavailable here." };
    const clip = await navigator.clipboard.readText();
    const text = clip
      ? `${clip.length} chars: "${clip.slice(0, 80)}${clip.length > 80 ? "…" : ""}"`
      : "Clipboard is empty (or non-text).";
    return { ok: true, text, rows: { "Clipboard": text } };
  }

  if (kind === "motion") {
    if (typeof DeviceOrientationEvent?.requestPermission === "function") {
      const res = await DeviceOrientationEvent.requestPermission();
      if (res !== "granted") return { ok: false, text: `Permission ${res}.` };
    }
    return new Promise((resolve) => {
      let done = false;
      const finish = (res) => {
        if (done) return;
        done = true;
        removeEventListener("deviceorientation", onOrient);
        resolve(res);
      };
      const onOrient = (e) => {
        if (e.alpha === null && e.beta === null && e.gamma === null) return;
        const text = `Compass α=${Math.round(e.alpha || 0)}°, tilt β=${Math.round(e.beta || 0)}°, roll γ=${Math.round(e.gamma || 0)}°`;
        finish({ ok: true, text, rows: { "Gyroscope / compass": text } });
      };
      addEventListener("deviceorientation", onOrient);
      setTimeout(() => finish({ ok: false, text: "No orientation sensor data received (typical on desktops)." }), 1500);
    });
  }

  if (kind === "midi") {
    if (!navigator.requestMIDIAccess) return { ok: false, text: "Web MIDI API unavailable here." };
    const access = await navigator.requestMIDIAccess();
    const ins = [...access.inputs.values()].map((d) => d.name || "MIDI in");
    const outs = [...access.outputs.values()].map((d) => d.name || "MIDI out");
    const list = [...ins, ...outs];
    const text = list.length ? `${list.length} device(s): ${list.join(", ")}` : "Granted (0 MIDI devices connected)";
    return { ok: true, text, rows: { "MIDI devices": text } };
  }

  if (kind === "notifications") {
    if (!("Notification" in window) || !Notification.requestPermission) {
      return { ok: false, text: "Notifications API unavailable here." };
    }
    const perm = await Notification.requestPermission();
    const ok = perm === "granted";
    return {
      ok,
      text: ok ? "Granted" : `Permission ${perm}`,
      rows: ok ? { "Notifications": "Granted" } : undefined,
    };
  }

  if (kind === "bluetooth") {
    if (!navigator.bluetooth?.requestDevice) {
      return { ok: false, text: "Web Bluetooth not supported here (Chromium desktop/Android only)." };
    }
    const dev = await navigator.bluetooth.requestDevice({ acceptAllDevices: true });
    const text = `${dev.name || "Unnamed device"} (id: ${dev.id})`;
    return { ok: true, text, rows: { "Bluetooth device": text } };
  }

  if (kind === "usb") {
    if (!navigator.usb?.requestDevice) {
      return { ok: false, text: "WebUSB not supported here (Chromium only)." };
    }
    const dev = await navigator.usb.requestDevice({ filters: [] });
    const vid = dev.vendorId.toString(16).padStart(4, "0");
    const pid = dev.productId.toString(16).padStart(4, "0");
    const name = [dev.manufacturerName, dev.productName].filter(Boolean).join(" ") || "USB device";
    const text = `${name} (VID:PID ${vid}:${pid}${dev.serialNumber ? `, S/N ${dev.serialNumber}` : ""})`;
    return { ok: true, text, rows: { "USB device": text } };
  }

  if (kind === "hid") {
    if (!navigator.hid?.requestDevice) {
      return { ok: false, text: "WebHID not supported here (Chromium desktop only)." };
    }
    const devs = await navigator.hid.requestDevice({ filters: [] });
    if (!devs.length) return { ok: false, text: "No HID device selected." };
    const text = devs.map((d) => `${d.productName || "HID device"} (${d.vendorId.toString(16).padStart(4, "0")}:${d.productId.toString(16).padStart(4, "0")})`).join(" · ");
    return { ok: true, text, rows: { "HID hardware": text } };
  }

  if (kind === "screenCapture") {
    if (!navigator.mediaDevices?.getDisplayMedia) {
      return { ok: false, text: "Screen Capture API unavailable here." };
    }
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: true });
    try {
      const track = stream.getVideoTracks()[0];
      const st = track?.getSettings?.() || {};
      const spec = [
        st.displaySurface,
        st.width && st.height && `${st.width}×${st.height}`,
        st.frameRate && `${Math.round(st.frameRate)} fps`,
        st.cursor && `cursor: ${st.cursor}`,
      ].filter(Boolean).join(", ");
      const text = `${track?.label || "Screen"}${spec ? ` (${spec})` : ""}`;
      return { ok: true, text, rows: { "Captured screen": text } };
    } finally {
      stream.getTracks().forEach((t) => t.stop());
    }
  }

  return { ok: false, text: "Unknown probe." };
}

// Starts every opt-in permission probe synchronously inside the click gesture
// so browser transient user activation applies across all prompts.
export async function runAllOptInProbes(onEach) {
  const results = {};
  const tasks = OPT_IN_PROBES.map(({ id }) => {
    let promise;
    try {
      promise = Promise.resolve(runOptInProbe(id));
    } catch (err) {
      promise = Promise.resolve({ ok: false, text: `Blocked or failed (${err?.message || err})` });
    }
    return promise
      .catch((err) => ({ ok: false, text: `Blocked or failed (${err?.message || err})` }))
      .then((res) => {
        results[id] = res;
        if (typeof onEach === "function") onEach(id, res, results);
        return res;
      });
  });
  await Promise.all(tasks);
  return results;
}

// ── Composite Fingerprint & Math / libm Signature ─────────────────────────────

export function probeMathFingerprint() {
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
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "";
  const parts = [
    extra.canvas?.hash,
    extra.webgl?.hash,
    extra.audio?.hash,
    extra.fonts?.hash,
    extra.emoji?.hash,
    extra.domRectHash,
    mathHash,
    `${screenNums.width}x${screenNums.height}@${screenNums.scale}`,
    `${navigator.hardwareConcurrency || ""}/${navigator.deviceMemory || ""}`,
    tz,
    navigator.platform || "",
    (navigator.languages || [navigator.language]).join(","),
  ];
  const id = fastHash(parts.join("::")).slice(0, 12);

  // Built strictly from hardware/OS signals that survive Incognito/Private mode and cookie clearing.
  const hwParts = [
    extra.webgl?.renderer || "",
    extra.webgl?.renderHash || "",
    extra.audio?.hash || "",
    mathHash,
    `${screenNums.width}x${screenNums.height}@${screenNums.scale}`,
    String(navigator.hardwareConcurrency || ""),
    tz,
  ];
  const hardwareId = fastHash(hwParts.join("|")).slice(0, 12);

  const factors = [];
  let bits = 0;
  const add = (weight, label) => {
    bits += weight;
    if (label) factors.push([weight, label]);
  };
  if (navigator.userAgent) add(7, "User-Agent");
  if (extra.webgl?.renderer) add(6, "GPU renderer");
  if (extra.canvas?.hash && !extra.canvas?.randomized) add(5.5, "Canvas 2D");
  if (extra.fonts?.count > 5) add(4.5, `${extra.fonts.count} fonts`);
  if (screenNums.width && screenNums.height) add(4.5, "Screen geometry");
  if (extra.audio?.hash) add(3.5, "Audio stack");
  if (tz) add(3, "Time zone");
  if (extra.hints?.model) add(3, "Device model");
  if (extra.speech?.count > 0) add(2.5, `${extra.speech.count} voices`);
  if (navigator.hardwareConcurrency) add(2, "CPU cores");
  if (extra.webgl?.renderHash) add(2, "3D WebGL render");
  if (navigator.deviceMemory) add(1.5, "Memory");
  if (extra.sysColors?.accent) add(1.5, "OS accent colour");
  bits = Math.round(bits * 10) / 10;

  const pct = Math.min(100, Math.round((bits / 42) * 100));
  const level = bits >= 34 ? "Extreme" : bits >= 26 ? "High" : bits >= 18 ? "Moderate" : "Low";
  const topFactors = factors.sort((a, b) => b[0] - a[0]).slice(0, 3).map(([, name]) => name);

  return { id, hardwareId, bits, pct, level, topFactors, mathHash };
}
