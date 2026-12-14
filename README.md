# The Vault

*(Formerly AH Glass. The repository and web address keep the old name.)*

A CoinGlass-style World of Warcraft Auction House price tracker for retail commodities, shared with friends at one link.

- `index.html` is the page everyone sees.
- `api/snapshot.js` runs every hour on Vercel and saves prices from Blizzard.
- `api/market.js`, `api/search.js` (also gives suggestions when called with no search) and `api/track.js` serve the page.
- The Blizzard key lives only in Vercel's settings, never in the page.

## Setup (about 15 minutes, all in the browser)

1. **GitHub:** create a free account at github.com. Make a new repository called `ah-glass` (Private is fine). On its page, choose **uploading an existing file**, drag in everything from this folder, and press **Commit changes**.
2. **Vercel:** sign up at vercel.com with your GitHub account. Choose **Add New → Project**, pick `ah-glass` and press **Deploy**. The first deploy works, but the page shows sample data until steps 3 to 5 are done.
3. **Database:** in the Vercel project, open **Storage → Create Database → Neon (Postgres)**, accept the free plan, and connect it to the project. This adds `DATABASE_URL` for you.
4. **Blizzard key:** open **Settings → Environment Variables** and add:
   - `BLIZZARD_CLIENT_ID`: your client ID
   - `BLIZZARD_CLIENT_SECRET`: your client secret
   - `BLIZZARD_REGION`: `us` (optional, `us` is the default)
   - `DISCORD_WEBHOOK_URL`: for good-buy pings (see below)
5. **Redeploy:** go to **Deployments**, open the menu on the newest one and choose **Redeploy**.
6. Open the site's link. The first visit takes up to a minute while it downloads the first snapshot. Share the link with friends.

## Good to know

- Prices update once an hour. Blizzard only publishes new auction data hourly.
- Each visitor picks their own items, saved in their browser. New visitors start with the items people track most.
- The server keeps 90 days of hourly history for every item anyone has added.
- Price is the average of the cheapest 5% of listed units, so a silly 10-million-gold listing can't move it. Market value ignores listings above 3× the going price.
- If the hourly schedule ever misses a run, the next visit to the site fetches fresh data itself.
- The **Schedules** tab in the Vercel project shows each hourly run, and you can trigger one by hand there.

## Discord pings

1. In Discord, open the channel → **Edit Channel → Integrations → Webhooks → New Webhook**, then **Copy Webhook URL**.
2. In Vercel, add it as `DISCORD_WEBHOOK_URL` under **Settings → Environment Variables**, then redeploy.
3. On the site, tap an item and type a price in "Ping Discord when the price is under" (e.g. `8g 50s`).

The channel gets a ping when:
- an item's price goes under its target. It pings once, then again only after the price climbs back over and dips under again.
- a tracked item falls 15% or more below its average for the last 6 hours. It won't repeat within 6 hours unless it falls another 10%. Set `DROP_PCT` to change the 15%.

- a tracked item's **supply** moves sharply against its last 6 hours: units listed fall 40% or more (the price may climb) or more than double (the price may fall). Only items with at least 500 units listed count, and at most 5 supply pings go out an hour, biggest moves first. Change these with `SUPPLY_DROP_PCT`, `SUPPLY_FLOOD_PCT` and `SUPPLY_MIN_UNITS`.

The price checks use the average of the cheapest 5% of units, so a single cheap bait listing doesn't set them off. Anyone with the site link can set targets.

## Squad

Open **Squad** at the top of the page to see the friend group's characters side by side: item level, Mythic+ rating, best timed key, and this week's Great Vault progress (keys run and raid bosses killed). Anyone with the link can add a character by name and realm, or remove one. Arrows show the change since the weekly reset.

- Characters refresh every hour (the `squad` schedule), and a visit catches up if a run was missed.
- Blizzard has no Great Vault API, so vault slots come from Raider.IO's key runs and Blizzard's raid kills since reset. They can be off by one.
- Discord gets a ping when someone times a higher key than their season best, and a weekly recap Monday around 8:25 pm Central (Tuesday 02:25 UTC, during the hourly squad job), before the US reset. Both use the same `DISCORD_WEBHOOK_URL`.

## Sync devices

Press **Sync** at the top of the market page on your PC, then **Get a code**. On your phone, open **Sync** (or My gold) and type the code. Tracked items, ★ stars, the gold goal and My Gold then stay the same on both. Codes work once and expire after 10 minutes.

## Chart markers

Price charts mark the weekly reset (Tuesdays) and patch days. Add new patches to the `PATCHES` list in `index.html`.

## Install as an app (Android)

Open the site in Chrome on your phone and tap **Install app** (the button at the top of the page, or Chrome's menu → **Install app** / **Add to Home screen**). It gets its own icon and opens full screen. Updates arrive on their own when you push changes to GitHub.
