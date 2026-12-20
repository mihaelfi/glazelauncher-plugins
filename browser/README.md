# GlazeLauncher browser extension (Edge and Chrome)

Lists **every open tab** of the browser in [GlazeLauncher](https://github.com/mihaelfi/glazewm-additions), with its URL,
and keeps a **picture of each tab you look at**, so the launcher's preview can show a background tab instead of its
window's tab in front.

- **Open tabs** in the launcher's Tabs scope (`^`) and its Browser tabs section in All, where the launcher's own tab rows
  are: every tab of every normal window, most recently used first; matched by title and URL.
  Enter switches to the tab (the launcher then focuses its window, switching workspace); Ctrl+W closes it; Copy URL.
  While the extension is connected, the launcher leaves out its own Browser tabs rows for this browser (which only knew
  each window's active tab's URL). A launcher that doesn't know the protocol's `scope` field shows them under their own
  "Open tabs" chip instead.
- **Tab pictures:** when a tab is in front in the focused browser window and has loaded, it gets a small picture
  (480 px wide JPEG), again every 30 s while it stays in view. Pictures are kept **in the browser's memory only**, at
  most 200 tabs or 20 MB (least recently used out first), dropped with their tab or when the page changes, never taken
  in private windows, of the browser's own pages, or of sites on the "never" list.
- **Picture on hover** (off by default, in the extension's options): when a background tab's row stays selected in the
  launcher for half a second and it has no picture yet, the extension switches to that tab for a moment, takes its
  picture and switches back. Only when the browser window is on screen: a browser window on another GlazeWM workspace is
  hidden (cloaked), and the browser can't draw a tab there. You'll see the tab flicker. Skipped for sleeping tabs, tabs
  playing sound, and sites on a skip list (by default mail, chat and meeting sites, where opening a tab can mark
  something as read). It changes the browser's last-used tab order.
- **Capabilities** (the launcher's protocol additions of 2026-12-12; a launcher without them ignores them, version 0.2.0):
  each tab carries this browser profile's **profile key** (a random value made once and kept in the profile's own
  extension storage; it says nothing about the profile, only which tabs share one), so the launcher can tell the same
  page in two profiles apart; when you switch to a tab, or come back to the browser, the extension sends
  `item/activated` with the tab's id (never for incognito tabs or the hover switch; `launcher` when the launcher asked
  for it); and Switch to tab answers `{"outcome":"focused"}`. Each is used only when the launcher agrees to it.

## How it connects

An extension can't open the launcher's pipe, so the browser starts a **native messaging host**: `GlazeBrowserHost.exe`, a
small relay to the plugin pipe that ships with the launcher (see "Browser extension relay" in the protocol). The extension
is the plugin. The browser keeps the host running while the extension is open, so it runs from a copy of its own in
`%LOCALAPPDATA%\GlazeLauncher\browser-host\`, never from the launcher's folder, which stays free for updates; the launcher
refreshes that copy at each start.

```mermaid
flowchart LR
  E["Extension (service worker)"] -- "native messaging" --> R["GlazeBrowserHost.exe (relay)"]
  R -- "\\.\pipe\GlazeLauncher.Plugins" --> L["GlazeLauncher"]
```

## Install

Version 0.3.1 adds the extension's icon (the launcher's tile) in the toolbar and on `edge://extensions`; clicking the
toolbar button opens the options. Same ID as 0.3.0, so an unpacked copy only needs **Reload**.

Version 0.3.0 has a new signing identity. When migrating an unpacked profile, record its
settings and the previous extension folder. Disable the 0.2.0 copy, register the updated host
and load the new folder. Verify tab search and activation before removing the old copy.
Repeat for each profile. Managed installations need the new ID approved by IT.
The public key travels with the source. Keep signing keys off installer media.

The offline installer in glazewm-additions installs it. By hand:

1. Register the host for your user (no administrator rights):
   `.\Register-Host.ps1 -HostExe "$env:USERPROFILE\.glzr\launcher\GlazeBrowserHost.exe"` (it copies the host to
   `browser-host\` and registers the copy).
2. In Edge open `edge://extensions` (Chrome: `chrome://extensions`), switch on **Developer mode**, choose **Load
   unpacked** and pick the `extension` folder. Its ID is `lhenimkiipbjidggiclmannedelekbgd` (pinned by the public key in
   `manifest.json`; the host only accepts that ID).
3. Developer mode must stay on: Chrome switches unpacked extensions off without it. Edge asks at each start whether to
   turn developer-mode extensions off; answer no (keep them).

Remove: remove the extension in the browser, then `.\Register-Host.ps1 -Unregister`.

The extension's log is the service worker's console (`edge://extensions` › GlazeLauncher › "service worker").

## Develop and test

Plain JavaScript modules, no build and no packages. The logic is in `extension/lib/` with browser APIs passed in, so it
runs under Node's test runner (Node 20 or later):

```
npm test
```

`background.js` wires it to the `chrome.*` APIs; `options.html` is the options page. `icons/` holds the 16–128 px
icons, the launcher's tile (drawn like the launcher's tray icon, `TrayIcon.RenderPng`). After changing a file, reload the
extension in `edge://extensions`.

## Permissions

`tabs` (titles and URLs), `nativeMessaging` (the launcher), `storage` (the options), `alarms` (reconnecting after the
browser stops the service worker), and access to all sites, which `captureVisibleTab` needs. Not enabled in private
windows.
