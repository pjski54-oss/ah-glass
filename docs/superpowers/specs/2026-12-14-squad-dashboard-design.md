# Squad dashboard — design (short)

**Intent.** A Squad page in AH Glass where the friend group sees everyone's characters side by side: item level, Mythic+ rating and this week's progress, updated on its own, with Discord pings. Approved in chat 2026-12-14.

**Goals**
- Anyone adds a character by name + realm. No login.
- Card per character: class colour, spec, item level, M+ rating, keys this week + M+ vault slots (1/4/8 runs), raid bosses killed this week + raid vault slots (2/4/6 kills).
- Leaderboard sort by item level, M+ rating or keys this week, with ▲/▼ change since the last weekly reset.
- Hourly refresh (same cadence as prices); a visit refreshes stale characters too.
- Discord: Monday-night recap before reset (highest key, biggest item level gain, who finished their vault) and a live ping when someone times a higher key than their season best.

**Non-goals.** Logins, guild import, delve/world vault row, per-user private squads.

**Anti-goals.** Spamming Discord every hour; claiming vault numbers are exact.

**Constraints.** Blizzard's API has no Great Vault endpoint, so vault progress is worked out from Raider.IO weekly runs and Blizzard raid kill timestamps. Lives in the existing Vercel + Neon + plain-HTML project.

**Approaches**
1. *Squad tab inside AH Glass (picked).* Reuses the Blizzard client, database, Discord webhook, hosting and installed app; friends already have the link.
2. Separate site. Clean slate but duplicates all of the above and needs a second link.
3. Discord bot only. No page to look at; harder to compare at a glance.

**How (Claude's calls)**
- `squad.html` page, linked from the Market and My gold headers.
- `squad` table (region-wide, shared by everyone with the link): character key, current stats, week baseline, season-best key.
- `GET/POST/DELETE /api/squad`; private hourly schedule `api/squad-refresh`; recap schedule Tuesday 02:00 UTC (Monday 8 pm Central), before the US reset.
- Data: Blizzard profile (class, spec, item level, last login) + raid encounters; Raider.IO (rating, weekly runs, season best runs). Max 40 characters.

**Left to the builder.** Exact visual layout within the site's existing style.
