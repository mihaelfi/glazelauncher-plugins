// The protocol side of the plugin, kept free of the VS Code API so it can be tested with plain Node.
import * as crypto from 'crypto';
import * as path from 'path';

export const PROTOCOL_VERSION = 1;
export const PLUGIN_ID = 'vscode';
export const TABS_SEARCH = 'tabs';
export const RECENT_SEARCH = 'recent';
export const MAX_ITEMS = 5000;

const MAX_ID = 256;
const MAX_DATA = 4096;

export const ErrorCodes = {
  methodNotFound: -32601,
  invalidParams: -32602,
  actionFailed: -32001,
  itemGone: -32002,
  notNow: -32004,
} as const;

export interface DeclarationOptions {
  version: string;
  iconPath?: string;
  instance?: string;
  pid?: number;
  /** The window's local workspace folders, for the `project` capability. */
  projectFolders?: string[];
}

/**
 * The optional capabilities this plugin speaks (launcher docs/plugins.md, Capabilities): exact `path` identities, the tab
 * the user brings to the front (`item/activated`), how a focus request ended (`outcome`), and the window's folders. A
 * launcher that doesn't know them ignores them and the plugin works as before.
 */
export const CAPABILITIES = { activeItem: 1, focusAck: 1, identity: 1, project: 1 } as const;
export type Capability = keyof typeof CAPABILITIES;

/** The capabilities the launcher agreed to in its `initialize` reply (none from a launcher that predates them). */
export function agreedCapabilities(result: any): Set<Capability> {
  const agreed = new Set<Capability>();
  const caps = result?.capabilities;
  if (!caps || typeof caps !== 'object') return agreed;
  for (const name of Object.keys(CAPABILITIES) as Capability[]) {
    if (typeof caps[name] === 'number' && caps[name] >= 1) agreed.add(name);
  }
  return agreed;
}

/** The `project` object: local folders only, at most 32. */
export function project(folders: string[] | undefined): { folders: string[] } {
  const seen = new Set<string>();
  const list: string[] = [];
  for (const folder of folders ?? []) {
    const key = folder.toLowerCase();
    if (!/^[a-zA-Z]:\\/.test(folder) || seen.has(key)) continue;
    seen.add(key);
    list.push(folder);
    if (list.length >= 32) break;
  }
  return { folders: list };
}

/** `item/activated` params for a tab the user (or the launcher) brought to the front. */
export function activation(sequence: number, item: string, cause: 'user' | 'launcher'): Record<string, unknown> {
  return { version: 1, sequence, search: TABS_SEARCH, item, private: false, cause };
}

export function declaration(options: DeclarationOptions): Record<string, unknown> {
  const plugin: Record<string, unknown> = { id: PLUGIN_ID, name: 'VS Code', version: options.version };
  if (options.iconPath) plugin.icon = { path: options.iconPath };
  if (options.instance) plugin.instance = options.instance.slice(0, 80);
  if (options.pid) plugin.pid = options.pid;
  const pathBuiltins = ['path.openLocation', 'path.terminal', 'path.copyPath'];
  return {
    protocolVersion: PROTOCOL_VERSION,
    capabilities: { ...CAPABILITIES },
    project: project(options.projectFolders),
    plugin,
    searches: [
      {
        id: TABS_SEARCH, title: 'VS Code tabs', chip: 'VS Code', prefix: '{', placeholder: 'Search open VS Code tabs…',
        mode: 'push', types: ['tab'], sectionSize: 3,
      },
      {
        id: RECENT_SEARCH, title: 'VS Code recent', chip: 'VS Code recent', placeholder: 'Search recent VS Code folders…',
        mode: 'push', types: ['folder', 'workspace'], sectionSize: 2, shared: true, refreshOnOpen: true,
      },
    ],
    types: [
      {
        id: 'tab', extends: 'path', default: 'focus',
        actions: [
          { id: 'focus', title: 'Focus tab', glyph: '\uE8A7', focusWindow: true, glance: 'Focus tab' },
          { id: 'close', title: 'Close tab', glyph: '\uE711', shortcut: 'Ctrl+W', closesLauncher: false, countsAsUse: false },
        ],
        builtins: pathBuiltins,
      },
      {
        id: 'folder', extends: 'path', default: 'open',
        actions: [{ id: 'open', title: 'Open in VS Code', glyph: '\uE8DA', glance: 'Open in VS Code' }],
      },
      {
        id: 'workspace', extends: 'path', default: 'open',
        actions: [{ id: 'open', title: 'Open in VS Code', glyph: '\uE8DA', glance: 'Open in VS Code' }],
        builtins: pathBuiltins,
      },
    ],
  };
}

