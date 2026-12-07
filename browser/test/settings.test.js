import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULTS, hoverRefusal, mayCapture, normalize, siteMatches, webHost } from '../extension/lib/settings.js';

test('settings are completed with defaults and cleaned', () => {
  assert.deepEqual(normalize(undefined), { ...DEFAULTS, hoverSkip: [...DEFAULTS.hoverSkip] });
  const s = normalize({ capture: 'yes', hoverCapture: true, hoverSkip: [' Mail ', 3, ''], neverCapture: 'x', label: '  Work  ', other: 1 });
  assert.equal(s.capture, true);
  assert.equal(s.hoverCapture, true);
  assert.deepEqual(s.hoverSkip, ['mail']);
  assert.deepEqual(s.neverCapture, []);
  assert.equal(s.label, 'Work');
  assert.equal('other' in s, false);
});

test('only web pages have a host', () => {
  assert.equal(webHost('https://Mail.Example.org/inbox'), 'mail.example.org');
  assert.equal(webHost('edge://settings'), null);
  assert.equal(webHost('file:///C:/x.html'), null);
  assert.equal(webHost('not a url'), null);
});

test('site rules: a domain covers its subdomains, a word any host containing it', () => {
  assert.ok(siteMatches('https://mail.example.com/', ['example.com']));
  assert.ok(siteMatches('https://example.com/', ['example.com']));
  assert.ok(!siteMatches('https://notexample.com/', ['example.com']));
  assert.ok(siteMatches('https://gmail.com/', ['mail']));
  assert.ok(siteMatches('https://outlook.office.com/mail/', DEFAULTS.hoverSkip));
  assert.ok(siteMatches('https://teams.microsoft.com/', DEFAULTS.hoverSkip));
  assert.ok(!siteMatches('https://docs.example.org/', DEFAULTS.hoverSkip));
});

const page = { id: 1, url: 'https://docs.example.org/a', status: 'complete', active: false };

test('pictures are taken of web pages only, never in private windows or listed sites, and not when off', () => {
  const s = normalize({});
  assert.ok(mayCapture(page, s));
  assert.ok(!mayCapture({ ...page, incognito: true }, s));
  assert.ok(!mayCapture({ ...page, url: 'edge://settings' }, s));
  assert.ok(!mayCapture(page, normalize({ neverCapture: ['example.org'] })));
  assert.ok(!mayCapture(page, normalize({ capture: false })));
});

test('hover capture refuses tabs where switching would change something', () => {
  const on = normalize({ hoverCapture: true });
  assert.equal(hoverRefusal(page, on, true), null);
  assert.equal(hoverRefusal(page, normalize({}), true), 'off');
  assert.equal(hoverRefusal(page, on, false), 'window not on screen');
  assert.equal(hoverRefusal({ ...page, active: true }, on, true), 'already in front');
  assert.equal(hoverRefusal({ ...page, discarded: true }, on, true), 'sleeping');
  assert.equal(hoverRefusal({ ...page, frozen: true }, on, true), 'sleeping');
  assert.equal(hoverRefusal({ ...page, status: 'loading' }, on, true), 'loading');
  assert.equal(hoverRefusal({ ...page, audible: true }, on, true), 'playing sound');
  assert.equal(hoverRefusal({ ...page, url: 'https://outlook.office.com/mail/' }, on, true), 'skip list');
});
