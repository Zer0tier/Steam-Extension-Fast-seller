// Adds a "Fast Sell" button to your Steam inventory page: on the right side of
// the profile header bar (avatar and name), or floating bottom-right if that
// bar can't be found.
(function (root) {
  'use strict';
  const SFS = root.SFS;
  let panel = null;

  const HEADER_SELECTORS = ['.profile_small_header_texture', '.profile_small_header_bg'];

  function openPanel() {
    if (!panel) panel = new SFS.Panel();
    panel.open().catch((e) => {
      console.error('[Fast Sell]', e);
      alert(`Fast Sell could not start: ${e.message}`);
    });
  }

  function makeButton() {
    const button = document.createElement('button');
    button.id = 'sfs-launch';
    button.type = 'button';
    button.title = 'Bulk sell items from this inventory';
    const icon = document.createElement('span');
    icon.className = 'sfs-launch-icon';
    icon.textContent = '⚡';
    button.append(icon, document.createTextNode('Fast Sell'));
    button.addEventListener('click', openPanel);
    return button;
  }

  function findHeader() {
    for (const sel of HEADER_SELECTORS) {
      const node = document.querySelector(sel);
      if (node) return node;
    }
    return null;
  }

  function placeButton() {
    let button = document.getElementById('sfs-launch');
    const header = findHeader();
    if (button && (button.classList.contains('sfs-in-header') || !header)) return !!header;
    if (!button) button = makeButton();
    if (header) {
      header.classList.add('sfs-header-host');
      button.classList.remove('sfs-floating');
      button.classList.add('sfs-in-header');
      header.append(button);
      return true;
    }
    button.classList.add('sfs-floating');
    document.body.append(button);
    return false;
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === 'sfs:open') openPanel();
  });

  // The header is normally there already; if not, watch for it for a few seconds.
  if (!placeButton()) {
    const observer = new MutationObserver(() => {
      if (placeButton()) observer.disconnect();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    setTimeout(() => observer.disconnect(), 10000);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
