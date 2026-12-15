// Talks to steamcommunity.com with the signed-in user's own session (the content
// script runs on the inventory page, so cookies and Referer come with it).
(function (root) {
  'use strict';
  const SFS = root.SFS;
  const { parsePrice } = SFS.fees;

  const ORIGIN = 'https://steamcommunity.com';
  const PRICE_CACHE_KEY = 'sfsPriceCache';

  class SteamError extends Error {
    constructor(message, { status, rateLimited, retryable } = {}) {
      super(message);
      this.status = status;
      this.rateLimited = !!rateLimited;
      this.retryable = !!retryable;
    }
  }

  function getCookie(name) {
    const m = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
    return m ? decodeURIComponent(m[1]) : null;
  }

  // Ask the page-world bridge for Steam's globals.
  function getPageInfo(timeoutMs = 1500) {
    return new Promise((resolve) => {
      const done = (info) => {
        document.removeEventListener('sfs:page-info', handler);
        clearTimeout(timer);
        resolve(info);
      };
      const handler = (e) => {
        try {
          done(JSON.parse(e.detail));
        } catch (err) {
          done({});
        }
      };
      const timer = setTimeout(() => done({}), timeoutMs);
      document.addEventListener('sfs:page-info', handler);
      document.dispatchEvent(new CustomEvent('sfs:request-page-info'));
    });
  }

  // "A$ 1,23" -> "A$"; "1,23€" -> "€". Used to tell currencies apart.
  function currencySignature(text) {
    if (!text) return '';
    return String(text).replace(/[\d.,\s ]/g, '');
  }

  function isRateLimitMessage(msg) {
    return /too many|try again later|rate limit/i.test(msg || '');
  }

  class SteamApi {
    constructor({ settings, log }) {
      this.settings = settings;
      this.log = log || (() => {});
      const onWait = (name, ms) => this.log(`Waiting ${Math.ceil(ms / 1000)}s before more ${name} (Steam rate limit).`);
      this.priceLimiter = new SFS.RateLimiter({ name: 'price checks', minIntervalMs: settings.priceIntervalMs, onWait });
      this.sellLimiter = new SFS.RateLimiter({ name: 'listings', minIntervalMs: settings.sellIntervalMs, onWait });
      this.inventoryLimiter = new SFS.RateLimiter({ name: 'inventory requests', minIntervalMs: 2000, onWait });
      this.priceCache = null;
    }

    applySettings(settings) {
      this.settings = settings;
      this.priceLimiter.minIntervalMs = settings.priceIntervalMs;
      this.sellLimiter.minIntervalMs = settings.sellIntervalMs;
    }

    async init() {
      this.page = await getPageInfo();
      this.sessionId = this.page.sessionId || getCookie('sessionid');
      this.wallet = this.page.wallet || null;
      this.learnCurrency(this.page.priceSample);
      return this.page;
    }

    // ---- Inventory -------------------------------------------------------

    async loadInventory(steamId, appId, contextId, { signal } = {}) {
      const assets = [];
      const descriptions = new Map();
      let startAssetId = null;
      let count = 2000;
      let retries = 0;
      for (let page = 0; page < 50; page++) {
        if (retries > 4) throw new SteamError('Steam keeps rate-limiting inventory requests. Try again later.', { rateLimited: true });
        const params = new URLSearchParams({ l: 'english', count: String(count) });
        if (startAssetId) params.set('start_assetid', startAssetId);
        const url = `${ORIGIN}/inventory/${steamId}/${appId}/${contextId}?${params}`;
        const res = await this.inventoryLimiter.schedule(() => fetch(url, { credentials: 'include', signal }), { signal });
        if (res.status === 429) {
          const ms = this.inventoryLimiter.backoff();
          this.log(`Steam rate-limited the inventory request. Retrying in ${Math.round(ms / 1000)}s.`);
          retries++;
          page--;
          continue;
        }
        if (res.status === 400 && count > 500) {
          count = 500; // some inventories reject large pages
          page--;
          continue;
        }
        if (res.status === 403) throw new SteamError('Inventory is private or you are not signed in.', { status: 403 });
        if (!res.ok) throw new SteamError(`Inventory request failed (HTTP ${res.status}).`, { status: res.status });
        this.inventoryLimiter.ok();
        const data = await res.json();
        if (!data || data.success !== 1) {
          throw new SteamError((data && (data.error || data.Error)) || 'Steam returned an empty inventory response.');
        }
        (data.assets || []).forEach((a) => assets.push(a));
        (data.descriptions || []).forEach((d) => descriptions.set(`${d.classid}_${d.instanceid}`, d));
        if (data.more_items && data.last_assetid) startAssetId = data.last_assetid;
        else break;
      }
      return groupInventory(assets, descriptions, appId, contextId);
    }

    // ---- Prices ----------------------------------------------------------

    async loadCache() {
      if (this.priceCache) return this.priceCache;
      const stored = await chrome.storage.local.get(PRICE_CACHE_KEY);
      this.priceCache = stored[PRICE_CACHE_KEY] || {};
      return this.priceCache;
    }

    async saveCache() {
      const ttl = this.settings.cacheMinutes * 60000;
      const now = Date.now();
      for (const [k, v] of Object.entries(this.priceCache)) if (now - v.at > ttl) delete this.priceCache[k];
      await chrome.storage.local.set({ [PRICE_CACHE_KEY]: this.priceCache });
    }

    currencyId() {
      return (this.wallet && this.wallet.wallet_currency) || this.settings.fallbackCurrency || 1;
    }

    cacheKey(appId, marketHashName) {
      return `${this.currencyId()}|${appId}|${marketHashName}`;
    }

    // A cached price that is still fresh. Entries from a bulk search have no
    // median/volume, so they only count when `needFull` is false.
    async getCachedPrice(appId, marketHashName, { needFull = false } = {}) {
      await this.loadCache();
      const cached = this.priceCache[this.cacheKey(appId, marketHashName)];
      if (!cached || Date.now() - cached.at >= this.settings.cacheMinutes * 60000) return null;
      if (needFull && cached.source === 'search') return null;
      return Object.assign({ cached: true }, cached);
    }

    // Remember how prices in the wallet currency look ("A$", "€", "pуб." ...) so
    // bulk search results are only trusted when they are in the same currency.
    learnCurrency(text) {
      const sig = currencySignature(text);
      if (sig && !this.currencySig) this.currencySig = sig;
    }

    // Bulk lookup: one market search returns the lowest listing of every item of
    // one game (cards, foils, backgrounds, emoticons, boosters) in the Steam
    // inventory (app 753). Saves a request per item. Returns the number of
    // prices stored; 0 when the results could not be trusted.
    async prefetchSteamGamePrices(gameAppId, { signal } = {}) {
      if (!this.currencySig) return 0;
      await this.loadCache();
      let stored = 0;
      for (let start = 0; start < 500; start += 100) {
        const params = new URLSearchParams({
          query: '',
          start: String(start),
          count: '100',
          search_descriptions: '0',
          sort_column: 'name',
          sort_dir: 'asc',
          appid: '753',
          norender: '1',
          l: 'english',
          currency: String(this.currencyId()),
        });
        params.append('category_753_Game[]', `tag_app_${gameAppId}`);
        let res;
        for (let attempt = 0; attempt < 4; attempt++) {
          res = await this.priceLimiter.schedule(
            () => fetch(`${ORIGIN}/market/search/render/?${params}`, { credentials: 'include', signal }),
            { signal }
          );
          if (res.status !== 429) break;
          const ms = this.priceLimiter.backoff();
          this.log(`Steam rate-limited price checks. Pausing ${Math.round(ms / 1000)}s.`);
        }
        if (!res.ok) return stored;
        this.priceLimiter.ok();
        const data = await res.json().catch(() => null);
        if (!data || !data.success || !Array.isArray(data.results)) return stored;
        const now = Date.now();
        for (const r of data.results) {
          const name = r.hash_name || (r.asset_description && r.asset_description.market_hash_name);
          if (!name) continue;
          const listings = parseInt(r.sell_listings, 10) || 0;
          let lowest = null;
          if (listings > 0) {
            if (currencySignature(r.sell_price_text) !== this.currencySig) return stored; // other currency: don't trust
            lowest = parsePrice(r.sell_price_text);
          }
          this.priceCache[this.cacheKey('753', name)] = { lowest, median: null, volume: null, listings, at: now, source: 'search' };
          stored++;
        }
        if (start + 100 >= (data.total_count || 0)) break;
      }
      await this.saveCache();
      return stored;
    }

    // Returns { lowest, median, volume, at } with prices in minor units.
    async getPrice(appId, marketHashName, { force = false, signal } = {}) {
      await this.loadCache();
      const currency = this.currencyId();
      const key = `${currency}|${appId}|${marketHashName}`;
      if (!force) {
        const cached = await this.getCachedPrice(appId, marketHashName, { needFull: true });
        if (cached) return cached;
      }

      for (let attempt = 0; attempt < 4; attempt++) {
        const params = new URLSearchParams({
          appid: String(appId),
          currency: String(currency),
          market_hash_name: marketHashName,
        });
        const res = await this.priceLimiter.schedule(
          () => fetch(`${ORIGIN}/market/priceoverview/?${params}`, { credentials: 'include', signal }),
          { signal }
        );
        if (res.status === 429) {
          const ms = this.priceLimiter.backoff();
          this.log(`Steam rate-limited price checks. Pausing ${Math.round(ms / 1000)}s.`);
          continue;
        }
        if (res.status >= 500) {
          // priceoverview answers 500 for items with no market data
          throw new SteamError('No market data for this item.', { status: res.status });
        }
        if (!res.ok) throw new SteamError(`Price request failed (HTTP ${res.status}).`, { status: res.status });
        this.priceLimiter.ok();
        const data = await res.json();
        if (!data || !data.success) throw new SteamError('Steam has no price for this item.');
        this.learnCurrency(data.lowest_price || data.median_price);
        const entry = {
          lowest: parsePrice(data.lowest_price),
          median: parsePrice(data.median_price),
          volume: data.volume ? parseInt(String(data.volume).replace(/[^\d]/g, ''), 10) : 0,
          at: Date.now(),
        };
        this.priceCache[key] = entry;
        await this.saveCache();
        return entry;
      }
      throw new SteamError('Still rate-limited after several retries.', { rateLimited: true });
    }

    // ---- Selling ---------------------------------------------------------

    // `sellerReceives` is the per-unit amount (minor units) after fees, which
    // is what Steam's sellitem endpoint takes as `price`.
    async sellAsset({ appId, contextId, assetId, amount, sellerReceives }, { signal } = {}) {
      if (!this.sessionId) throw new SteamError('No Steam session found. Make sure you are signed in.');
      for (let attempt = 0; attempt < 4; attempt++) {
        const body = new URLSearchParams({
          sessionid: this.sessionId,
          appid: String(appId),
          contextid: String(contextId),
          assetid: String(assetId),
          amount: String(amount),
          price: String(sellerReceives),
        });
        const res = await this.sellLimiter.schedule(
          () =>
            fetch(`${ORIGIN}/market/sellitem/`, {
              method: 'POST',
              credentials: 'include',
              headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
              body,
              signal,
            }),
          { signal }
        );
        let data = null;
        try {
          data = await res.json();
        } catch (e) {
          /* body may be empty */
        }
        const message = (data && data.message) || '';

        if (res.status === 429 || isRateLimitMessage(message)) {
          const ms = this.sellLimiter.backoff();
          this.log(`Steam rate-limited listings. Pausing ${Math.round(ms / 1000)}s.`);
          continue;
        }
        if (data && data.success) {
          this.sellLimiter.ok();
          return {
            ok: true,
            needsConfirmation: !!(data.requires_confirmation || data.needs_mobile_confirmation || data.needs_email_confirmation),
          };
        }
        if (res.status >= 500 && attempt < 3) {
          // Steam's "There was a problem listing your item" is often transient.
          this.log(`Steam had a temporary error (HTTP ${res.status}). Retrying.`);
          await SFS.sleep(3000 * (attempt + 1));
          continue;
        }
        if (res.status === 401 || res.status === 403) {
          throw new SteamError('Steam rejected the session. Refresh the inventory page and try again.', { status: res.status });
        }
        throw new SteamError(message || `Listing failed (HTTP ${res.status}).`, { status: res.status });
      }
      throw new SteamError('Still rate-limited after several retries.', { rateLimited: true });
    }
  }

  // Group individual assets by market name so the user picks a quantity per item type.
  function groupInventory(assets, descriptions, appId, contextId) {
    const groups = new Map();
    for (const a of assets) {
      const d = descriptions.get(`${a.classid}_${a.instanceid}`);
      if (!d) continue;
      const key = d.market_hash_name || `${a.classid}_${a.instanceid}`;
      let g = groups.get(key);
      if (!g) {
        g = {
          key,
          appId: String(appId),
          contextId: String(contextId),
          marketHashName: d.market_hash_name || null,
          name: d.market_name || d.name || key,
          type: d.type || '',
          icon: d.icon_url || null,
          nameColor: d.name_color || null,
          marketable: !!d.marketable,
          // For Steam items (app 753): the game a card/background/emote belongs to.
          gameAppId: d.market_fee_app
            ? String(d.market_fee_app)
            : ((d.market_hash_name || '').match(/^(\d+)-/) || [])[1] || null,
          publisherFee: d.market_fee !== undefined && d.market_fee !== null ? d.market_fee : null,
          assets: [],
          total: 0,
        };
        groups.set(key, g);
      }
      const amount = parseInt(a.amount, 10) || 1;
      g.assets.push({ assetId: String(a.assetid), amount });
      g.total += amount;
    }
    return [...groups.values()].sort((x, y) => Number(y.marketable) - Number(x.marketable) || x.name.localeCompare(y.name));
  }

  SFS.SteamApi = SteamApi;
  SFS.SteamError = SteamError;
  SFS.groupInventory = groupInventory;
})(typeof globalThis !== 'undefined' ? globalThis : this);
