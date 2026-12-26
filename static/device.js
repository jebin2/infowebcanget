// Works out the device, system, browser and engine from what a browser gives away.
// Pure logic with no page or network access, so it is fast and easy to test.

// iPhones do not say which model they are, but screen size and scale narrow it down.
const IPHONES = {
  "320x568@2": "iPhone SE (1st gen), 5s or 5",
  "375x667@2": "iPhone SE (2nd or 3rd gen), 8, 7 or 6s",
  "414x736@3": "iPhone 8 Plus, 7 Plus or 6s Plus",
  "375x812@3": "iPhone 13 mini, 12 mini, 11 Pro, XS or X",
  "414x896@2": "iPhone 11 or XR",
  "414x896@3": "iPhone 11 Pro Max or XS Max",
  "390x844@3": "iPhone 14, 13, 12, 13 Pro, 12 Pro or 16e",
  "428x926@3": "iPhone 14 Plus, 13 Pro Max or 12 Pro Max",
  "393x852@3": "iPhone 16, 15, 15 Pro or 14 Pro",
  "430x932@3": "iPhone 16 Plus, 15 Plus, 15 Pro Max or 14 Pro Max",
  "402x874@3": "iPhone 17, 17 Pro or 16 Pro",
  "440x956@3": "iPhone 17 Pro Max or 16 Pro Max",
  "420x912@3": "iPhone Air",
  "320x693@3": "iPhone (Display Zoom: 375–393 pt class)",
};

// Pages drawn at 120 Hz only happen on Pro models. 60 Hz proves nothing: Low Power Mode slows Pros down too.
const IPHONES_120HZ = {
  "390x844@3": "iPhone 13 Pro (120 Hz)",
  "428x926@3": "iPhone 13 Pro Max (120 Hz)",
  "393x852@3": "iPhone 15 Pro or 14 Pro (120 Hz)",
  "430x932@3": "iPhone 15 Pro Max or 14 Pro Max (120 Hz)",
};

// iPads also omit model names, so logical resolution + scale narrows them down.
const IPADS = {
  "768x1024@2": "iPad (5th/6th gen), Air (1st/2nd) or mini (2–5)",
  "744x1133@2": "iPad mini (6th or 7th gen)",
  "810x1080@2": "iPad (7th, 8th or 9th gen)",
  "820x1180@2": "iPad Air (4th–6th gen 11\") or iPad (10th/11th gen)",
  "834x1112@2": "iPad Pro 10.5\" or Air (3rd gen)",
  "834x1194@2": "iPad Pro 11\" (1st–4th gen)",
  "834x1210@2": "iPad Pro 11\" (M4)",
  "1024x1366@2": "iPad Pro 12.9\" or Air 13\"",
  "1032x1376@2": "iPad Pro 13\" (M4)",
};

const IN_APP = [
  ["Instagram", /\bInstagram\b/],
  ["Facebook", /\bFB(?:AN|AV)\b/],
  ["TikTok", /\b(?:BytedanceWebview|musical_ly|TikTok)\b/i],
  ["WeChat", /\bMicroMessenger\b/],
  ["Line", /\bLine\//],
  ["Telegram", /\bTelegram\b/],
  ["LinkedIn", /\bLinkedInApp\b/],
  ["X (Twitter)", /\bTwitter\b/],
  ["Snapchat", /\bSnapchat\b/],
  ["Discord", /\bDiscord\b/],
  ["Slack", /\bSlack\b/],
  ["Android WebView", /; wv\)/],
];

const WINDOWS_NT = {
  "10.0": "Windows 10/11",
  "6.3": "Windows 8.1",
  "6.2": "Windows 8",
  "6.1": "Windows 7",
};

function screenKey(width, height, scale) {
  if (!width || !height) return "";
  const [short, long] = [Math.round(width), Math.round(height)].sort((a, b) => a - b);
  return `${short}x${long}@${Math.round(scale * 100) / 100}`;
}

export function iphoneModel(width, height, scale, { refreshRate = 0, safeAreaTop = 0 } = {}) {
  const key = screenKey(width, height, scale);
  let model = (refreshRate >= 90 && IPHONES_120HZ[key]) || IPHONES[key] || "";
  if (model && safeAreaTop >= 54 && !/Dynamic Island|17|16|15|14 Pro|Air/.test(model)) {
    model += " (Dynamic Island)";
  }
  return model;
}

