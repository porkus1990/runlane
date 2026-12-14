// UI of a slot: one self-contained script, shown in a sandboxed frame without network access.
const root = document.getElementById('app');
window.werkbank.ready.then((context) => {
  root.textContent = `Hallo aus dem Plugin ${context.plugin_id}.`;
  window.werkbank.resize();
});
