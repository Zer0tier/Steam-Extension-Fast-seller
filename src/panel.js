// The Fast Sell panel that opens over the Steam inventory page.
(function (root) {
  'use strict';
  const SFS = root.SFS;
  const { sellerReceivesFromBuyerPrice, buyerPriceFromSellerReceives, parsePrice } = SFS.fees;

  const DEFAULT_SETTINGS = {
    priceIntervalMs: 4000, // ~15 price checks a minute
    sellIntervalMs: 2000,
    cacheMinutes: 10,
    priceMode: 'lowest', // lowest | median | max
    offsetCents: -1, // added to the chosen market price
    minBuyerCents: 3,
    warnBelowMedianPct: 50,
    fallbackCurrency: 1,
  };

  const INVENTORIES = [
    { label: 'Steam (cards, backgrounds, emotes)', appId: '753', contextId: '6' },
    { label: 'Counter-Strike 2', appId: '730', contextId: '2' },
    { label: 'Team Fortress 2', appId: '440', contextId: '2' },
    { label: 'Dota 2', appId: '570', contextId: '2' },
    { label: 'Rust', appId: '252490', contextId: '2' },
  ];

  const IMG = 'https://community.cloudflare.steamstatic.com/economy/image/';

  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
      else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
      else node.setAttribute(k, v === true ? '' : v);
    }
    for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) node.append(c);
    return node;
  }

  class Panel {
    constructor() {
      this.rows = [];
      this.busy = false;
      this.abort = null;
    }

    async open() {
      if (this.root) {
        this.root.hidden = false;
        return;
      }
      const stored = await chrome.storage.sync.get('sfsSettings');
      this.settings = Object.assign({}, DEFAULT_SETTINGS, stored.sfsSettings || {});
      this.api = new SFS.SteamApi({ settings: this.settings, log: (m) => this.log(m) });
      this.page = await this.api.init();
      this.build();
      this.money = this.makeFormatter(this.page.currencyCode);

      if (!this.page.steamId) {
        this.log('You do not seem to be signed in to Steam on this page.');
      } else if (this.page.ownerSteamId && this.page.ownerSteamId !== String(this.page.steamId)) {
        this.log('This is someone else\'s inventory. Open your own inventory to sell.');
      } else {
        this.loadInventory();
      }
    }

    makeFormatter(code) {
      let fmt = null;
      if (code) {
        try {
          fmt = new Intl.NumberFormat(undefined, { style: 'currency', currency: code });
        } catch (e) {
          fmt = null;
        }
      }
      return (cents) => {
        if (cents === null || cents === undefined || Number.isNaN(cents)) return '–';
        return fmt ? fmt.format(cents / 100) : (cents / 100).toFixed(2);
      };
    }

    // ---- Layout ------------------------------------------------------------

    build() {
      const s = this.settings;
      const invSelect = el('select', { class: 'sfs-input', title: 'Which inventory to load' });
      const active = this.page.activeAppId ? `${this.page.activeAppId}/${this.page.activeContextId}` : '753/6';
      const known = INVENTORIES.map((i) => `${i.appId}/${i.contextId}`);
      if (!known.includes(active)) invSelect.append(el('option', { value: active, text: `Current (${active})` }));
      INVENTORIES.forEach((i) => invSelect.append(el('option', { value: `${i.appId}/${i.contextId}`, text: i.label })));
      invSelect.append(el('option', { value: 'custom', text: 'Other app/context…' }));
      invSelect.value = active;
      this.invSelect = invSelect;

      this.filterInput = el('input', { class: 'sfs-input', type: 'search', placeholder: 'Filter by name', oninput: () => this.renderRows() });
      this.onlyMarketable = el('input', { type: 'checkbox', checked: true, onchange: () => this.renderRows() });

      this.modeSelect = el('select', { class: 'sfs-input', title: 'Which market price to base the listing on' },
        el('option', { value: 'lowest', text: 'Lowest listing' }),
        el('option', { value: 'median', text: 'Median sale price' }),
        el('option', { value: 'max', text: 'Higher of lowest / median' }));
      this.modeSelect.value = s.priceMode;
      this.modeSelect.addEventListener('change', () => this.saveSetting('priceMode', this.modeSelect.value, true));

      this.offsetInput = el('input', { class: 'sfs-input sfs-num', type: 'number', step: '1', value: s.offsetCents,
        title: 'Cents added to the market price. -1 undercuts the lowest listing by one cent.' });
      this.offsetInput.addEventListener('change', () => this.saveSetting('offsetCents', parseInt(this.offsetInput.value, 10) || 0, true));

      this.priceIntervalInput = el('input', { class: 'sfs-input sfs-num', type: 'number', min: '2', step: '0.5', value: s.priceIntervalMs / 1000 });
      this.priceIntervalInput.addEventListener('change', () => this.saveSetting('priceIntervalMs', Math.max(2000, parseFloat(this.priceIntervalInput.value) * 1000 || 4000)));
      this.sellIntervalInput = el('input', { class: 'sfs-input sfs-num', type: 'number', min: '1', step: '0.5', value: s.sellIntervalMs / 1000 });
      this.sellIntervalInput.addEventListener('change', () => this.saveSetting('sellIntervalMs', Math.max(1000, parseFloat(this.sellIntervalInput.value) * 1000 || 2000)));

      this.btnLoad = el('button', { class: 'sfs-btn', text: 'Load', onclick: () => this.loadInventory() });
      this.btnCheck = el('button', { class: 'sfs-btn', text: 'Check prices', title: 'Look up current market prices for the selected items', onclick: () => this.checkPrices() });
      this.btnSell = el('button', { class: 'sfs-btn sfs-btn-primary', text: 'Sell selected', onclick: () => this.sellSelected() });
      this.btnStop = el('button', { class: 'sfs-btn sfs-btn-danger', text: 'Stop', disabled: true, onclick: () => this.stop() });

      this.selectAll = el('input', { type: 'checkbox', title: 'Select all shown', onchange: () => this.toggleAll(this.selectAll.checked) });
      this.tbody = el('tbody');
      this.summary = el('div', { class: 'sfs-summary' });
      this.progress = el('div', { class: 'sfs-progress' }, el('div', { class: 'sfs-progress-bar' }));
      this.logBox = el('div', { class: 'sfs-log' });

      this.root = el('div', { class: 'sfs-overlay' },
        el('div', { class: 'sfs-panel', role: 'dialog', 'aria-label': 'Fast Sell' },
          el('div', { class: 'sfs-header' },
            el('h2', { text: 'Fast Sell' }),
            el('span', { class: 'sfs-sub', text: this.page.currencyCode ? `Prices in ${this.page.currencyCode}` : '' }),
            el('button', { class: 'sfs-close', title: 'Close', text: '×', onclick: () => (this.root.hidden = true) })),
          el('div', { class: 'sfs-toolbar' },
            invSelect, this.btnLoad, this.filterInput,
            el('label', { class: 'sfs-check' }, this.onlyMarketable, ' Marketable only')),
          el('div', { class: 'sfs-toolbar' },
            el('label', {}, 'Price from ', this.modeSelect),
            el('label', {}, ' + cents ', this.offsetInput),
            el('button', { class: 'sfs-btn', text: 'Re-apply to selected', title: 'Recalculate the price of the selected rows from market data, replacing manual edits', onclick: () => this.reapplyPricing() }),
            el('span', { class: 'sfs-spacer' }),
            el('label', { title: 'Seconds between price checks' }, 'Price check every ', this.priceIntervalInput, 's'),
            el('label', { title: 'Seconds between listings' }, ' List every ', this.sellIntervalInput, 's')),
          el('div', { class: 'sfs-table-wrap' },
            el('table', { class: 'sfs-table' },
              el('thead', {}, el('tr', {},
                el('th', {}, this.selectAll), el('th', {}), el('th', { text: 'Item' }), el('th', { text: 'Owned' }),
                el('th', { text: 'Qty to sell' }), el('th', { text: 'Lowest' }), el('th', { text: 'Median' }),
                el('th', { text: 'Sold 24h' }), el('th', { text: 'Buyer pays' }), el('th', { text: 'You get' }),
                el('th', { text: 'Status' }))),
              this.tbody)),
          el('div', { class: 'sfs-footer' },
            this.summary, el('span', { class: 'sfs-spacer' }), this.btnCheck, this.btnSell, this.btnStop),
          this.progress,
          this.logBox));

      invSelect.addEventListener('change', () => {
        if (invSelect.value === 'custom') {
          const v = prompt('Enter appid/contextid, for example 753/6', '753/6');
          if (v && /^\d+\/\d+$/.test(v.trim())) {
            const opt = el('option', { value: v.trim(), text: v.trim() });
            invSelect.insertBefore(opt, invSelect.lastChild);
            invSelect.value = v.trim();
          } else {
            invSelect.value = active;
          }
        }
      });

      document.body.append(this.root);
    }

    async saveSetting(key, value, reprice) {
      this.settings[key] = value;
      this.api.applySettings(this.settings);
      await chrome.storage.sync.set({ sfsSettings: this.settings });
      if (reprice) {
        this.rows.forEach((r) => this.autoPrice(r));
        this.renderRows();
      }
    }

    log(message) {
      if (!this.logBox) return;
      const time = new Date().toLocaleTimeString();
      this.logBox.prepend(el('div', { text: `${time}  ${message}` }));
      while (this.logBox.childNodes.length > 200) this.logBox.lastChild.remove();
    }

    setProgress(done, total) {
      const bar = this.progress.firstChild;
      bar.style.width = total ? `${Math.round((done / total) * 100)}%` : '0';
    }

    setBusy(busy) {
      this.busy = busy;
      [this.btnLoad, this.btnCheck, this.btnSell, this.invSelect].forEach((b) => (b.disabled = busy));
      this.btnStop.disabled = !busy;
      if (busy) this.abort = new AbortController();
    }

    stop() {
      if (this.abort) this.abort.abort();
      this.log('Stopping after the current request…');
    }

    // ---- Data --------------------------------------------------------------

    async loadInventory() {
      const [appId, contextId] = this.invSelect.value.split('/');
      this.setBusy(true);
      this.tbody.replaceChildren(el('tr', {}, el('td', { colspan: '11', class: 'sfs-empty', text: 'Loading inventory…' })));
      try {
        const groups = await this.api.loadInventory(this.page.steamId, appId, contextId, { signal: this.abort.signal });
        this.rows = groups.map((g) => ({
          ...g,
          selected: false,
          qty: g.total,
          price: null,
          buyerPrice: null,
          manualPrice: false,
          status: '',
          statusKind: '',
        }));
        const marketable = this.rows.filter((r) => r.marketable).length;
        this.log(`Loaded ${this.rows.length} item types (${marketable} marketable) from ${appId}/${contextId}.`);
      } catch (e) {
        this.rows = [];
        this.log(e.name === 'AbortError' ? 'Stopped.' : `Could not load inventory: ${e.message}`);
      } finally {
        this.setBusy(false);
        this.renderRows();
      }
    }

    visibleRows() {
      const q = this.filterInput.value.trim().toLowerCase();
      return this.rows.filter(
        (r) => (!this.onlyMarketable.checked || r.marketable) && (!q || r.name.toLowerCase().includes(q) || r.type.toLowerCase().includes(q))
      );
    }

    selectedRows() {
      return this.rows.filter((r) => r.selected && r.marketable && r.qty > 0 && r.assets.length);
    }

    toggleAll(on) {
      this.visibleRows().forEach((r) => {
        if (r.marketable) r.selected = on;
      });
      this.renderRows();
    }

    // Choose a buyer price from market data according to the pricing settings.
    autoPrice(row) {
      if (row.manualPrice || !row.price) return;
      const { lowest, median } = row.price;
      let base;
      if (this.settings.priceMode === 'median') base = median ?? lowest;
      else if (this.settings.priceMode === 'max') base = Math.max(lowest || 0, median || 0) || null;
      else base = lowest ?? median;
      if (!base) {
        row.buyerPrice = null;
        return;
      }
      row.buyerPrice = Math.max(this.minBuyerPrice(row), base + (this.settings.offsetCents || 0));
    }

    // The smallest buyer price where the seller still receives at least 1 cent.
    minBuyerPrice(row) {
      const floor = buyerPriceFromSellerReceives(1, row.publisherFee, this.api.wallet).amount;
      return Math.max(floor, this.settings.minBuyerCents || 0);
    }

    reapplyPricing() {
      this.rows.filter((r) => r.selected).forEach((r) => {
        r.manualPrice = false;
        this.autoPrice(r);
      });
      this.renderRows();
    }

    applyPrice(row, price, label) {
      row.price = price;
      this.autoPrice(row);
      this.setStatus(row, label, '');
    }

    // Price checking, cheapest first:
    //  1. fresh prices from the cache cost nothing;
    //  2. Steam items (app 753) are looked up per game with one market search
    //     that covers every card, foil, background and emote of that game;
    //  3. whatever is left is checked one item at a time.
    // Steps 2 and 3 share one rate limiter, so Steam sees the same request pace.
    async checkPrices({ rows, force = false } = {}) {
      rows = rows || this.selectedRows();
      if (!rows.length) {
        this.log('Select some items first.');
        return;
      }
      this.setBusy(true);
      const signal = this.abort.signal;
      const needFull = this.settings.priceMode !== 'lowest';
      let done = 0;
      const tick = () => this.setProgress(++done, rows.length);
      let requests = 0;
      try {
        let todo = [];
        for (const row of rows) {
          const cached = !force && row.marketHashName
            ? await this.api.getCachedPrice(row.appId, row.marketHashName, { needFull })
            : null;
          if (cached) {
            this.applyPrice(row, cached, 'Price (cached)');
            tick();
          } else {
            todo.push(row);
          }
        }

        if (!needFull && todo.length > 1) {
          const byGame = new Map();
          for (const row of todo) {
            if (row.appId !== '753' || !row.gameAppId) continue;
            if (!byGame.has(row.gameAppId)) byGame.set(row.gameAppId, []);
            byGame.get(row.gameAppId).push(row);
          }
          for (const [game, gameRows] of byGame) {
            if (signal.aborted) break;
            if (gameRows.length < 2) continue; // a single item is just as cheap to check directly
            if (!this.api.currencySig) {
              // Learn the wallet currency's format from one normal check first.
              await this.fetchRowPrice(gameRows.shift(), signal);
              requests++;
              tick();
              todo = todo.filter((r) => r.price === null || r.price === undefined);
            }
            gameRows.forEach((r) => this.setStatus(r, 'Checking price…', 'busy'));
            const stored = await this.api.prefetchSteamGamePrices(game, { signal });
            requests++;
            for (const row of gameRows) {
              const cached = stored ? await this.api.getCachedPrice(row.appId, row.marketHashName) : null;
              if (cached) {
                this.applyPrice(row, Object.assign(cached, { cached: false }), cached.lowest ? 'Price checked (bulk)' : 'No listings');
                todo = todo.filter((r) => r !== row);
                tick();
              } else {
                this.setStatus(row, '', '');
              }
            }
          }
        }

        if (todo.length > 1) {
          this.log(`Checking ${todo.length} item price(s) one by one (one every ~${this.settings.priceIntervalMs / 1000}s).`);
        }
        for (const row of todo) {
          if (signal.aborted) break;
          await this.fetchRowPrice(row, signal, force);
          requests++;
          tick();
        }
        if (rows.length > 1) this.log(`Priced ${rows.length} item type(s) with ${requests} request(s) to Steam.`);
      } catch (e) {
        if (e.name !== 'AbortError') this.log(`Price check stopped: ${e.message}`);
      } finally {
        this.setBusy(false);
        this.setProgress(0, 0);
        this.renderRows();
      }
    }

    async fetchRowPrice(row, signal, force = false) {
      if (!row.marketHashName) {
        this.setStatus(row, 'No market name', 'err');
        return;
      }
      this.setStatus(row, 'Checking price…', 'busy');
      try {
        row.price = await this.api.getPrice(row.appId, row.marketHashName, { signal, force });
        this.autoPrice(row);
        this.setStatus(row, row.price.cached ? 'Price (cached)' : 'Price checked', '');
      } catch (e) {
        if (e.name === 'AbortError') {
          this.setStatus(row, '', '');
          throw e;
        }
        this.setStatus(row, e.message, 'err');
      }
    }

    async sellSelected() {
      const rows = this.selectedRows();
      if (!rows.length) {
        this.log('Select at least one marketable item with a quantity above 0.');
        return;
      }

      // Look up prices that are still missing first.
      const needPrice = rows.filter((r) => !r.buyerPrice && !r.manualPrice);
      if (needPrice.length) {
        await this.checkPrices({ rows: needPrice });
        if (this.abort && this.abort.signal.aborted) return;
      }

      const ready = rows.filter((r) => r.buyerPrice >= this.minBuyerPrice(r));
      const skipped = rows.length - ready.length;
      if (!ready.length) {
        this.log('None of the selected items has a price. Check prices or type one in.');
        return;
      }

      let units = 0;
      let receive = 0;
      const cheap = [];
      for (const r of ready) {
        const per = sellerReceivesFromBuyerPrice(r.buyerPrice, r.publisherFee, this.api.wallet);
        units += r.qty;
        receive += per * r.qty;
        const median = r.price && r.price.median;
        if (median && r.buyerPrice < (median * this.settings.warnBelowMedianPct) / 100) cheap.push(r.name);
      }

      let msg = `List ${units} item(s) across ${ready.length} type(s) for about ${this.money(receive)} after fees?`;
      if (skipped) msg += `\n\n${skipped} selected type(s) have no price and will be skipped.`;
      if (cheap.length) {
        msg += `\n\nWarning: these are priced under ${this.settings.warnBelowMedianPct}% of their median sale price:\n- ${cheap.slice(0, 10).join('\n- ')}`;
        if (cheap.length > 10) msg += `\n…and ${cheap.length - 10} more`;
      }
      msg += '\n\nEach listing may need confirming in the Steam Mobile app.';
      if (!confirm(msg)) return;

      this.setBusy(true);
      const signal = this.abort.signal;
      let listed = 0;
      let failed = 0;
      let needConfirm = 0;
      let unitsDone = 0;
      try {
        for (const row of ready) {
          if (signal.aborted) break;
          const per = sellerReceivesFromBuyerPrice(row.buyerPrice, row.publisherFee, this.api.wallet);
          let remaining = row.qty;
          let rowListed = 0;
          this.setStatus(row, `Listing 0/${row.qty}…`, 'busy');
          while (remaining > 0 && row.assets.length && !signal.aborted) {
            const asset = row.assets[0];
            const amount = Math.min(remaining, asset.amount);
            try {
              const res = await this.api.sellAsset(
                { appId: row.appId, contextId: row.contextId, assetId: asset.assetId, amount, sellerReceives: per },
                { signal }
              );
              if (res.needsConfirmation) needConfirm++;
              listed++;
              rowListed += amount;
              remaining -= amount;
              asset.amount -= amount;
              row.total -= amount;
              if (asset.amount <= 0) row.assets.shift();
              this.setStatus(row, `Listing ${rowListed}/${row.qty}…`, 'busy');
            } catch (e) {
              if (e.name === 'AbortError') break;
              failed++;
              this.log(`${row.name}: ${e.message}`);
              if (e.rateLimited || e.status === 401 || e.status === 403) {
                this.log('Stopping so Steam is not hit again. Try again in a few minutes.');
                this.abort.abort();
                break;
              }
              // Skip this asset (for example, one already listed) and try the next copy.
              row.assets.shift();
              row.total -= asset.amount;
              continue;
            }
            unitsDone += amount;
            this.setProgress(unitsDone, units);
          }
          row.qty = Math.min(row.qty, row.total);
          if (rowListed) this.setStatus(row, `Listed ${rowListed}`, 'ok');
          else if (!signal.aborted) this.setStatus(row, 'Not listed (see log)', 'err');
          // Deselect what was handled so a second click can't relist by accident.
          if (rowListed || row.total <= 0) row.selected = false;
        }
      } finally {
        this.setBusy(false);
        this.setProgress(0, 0);
        this.renderRows();
      }
      let summary = `Done. ${listed} listing(s) created`;
      if (failed) summary += `, ${failed} failed`;
      summary += '.';
      if (needConfirm) summary += ` ${needConfirm} need confirming in the Steam Mobile app.`;
      if (signal.aborted) summary = 'Stopped. ' + summary;
      this.log(summary);
    }

    // ---- Rendering ---------------------------------------------------------

    setStatus(row, text, kind) {
      row.status = text;
      row.statusKind = kind;
      if (row.statusCell) {
        row.statusCell.textContent = text;
        row.statusCell.className = `sfs-status ${kind ? 'sfs-' + kind : ''}`;
      }
      if (row.lowestCell && row.price) {
        row.lowestCell.textContent = this.money(row.price.lowest);
        row.medianCell.textContent = this.money(row.price.median);
        row.volumeCell.textContent = row.price.volume ? String(row.price.volume) : '–';
        if (!row.manualPrice) row.priceInput.value = row.buyerPrice ? (row.buyerPrice / 100).toFixed(2) : '';
        this.updateReceive(row);
      }
    }

    updateReceive(row) {
      if (!row.receiveCell) return;
      const per = row.buyerPrice ? sellerReceivesFromBuyerPrice(row.buyerPrice, row.publisherFee, this.api.wallet) : null;
      row.receiveCell.textContent = per !== null ? this.money(per) : '–';
      row.receiveCell.title = per !== null && row.qty > 1 ? `${this.money(per * row.qty)} for ${row.qty}` : '';
      this.updateSummary();
    }

    updateSummary() {
      const rows = this.selectedRows();
      let units = 0;
      let total = 0;
      for (const r of rows) {
        units += r.qty;
        if (r.buyerPrice) total += sellerReceivesFromBuyerPrice(r.buyerPrice, r.publisherFee, this.api.wallet) * r.qty;
      }
      this.summary.textContent = rows.length
        ? `${rows.length} type(s), ${units} item(s) selected · you get about ${this.money(total)}`
        : 'Nothing selected';
    }

    renderRows() {
      const rows = this.visibleRows();
      this.tbody.replaceChildren();
      if (!rows.length) {
        this.tbody.append(el('tr', {}, el('td', { colspan: '11', class: 'sfs-empty', text: this.rows.length ? 'No items match.' : 'No items loaded.' })));
      }
      const frag = document.createDocumentFragment();
      for (const row of rows) frag.append(this.renderRow(row));
      this.tbody.append(frag);
      const selectable = rows.filter((r) => r.marketable);
      this.selectAll.checked = selectable.length > 0 && selectable.every((r) => r.selected);
      this.updateSummary();
    }

    renderRow(row) {
      const check = el('input', { type: 'checkbox', checked: row.selected, disabled: !row.marketable || !row.total });
      check.addEventListener('change', () => {
        row.selected = check.checked;
        this.updateSummary();
      });

      const qty = el('input', { class: 'sfs-input sfs-num', type: 'number', min: '0', max: String(row.total), step: '1', value: String(row.qty), disabled: !row.marketable });
      qty.addEventListener('change', () => {
        let v = parseInt(qty.value, 10);
        if (!Number.isFinite(v) || v < 0) v = 0;
        if (v > row.total) v = row.total;
        row.qty = v;
        qty.value = String(v);
        if (v > 0 && !row.selected && row.marketable) {
          row.selected = true;
          check.checked = true;
        }
        this.updateReceive(row);
      });

      const price = el('input', { class: 'sfs-input sfs-price', type: 'text', inputmode: 'decimal', placeholder: '–',
        value: row.buyerPrice ? (row.buyerPrice / 100).toFixed(2) : '', disabled: !row.marketable,
        title: 'What the buyer pays per item. Type to set your own price.' });
      price.addEventListener('change', () => {
        const v = parsePrice(price.value);
        if (v === null || price.value.trim() === '') {
          row.manualPrice = false;
          this.autoPrice(row);
        } else {
          row.manualPrice = true;
          row.buyerPrice = Math.max(this.minBuyerPrice(row), v);
          if (row.marketable && !row.selected) {
            row.selected = true;
            check.checked = true;
          }
        }
        price.value = row.buyerPrice ? (row.buyerPrice / 100).toFixed(2) : '';
        price.classList.toggle('sfs-manual', row.manualPrice);
        this.updateReceive(row);
      });
      price.classList.toggle('sfs-manual', row.manualPrice);

      const listingUrl = row.marketHashName
        ? `https://steamcommunity.com/market/listings/${row.appId}/${encodeURIComponent(row.marketHashName)}`
        : null;
      const nameNode = listingUrl
        ? el('a', { href: listingUrl, target: '_blank', rel: 'noopener', text: row.name, title: 'Open market page' })
        : el('span', { text: row.name });
      if (row.nameColor) nameNode.style.color = `#${row.nameColor}`;

      const checkOne = el('button', { class: 'sfs-mini', title: 'Check this price now', text: '↻', disabled: !row.marketable,
        onclick: async () => {
          if (this.busy) return;
          await this.checkPrices({ rows: [row], force: true });
        } });

      row.lowestCell = el('td', { class: 'sfs-r', text: row.price ? this.money(row.price.lowest) : '–' });
      row.medianCell = el('td', { class: 'sfs-r', text: row.price ? this.money(row.price.median) : '–' });
      row.volumeCell = el('td', { class: 'sfs-r', text: row.price && row.price.volume ? String(row.price.volume) : '–' });
      row.receiveCell = el('td', { class: 'sfs-r' });
      row.statusCell = el('td', { class: `sfs-status ${row.statusKind ? 'sfs-' + row.statusKind : ''}`, text: row.status });
      row.priceInput = price;
      this.updateReceive(row);

      return el('tr', { class: row.marketable ? '' : 'sfs-disabled' },
        el('td', {}, check),
        el('td', {}, row.icon ? el('img', { src: `${IMG}${row.icon}/48fx48f`, width: '32', height: '32', loading: 'lazy', alt: '' }) : ''),
        el('td', { class: 'sfs-name' }, nameNode, el('div', { class: 'sfs-type', text: row.marketable ? row.type : `${row.type} · not marketable` })),
        el('td', { class: 'sfs-r', text: String(row.total) }),
        el('td', {}, qty),
        row.lowestCell, row.medianCell, row.volumeCell,
        el('td', { class: 'sfs-nowrap' }, price, checkOne),
        row.receiveCell,
        row.statusCell);
    }
  }

  SFS.Panel = Panel;
  SFS.DEFAULT_SETTINGS = DEFAULT_SETTINGS;
})(typeof globalThis !== 'undefined' ? globalThis : this);