export function aspectRatioLabel(width, height) {
  if (!width || !height) return "";
  const ratio = Math.max(width, height) / Math.min(width, height);
  const known = [
    [1.333, "4:3"], [1.5, "3:2"], [1.6, "16:10"], [1.778, "16:9"],
    [2.0, "18:9"], [2.165, "19.5:9"], [2.222, "20:9"], [2.333, "21:9"], [2.389, "21:9"], [3.556, "32:9"],
  ];
  for (const [target, label] of known) {
    if (Math.abs(ratio - target) < 0.045) return label;
  }
  return `${ratio.toFixed(2)}:1`;
}

export function ipadModel(width, height, scale) {
  return IPADS[screenKey(width, height, scale)] || "";
}

export function engineName(ua) {
  if (!ua) return "";
  if (/Gecko\/\d/.test(ua) && /Firefox|FxiOS/.test(ua) && !/FxiOS/.test(ua)) return "Gecko";
  if (/iPhone|iPad|iPod/.test(ua)) return "WebKit";
  if (/(?:Chrome|Chromium|CriOS|Edg|OPR|SamsungBrowser|Brave|Vivaldi)\//.test(ua)) return "Blink";
  if (/AppleWebKit\//.test(ua)) return "WebKit";
  if (/Gecko\/\d/.test(ua)) return "Gecko";
  return "";
}

// Safari and Firefox have Error.captureStackTrace too now, so it only means V8 once they are ruled out.
export function jsEngineName({ userAgent = "", vendor = "", capturesStack = false }) {
  if (/Apple/.test(vendor)) return "JavaScriptCore";
  if (/Firefox/.test(userAgent)) return "SpiderMonkey";
  return capturesStack ? "V8" : "";
}

export function inAppBrowser(ua) {
  if (!ua) return "";
  for (const [name, pattern] of IN_APP) {
    if (pattern.test(ua)) return name;
  }
  return "";
}

function windowsSystem(ua, hints) {
  const pv = hints?.platformVersion;
  if (pv) {
    const major = parseInt(pv, 10);
    if (major >= 13) return "Windows 11";
    if (major >= 1) return "Windows 10";
  }
  const nt = (ua.match(/Windows NT ([\d.]+)/) || [])[1];
  if (nt && nt !== "10.0" && WINDOWS_NT[nt]) return WINDOWS_NT[nt];
  return "Windows";
}

function macDevice(hints, gpu) {
  const chip = typeof gpu === "string" && gpu.match(/Apple (M\d+(?:\s+(?:Pro|Max|Ultra))?)/i);
  if (chip) return `Mac (Apple ${chip[1]})`;
  if (hints?.architecture === "arm" || (typeof gpu === "string" && /\bApple GPU\b/i.test(gpu))) {
    return "Mac (Apple Silicon)";
  }
  return "Mac";
}

function macSystem(ua, hints) {
  if (hints?.platformVersion) return `macOS ${hints.platformVersion}`;
  const raw = (ua.match(/Mac OS X (\d+[._]\d+(?:[._]\d+)?)/) || [])[1];
  // Modern browsers freeze Mac OS X at 10_15_7 for privacy; only show version if newer.
  if (raw) {
    const clean = raw.replaceAll("_", ".");
    if (clean !== "10.15.7") return `macOS ${clean}`;
  }
  return "macOS";
}

function linuxDistro(ua) {
  const distros = [
    ["Ubuntu", /\bUbuntu\b/i],
    ["Fedora", /\bFedora\b/i],
    ["Debian", /\bDebian\b/i],
    ["Arch Linux", /\bArch\b/],
    ["SteamOS", /\bSteamOS\b/i],
  ];
  for (const [name, re] of distros) {
    if (re.test(ua)) return name;
  }
  return "Linux";
}

// {device, system, browser, engine, inApp} from UA, screen, touch points and optional high-entropy hints/gpu/display.
export function identify({ userAgent: ua = "", touchPoints = 0, width = 0, height = 0, scale = 1, hints = null, gpu = "", brave = false, refreshRate = 0, safeAreaTop = 0 }) {
  const find = (pattern) => (ua.match(pattern) || [])[1] || "";
  const browser = browserName(find, ua, { hints, brave });
  const engine = engineName(ua);
  const inApp = inAppBrowser(ua);

  if (/Quest \d|OculusBrowser/.test(ua)) {
    const model = find(/(Quest \d[^\s;)]*)/) || "Meta Quest";
    return { device: model, system: "Horizon OS", browser, engine, inApp };
  }
  if (/PlayStation/.test(ua)) {
    return { device: find(/(PlayStation \d)/) || "PlayStation", system: "PlayStation", browser, engine, inApp };
  }
  if (/Xbox/.test(ua)) {
    return { device: "Xbox", system: "Xbox OS", browser, engine, inApp };
  }
  if (/Nintendo Switch/.test(ua)) {
    return { device: "Nintendo Switch", system: "Switch OS", browser, engine, inApp };
  }
  if (/iPhone|iPod/.test(ua)) {
    return { device: iphoneModel(width, height, scale, { refreshRate, safeAreaTop }) || "iPhone", system: iosVersion(find, "iOS"), browser, engine, inApp };
  }
  // iPads claim to be Macs, but no Mac has a touch screen.
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1)) {
    return { device: ipadModel(width, height, scale) || "iPad", system: iosVersion(find, "iPadOS"), browser, engine, inApp };
  }
  if (/Android/.test(ua)) {
    const uaModel = find(/Android [^;)]*; ([^;)]+?)(?: Build\/[^;)]*)?[;)]/);
    // Newer browsers send "K" in place of the model; UA-CH hints.model restores it when available.
    const hintModel = hints?.model?.trim() || "";
    const knownUa = uaModel && !["K", "Mobile", "Tablet"].includes(uaModel) && !uaModel.startsWith("rv:");
    const kind = /Mobile/.test(ua) ? "Android phone" : "Android tablet";
    const version = hints?.platformVersion || find(/Android ([\d.]+)/);
    return {
      device: hintModel || (knownUa ? uaModel : kind),
      system: `Android ${version}`.trim(),
      browser, engine, inApp,
    };
  }
  if (/Windows/.test(ua)) return { device: "Windows PC", system: windowsSystem(ua, hints), browser, engine, inApp };
  if (/Macintosh/.test(ua)) return { device: macDevice(hints, gpu), system: macSystem(ua, hints), browser, engine, inApp };
  if (/CrOS/.test(ua)) return { device: "Chromebook", system: "ChromeOS", browser, engine, inApp };
  if (/FreeBSD|OpenBSD/.test(ua)) {
    const bsd = /OpenBSD/.test(ua) ? "OpenBSD" : "FreeBSD";
    return { device: `${bsd} PC`, system: bsd, browser, engine, inApp };
  }
  if (/Linux/.test(ua)) return { device: "Linux PC", system: linuxDistro(ua), browser, engine, inApp };
  return { device: "Unknown device", system: "", browser, engine, inApp };
}

