// Reuse the recording tab even if the user has moved it to another window.
// Looking up our own extension contexts doesn't require access to tab URLs.
const url = chrome.runtime.getURL("recorder.html");

export async function openRecorder() {
  const [existing] = await chrome.runtime.getContexts?.({ contextTypes: ["TAB"], documentUrls: [url] }) || [];
  if (existing && existing.tabId >= 0) {
    try {
      await chrome.tabs.update(existing.tabId, { active: true });
      await chrome.windows.update(existing.windowId, { focused: true });
      return;
    } catch { /* The recorder tab was closed after the lookup. */ }
  }
  await chrome.tabs.create({ url });
}

for (const link of document.querySelectorAll('a[href="recorder.html"]')) {
  link.addEventListener("click", (event) => {
    event.preventDefault();
    void openRecorder().catch(() => location.assign(url));
  });
}
