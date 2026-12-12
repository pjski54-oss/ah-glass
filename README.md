# AH Glass

A CoinGlass-style World of Warcraft Auction House price tracker for retail commodities, shared with friends at one link.

- `index.html` is the page everyone sees.
- `api/snapshot.js` runs every hour on Vercel and saves prices from Blizzard.
- `api/market.js`, `api/search.js`, `api/suggest.js` and `api/track.js` serve the page.
- The Blizzard key lives only in Vercel's settings, never in the page.

## Setup (about 15 minutes, all in the browser)

1. **GitHub:** create a free account at github.com. Make a new repository called `ah-glass` (Private is fine). On its page, choose **uploading an existing file**, drag in everything from this folder, and press **Commit changes**.
2. **Vercel:** sign up at vercel.com with your GitHub account. Choose **Add New → Project**, pick `ah-glass` and press **Deploy**. The first deploy works, but the page shows sample data until steps 3 to 5 are done.
3. **Database:** in the Vercel project, open **Storage → Create Database → Neon (Postgres)**, accept the free plan, and connect it to the project. This adds `DATABASE_URL` for you.
4. **Blizzard key:** open **Settings → Environment Variables** and add:
   - `BLIZZARD_CLIENT_ID`: your client ID
   - `BLIZZARD_CLIENT_SECRET`: your client secret
   - `BLIZZARD_REGION`: `us` (optional, `us` is the default)
5. **Redeploy:** go to **Deployments**, open the menu on the newest one and choose **Redeploy**.
6. Open the site's link. The first visit takes up to a minute while it downloads the first snapshot. Share the link with friends.

## Good to know

- Prices update once an hour. Blizzard only publishes new auction data hourly.
- Each visitor picks their own items, saved in their browser. New visitors start with the items people track most.
- The server keeps 90 days of hourly history for every item anyone has added.
- Price is the average of the cheapest 5% of listed units, so a silly 10-million-gold listing can't move it. Market value ignores listings above 3× the going price.
- If the hourly schedule ever misses a run, the next visit to the site fetches fresh data itself.
- The **Schedules** tab in the Vercel project shows each hourly run, and you can trigger one by hand there.
