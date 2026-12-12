import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CAPABILITIES, MAX_ITEMS, RecentEntry, TabInfo, Timers, activation, agreedCapabilities, debounce, declaration, displayPath, project,
  recentItems, tabId, tabItem, tabItems, titleMatches, windowRef,
} from '../src/protocol';

test('declares its capabilities and project, reads what the launcher agreed to, and says which tab came to the front', () => {
  const d = declaration({ version: '0.2.0', projectFolders: ['C:\\src\\app', 'c:\\SRC\\APP', '\\\\server\\share', 'D:\\work'] }) as any;
  assert.deepEqual(d.capabilities, { activeItem: 1, focusAck: 1, identity: 1, project: 1 });
  assert.deepEqual(d.project, { folders: ['C:\\src\\app', 'D:\\work'] });       // local, each once
  assert.equal(project(Array.from({ length: 40 }, (_, i) => `C:\\p${i}`)).folders.length, 32);

  assert.deepEqual([...agreedCapabilities({ capabilities: { activeItem: 1, identity: 0, focusAck: '1', teleport: 1 } })], ['activeItem']);
  assert.equal(agreedCapabilities({}).size, 0);
  assert.equal(agreedCapabilities(undefined).size, 0);
  assert.equal(Object.keys(CAPABILITIES).length, 4);

  assert.deepEqual(activation(7, 'g1:file:///c%3A/src/a.ts', 'user'),
    { version: 1, sequence: 7, search: 'tabs', item: 'g1:file:///c%3A/src/a.ts', private: false, cause: 'user' });
});

const idRule = /^[a-z][a-z0-9.-]{1,63}$/;
const launcherPrefixes = ['.', '<', '^', '?', '>', '!', '"', '=', '$', '_', '@', '\\', ':', '%', '~', '/'];
const shortcutRule = /^(Ctrl\+Enter|Shift\+Enter|Ctrl\+Shift\+Enter|Ctrl\+Delete|Ctrl\+Backspace|Ctrl\+[A-IL-MOQ-Z])$/;

test('declaration follows the protocol rules', () => {
  const d = declaration({ version: '0.1.0', iconPath: 'C:\\VS Code\\Code.exe', instance: 'x'.repeat(100), pid: 42 }) as any;
  assert.equal(d.protocolVersion, 1);
  assert.match(d.plugin.id, idRule);
  assert.equal(d.plugin.instance.length, 80);
  assert.deepEqual(d.plugin.icon, { path: 'C:\\VS Code\\Code.exe' });
  assert.equal(d.plugin.pid, 42);
  assert.ok(d.searches.length >= 1 && d.searches.length <= 8);
  const typeIds = new Set(d.types.map((t: any) => t.id));
  for (const s of d.searches) {
    assert.match(s.id, idRule);
    assert.ok(s.title.length <= 40);
    assert.ok(!s.chip || s.chip.length <= 16, s.chip);
    assert.ok(s.mode === 'push');
    if (s.prefix) {
      assert.equal([...s.prefix].length, 1);
      assert.ok(!/[\p{L}\p{N}\s]/u.test(s.prefix));
      assert.ok(!launcherPrefixes.includes(s.prefix));
    }
    for (const t of s.types) assert.ok(typeIds.has(t), t);
  }
  for (const t of d.types) {
    assert.match(t.id, idRule);
    assert.ok(!['path', 'url', 'window', 'text'].includes(t.id));
    assert.ok(t.actions.length <= 16);
    const ids = new Set(t.actions.map((a: any) => a.id));
    assert.ok(ids.has(t.default) || (t.builtins ?? []).includes(t.default), t.default);
    for (const a of t.actions) {
      assert.ok(a.title.length <= 60);
      if (a.shortcut) assert.match(a.shortcut, shortcutRule);
    }
  }
  assert.ok(d.searches.find((s: any) => s.id === 'recent').shared);
});

test('declaration leaves out what it does not know', () => {
  const d = declaration({ version: '1' }) as any;
  assert.deepEqual(Object.keys(d.plugin).sort(), ['id', 'name', 'version']);
});

test('window reference names the folder with the title separator', () => {
  const def = '${dirty}${activeEditorShort}${separator}${rootName}${separator}${profileName}${separator}${appName}';
  assert.deepEqual(windowRef('Code.exe', 'app', def, ' - '),
    { process: 'Code.exe', titleContains: 'app - ', titleSegment: 'app', titleSeparator: ' - ' });
  assert.deepEqual(windowRef('Code.exe', 'app', '${rootName}', ' - '),
    { process: 'Code.exe', titleContains: 'app', titleSegment: 'app', titleSeparator: ' - ' });
  assert.deepEqual(windowRef('Code.exe', 'app', '${activeEditorShort}${separator}${rootNameShort}', ' | '),
    { process: 'Code.exe', titleContains: 'app', titleSegment: 'app', titleSeparator: ' | ' });
  assert.equal(windowRef('Code.exe', 'app', '${activeEditorShort}', ' - '), undefined);
  assert.equal(windowRef('Code.exe', undefined, def, ' - '), undefined);
});

