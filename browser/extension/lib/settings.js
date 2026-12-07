// The extension's settings (chrome.storage.local) and the site rules they hold. Pure: no browser APIs.

/** Sites where switching to a tab can change something (mail read, a chat marked seen): no capture on hover. */
export const DEFAULT_HOVER_SKIP = [
  'outlook', 'mail', 'teams', 'chat', 'whatsapp', 'slack', 'discord', 'telegram', 'messenger', 'calendar', 'meet', 'zoom',
];

export const DEFAULTS = Object.freeze({
  /** Take a picture of the tab you're looking at (kept in memory only). */
  capture: true,
  /** Take a picture of a background tab when its row stays selected in the launcher (switches to it for a moment). */
  hoverCapture: false,
  hoverSkip: DEFAULT_HOVER_SKIP,
  /** Sites never captured at all. */
  neverCapture: [],
  /** Names this browser profile in the launcher when several are connected ("Edge · Work"). Empty: the browser's name. */
  label: '',
});

/** The stored settings, completed with defaults and cleaned (unknown keys dropped, wrong types replaced). */
export function normalize(stored) {
  const s = stored && typeof stored === 'object' ? stored : {};
  const list = (value, fallback) =>
    Array.isArray(value) ? value.filter((x) => typeof x === 'string').map((x) => x.trim().toLowerCase()).filter(Boolean) : fallback;
  return {
    capture: typeof s.capture === 'boolean' ? s.capture : DEFAULTS.capture,
    hoverCapture: typeof s.hoverCapture === 'boolean' ? s.hoverCapture : DEFAULTS.hoverCapture,
    hoverSkip: list(s.hoverSkip, [...DEFAULTS.hoverSkip]),
    neverCapture: list(s.neverCapture, []),
    label: typeof s.label === 'string' ? s.label.trim().slice(0, 40) : '',
  };
}

/** The host of a web page's URL, lower case; null for other pages (the browser's own, files, extensions). */
export function webHost(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.hostname.toLowerCase() : null;
  } catch {
    return null;
  }
}

/**
 * Whether a site rule covers a URL. A rule with a dot is a domain and covers its subdomains (`example.com` covers
 * `mail.example.com`); a rule without one is a word anywhere in the host (`mail` covers `gmail.com` and `mail.example.org`).
 */
export function siteMatches(url, rules) {
  const host = webHost(url);
  if (!host) return false;
  return rules.some((rule) => (rule.includes('.') ? host === rule || host.endsWith('.' + rule) : host.includes(rule)));
}

/** A page whose picture may be taken: a web page, not on the never-capture list, not in a private window. */
export function mayCapture(tab, settings) {
  return settings.capture && !tab.incognito && webHost(tab.url ?? '') !== null && !siteMatches(tab.url, settings.neverCapture);
}

/**
 * Why a background tab can't be captured on hover (null when it can): switching to it would change something, wake it,
 * or show something the user didn't look at.
 */
export function hoverRefusal(tab, settings, windowVisible) {
  if (!settings.hoverCapture) return 'off';
  if (!windowVisible) return 'window not on screen';
  if (tab.active) return 'already in front';
  if (!mayCapture(tab, settings)) return 'not captured';
  if (tab.discarded || tab.frozen) return 'sleeping';
  if (tab.status !== 'complete') return 'loading';
  if (tab.audible) return 'playing sound';
  if (siteMatches(tab.url, settings.hoverSkip)) return 'skip list';
  return null;
}
