# GlazeLauncher plugins

Plugins for [GlazeLauncher](https://github.com/mihaelfi/glazewm-additions), the keyboard launcher in
glazewm-additions. A plugin gives the launcher results from another program and does things with them; the launcher
doesn't need to know it in advance.

All plugins speak the **GlazeLauncher plugin protocol**, version 1:
[`docs/plugins.md` in glazewm-additions](https://github.com/mihaelfi/glazewm-additions/blob/main/docs/plugins.md).
That document is the contract; each plugin here follows it. Each plugin can be switched on and off in the launcher's
Settings › Search. The plugins need a GlazeLauncher with the plugin host (glazewm-additions from December 2026 on).

| Folder | Plugin | What it adds |
|---|---|---|
| [`vscode/`](vscode/) | VS Code extension | Open tabs across all VS Code windows (prefix `{`), and recent folders and workspaces |
| [`browser/`](browser/) | Edge and Chrome extension | Every open tab with its URL, exact switch and close, and tab pictures for the launcher's preview |

Which other editors and terminals could get an adapter, and how (Visual Studio, Rider, Windows Terminal, …), is in
[`docs/adapters.md`](docs/adapters.md): a decision record, nothing built yet.

## Layout

One folder per plugin, each with its own README (what it does, how to build, test and install it) and its own build. A
plugin that runs inside another app connects to the launcher's pipe (`\\.\pipe\GlazeLauncher.Plugins`); a plugin that
isn't a running app is a manifest folder the launcher starts on demand (see the protocol's "Manifest folder" section).

## Licence

[MIT](LICENSE).