test('a folder embedded in a larger title part gets no segment', () => {
  assert.deepEqual(windowRef('Code.exe', 'app', '[${rootName}]${separator}${appName}', ' - '), { process: 'Code.exe', titleContains: 'app' });
  assert.deepEqual(windowRef('Code.exe', 'app', '${rootName}', ''), { process: 'Code.exe', titleContains: 'app' });
});

test('segment references tell apart folders that share a suffix', () => {
  const def = '${dirty}${activeEditorShort}${separator}${rootName}${separator}${profileName}${separator}${appName}';
  const cases: [string, string, string][] = [
    // [separator, title of the "app" window, title of the "my-app" window]
    [' - ', 'main.ts - app - Visual Studio Code', 'main.ts - my-app - Visual Studio Code'],
    [' - ', 'app - Visual Studio Code', 'my-app - Visual Studio Code'],
    [' - ', '● main.ts - app - Visual Studio Code', '● main.ts - my-app - Visual Studio Code'],
    [' - ', 'a.ts - app - Work - Visual Studio Code', 'a.ts - my-app - Work - Visual Studio Code'],
    [' | ', 'main.ts | app | Visual Studio Code', 'main.ts | my-app | Visual Studio Code'],
    [' | ', 'app | Visual Studio Code', 'my-app | Visual Studio Code'],
  ];
  for (const [separator, appTitle, myAppTitle] of cases) {
    const app = windowRef('Code.exe', 'app', def, separator)!;
    const myApp = windowRef('Code.exe', 'my-app', def, separator)!;
    assert.ok(titleMatches(appTitle, app), appTitle);
    assert.ok(!titleMatches(myAppTitle, app), `app must not match ${myAppTitle}`);
    assert.ok(titleMatches(myAppTitle, myApp), myAppTitle);
    assert.ok(!titleMatches(appTitle, myApp), `my-app must not match ${appTitle}`);
    // A launcher without titleSegment still finds the window itself (the old behaviour).
    assert.ok(titleMatches(appTitle, { titleContains: app.titleContains }), appTitle);
    assert.ok(titleMatches(myAppTitle, { titleContains: myApp.titleContains }), myAppTitle);
  }
  // Which is why the segment is needed: the substring alone is ambiguous.
  assert.ok(titleMatches('main.ts - my-app - Visual Studio Code', { titleContains: 'app - ' }));
});

test('segment matching ignores case and an empty segment', () => {
  assert.ok(titleMatches('main.ts - App - Visual Studio Code', { titleContains: 'app - ', titleSegment: 'APP', titleSeparator: ' - ' }));
  assert.ok(titleMatches('anything', { titleContains: '', titleSegment: '  ' }));
  assert.ok(titleMatches('a - app - b', { titleContains: '', titleSegment: 'app' }), 'default separator');
});

const fileTab: TabInfo = {
  group: 1, index: 0, label: 'main.ts', kind: 'text', uri: 'file:///c%3A/src/app/main.ts', scheme: 'file',
  fsPath: 'C:\\src\\app\\main.ts', folder: 'src\\app', isDirty: false, isActive: false, groupIsActive: true,
};
const win = { process: 'Code.exe', titleContains: 'app - ' };

test('a file tab carries its path, folder and window', () => {
  assert.deepEqual(tabItem(fileTab, { window: win, groupCount: 1 }), {
    id: 'g1:file:///c%3A/src/app/main.ts', type: 'tab', title: 'main.ts', subtitle: 'src\\app',
    path: 'C:\\src\\app\\main.ts', isFolder: false, keywords: ['C:\\src\\app\\main.ts'], window: win,
    data: { group: 1, uri: 'file:///c%3A/src/app/main.ts' },
  });
});

test('dirty tabs get a badge and several groups name the group', () => {
  const item = tabItem({ ...fileTab, group: 2, isDirty: true }, { groupCount: 2 });
  assert.equal(item.badge, '●');
  assert.equal(item.subtitle, 'src\\app · group 2');
  assert.equal(item.id, 'g2:file:///c%3A/src/app/main.ts');
  assert.equal(item.window, undefined);
});

test('tabs without a file have no path and are labelled by kind', () => {
  const untitled = tabItem({ ...fileTab, uri: 'untitled:Untitled-1', scheme: 'untitled', fsPath: undefined, folder: undefined, label: 'Untitled-1' }, { groupCount: 1 });
  assert.equal(untitled.subtitle, 'unsaved');
  assert.equal(untitled.path, undefined);
  assert.equal(untitled.keywords, undefined);

  const webview = tabItem({ ...fileTab, kind: 'webview', uri: undefined, scheme: undefined, fsPath: undefined, folder: undefined, label: 'Release notes' }, { groupCount: 1 });
  assert.equal(webview.id, 'g1:webview:Release notes');
  assert.equal(webview.subtitle, 'webview');
  assert.deepEqual(webview.data, { group: 1 });

  const diff = tabItem({ ...fileTab, kind: 'diff', label: 'main.ts (Working Tree)' }, { groupCount: 1 });
  assert.equal(diff.subtitle, 'diff · src\\app');
  assert.equal(diff.path, 'C:\\src\\app\\main.ts');
});

