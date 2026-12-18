# The Vault (WoW addon)

Auction House prices from **The Vault** (https://ah-glass.vercel.app) inside World of Warcraft.

- **Tooltip prices:** The Vault's price, 24h change, 7-day average, and the usual priciest and cheapest hour (in your local time) on every commodity's tooltip.
- **`/vault` window:** your ★ watchlist from the website with current and live prices. Scroll with the mouse wheel. A **The Vault** button also appears on the Auction House.
- **Live checks:** with the Auction House open, **Check live prices** asks the game for current listings of each watchlist item, using the site's rule (average of the cheapest 5% of units). The Vault uploader sends these to the site after you log out or `/reload`, so everyone's prices get fresher.
- **Login summary:** how old the prices are, and watchlist items 10% or more under their 7-day average.

A **cog** in the window opens settings: window size, tooltip lines, the best-hours hint, the login summary and the AH button.

Commands: `/vault`, `/vault scan`, `/vault scale 1.2`, `/vault add <item link>`, `/vault remove <item link>`.

## How the data gets in

Addons can't reach the internet. The Vault uploader (a small program on your PC, from the My Gold page) writes prices into a second addon folder, `TheVault_Data`, every 30 minutes. WoW loads it when you log in or `/reload`. The uploader creates that folder itself, so this package ships only `TheVault`. That way, updating the addon from CurseForge never wipes your price data.

## Files

- `TheVault/` is the addon, the only folder in the CurseForge package.
- `TheVault_Data/` is a reference copy of the data addon that the uploader writes. Not packaged.
- `TheVault.zip` is the downloadable build served at /addon/TheVault.zip.

## Before publishing on CurseForge

1. Make a CurseForge author account and create a project: Game **World of Warcraft**, category **Auction & Economy**.
2. Pick a license. MIT is a common choice for addons.
3. Upload `TheVault.zip` (one `TheVault` folder inside), with game version **12.1.7** and release type **Beta** while testing.
4. Add a screenshot of a tooltip and the `/vault` window, and paste the description above. Say clearly that prices need the free uploader on your PC, as TSM does for its desktop app.
5. After each WoW patch, update `## Interface:` in `TheVault.toc` (and in the uploader's `DATA_TOC`) to the new number from `/dump select(4, GetBuildInfo())`.
