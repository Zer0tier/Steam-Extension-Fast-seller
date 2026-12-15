# Steam-Extension-Fast-seller

A Chrome / Edge extension (Manifest V3) for fast selling Steam trading cards and other inventory items: select many items at once, choose how many of each to sell, check current Community Market prices, and list them all in one go.

## Features

- **Fast Sell panel** on your Steam inventory page (big green button on the right of the profile header, or click the toolbar icon).
- **Bulk select**: tick items one by one or select everything shown; filter by name.
- **Quantities**: identical items are grouped. Set how many copies to sell (stacked items like gems sell as one listing per stack).
- **Price check**: pulls the lowest listing, median sale price and 24h volume from the Steam Market, cached for 10 minutes.
- **Fast bulk pricing for trading cards**: with the default "Lowest listing" rule, Steam items are priced one game at a time with a single market search that covers every card, foil, background and emoticon of that game, instead of one request per item. Results are only used when they come back in your wallet currency; anything else falls back to a normal per-item check. Fresh cached prices cost no request at all, and the log says how many requests each check used.
- **Pricing rules**: base the price on the lowest listing, the median, or the higher of the two, plus or minus a few cents (default: undercut the lowest listing by 1 cent). Type a price in any row to override it.
- **Fee-aware**: shows what the buyer pays and what you actually receive, using the same fee math as Steam's own sell dialog (and the item's own publisher fee where it has one).
- **Safety**: confirmation before listing with the total you'll receive, a warning for items priced far below their median sale, a Stop button, and sold rows are deselected so nothing is listed twice.
- **Rate limits respected**: requests go one at a time with spacing you can adjust (default one price check every 4s and one listing every 2s), and the extension backs off automatically (60s, then doubling) when Steam says "too many requests".

## Install (developer mode)

1. Download or clone this repository.
2. Open `chrome://extensions` (or `edge://extensions`) and turn on **Developer mode**.
3. Click **Load unpacked** and pick this folder (the one containing `manifest.json`).
4. Open your Steam inventory at https://steamcommunity.com/my/inventory/ while signed in.

## Use

1. Click **Fast Sell**. Pick the inventory (Steam cards are under "Steam", app 753 context 6) and press **Load** if needed.
2. Tick the items to sell and adjust **Qty to sell**.
3. Press **Check prices**. Adjust the pricing rule or type your own prices.
4. Press **Sell selected** and confirm.
5. Approve the listings in the Steam Mobile app (Steam requires mobile confirmation for market listings).

## Notes

- Steam does not publish its market rate limits. Being too aggressive can get your IP temporarily blocked from the market, so avoid lowering the intervals much.
- The extension only talks to steamcommunity.com using your existing signed-in session. It never sees your password and sends nothing anywhere else.
- Automating market actions may be against the Steam Subscriber Agreement. Use at your own risk.

## Development

- `src/fees.js` fee math and price parsing
- `src/rate-limiter.js` request spacing and backoff
- `src/steam-api.js` inventory, price and sell requests
- `src/panel.js`, `src/panel.css` the UI
- `src/page-bridge.js` reads Steam's page globals (wallet currency, session) in the page's own context

Tests run in the browser. Serve the folder over http (any static server) and open:

- `tests/fees.test.html` fee math and price parsing checks (tab title shows PASS/FAIL)
- `tests/panel.mock.html` the full panel against a fake Steam; no real requests are made

## License

MIT, see [LICENSE](LICENSE).