function iosVersion(find, name) {
  // From version 26 on, Safari keeps an old system version in its text, and its own version is the true one.
  const safari = find(/Version\/([\d.]+)/);
  const version = parseInt(safari, 10) >= 26 ? safari : find(/OS (\d+[\d_]*) like/).replaceAll("_", ".") || safari;
  return `${name} ${version}`.trim();
}

function trimVersion(version) {
  return version.replace(/(\.0)+$/, "");
}

function browserName(find, ua, { hints, brave } = {}) {
  if (brave) {
    const v = find(/(?:Chrome|CriOS)\/([\d.]+)/);
    return v ? `Brave ${trimVersion(v)}` : "Brave";
  }
  const known = [
    ["Vivaldi", /Vivaldi\/([\d.]+)/],
    ["Edge", /Edg(?:A|iOS)?\/([\d.]+)/],
    ["Samsung Internet", /SamsungBrowser\/([\d.]+)/],
    ["Opera", /(?:OPR|OPT)\/([\d.]+)/],
    ["Yandex", /YaBrowser\/([\d.]+)/],
    ["Whale", /Whale\/([\d.]+)/],
    ["DuckDuckGo", /DuckDuckGo\/([\d.]+)/],
    ["UC Browser", /UCBrowser\/([\d.]+)/],
    ["Silk", /Silk\/([\d.]+)/],
    ["Firefox", /(?:Firefox|FxiOS)\/([\d.]+)/],
    ["Chrome", /(?:Chrome|CriOS|HeadlessChrome)\/([\d.]+)/],
    ["Safari", /Version\/([\d.]+).*Safari/],
  ];
  for (const [name, pattern] of known) {
    const version = find(pattern);
    if (version) {
      // Upgrade frozen major-only Chrome version when fullVersionList is available.
      if (hints?.fullVersionList?.length) {
        const match = hints.fullVersionList.find((b) => b.brand.toLowerCase().includes(name.toLowerCase()) && b.version);
        if (match) return `${name} ${trimVersion(match.version)}`;
      }
      return `${name} ${trimVersion(version)}`;
    }
  }
  if (/\bSafari\//.test(ua) && !/Chrome|Chromium/.test(ua)) return "Safari";
  return "";
}
