// The VS Code side: reads tabs and the recent list, pushes them to the launcher, and runs the plugin's actions.
import * as path from 'path';
import * as vscode from 'vscode';
import { PluginConnection, RpcError } from './connection';
import {
  ErrorCodes, RECENT_SEARCH, RecentEntry, TABS_SEARCH, TabInfo, TabKind,
  activation, debounce, declaration, displayPath, project, recentItems, tabId, tabItems, windowRef,
} from './protocol';

let output: vscode.OutputChannel | undefined;

function log(message: string): void {
  try {
    output?.appendLine(`${new Date().toISOString()} ${message}`);
  } catch {
    // The channel is already closed while the extension host shuts down.
  }
}

export function activate(context: vscode.ExtensionContext): void {
  output = vscode.window.createOutputChannel('GlazeLauncher');
  context.subscriptions.push({ dispose: () => { output?.dispose(); output = undefined; } });
  context.subscriptions.push(vscode.commands.registerCommand('glazelauncher.showLog', () => output?.show()));
  if (process.platform !== 'win32') {
    log('GlazeLauncher runs on Windows only; nothing to do here');
    return;
  }
  const plugin = new LauncherPlugin(String(context.extension.packageJSON.version ?? '0.0.0'));
  context.subscriptions.push(plugin);
  plugin.start();
}

export function deactivate(): void {}

const focusGroupCommands = [
  'workbench.action.focusFirstEditorGroup', 'workbench.action.focusSecondEditorGroup',
  'workbench.action.focusThirdEditorGroup', 'workbench.action.focusFourthEditorGroup',
  'workbench.action.focusFifthEditorGroup', 'workbench.action.focusSixthEditorGroup',
  'workbench.action.focusSeventhEditorGroup', 'workbench.action.focusEighthEditorGroup',
];

class LauncherPlugin implements vscode.Disposable {
  private readonly connection: PluginConnection;
  private watchers: vscode.Disposable[] = [];
  private lastPushed = new Map<string, string>();
  private readonly pushTabsSoon = debounce(() => this.pushTabs(), 150);
  private readonly pushRecentSoon = debounce(() => void this.pushRecent(), 500);
  /** The tab the launcher last asked to focus, and when: its activation is the launcher's doing, not the user's. */
  private launcherFocus: { id: string; at: number } | undefined;
  private lastActivated: string | undefined;
  private sequence = 0;
  private readonly activatedSoon = debounce(() => this.sendActivation(), 50);
  private readonly processName = path.win32.basename(process.execPath).toLowerCase().endsWith('.exe')
    ? path.win32.basename(process.execPath)
    : 'Code.exe';

  constructor(private readonly version: string) {
    this.connection = new PluginConnection({
      declaration: () => declaration({
        version: this.version,
        iconPath: process.execPath.toLowerCase().endsWith('.exe') ? process.execPath : undefined,
        instance: vscode.workspace.name,
        // The extension host's parent is VS Code's main process, which owns the windows.
        pid: process.ppid,
        projectFolders: projectFolders(),
      }),
      log,
      handlers: {
        onReady: (enabled) => {
          this.lastPushed.clear();
          if (enabled) this.startWatching();
        },
        onEnabledChanged: (enabled) => {
          if (enabled) {
            this.lastPushed.clear();
            this.startWatching();
          } else {
            this.stopWatching();
          }
        },
        onClosed: () => this.stopWatching(),
        onRequest: (method, params) => this.onRequest(method, params),
        onNotification: (method, params) => {
          if (method === 'refresh' && this.connection.active) {
            const searches: unknown[] = Array.isArray(params?.searches) ? params.searches : [];
            if (searches.includes(RECENT_SEARCH)) void this.pushRecent();
            if (searches.includes(TABS_SEARCH)) this.pushTabs();
          }
        },
      },
    });
  }

  start(): void {
    this.connection.start();
  }

  dispose(): void {
    this.stopWatching();
    this.connection.stop();
  }

