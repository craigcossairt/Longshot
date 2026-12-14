# Privacy

Longshot is built to keep captures local.

- Screenshots, annotations, and history are stored in the browser's IndexedDB.
  The shortcut to the latest capture in `chrome.storage.local` holds its ID.
  Longshot removes duplicate image data left by older versions on startup.
  Deleting a capture from Files removes its local record. Copies you have
  downloaded, exported, or placed on the clipboard are separate.
- Capture uses the tab you clicked. The extension does not read other sites in
  the background.
- The extension asks for access to all sites (`<all_urls>`) and tabs so it can
  capture whatever page you are on, including frames and scrolling panes inside
  it. It only reads a page after you start a capture on it (toolbar, menu, or
  shortcut). When the editor is skipped and the capture goes to the clipboard,
  Longshot writes the image from that same tab.
- Optional download folders you pick stay on this computer via the File System
  Access API.
- Feedback opens a blank issue on GitHub. Longshot does not attach a capture,
  page address, or message. Anything you choose to post there is public and
  associated with your GitHub account.
- There are no accounts, analytics pixels, or ad networks.
