# Longshot extension privacy policy

Longshot takes screenshots when you ask. Your screenshots, page titles,
addresses, notes and edits stay in this browser profile unless you copy,
export or share them. Longshot has no account system, analytics or ads.
It never uploads your captures to the developer or a third party.

## What happens when you capture a page

Starting with version 1.10.2, clicking the toolbar button or using the
keyboard shortcut gives Longshot temporary access to the active tab.
Earlier unpacked versions requested access to all sites and tabs.
Longshot does not monitor your browsing in the background.

Longshot reads the page layout, scrolls the requested areas, and combines
the visible pixels into your screenshot. Anything on the page, including
personal information or messages, can appear in the result. Longshot
saves the title, full page address, capture time, image dimensions and
capture status with the image so you can identify, search and reopen it.
Addresses can contain private information, including query parameters.

## What is stored and how to remove it

- **Files** keeps up to 50 recent captures in this browser's IndexedDB,
  including thumbnails, editable originals, annotations, images you add
  and notes. This also applies when you skip the editor. As new captures
  are saved, the least recently updated ones drop out. The shortcut in
  local extension storage holds only the latest capture ID.
- **Redaction** covers pixels in copies and exports. The editable original
  remains in Files so you can move or undo the redaction. To remove the
  saved original and its edits, select the capture in Files and delete it.
  A local ID prevents an open editor from re-saving a deleted capture.
  Close any open copies. Downloads, clipboard contents and files you
  exported separately are outside Longshot's history.
- **Settings** uses Chrome's extension sync storage. If you enable browser
  sync, Chrome may sync preferences such as your filename template,
  download subfolder or folder label via your Google account. Screenshots,
  capture history and notes are never placed in sync storage. Permission to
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

Opening a source page or a GitHub link takes you to that site. Feedback
opens a blank [GitHub issue](https://github.com/craigcossairt/Longshot/issues/new).
Longshot does not attach a screenshot, URL or message. Anything you post
there is public and associated with your GitHub account. Please leave out
private information.

## Limited Use

Longshot's use of information received from Google APIs complies with the
[Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/limited-use),
including its Limited Use requirements. Longshot uses this information only
to capture, edit, organize and export the screenshots you request. The
developer does not sell it, share it with advertisers, use it for credit
decisions or read your captures.

For privacy questions, use the developer contact on the Chrome Web Store
listing. You can also [report a security issue privately on GitHub](https://github.com/craigcossairt/Longshot/security/advisories/new).