/** A reference to this VS Code window by its process and title; undefined when the title can't tell windows apart. */
export interface WindowRef {
  process: string;
  titleContains: string;
  titleSegment?: string;
  titleSeparator?: string;
}

/**
 * VS Code's default title is `<editor> - <folder> - <profile> - Visual Studio Code`, or `<folder> - Visual Studio Code`
 * with no editor open, so the folder name is always one whole `separator`-delimited part of the title.
 * `titleSegment` asks the launcher to match that whole part, so `app` doesn't match a `my-app` window. Launchers that
 * don't know the field ignore it and use `titleContains` (`<folder> - `), which the window always contains.
 * A template that only embeds the folder in a larger part (`[${rootName}]`) gets `titleContains` only.
 * A window with no folder, or a custom `window.title` without the folder name, can't be told apart: no reference.
 */
export function windowRef(processName: string, workspaceName: string | undefined, titleTemplate: string, separator: string): WindowRef | undefined {
  if (!workspaceName || !processName) return undefined;
  // `${rootNameShort}` is the same name as `${rootName}` for local folders (it drops a remote suffix).
  titleTemplate = titleTemplate.split('${rootNameShort}').join('${rootName}');
  if (!titleTemplate.includes('${rootName}')) return undefined;
  const wholePart = separator.length > 0 && titleTemplate.split('${separator}').some((part) => part.trim() === '${rootName}');
  if (!wholePart) return { process: processName, titleContains: workspaceName };
  const ref: WindowRef = {
    process: processName,
    titleContains: titleTemplate.includes('${rootName}${separator}') ? workspaceName + separator : workspaceName,
  };
  if (workspaceName.trim() && separator.length <= 16) {
    ref.titleSegment = workspaceName.trim();
    ref.titleSeparator = separator;
  }
  return ref;
}

/**
 * How the launcher matches a reference's title fields (protocol: Window references): `titleContains` as a substring,
 * `titleSegment` as a whole `titleSeparator`-delimited part, both ignoring case. Kept here to test the references.
 */
export function titleMatches(title: string, ref: Pick<WindowRef, 'titleContains' | 'titleSegment' | 'titleSeparator'>): boolean {
  const lower = title.toLowerCase();
  if (ref.titleContains && !lower.includes(ref.titleContains.toLowerCase())) return false;
  const segment = ref.titleSegment?.trim().toLowerCase();
  if (segment) {
    const separator = ref.titleSeparator && ref.titleSeparator.length <= 16 ? ref.titleSeparator : ' - ';
    if (!title.split(separator).some((part) => part.trim().toLowerCase() === segment)) return false;
  }
  return true;
}

// ---- Tabs ----

export type TabKind = 'text' | 'diff' | 'notebook' | 'custom' | 'webview' | 'terminal' | 'other';

/** What the extension reads from a `vscode.Tab`. */
export interface TabInfo {
  group: number; // the group's viewColumn (1-based)
  index: number; // position in its group
  label: string;
  kind: TabKind;
  uri?: string; // uri.toString(); for a diff, the modified side
  scheme?: string;
  fsPath?: string; // only for file: URIs
  folder?: string; // display folder: relative to the workspace, or the full folder outside it
  isDirty: boolean;
  isActive: boolean;
  groupIsActive: boolean;
}

export interface TabContext {
  window?: WindowRef;
  groupCount: number;
}

function capId(id: string): string {
  if (id.length <= MAX_ID) return id;
  const hash = crypto.createHash('sha1').update(id).digest('hex');
  return id.slice(0, MAX_ID - hash.length - 1) + '#' + hash;
}

export function tabId(tab: TabInfo): string {
  return capId(`g${tab.group}:${tab.uri ?? `${tab.kind}:${tab.label}`}`);
}

const schemeLabels: Record<string, string> = {
  untitled: 'unsaved',
  'vscode-userdata': 'settings',
  'vscode-remote': 'remote',
  git: 'git',
};

