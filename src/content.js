// Adds a "Fast Sell" button to your Steam inventory page.
(function (root) {
  'use strict';
  const SFS = root.SFS;
  let panel = null;

  function openPanel() {
    if (!panel) panel = new SFS.Panel();
    panel.open().catch((e) => {
      console.error('[Fast Sell]', e);
      alert(`Fast Sell could not start: ${e.message}`);
    });
  }

  function addButton() {
    if (document.getElementById('sfs-launch')) return;
    const button = document.createElement('button');
    button.id = 'sfs-launch';
    button.type = 'button';
    button.textContent = 'Fast Sell';
    button.title = 'Bulk sell items from this inventory';
    button.addEventListener('click', openPanel);
    document.body.append(button);
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === 'sfs:open') openPanel();
  });

  addButton();
})(typeof globalThis !== 'undefined' ? globalThis : this);
