import assert from "node:assert/strict";
import { test } from "node:test";
import { identify, iphoneModel } from "../static/device.js";

const IOS = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";

test("iPhone model from the screen, in either direction", () => {
  assert.match(iphoneModel(375, 667, 2), /SE \(2nd or 3rd gen\)/);
  assert.equal(iphoneModel(667, 375, 2), iphoneModel(375, 667, 2));
  assert.equal(iphoneModel(1, 2, 3), "");
});

const cases = [
  ["iPhone", { userAgent: IOS, width: 393, height: 852, scale: 3 }, [/iPhone 16, 15/, "iOS 17.5.1", "Safari 17.5"]],
  ["unknown iPhone", { userAgent: IOS, width: 1, height: 2, scale: 3 }, [/^iPhone$/, "iOS 17.5.1", "Safari 17.5"]],
  ["iOS 26 hides its version", { userAgent: IOS.replace("17_5_1", "18_6").replace("Version/17.5", "Version/26.1") }, [/iPhone/, "iOS 26.1", "Safari 26.1"]],
  ["Chrome on iPhone", { userAgent: IOS.replace("Version/17.5", "CriOS/140.0.1.2") }, [/iPhone/, "iOS 17.5.1", "Chrome 140.0.1.2"]],
  ["iPad that claims to be a Mac", { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15", touchPoints: 5 }, [/iPad/, "iPadOS 18.1", "Safari 18.1"]],
  ["Mac", { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15" }, [/^Mac$/, "macOS", "Safari 18.1"]],
  ["Android without a model", { userAgent: "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36" }, [/^Android phone$/, "Android 10", "Chrome 140"]],
  ["Android with a model", { userAgent: "Mozilla/5.0 (Linux; Android 13; SM-S911B Build/TP1A) AppleWebKit/537.36 SamsungBrowser/23.0 Chrome/115.0.0.0 Mobile Safari/537.36" }, [/^SM-S911B$/, "Android 13", "Samsung Internet 23"]],
  ["Firefox on Android", { userAgent: "Mozilla/5.0 (Android 14; Mobile; rv:130.0) Gecko/130.0 Firefox/130.0" }, [/^Android phone$/, "Android 14", "Firefox 130"]],
  ["Linux", { userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36" }, [/^Linux PC$/, "Linux", "Chrome 140"]],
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