export function tabItem(tab: TabInfo, context: TabContext): Record<string, unknown> {
  const parts: string[] = [];
  if (tab.kind === 'diff') parts.push('diff');
  if (tab.kind === 'notebook') parts.push('notebook');
  if (tab.kind === 'webview' || tab.kind === 'terminal') parts.push(tab.kind);
  if (tab.fsPath) {
    if (tab.folder) parts.push(tab.folder);
  } else if (tab.scheme) {
    parts.push(schemeLabels[tab.scheme] ?? tab.scheme);
  }
  if (context.groupCount > 1) parts.push(`group ${tab.group}`);

  const item: Record<string, unknown> = { id: tabId(tab), type: 'tab', title: tab.label };
  if (parts.length) item.subtitle = parts.join(' · ');
  if (tab.isDirty) item.badge = '●';
  if (tab.fsPath) {
    item.path = tab.fsPath;
    item.isFolder = false;
    item.keywords = [tab.fsPath];
  }
  if (context.window) item.window = context.window;
  const data: Record<string, unknown> = { group: tab.group };
  if (tab.uri && tab.uri.length < MAX_DATA - 64) data.uri = tab.uri;
  item.data = data;
  return item;
}

/** The tabs in the order the launcher's own scope shows them: the active tab, the other groups' active tabs, the rest. */
export function tabItems(tabs: TabInfo[], context: TabContext): Record<string, unknown>[] {
  const rank = (t: TabInfo) => (t.isActive && t.groupIsActive ? 0 : t.isActive ? 1 : 2);
  const seen = new Set<string>();
  const items: Record<string, unknown>[] = [];
  const sorted = [...tabs].sort((a, b) => rank(a) - rank(b) || a.group - b.group || a.index - b.index);
  for (const tab of sorted) {
    const item = tabItem(tab, context);
    if (seen.has(item.id as string)) continue;
    seen.add(item.id as string);
    items.push(item);
    if (items.length >= MAX_ITEMS) break;
  }
  return items;
}

// ---- Recent folders and workspaces ----

export interface RecentEntry {
  kind: 'folder' | 'workspace';
  uri: string; // uri.toString()
  scheme: string;
  uriPath: string; // uri.path, for remote entries' names
  fsPath?: string; // only for file: URIs
  label?: string;
  remoteAuthority?: string;
}

function lastSegment(p: string): string {
  const trimmed = p.replace(/[\\/]+$/, '');
  return trimmed.slice(Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\')) + 1) || trimmed;
}

export function recentItem(entry: RecentEntry): Record<string, unknown> {
  let name = lastSegment(entry.fsPath ?? decodeURIComponentSafe(entry.uriPath));
  if (entry.kind === 'workspace') name = name.replace(/\.code-workspace$/i, '') + ' (Workspace)';
  const item: Record<string, unknown> = {
    id: capId(entry.uri),
    type: entry.kind,
    title: entry.label && !entry.fsPath ? entry.label : name,
  };
  if (entry.fsPath) {
    item.subtitle = path.win32.dirname(entry.fsPath);
    item.path = entry.fsPath;
    item.isFolder = entry.kind === 'folder';
    item.keywords = [entry.fsPath];
  } else {
    item.subtitle = entry.remoteAuthority ? `remote · ${entry.remoteAuthority}` : entry.scheme;
    item.keywords = [entry.uri];
  }
  if (entry.uri.length < MAX_DATA - 64) item.data = { uri: entry.uri };
  return item;
}

function decodeURIComponentSafe(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** VS Code's order (most recent first), each folder once (paths compared without case). */
export function recentItems(entries: RecentEntry[]): Record<string, unknown>[] {
  const seen = new Set<string>();
  const items: Record<string, unknown>[] = [];
  for (const entry of entries) {
    const key = entry.fsPath ? 'file:' + entry.fsPath.replace(/[\\/]+$/, '').toLowerCase() : entry.uri.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    items.push(recentItem(entry));
    if (items.length >= MAX_ITEMS) break;
  }
  return items;
}

// ---- Helpers ----

/** VS Code's `fsPath` has a lower-case drive letter (`c:\src`); Windows and the launcher show `C:\src`. */
export function displayPath(fsPath: string): string {
  return /^[a-z]:/.test(fsPath) ? fsPath[0].toUpperCase() + fsPath.slice(1) : fsPath;
}

export interface Timers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const realTimers: Timers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

/** Runs `fn` once, `ms` after the last call. */
export function debounce(fn: () => void, ms: number, timers: Timers = realTimers): { (): void; cancel(): void } {
  let handle: unknown;
  const call = () => {
    if (handle !== undefined) timers.clearTimeout(handle);
    handle = timers.setTimeout(() => {
      handle = undefined;
      fn();
    }, ms);
  };
  call.cancel = () => {
    if (handle !== undefined) timers.clearTimeout(handle);
    handle = undefined;
  };
  return call;
}
