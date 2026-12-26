// Works out the device from what a browser gives away. No page or network access, so it is easy to test.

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
};

export function iphoneModel(width, height, scale) {
  const [short, long] = [width, height].sort((a, b) => a - b);
  return IPHONES[`${short}x${long}@${scale}`] || "";
}

// {device, system, browser} from the user agent text, touch points and screen.
export function identify({ userAgent: ua, touchPoints = 0, width = 0, height = 0, scale = 1 }) {
  const find = (pattern) => (ua.match(pattern) || [])[1] || "";
  const browser = browserName(find);

  if (/iPhone|iPod/.test(ua)) {
    return { device: iphoneModel(width, height, scale) || "iPhone", system: iosVersion(find, "iOS"), browser };
  }
  // iPads claim to be Macs, but no Mac has a touch screen.
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1)) {
    return { device: "iPad", system: iosVersion(find, "iPadOS"), browser };
  }
  if (/Android/.test(ua)) {
    const model = find(/Android [^;)]*; ([^;)]+?)(?: Build\/[^;)]*)?[;)]/);
    // Newer browsers send "K" in place of the model.
    const known = model && !["K", "Mobile", "Tablet"].includes(model) && !model.startsWith("rv:");
    const kind = /Mobile/.test(ua) ? "Android phone" : "Android tablet";
    return { device: known ? model : kind, system: `Android ${find(/Android ([\d.]+)/)}`.trim(), browser };
  }
  if (/Windows/.test(ua)) return { device: "Windows PC", system: "Windows", browser };
  if (/Macintosh/.test(ua)) return { device: "Mac", system: "macOS", browser };
  if (/CrOS/.test(ua)) return { device: "Chromebook", system: "ChromeOS", browser };
  if (/Linux/.test(ua)) return { device: "Linux PC", system: "Linux", browser };
  return { device: "Unknown device", system: "", browser };
}

function iosVersion(find, name) {
  // From version 26 on, Safari keeps an old system version in its text, and its own version is the true one.
  const safari = find(/Version\/([\d.]+)/);
  const version = parseInt(safari) >= 26 ? safari : find(/OS (\d+[\d_]*) like/).replaceAll("_", ".") || safari;
  return `${name} ${version}`.trim();
}

function browserName(find) {
  const known = [
    ["Edge", /Edg(?:A|iOS)?\/([\d.]+)/], ["Samsung Internet", /SamsungBrowser\/([\d.]+)/],
    ["Opera", /(?:OPR|OPT)\/([\d.]+)/], ["Firefox", /(?:Firefox|FxiOS)\/([\d.]+)/],
    ["Chrome", /(?:Chrome|CriOS|HeadlessChrome)\/([\d.]+)/], ["Safari", /Version\/([\d.]+).*Safari/],
  ];
  for (const [name, pattern] of known) {
    const version = find(pattern);
    if (version) return `${name} ${version.replace(/(\.0)+$/, "")}`;
  }
  return "";
}
