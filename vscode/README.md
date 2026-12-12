# GlazeLauncher for VS Code

A VS Code extension that is a [GlazeLauncher plugin](https://github.com/mihaelfi/glazewm-additions/blob/main/docs/plugins.md)
(protocol version 1). It lets the launcher search:

- **Open tabs** in every VS Code window: chip *VS Code*, prefix `{`, a section in All.
- **Recent folders and workspaces**, the same list as File › Open Recent: chip *VS Code recent*, a section in All.

It has no runtime dependencies: only Node's `net` module and the VS Code API.

## What you can do with a result

| Result | Enter | Other actions (Ctrl+K) |
|---|---|---|
| Tab | **Focus tab**: switches to its VS Code window (on its GlazeWM workspace) and its tab | **Close tab** (Ctrl+W, the launcher stays open), **Open file location** (Ctrl+Enter), **Open shell in its folder**, **Copy path** |
| Recent folder | **Open in VS Code**: a new window, or the window that already has it open | the launcher's folder actions: Open, Open file location, Open shell here, Copy path, → to browse |
| Recent workspace (`.code-workspace`) | **Open in VS Code** | Open file location, Open shell in its folder, Copy path |

- A tab shows its folder (relative to the workspace), `●` when it has unsaved changes, and `group N` when the window is
  split. Tabs that aren't files (untitled, settings, diffs of other schemes, webviews, terminals) have no file actions.
- Close tab refuses a tab with unsaved changes ("close it in VS Code") rather than raise VS Code's save prompt behind the
  launcher.
- Remote folders (SSH, WSL, containers) in the recent list have only Open in VS Code.

## How it works

- Each VS Code window runs its own copy of the extension, and each connects to the launcher's plugin pipe
  `\\.\pipe\GlazeLauncher.Plugins` as one **instance** named by its folder. The launcher merges the instances' tabs and
  shows each recent folder once (the recent search is `shared`).
- Tabs are **pushed**: after connecting and after tab changes, coalesced to one message per 150 ms, and only when the list
  actually changed. The recent list is pushed when the launcher opens (`refreshOnOpen`) and when the window gets focus.
- Each tab carries a window reference, which gives its row the window's workspace chip and lets the launcher focus
  the right window:

  ```json
  { "process": "Code.exe", "titleContains": "app - ", "titleSegment": "app", "titleSeparator": " - " }
  ```

  VS Code's title (`window.title`, by default `<editor> - <folder> - Visual Studio Code`) has the folder name as one
  whole part between separators, with or without an editor open. `titleSegment` asks the launcher to match that whole
  part, so a window on `app` isn't confused with one on `my-app`. A launcher that doesn't know `titleSegment` (protocol
  additions before it) uses `titleContains` alone, which matches by substring and can confuse those two.
  - A custom `window.title` that puts the folder inside a larger part (`[${rootName}]`) gets `titleContains` only.
  - A `window.title` without `${rootName}`, or a window with no folder, gets no reference: Focus tab still activates the
    tab inside VS Code, but the launcher can't bring the window forward.
  - Still ambiguous: two windows on folders with the same name (`C:\a\app` and `C:\b\app`), or a window whose active
    editor is called exactly like another window's folder.
- **When the launcher isn't running** the extension retries quietly: after 1 s, doubling to 30 s, and from 1 s again
  after a connection ends. It never shows a notification; what it does is in the *GlazeLauncher* output channel
  (command **GlazeLauncher: Show log**).
- When the plugin is switched off in the launcher's Settings › Search, the extension stops watching tabs until it's
  switched on again.
- **Capabilities** (launcher protocol additions of 2026-12-12; a launcher without them simply ignores them): the
  extension offers `identity` (each tab's `path` is the file's exact full path), `project` (the window's local workspace
  folders, updated with `project/set` when they change), `activeItem` (an `item/activated` notification with the tab's
  id when the tab in front changes, or the window gets the focus back, while the window has the focus; `cause` is
  `launcher` for the tab the launcher just asked to focus) and `focusAck` (Focus tab answers `{"outcome":"focused"}`).
  Each is used only when the launcher's `initialize` reply agrees to it. Nothing about a tab's contents is sent.

### The recent list

The list comes from VS Code's internal command `_workbench.getRecentlyOpened`, the one File › Open Recent uses. It is
not part of the public API, but has been stable for years and many extensions rely on it; it needs no extra packages.
The alternative, reading VS Code's `state.vscdb`, would need an SQLite library (a native dependency) and depends on the
database's internal layout, so it isn't used. If the command ever stops working, the recent search is simply empty and
the output channel says why. Untitled multi-root workspaces are left out (they can't be opened by path).

## Build and test

Needs Node.js 22 or later (for `node --test` with a glob).

```powershell
cd vscode
npm ci
npm test        # compiles with tsc, then runs the node:test tests in out/test
```

The tests cover the declaration (checked against the protocol's rules), the mapping of tabs and recent entries to items,
the debounce, and the pipe client against a stand-in launcher host on a test pipe (handshake, split lines, CRLF and BOM,
requests and errors, `setEnabled`, `exit`, reconnecting, and the back-off timings).

The development dependencies (`typescript`, `@types/vscode`, `@types/node`, and `@vscode/vsce` for packaging) are pinned
to exact versions. `npm ci` installs them from the committed `package-lock.json`.

## Install

### From a .vsix

```powershell
cd vscode
npm ci
npx @vscode/vsce package          # builds glazelauncher-<version>.vsix (runs tsc through vscode:prepublish)
code --install-extension (Get-Item glazelauncher-*.vsix).FullName --force
```

Then reload each open VS Code window (**Developer: Reload Window**), or restart VS Code.

Copying the folder into `%USERPROFILE%\.vscode\extensions\` by hand isn't enough: current VS Code versions only load
extensions registered in that folder's `extensions.json`, which `--install-extension` writes. Without `vsce`, a .vsix
can be built as a plain zip of `extension.vsixmanifest`, `[Content_Types].xml` and `extension/` (the files `vsce`
would include: `package.json`, `README.md`, `CHANGELOG.md`, `LICENSE.txt`, `out/src/*.js`).

### Checking it

In the launcher, type `{` and part of a file name that's open in VS Code. The launcher's `plugins` pipe command writes
every plugin's state and item counts to `launcher.log`, and Settings › Search shows `connected · N instances`.

## Uninstall

Uninstall *GlazeLauncher* in VS Code's Extensions view (or delete the folder copied above). The launcher drops the
plugin's results as soon as the windows disconnect.
