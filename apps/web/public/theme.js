/*
 * Colour theme "system" | "light" | "dark", stored per browser. A blocking classic script in <head>,
 * so the first paint already has the right colours; it is a file because the CSP forbids inline
 * scripts. The control (src/components/Theme.tsx) sends the event `runlane:theme` with the choice.
 */
/* global window, document */
(function () {
  var KEY = 'runlane.theme';
  var root = document.documentElement;
  var system = window.matchMedia('(prefers-color-scheme: dark)');

  function valid(value) {
    return value === 'light' || value === 'dark' ? value : 'system';
  }
  function stored() {
    try {
      return valid(window.localStorage.getItem(KEY));
    } catch {
      return 'system';
    }
  }
  var choice = stored();

  function apply() {
    var theme = choice === 'system' ? (system.matches ? 'dark' : 'light') : choice;
    root.dataset.theme = theme;
    root.dataset.themeChoice = choice;
    var meta = document.querySelector('meta[name="theme-color"]');
    // The page backgrounds of styles/tokens.css (--bg).
    if (meta) meta.setAttribute('content', theme === 'dark' ? '#171614' : '#fcfcfa');
    var scheme = document.querySelector('meta[name="color-scheme"]');
    if (scheme) scheme.setAttribute('content', theme);
  }

  apply();
  system.addEventListener('change', apply);
  window.addEventListener('runlane:theme', function (event) {
    choice = valid(event.detail);
    try {
      window.localStorage.setItem(KEY, choice);
    } catch {
      // Blocked storage: the choice holds until the next page load.
    }
    apply();
  });
  // Another tab of this browser changed it.
  window.addEventListener('storage', function (event) {
    if (event.key === KEY || event.key === null) {
      choice = stored();
      apply();
    }
  });
})();
