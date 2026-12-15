// Toolbar button: open the panel on an inventory tab, or open the user's inventory.
chrome.action.onClicked.addListener(async (tab) => {
  const isInventory = tab.url && /^https:\/\/steamcommunity\.com\/(id|profiles)\/[^/]+\/inventory/.test(tab.url);
  if (isInventory) {
    try {
      await chrome.tabs.sendMessage(tab.id, { type: 'sfs:open' });
      return;
    } catch (e) {
      // Content script not loaded yet (tab opened before install): reload it.
      await chrome.tabs.reload(tab.id);
      return;
    }
  }
  chrome.tabs.create({ url: 'https://steamcommunity.com/my/inventory/' });
});
