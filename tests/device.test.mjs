import assert from "node:assert/strict";
import { test } from "node:test";
import { aspectRatioLabel, engineName, identify, inAppBrowser, ipadModel, iphoneModel, jsEngineName } from "../static/device.js";
import { computeFingerprint, extractEui64Mac, fastHash, OPT_IN_PROBES, probeInjectedTools, probeMathFingerprint, runAllOptInProbes } from "../static/probes.js";

const IOS = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";

test("iPhone model from the screen, in either direction", () => {
  assert.match(iphoneModel(375, 667, 2), /SE \(2nd or 3rd gen\)/);
  assert.equal(iphoneModel(667, 375, 2), iphoneModel(375, 667, 2));
  assert.equal(iphoneModel(1, 2, 3), "");
  assert.match(iphoneModel(393, 852, 3, { refreshRate: 120 }), /15 Pro or 14 Pro \(120 Hz\)/);
  // A Pro in Low Power Mode also reports 60 Hz, so it must stay in the list.
  assert.match(iphoneModel(393, 852, 3, { refreshRate: 60 }), /16.*15 Pro.*14 Pro/);
  assert.match(iphoneModel(390, 844, 3, { refreshRate: 60 }), /13 Pro/);
  assert.match(iphoneModel(320, 693, 3), /Display Zoom/);
});

test("JS engine, also where Safari and Firefox have captureStackTrace", () => {
  assert.equal(jsEngineName({ userAgent: IOS, vendor: "Apple Computer, Inc.", capturesStack: true }), "JavaScriptCore");
  assert.equal(jsEngineName({ userAgent: "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0", capturesStack: true }), "SpiderMonkey");
  assert.equal(jsEngineName({ userAgent: "Chrome/140.0.0.0 Safari/537.36", vendor: "Google Inc.", capturesStack: true }), "V8");
});

test("aspect ratio labels", () => {
  assert.equal(aspectRatioLabel(1920, 1080), "16:9");
  assert.equal(aspectRatioLabel(1440, 900), "16:10");
  assert.equal(aspectRatioLabel(393, 852), "19.5:9");
  assert.equal(aspectRatioLabel(3440, 1440), "21:9");
});

