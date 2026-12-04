# Changelog

## 0.1.1

- Window references also carry `titleSegment` and `titleSeparator`, so a launcher that supports them doesn't confuse
  windows whose folder names share a suffix (`app` and `my-app`). Older launchers keep using `titleContains`.
- Paths are shown with an upper-case drive letter.
- Works in Restricted Mode (untrusted folders) and virtual workspaces: it only reads tabs and the recent list.
- No error in the extension host log when a window closes while connected.

## 0.1.0

- First version, for GlazeLauncher plugin protocol 1: open tabs of every window (Focus tab, Close tab, and the launcher's
  path actions), and recent folders and workspaces (Open in VS Code). Reconnects quietly when the launcher isn't running.
