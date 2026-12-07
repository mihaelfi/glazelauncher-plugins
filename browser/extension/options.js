import { DEFAULTS, normalize } from './lib/settings.js';

const $ = (id) => document.getElementById(id);
const lines = (text) => text.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);

async function load() {
  const s = normalize(await chrome.storage.local.get(null));
  $('capture').checked = s.capture;
  $('hoverCapture').checked = s.hoverCapture;
  $('hoverSkip').value = s.hoverSkip.join('\n');
  $('neverCapture').value = s.neverCapture.join('\n');
  $('label').value = s.label;
}

async function save() {
  const s = normalize({
    capture: $('capture').checked,
    hoverCapture: $('hoverCapture').checked,
    hoverSkip: $('hoverSkip').value.trim() ? lines($('hoverSkip').value) : [...DEFAULTS.hoverSkip],
    neverCapture: lines($('neverCapture').value),
    label: $('label').value,
  });
  await chrome.storage.local.set(s);
  $('status').textContent = 'Saved';
  setTimeout(() => ($('status').textContent = ''), 1200);
}

for (const id of ['capture', 'hoverCapture']) $(id).addEventListener('change', save);
for (const id of ['hoverSkip', 'neverCapture', 'label']) $(id).addEventListener('change', save);
load();
