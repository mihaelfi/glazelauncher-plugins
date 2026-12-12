# Adapters for other editors and terminals: decision record (roadmap W8)

GlazeLauncher's plugin protocol (the launcher's `docs/plugins.md`) lets an app tell the launcher about its open items
and, with the 2026-12-12 capabilities, which item is in front (`activeItem`), how a focus request ended (`focusAck`),
exact paths and pages (`identity`) and its folders (`project`). The launcher works with every adapter absent: without one,
an app's windows are ordinary window rows, which already switch, move and close. This file records, per app, whether an
adapter is worth building and how, before any code. **Nothing here is built.** Each "next step" is a separate task.

Status of the evidence: VS Code is the reference adapter in this repository (`vscode/`, 0.2.0, tested with its own suite
and against the launcher's fixtures). For the others this is desk research on their documented extension APIs; the
versions installed on the PC this was written on (Visual Studio Professional 2026 18.3, Rider 2026.1.2, Windows Terminal
1.25) were not driven by any prototype.

## What every adapter must respect

- Read-only first: titles, paths and item ids. Never buffer contents, terminal commands, scrollback, environment values or
  anything typed.
- Exact or nothing: an item whose window can't be told apart from another gets no window reference, and a focus that can't
  be confirmed answers `unknown`, so the launcher falls back to the window row.
- No polling and no background scraping: the app's own events, or a read when the launcher asks.
- Opt-in, installed by hand, removable; the launcher keeps working without it.
- Disconnected or not running: the launcher's rows for it disappear; nothing is reopened.

## Decision table

| App | Feasible | How | Items | Window identity | Focus ack | Privacy notes | Decision |
|---|---|---|---|---|---|---|---|
| VS Code (and forks that load a VSIX: Insiders, VSCodium, Cursor) | Yes, built | Extension in the extension host, named pipe | Tabs (path, untitled), recent folders | Process + window title segment (folder name); no `hwnd` | Yes (`focused`) | Paths and tab labels only | **Reference.** Forks: try the same `.vsix`; the process name comes from the running exe |
| Visual Studio 2022/2026 | Yes | A VSIX (in-process `AsyncPackage`) preferred; out-of-process DTE through the Running Object Table as a fallback | Open documents (`IVsRunningDocumentTable`, path), the solution path (`project`) | `DTE.MainWindow.HWnd`: the exact `hwnd` | Yes: `Document.Activate()`, then report | Document paths only, never the text buffer | **Build second**, as a VSIX, after VS Code's activation path is checked live |
| JetBrains Rider (IntelliJ, PyCharm, CLion: one platform) | Yes | An IntelliJ Platform plugin (Kotlin) that opens `\\.\pipe\GlazeLauncher.Plugins` as a file | Open editors (`FileEditorManager`), project base path (`project`) | The IDE frame's title segment, or its native handle if the platform version exposes it (verify) | Yes: `openFile(…, focus = true)`, then report | Paths only | **Build third**: one plugin for every JetBrains IDE; needs Gradle and the platform SDK in its own folder |
| Windows Terminal | Partly | No API lists tabs. UI Automation exposes the tab strip (names = tab titles) on demand; `wt.exe -w <id> focus-tab -t <index>` selects one | Tabs by index and title only | The window's `hwnd`; tabs have no stable id (indexes move, titles change with every command) | Index-based select can't be confirmed as the same tab: `unknown` | **Titles often contain the running command or a path**: off by default, never stored or logged | **Window only for now.** Maybe later: an on-demand tab list in `#` over a terminal window, without exact return (W4) |
| Classic consoles (PowerShell, cmd, Developer PowerShell) | No adapter | One item per window: the window | n/a | `hwnd` | n/a | n/a | **Window rows are enough** |
| Notepad++ | Possible | A C++ plugin DLL | Open files | `hwnd` | Yes | Paths only | **Not now** (little demand, native code) |
| Office (Word, Excel, PowerPoint) | Possible | COM through the Running Object Table from a stdio plugin | Open documents | Each document window's `hwnd` | Yes (`Activate`) | A document's name may be sensitive | **Later, opt-in**: useful for exact return (W4), but COM calls into a busy Office block |
| File Explorer | Built in | The launcher reads Explorer tabs itself | Folders and tabs | `hwnd` | Built in | Paths | **Done in the launcher** |

## Per app

### VS Code (reference)

- Tested: the extension's own suite (connection, protocol, capabilities) and the launcher's plugin fixtures (`identity`,
  `project`, an editor tab as an open destination). Live use with the launcher needs 0.2.0 installed.
- Events: `tabGroups` changes and window focus (activation); workspace folder changes (`project/set`).
- Limits: two windows on folders with the same name can't be told apart by title; VS Code doesn't expose its `hwnd`.

### Visual Studio

- Sources: `IVsRunningDocumentTable` (open documents), `IVsMonitorSelection` or `DTE.Events.WindowEvents.WindowActivated`
  (the document in front), `DTE.Solution.FullName` (`project`), `DTE.MainWindow.HWnd` (the exact window).
- Out-of-process DTE (a stdio plugin that finds `!VisualStudio.DTE.<version>:<pid>` in the ROT) needs nothing installed into
  Visual Studio, but it needs an `IMessageFilter` for "call rejected" while VS is busy, can't reach an elevated VS from the
  non-elevated launcher, and depends on a version-specific ProgID. A VSIX avoids all three.
- Startup: the package loads in the background (`AllowsBackgroundLoading`), connects to the pipe and stays idle.
- Milestone 1: open documents, the solution's name as the instance. Milestone 2: exact return to a document across two VS
  windows (`hwnd` per window). Review links then work for solutions through `project`.

### Rider and other JetBrains IDEs

- Sources: `FileEditorManagerListener.selectionChanged` (the editor in front), `ProjectManager` (open projects, `project`),
  `FileEditorManager.openFile` (focus).
- One plugin serves every IDE on the platform. The build needs the IntelliJ Platform Gradle plugin, a new toolchain for this
  repository: decide that before starting.
- Window identity: the frame title has the project name by default; prefer the native handle where the platform version
  exposes it, else a title segment as VS Code does.

### Windows Terminal

- No documented API enumerates tabs or reports the active one. The settings file and `wt.exe` arguments only create a tab
  or select one by index.
- UI Automation: the tab strip's items carry the tab titles, and `SelectionItemPattern` selects one while the window exists.
  Titles change as commands run and can be renamed, so there is no stable identity and no exact return.
- Decision: terminals stay window rows (already searchable by title). If wanted later, an opt-in `#` row over a Terminal
  window could list its tabs on demand (read when opened, never kept) and select one; it must never infer a folder, shell or
  project from a title.

## Exit criteria for any adapter

When built, an adapter must show: two same-name documents or tabs told apart, close and reopen, the app restarted, no project
open, and restricted access (an elevated app, a locked file), each failing closed to ordinary window rows. It records its
unsupported capabilities in its README and stops there.