test("iPad model from the screen, in either direction", () => {
  assert.match(ipadModel(744, 1133, 2), /iPad mini/);
  assert.equal(ipadModel(1133, 744, 2), ipadModel(744, 1133, 2));
  assert.match(ipadModel(1032, 1376, 2), /13" \(M4\)/);
  assert.equal(ipadModel(1, 2, 2), "");
});

test("fastHash and math fingerprint are deterministic", () => {
  assert.equal(fastHash("abc"), fastHash("abc"));
  assert.notEqual(fastHash("abc"), fastHash("abd"));
  assert.match(fastHash("abc"), /^[0-9a-f]{16}$/);
  assert.match(probeMathFingerprint(), /^[0-9a-f]{12}$/);
  assert.equal(probeMathFingerprint(), probeMathFingerprint());
});

test("extractEui64Mac decodes embedded MAC from IPv6 EUI-64 addresses", () => {
  assert.equal(extractEui64Mac("2001:db8::21a:2bff:fe3c:4d5e"), "00:1a:2b:3c:4d:5e");
  assert.equal(extractEui64Mac("fe80::a8bb:ccff:fedd:eeff%eth0"), "aa:bb:cc:dd:ee:ff");
  assert.equal(extractEui64Mac("2606:4700::1"), "");
  assert.equal(extractEui64Mac("192.168.1.1"), "");
  assert.equal(extractEui64Mac("::200:ff:fe00:0"), "");
});

test("computeFingerprint returns stable hardwareId, exposure level and topFactors", () => {
  const s = { width: 1440, height: 900, scale: 2 };
  const fp1 = computeFingerprint({ webgl: { renderer: "Apple M3", renderHash: "abc123" }, audio: { hash: "aud1" }, fonts: { count: 35, hash: "fnt1" } }, s);
  const fp2 = computeFingerprint({ webgl: { renderer: "Apple M3", renderHash: "abc123" }, audio: { hash: "aud1" }, fonts: { count: 12, hash: "different" }, canvas: { hash: "noise", randomized: true } }, s);
  assert.match(fp1.hardwareId, /^[0-9a-f]{12}$/);
  assert.equal(fp1.hardwareId, fp2.hardwareId); // survives canvas/font changes
  assert.notEqual(fp1.id, fp2.id);
  assert.ok(fp1.pct > 0 && fp1.pct <= 100);
  assert.ok(["Low", "Moderate", "High", "Extreme"].includes(fp1.level));
  assert.ok(fp1.topFactors.length > 0 && fp1.topFactors.length <= 3);
  assert.equal(typeof probeInjectedTools(), "string");
});

test("runAllOptInProbes resolves every probe cleanly without throwing", async () => {
  const seen = [];
  const results = await runAllOptInProbes((id, res) => {
    seen.push(id);
    assert.equal(typeof res.ok, "boolean");
    assert.equal(typeof res.text, "string");
  });
  assert.equal(seen.length, OPT_IN_PROBES.length);
  assert.equal(Object.keys(results).length, OPT_IN_PROBES.length);
});

test("engine and in-app browser detection", () => {
  assert.equal(engineName(IOS), "WebKit");
  assert.equal(engineName("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36"), "Blink");
  assert.equal(engineName("Mozilla/5.0 (Android 14; Mobile; rv:130.0) Gecko/130.0 Firefox/130.0"), "Gecko");
  assert.equal(inAppBrowser("Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) Instagram 340.0"), "Instagram");
  assert.equal(inAppBrowser("Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 Chrome/130.0"), "Android WebView");
  assert.equal(inAppBrowser(IOS), "");
});

const cases = [
  ["iPhone", { userAgent: IOS, width: 393, height: 852, scale: 3 }, [/iPhone 16, 15/, "iOS 17.5.1", "Safari 17.5"]],
  ["unknown iPhone", { userAgent: IOS, width: 1, height: 2, scale: 3 }, [/^iPhone$/, "iOS 17.5.1", "Safari 17.5"]],
  ["iOS 26 hides its version", { userAgent: IOS.replace("17_5_1", "18_6").replace("Version/17.5", "Version/26.1") }, [/iPhone/, "iOS 26.1", "Safari 26.1"]],
  ["Chrome on iPhone", { userAgent: IOS.replace("Version/17.5", "CriOS/140.0.1.2") }, [/iPhone/, "iOS 17.5.1", "Chrome 140.0.1.2"]],
  ["iPad that claims to be a Mac", { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15", touchPoints: 5 }, [/iPad/, "iPadOS 18.1", "Safari 18.1"]],
  ["iPad Pro M4 identified by screen", { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.1 Safari/605.1.15", touchPoints: 5, width: 834, height: 1210, scale: 2 }, [/iPad Pro 11" \(M4\)/, "iPadOS 18.1", "Safari 18.1"]],
  ["Mac", { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15" }, [/^Mac$/, "macOS", "Safari 18.1"]],
  ["Apple Silicon Mac via GPU", { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36", gpu: "ANGLE (Apple, Apple M3 Pro, OpenGL 4.1)", hints: { platformVersion: "15.2.0", architecture: "arm" } }, [/Apple M3 Pro/, "macOS 15.2.0", "Chrome 140"]],
  ["Windows 11 via UA-CH", { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36", hints: { platformVersion: "15.0.0" } }, [/^Windows PC$/, "Windows 11", "Chrome 140"]],
  ["Windows 10 via UA-CH", { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36", hints: { platformVersion: "10.0.0" } }, [/^Windows PC$/, "Windows 10", "Chrome 140"]],
  ["Brave browser", { userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36", brave: true }, [/^Linux PC$/, "Linux", "Brave 140"]],
  ["Android without a model", { userAgent: "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36" }, [/^Android phone$/, "Android 10", "Chrome 140"]],
  ["Android with UA-CH model", { userAgent: "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 Chrome/140.0.0.0 Mobile Safari/537.36", hints: { model: "Pixel 9 Pro", platformVersion: "15" } }, [/^Pixel 9 Pro$/, "Android 15", "Chrome 140"]],
  ["Android with a model", { userAgent: "Mozilla/5.0 (Linux; Android 13; SM-S911B Build/TP1A) AppleWebKit/537.36 SamsungBrowser/23.0 Chrome/115.0.0.0 Mobile Safari/537.36" }, [/^SM-S911B$/, "Android 13", "Samsung Internet 23"]],
  ["Firefox on Android", { userAgent: "Mozilla/5.0 (Android 14; Mobile; rv:130.0) Gecko/130.0 Firefox/130.0" }, [/^Android phone$/, "Android 14", "Firefox 130"]],
  ["Linux", { userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36" }, [/^Linux PC$/, "Linux", "Chrome 140"]],
  ["Meta Quest", { userAgent: "Mozilla/5.0 (X11; Linux x86_64; Quest 3) AppleWebKit/537.36 OculusBrowser/34.0 Chrome/126.0.0.0 Mobile VR Safari/537.36" }, [/^Quest 3$/, "Horizon OS", "Chrome 126"]],
  ["nothing", { userAgent: "" }, [/Unknown/, "", ""]],
];
for (const [name, input, [device, system, browser]] of cases) {
  test(name, () => {
    const got = identify(input);
    assert.match(got.device, device);
    assert.equal(got.system, system);
    assert.equal(got.browser, browser);
  });
}
