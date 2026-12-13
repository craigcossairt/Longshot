import assert from "node:assert/strict";
import { it } from "node:test";
import { launchExtension, openPopup, setSettings } from "./harness.mjs";

it("the popup shows the saved pane behavior and sends overrides for just one full capture", async () => {
  const ext = await launchExtension();
  try {
    await setSettings(ext.worker, { captureOverflow: true, paneInPlace: true });
    const popup = await openPopup(ext);
    const mode = popup.getByRole("combobox", { name: /panes/i });
    assert.equal(await mode.count(), 1);
    await popup.waitForFunction(() => document.querySelector("option:checked").text.includes("Lengthen panes in place"));
    assert.equal(await mode.inputValue(), "full");
    await popup.evaluate(() => {
      // Only intercept the handoff. The worker and on-page picker have separate integration tests.
      window.requests = [];
      window.closes = 0;
      window.close = () => window.closes++;
      chrome.runtime.sendMessage = (message, respond) => {
        window.requests.push(message);
        window.respond = respond;
      };
    });
    async function send(button, expected, closes) {
      await popup.click(button);
      assert.equal(await mode.isDisabled(), true);
      assert.deepEqual(await popup.evaluate(() => window.requests.pop()), { type: "LONGSHOT_CAPTURE", mode: expected });
      assert.equal(await popup.evaluate(() => window.closes), closes);
      // Keep this popup around so we can test the other choices.
      await popup.evaluate(() => window.respond({ ok: false, error: "Test response" }));
      assert.equal(await mode.isEnabled(), true);
    }
    await send("#full", "full", 0);
    for (const choice of ["auto", "preserve", "all", "pick"]) {
      await mode.selectOption(choice);
      await send("#full", choice, choice === "pick" ? 1 : 0);
    }
    await mode.selectOption("all");
    await send("#visible", "visible", 1);
    await send("#region", "region", 2);
    const settings = await ext.worker.evaluate(() => chrome.storage.sync.get(null));
    assert.deepEqual(settings, { captureOverflow: true, paneInPlace: true });
    await setSettings(ext.worker, { captureOverflow: false });
    await popup.waitForFunction(() => document.querySelector('option[value="full"]').text.includes("Preserve layout"));
    await setSettings(ext.worker, { captureOverflow: true, paneInPlace: false });
    await popup.waitForFunction(() => document.querySelector('option[value="full"]').text.includes("Auto"));

    // A failed clipboard handoff should open that capture, even if another tab
    // has moved the current-record shortcut while the popup was still open.
    await popup.evaluate(() => {
      chrome.tabs.create = ({ url }) => { window.openedUrl = url; };
      document.getElementById("visible").click();
      window.respond({ ok: true, copyId: "missing record" });
    });
    await popup.waitForFunction(() => Boolean(window.openedUrl));
    assert.equal(await popup.evaluate(() => window.openedUrl), ext.extUrl("editor.html?id=missing%20record"));
  } finally {
    await ext.context.close();
  }
});

it("pane settings save immediately, retain disabled choices and isolate edits from other Settings tabs", async () => {
  const ext = await launchExtension();
  try {
    const page = await ext.context.newPage();
    await page.goto(ext.extUrl("options.html"));
    await page.waitForFunction(() => document.querySelector("#captureOverflow").checked);
    assert.equal(await page.locator("#paneInPlace").isChecked(), false);
    const immediate = await page.evaluate(() => {
      document.querySelector("#paneInPlace").click();
      return chrome.storage.sync.get(null);
    });
    assert.deepEqual(immediate, { paneInPlace: true });
    const overflow = page.getByRole("checkbox", { name: "Scroll overflow panes" });
    const lengthen = page.getByRole("checkbox", { name: "Lengthen panes in place" });
    await overflow.uncheck();
    assert.equal(await lengthen.isDisabled(), true);
    assert.equal(await lengthen.isChecked(), true);
    await overflow.check();
    assert.equal(await lengthen.isEnabled(), true);
    assert.equal(await lengthen.isChecked(), true);

    const other = await ext.context.newPage();
    await other.goto(ext.extUrl("options.html"));
    await other.waitForFunction(() => document.querySelector("#paneInPlace").checked);
    await lengthen.uncheck();
    await other.waitForFunction(() => !document.querySelector("#paneInPlace").checked);
    await setSettings(ext.worker, { downloadFolderLabel: "Pictures", quality: 0.75 });
    await other.evaluate(() => {
      for (const [key, value] of [["filenameTemplate", "Test-{date}"], ["maxWidth", "2000"]]) {
        const input = document.getElementById(key);
        input.value = value;
        input.dispatchEvent(new Event("input"));
      }
      document.querySelector("#includeUrlBar").click();
    });
    await other.waitForFunction(async () => (await chrome.storage.sync.get("maxWidth")).maxWidth === 2000);
    const stored = await ext.worker.evaluate(() => chrome.storage.sync.get(null));
    assert.deepEqual(stored, {
      captureOverflow: true,
      paneInPlace: false,
      downloadFolderLabel: "Pictures",
      quality: 0.75,
      filenameTemplate: "Test-{date}",
      maxWidth: 2000,
      includeUrlBar: true,
    });
  } finally {
    await ext.context.close();
  }
});