  private startWatching(): void {
    this.stopWatching();
    this.lastActivated = undefined;
    this.watchers.push(
      vscode.window.tabGroups.onDidChangeTabs(() => {
        this.pushTabsSoon();
        this.activatedSoon();
      }),
      vscode.window.tabGroups.onDidChangeTabGroups(() => {
        this.pushTabsSoon();
        this.activatedSoon();
      }),
      vscode.workspace.onDidChangeWorkspaceFolders(() => {
        this.pushTabsSoon();
        if (this.connection.has('project')) this.connection.notify('project/set', project(projectFolders()));
      }),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('window.title') || e.affectsConfiguration('window.titleSeparator')) this.pushTabsSoon();
      }),
      vscode.window.onDidChangeWindowState((state) => {
        if (state.focused) {
          this.pushRecentSoon();
          // Coming back to this window brings its active tab to the front again.
          this.lastActivated = undefined;
          this.activatedSoon();
        }
      }),
    );
    this.pushTabs();
    void this.pushRecent();
  }

  /**
   * `item/activated` for the tab in front of this window, when it changed while the window has the focus (the launcher
   * agreed to `activeItem`). A tab the launcher just asked to focus is reported as its doing. Nothing about the tab's
   * contents is sent: only its id from the pushed list.
   */
  private sendActivation(): void {
    if (!this.connection.active || !this.connection.has('activeItem') || !vscode.window.state.focused) return;
    const group = vscode.window.tabGroups.activeTabGroup;
    const tab = group?.activeTab;
    if (!group || !tab) return;
    const id = tabId(this.tabInfo(tab, group, group.tabs.indexOf(tab)));
    if (id === this.lastActivated) return;
    this.lastActivated = id;
    const byLauncher = this.launcherFocus?.id === id && Date.now() - this.launcherFocus.at < 2000;
    if (byLauncher) this.launcherFocus = undefined;
    this.connection.notify('item/activated', activation(++this.sequence, id, byLauncher ? 'launcher' : 'user'));
  }

  private stopWatching(): void {
    this.pushTabsSoon.cancel();
    this.pushRecentSoon.cancel();
    this.activatedSoon.cancel();
    for (const watcher of this.watchers) watcher.dispose();
    this.watchers = [];
  }

  private push(search: string, items: Record<string, unknown>[]): void {
    if (!this.connection.active) return;
    const json = JSON.stringify(items);
    if (this.lastPushed.get(search) === json) return;
    if (this.connection.notify('results/set', { search, items })) this.lastPushed.set(search, json);
  }

  // ---- Tabs ----

  private pushTabs(): void {
    if (!this.connection.active) return;
    try {
      const groups = vscode.window.tabGroups.all;
      const tabs = groups.flatMap((group) => group.tabs.map((tab, index) => this.tabInfo(tab, group, index)));
      this.push(TABS_SEARCH, tabItems(tabs, { window: this.windowRef(), groupCount: groups.length }));
    } catch (error) {
      log(`reading tabs failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private windowRef() {
    const config = vscode.workspace.getConfiguration('window');
    return windowRef(
      this.processName,
      vscode.workspace.name,
      config.get<string>('title') ?? '${rootName}${separator}',
      config.get<string>('titleSeparator') ?? ' - ',
    );
  }

  private tabInfo(tab: vscode.Tab, group: vscode.TabGroup, index: number): TabInfo {
    const input = tab.input;
    let kind: TabKind = 'other';
    let uri: vscode.Uri | undefined;
    if (input instanceof vscode.TabInputText) [kind, uri] = ['text', input.uri];
    else if (input instanceof vscode.TabInputTextDiff) [kind, uri] = ['diff', input.modified];
    else if (input instanceof vscode.TabInputNotebook) [kind, uri] = ['notebook', input.uri];
    else if (input instanceof vscode.TabInputNotebookDiff) [kind, uri] = ['diff', input.modified];
    else if (input instanceof vscode.TabInputCustom) [kind, uri] = ['custom', input.uri];
    else if (input instanceof vscode.TabInputWebview) kind = 'webview';
    else if (input instanceof vscode.TabInputTerminal) kind = 'terminal';

    const info: TabInfo = {
      group: group.viewColumn,
      index,
      label: tab.label,
      kind,
      isDirty: tab.isDirty,
      isActive: tab.isActive,
      groupIsActive: group.isActive,
    };
    if (uri) {
      info.uri = uri.toString();
      info.scheme = uri.scheme;
      if (uri.scheme === 'file') {
        info.fsPath = displayPath(uri.fsPath);
        info.folder = displayFolder(info.fsPath);
      }
    }
    return info;
  }

  private findTab(id: string): { tab: vscode.Tab; group: vscode.TabGroup; index: number } | undefined {
    for (const group of vscode.window.tabGroups.all) {
      for (let index = 0; index < group.tabs.length; index++) {
        const tab = group.tabs[index];
        if (tabId(this.tabInfo(tab, group, index)) === id) return { tab, group, index };
      }
    }
    return undefined;
  }

  private async focusTab(tab: vscode.Tab, group: vscode.TabGroup, index: number): Promise<void> {
    const input = tab.input;
    const options = { viewColumn: group.viewColumn, preserveFocus: false };
    if (input instanceof vscode.TabInputText) {
      await vscode.window.showTextDocument(input.uri, { ...options, preview: tab.isPreview });
    } else if (input instanceof vscode.TabInputTextDiff) {
      await vscode.commands.executeCommand('vscode.diff', input.original, input.modified, tab.label, { ...options, preview: tab.isPreview });
    } else if (input instanceof vscode.TabInputNotebook) {
      const document = await vscode.workspace.openNotebookDocument(input.uri);
      await vscode.window.showNotebookDocument(document, options);
    } else if (input instanceof vscode.TabInputCustom) {
      await vscode.commands.executeCommand('vscode.openWith', input.uri, input.viewType, options);
    } else {
      const focusGroup = focusGroupCommands[group.viewColumn - 1];
      if (focusGroup) await vscode.commands.executeCommand(focusGroup);
      await vscode.commands.executeCommand('workbench.action.openEditorAtIndex', index);
    }
  }

  // ---- Recent folders ----

  private async pushRecent(): Promise<void> {
    if (!this.connection.active) return;
    let entries: RecentEntry[] = [];
    try {
      entries = readRecent(await vscode.commands.executeCommand('_workbench.getRecentlyOpened'));
    } catch (error) {
      log(`reading the recent list failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    this.push(RECENT_SEARCH, recentItems(entries));
  }

  // ---- Requests from the launcher ----

  private async onRequest(method: string, params: any): Promise<unknown> {
    if (method === 'search') throw new RpcError(ErrorCodes.invalidParams, 'This plugin only has push searches');
    if (method !== 'invoke') throw new RpcError(ErrorCodes.methodNotFound, 'Method not found');
    const search = params?.search;
    const action = params?.action;
    const item = params?.item ?? {};

    if (search === TABS_SEARCH && (action === 'focus' || action === 'close')) {
      const found = this.findTab(String(item.id));
      if (!found) {
        this.pushTabsSoon();
        throw new RpcError(ErrorCodes.itemGone, 'The tab was closed');
      }
      if (action === 'focus') {
        this.launcherFocus = { id: String(item.id), at: Date.now() };
        await this.focusTab(found.tab, found.group, found.index);
        // focusAck: the tab is in front now (the launcher then focuses this window).
        return this.connection.has('focusAck') ? { outcome: 'focused' } : {};
      } else {
        if (found.tab.isDirty) throw new RpcError(ErrorCodes.notNow, 'The tab has unsaved changes; close it in VS Code');
        await vscode.window.tabGroups.close(found.tab, true);
        this.pushTabs();
      }
      return {};
    }

    if (search === RECENT_SEARCH && action === 'open') {
      const uri = typeof item.data?.uri === 'string'
        ? vscode.Uri.parse(item.data.uri)
        : typeof item.path === 'string' ? vscode.Uri.file(item.path) : undefined;
      if (!uri) throw new RpcError(ErrorCodes.itemGone, 'The folder is no longer in the recent list');
      // A window that already has it open is focused instead of opening another.
      await vscode.commands.executeCommand('vscode.openFolder', uri, { forceNewWindow: true });
      return {};
    }

    throw new RpcError(ErrorCodes.invalidParams, `Unknown action ${String(action)}`);
  }
}

/** This window's local workspace folders (`project`), with upper-case drive letters as the launcher shows them. */
function projectFolders(): string[] {
  return (vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === 'file').map((f) => displayPath(f.uri.fsPath));
}

/** The tab's folder relative to its workspace folder (`src\app`), the workspace folder's name at its root, or the full folder. */
function displayFolder(fsPath: string): string {
  const dir = path.win32.dirname(fsPath);
  const folders = vscode.workspace.workspaceFolders ?? [];
  for (const folder of folders) {
    if (folder.uri.scheme !== 'file') continue;
    const root = folder.uri.fsPath.replace(/[\\/]+$/, '');
    const lowerDir = dir.toLowerCase();
    const lowerRoot = root.toLowerCase();
    if (lowerDir === lowerRoot) return folder.name;
    if (lowerDir.startsWith(lowerRoot + '\\')) {
      const relative = dir.slice(root.length + 1);
      return folders.length > 1 ? `${folder.name}\\${relative}` : relative;
    }
  }
  return dir;
}

function toUri(value: any): vscode.Uri | undefined {
  if (!value) return undefined;
  if (value instanceof vscode.Uri) return value;
  if (typeof value === 'object' && typeof value.scheme === 'string') {
    return vscode.Uri.from({ scheme: value.scheme, authority: value.authority, path: value.path, query: value.query, fragment: value.fragment });
  }
  return undefined;
}

/** Folders and `.code-workspace` files from `_workbench.getRecentlyOpened` (an internal but long-stable command). */
function readRecent(recent: any): RecentEntry[] {
  const entries: RecentEntry[] = [];
  for (const entry of Array.isArray(recent?.workspaces) ? recent.workspaces : []) {
    const folder = toUri(entry?.folderUri);
    const workspace = toUri(entry?.workspace?.configPath);
    const uri = folder ?? workspace;
    if (!uri) continue;
    // Untitled multi-root workspaces live in VS Code's own storage as `workspace.json`; they can't be reopened by path.
    if (workspace && path.posix.basename(uri.path).toLowerCase() === 'workspace.json') continue;
    entries.push({
      kind: folder ? 'folder' : 'workspace',
      uri: uri.toString(),
      scheme: uri.scheme,
      uriPath: uri.path,
      fsPath: uri.scheme === 'file' ? displayPath(uri.fsPath) : undefined,
      label: typeof entry.label === 'string' ? entry.label : undefined,
      remoteAuthority: typeof entry.remoteAuthority === 'string' ? entry.remoteAuthority : undefined,
    });
  }
  return entries;
}
