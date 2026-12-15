# Longshot extension privacy policy

Longshot takes screenshots and records your screen when you ask. Your
screenshots, videos, audio, page titles, addresses, notes and edits stay in
this browser profile unless you copy, export or share them. Longshot has
no account system, analytics or ads. It never uploads your captures to
the developer or a third party.

## What happens when you capture a page

Clicking the toolbar button or using the keyboard shortcut gives Longshot
temporary access to the active tab. Earlier unpacked versions requested
access to all sites and tabs.
Longshot does not monitor your browsing in the background.

Longshot reads the page layout, scrolls the requested areas, and combines
the visible pixels into your screenshot. Anything on the page, including
personal information or messages, can appear in the result. Longshot
saves the title, full page address, capture time, image dimensions and
capture status with the image so you can identify, search and reopen it.
Capture status can include the positions and identifiers of scrolling areas.
Addresses can contain private information, including query parameters.

## What happens when you record

Each time you start a recording, Chrome asks you to select a tab, window
or screen. Longshot records the visible content of that source, which can
include your pointer, scrolling, typed text, notifications, personal
information and conversations. Only share content you have permission to
record. Longshot does not separately log keystrokes or track activity
outside your captures.

Tab or system audio and the microphone are both off by default. Longshot
records shared sound only when you request it and the browser provides it.
If you enable the microphone, Longshot requests microphone access for
narration. Voices and other nearby sounds can be recorded. Chrome may
remember the microphone permission, but you must choose the microphone
again for each recording. You can change permissions in browser settings.

Pausing the recording leaves sharing active. Stop recording in Longshot
or stop sharing in Chrome to release the source and microphone.

## What is stored and how to remove it

- **Files → Screenshots** keeps up to 50 recent screenshots in this browser's IndexedDB,
  including thumbnails, editable originals, annotations, images you add
  and notes. This also applies when you skip the editor. As new captures
  are saved, the least recently updated ones drop out. The shortcut in
  local extension storage holds only the latest capture ID.
- **Files → Recordings** saves video and optional audio in pieces in a
  separate local IndexedDB database for playback and download. Each entry
  includes the type of source, date, duration, dimensions, size, audio
  choices and recording status. Longshot does not look up a recording's tab
  title or address. An interrupted recording can leave a partial video.
  Recordings have no automatic expiration. Select a recording and choose
  **Delete** to remove it and its stored pieces. Deleting a recording
  does not delete a WebM file you downloaded.
- **Redaction** covers pixels in copies and exports. The editable original
  remains in Files so you can move or undo the redaction. To remove the
  saved original and its edits, select the capture in Files and delete it.
  A local ID prevents an open editor from re-saving a deleted capture.
  Close any open copies. Downloads, clipboard contents and files you
  exported separately are outside Longshot's history.
- **Settings** uses Chrome's extension sync storage. If you enable browser
  sync, Chrome may sync preferences such as your filename template,
  download subfolder or folder label via your Google account. Screenshots,
  recordings, capture history and notes are never placed in sync storage. Permission to
  write to a folder you choose is stored locally. Resetting settings clears
  that folder selection and restores the default preferences.

## Copies, exports and external links

You can copy an image to the clipboard or save a file, including automatically
if you enable that option. Longshot uses the clipboard for writing only.
Depending on your choices, filenames or images can include titles or page
addresses. Multi-image copies include titles and notes. An exported bundle
includes an index with page details, links and notes. Check these before
sharing. Your operating system or a service you use may sync clipboard
contents or files saved to a synced folder.

Other people who use your browser profile may be able to see your saved
captures. Removing the extension removes its local library. Save any files
you want to keep before uninstalling.

Opening a source page or a GitHub link takes you to that site. Feedback
opens a blank [GitHub issue](https://github.com/craigcossairt/Longshot/issues/new).
Longshot does not attach a screenshot, URL or message. Anything you post
there is public and associated with your GitHub account. Please leave out
private information.

## Limited Use

Longshot's use of information received from Google APIs complies with the
[Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/limited-use),
including its Limited Use requirements. Longshot uses this information only
to create, edit, play, organize and export the screenshots and recordings
you request. The developer does not sell it, share it with advertisers,
use it for credit decisions or read your captures.

For privacy questions, use the developer contact on the Chrome Web Store
listing. You can also [report a security issue privately on GitHub](https://github.com/craigcossairt/Longshot/security/advisories/new).
