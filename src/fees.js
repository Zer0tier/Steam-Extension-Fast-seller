// Steam Community Market fee math.
// Ported from the logic Steam's own sell dialog uses (economy_common.js), so the
// "you receive" figure here matches what Steam shows.
// All amounts are integers in the wallet currency's minor units (cents).
(function (root) {
  'use strict';

  const DEFAULT_WALLET = {
    wallet_fee: 1,
    wallet_fee_base: 0,
    wallet_fee_minimum: 1,
    wallet_fee_percent: '0.05',
    wallet_publisher_fee_percent_default: '0.10',
    wallet_currency: 1,
  };

  function walletOrDefault(wallet) {
    return Object.assign({}, DEFAULT_WALLET, wallet || {});
  }

  function publisherFeeFor(wallet, publisherFee) {
    if (publisherFee === undefined || publisherFee === null || publisherFee === '') {
      return parseFloat(wallet.wallet_publisher_fee_percent_default);
    }
    return parseFloat(publisherFee);
  }

  // Given what the seller should receive, how much does the buyer pay?
  function buyerPriceFromSellerReceives(received, publisherFee, walletInfo) {
    const w = walletOrDefault(walletInfo);
    received = Math.max(0, Math.floor(received));
    if (!w.wallet_fee) {
      return { steam_fee: 0, publisher_fee: 0, fees: 0, amount: received };
    }
    const pub = publisherFeeFor(w, publisherFee);
    const steamFee = Math.floor(
      Math.max(received * parseFloat(w.wallet_fee_percent), parseInt(w.wallet_fee_minimum, 10)) +
        parseInt(w.wallet_fee_base, 10)
    );
    const publisher = Math.floor(pub > 0 ? Math.max(received * pub, 1) : 0);
    return {
      steam_fee: steamFee,
      publisher_fee: publisher,
      fees: steamFee + publisher,
      amount: received + steamFee + publisher,
    };
  }

  // Given what the buyer pays, what are the fees? (Steam's CalculateFeeAmount.)
  function feesFromBuyerPrice(amount, publisherFee, walletInfo) {
    const w = walletOrDefault(walletInfo);
    amount = Math.floor(amount);
    if (!w.wallet_fee) return { steam_fee: 0, publisher_fee: 0, fees: 0, amount };
    const pub = publisherFeeFor(w, publisherFee);

    let estimate = Math.floor(
      (amount - parseInt(w.wallet_fee_base, 10)) / (parseFloat(w.wallet_fee_percent) + pub + 1)
    );
    let everUndershot = false;
    let fees = buyerPriceFromSellerReceives(estimate, pub, w);
    let iterations = 0;

    while (fees.amount !== amount && iterations < 10) {
      if (fees.amount > amount) {
        if (everUndershot) {
          fees = buyerPriceFromSellerReceives(estimate - 1, pub, w);
          fees.steam_fee += amount - fees.amount;
          fees.fees += amount - fees.amount;
          fees.amount = amount;
          break;
        }
        estimate--;
      } else {
        everUndershot = true;
        estimate++;
      }
      fees = buyerPriceFromSellerReceives(estimate, pub, w);
      iterations++;
    }
    return fees;
  }

  // What the seller receives for a given buyer price. This is the number the
  // sellitem endpoint expects as `price`.
  function sellerReceivesFromBuyerPrice(buyerPrice, publisherFee, walletInfo) {
    const fees = feesFromBuyerPrice(buyerPrice, publisherFee, walletInfo);
    return Math.max(0, buyerPrice - fees.fees);
  }

  // Parse a Steam formatted price ("$0.05", "0,05€", "CDN$ 1.20", "¥ 1,234",
  // "1 234,56 pуб.") into minor units. Returns null when nothing parses.
  function parsePrice(text) {
    if (text === undefined || text === null) return null;
    let s = String(text).replace(/[^\d.,]/g, '');
    s = s.replace(/^[.,]+|[.,]+$/g, '');
    if (!s) return null;

    const lastDot = s.lastIndexOf('.');
    const lastComma = s.lastIndexOf(',');
    const lastSep = Math.max(lastDot, lastComma);
    let intPart = s;
    let fracPart = '';
    if (lastSep >= 0) {
      const after = s.slice(lastSep + 1);
      const bothUsed = lastDot >= 0 && lastComma >= 0;
      // A trailing group of 1-2 digits is a decimal part; 3 digits is a thousands group
      // unless both separators appear (then the last one is always the decimal).
      if (bothUsed || after.length <= 2) {
        intPart = s.slice(0, lastSep);
        fracPart = after;
      }
    }
    intPart = intPart.replace(/[.,]/g, '') || '0';
    fracPart = (fracPart + '00').slice(0, 2);
    const value = parseInt(intPart, 10) * 100 + parseInt(fracPart, 10);
    return Number.isFinite(value) ? value : null;
  }

  const api = {
    DEFAULT_WALLET,
    buyerPriceFromSellerReceives,
    feesFromBuyerPrice,
    sellerReceivesFromBuyerPrice,
    parsePrice,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.SFS = root.SFS || {};
  root.SFS.fees = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
