// Runs in the page's own JavaScript world (manifest "world": "MAIN") so it can
// read the globals Steam puts on the inventory page. It only reads values and
// hands them to the extension's content script; it never sends requests.
(function () {
  'use strict';

  function collect() {
    const w = window;
    const active = w.g_ActiveInventory || null;
    const owner = w.g_ActiveUser || null;
    let wallet = null;
    if (w.g_rgWalletInfo) {
      const src = w.g_rgWalletInfo;
      wallet = {
        wallet_currency: src.wallet_currency,
        wallet_country: src.wallet_country,
        wallet_fee: src.wallet_fee,
        wallet_fee_minimum: src.wallet_fee_minimum,
        wallet_fee_percent: src.wallet_fee_percent,
        wallet_publisher_fee_percent_default: src.wallet_publisher_fee_percent_default,
        wallet_fee_base: src.wallet_fee_base,
        wallet_balance: src.wallet_balance,
      };
    }
    let currencyCode = null;
    try {
      if (w.GetCurrencyCode && wallet) currencyCode = w.GetCurrencyCode(wallet.wallet_currency);
    } catch (e) {
      /* ignore */
    }
    let priceSample = null;
    try {
      if (w.v_currencyformat && currencyCode) priceSample = w.v_currencyformat(123, currencyCode);
    } catch (e) {
      /* ignore */
    }
    return {
      priceSample,
      steamId: w.g_steamID || null,
      sessionId: w.g_sessionID || null,
      ownerSteamId: owner && owner.strSteamId ? String(owner.strSteamId) : null,
      activeAppId: active && active.appid ? String(active.appid) : null,
      activeContextId: active && active.contextid ? String(active.contextid) : null,
      wallet,
      currencyCode,
    };
  }

  document.addEventListener('sfs:request-page-info', () => {
    document.dispatchEvent(new CustomEvent('sfs:page-info', { detail: JSON.stringify(collect()) }));
  });
})();