test('long ids are shortened with a hash and stay unique', () => {
  const a = tabId({ ...fileTab, uri: 'file:///' + 'a'.repeat(400) + '1' });
  const b = tabId({ ...fileTab, uri: 'file:///' + 'a'.repeat(400) + '2' });
  assert.equal(a.length, 256);
  assert.notEqual(a, b);
});

test('tab order: active tab, other active tabs, then the rest by group', () => {
  const tabs: TabInfo[] = [
    { ...fileTab, label: 'a', uri: 'file:///a', index: 0 },
    { ...fileTab, label: 'b', uri: 'file:///b', index: 1 },
    { ...fileTab, label: 'c', uri: 'file:///c', group: 2, index: 0, isActive: true, groupIsActive: false },
    { ...fileTab, label: 'd', uri: 'file:///d', index: 2, isActive: true },
    { ...fileTab, label: 'd', uri: 'file:///d', index: 3 },
  ];
  assert.deepEqual(tabItems(tabs, { groupCount: 2 }).map((i) => i.title), ['d', 'c', 'a', 'b']);
});

test('push lists are capped at the launcher limit', () => {
  const tabs = Array.from({ length: MAX_ITEMS + 10 }, (_, i) => ({ ...fileTab, uri: `file:///f${i}`, index: i }));
  assert.equal(tabItems(tabs, { groupCount: 1 }).length, MAX_ITEMS);
});

const folder = (fsPath: string, uri: string): RecentEntry => ({ kind: 'folder', uri, scheme: 'file', uriPath: '/' + fsPath, fsPath });

test('recent folders and workspaces', () => {
  const items = recentItems([
    folder('C:\\src\\app', 'file:///c%3A/src/app'),
    { kind: 'workspace', uri: 'file:///c%3A/src/all.code-workspace', scheme: 'file', uriPath: '/c:/src/all.code-workspace', fsPath: 'C:\\src\\all.code-workspace' },
    { kind: 'folder', uri: 'vscode-remote://ssh-remote%2Bbox/home/me/proj', scheme: 'vscode-remote', uriPath: '/home/me/proj', remoteAuthority: 'ssh-remote+box' },
  ]);
  assert.deepEqual(items[0], {
    id: 'file:///c%3A/src/app', type: 'folder', title: 'app', subtitle: 'C:\\src', path: 'C:\\src\\app', isFolder: true,
    keywords: ['C:\\src\\app'], data: { uri: 'file:///c%3A/src/app' },
  });
  assert.equal(items[1].type, 'workspace');
  assert.equal(items[1].title, 'all (Workspace)');
  assert.equal(items[1].isFolder, false);
  assert.equal(items[2].title, 'proj');
  assert.equal(items[2].subtitle, 'remote · ssh-remote+box');
  assert.equal(items[2].path, undefined);
});

test('recent folders are deduped without case, keeping the first', () => {
  const items = recentItems([
    folder('C:\\Src\\App', 'file:///c%3A/Src/App'),
    folder('c:\\src\\app\\', 'file:///c%3A/src/app/'),
    folder('C:\\src\\other', 'file:///c%3A/src/other'),
  ]);
  assert.deepEqual(items.map((i) => i.title), ['App', 'other']);
});

test('paths get an upper-case drive letter', () => {
  assert.equal(displayPath('c:\\src\\a.ts'), 'C:\\src\\a.ts');
  assert.equal(displayPath('D:\\x'), 'D:\\x');
  assert.equal(displayPath('\\\\server\\share\\x'), '\\\\server\\share\\x');
});

test('debounce runs once after the last call', () => {
  let now = 0;
  const pending = new Map<number, { at: number; fn: () => void }>();
  let next = 1;
  const timers: Timers = {
    setTimeout: (fn, ms) => { pending.set(next, { at: now + ms, fn }); return next++; },
    clearTimeout: (h) => { pending.delete(h as number); },
  };
  const advance = (ms: number) => {
    now += ms;
    for (const [h, t] of [...pending]) if (t.at <= now) { pending.delete(h); t.fn(); }
  };
  let calls = 0;
  const d = debounce(() => calls++, 100, timers);
  d(); advance(50); d(); advance(50); d(); advance(99);
  assert.equal(calls, 0);
  advance(1);
  assert.equal(calls, 1);
  d(); d.cancel(); advance(200);
  assert.equal(calls, 1);
});
