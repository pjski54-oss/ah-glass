-- The Vault: Auction House prices from The Vault (ah-glass.vercel.app) inside WoW.
--
-- Where the data comes from:
--   * TheVaultData (from the TheVault_Data addon): every commodity's price from The Vault's hourly
--     snapshot, written to disk by The Vault uploader on your PC. Loads at login or /reload.
--   * Live checks: with the Auction House open, "Check live prices" asks the game for current
--     listings of your watchlist items. Results are saved in TheVaultDB.live, and the uploader
--     sends them to The Vault after you log out or /reload, so the site gets fresher prices too.
--
-- Item record in TheVaultData.items[id] (positions; any can be nil):
--   1 price (copper, avg of the cheapest 5% of units)  2 units listed  3 24h change %
--   4 7-day average price  5 usual priciest hour (UTC)  6 usual cheapest hour (UTC)  7 daily spread %
--   8 live price someone saw  9 live units  10 live time (unix seconds)

local ADDON = ...
local GOLD = "|cfff0b90b"
local GREEN, RED, GREY = "|cff0ecb81", "|cfff6465d", "|cff8a929c"

TheVaultDB = TheVaultDB or {}

-- ---------- helpers ----------
local function db()
  TheVaultDB.live = TheVaultDB.live or {}
  return TheVaultDB
end

local function data()
  return type(TheVaultData) == "table" and TheVaultData or nil
end

local function rec(id)
  local d = data()
  return d and d.items and d.items[id]
end

local function money(c)
  if not c then return GREY .. "—|r" end
  c = math.floor(c + 0.5)
  if c >= 10000 then c = math.floor(c / 100) * 100 end -- skip copper on big prices
  return GetMoneyString(c, true)
end

local function pct(v)
  if not v then return GREY .. "—|r" end
  return (v >= 0 and GREEN .. "+" or RED) .. string.format("%.1f%%", v) .. "|r"
end

local function ago(t)
  if not t or t <= 0 then return "never" end
  local s = math.max(0, time() - t)
  if s < 90 then return "just now" end
  if s < 3600 then return math.floor(s / 60) .. " min ago" end
  if s < 172800 then return math.floor(s / 3600) .. " h ago" end
  return math.floor(s / 86400) .. " days ago"
end

-- Hours from the server are UTC; show them in the player's local time.
local function localHour(utcH)
  local off = math.floor((time() - time(date("!*t"))) / 3600 + 0.5)
  local h = (utcH + off) % 24
  if h == 0 then return "12 AM" elseif h < 12 then return h .. " AM" elseif h == 12 then return "12 PM" end
  return (h - 12) .. " PM"
end

-- Newest live price for an item: your own check, or one a friend sent through The Vault.
local function liveOf(id)
  local own = db().live[id]
  local r = rec(id)
  local feed = r and r[8] and { r[8], r[9], r[10] } or nil
  if own and feed then return (own[3] or 0) >= (feed[3] or 0) and own or feed end
  return own or feed
end

local function itemName(id)
  local n = C_Item and C_Item.GetItemNameByID and C_Item.GetItemNameByID(id)
  if not n and C_Item and C_Item.RequestLoadItemDataByID then C_Item.RequestLoadItemDataByID(id) end
  return n or ("Item " .. id)
end

local function say(msg) print(GOLD .. "The Vault|r: " .. msg) end

-- ---------- tooltips ----------
local function addTooltip(tt, id)
  if not id then return end
  local r, lv = rec(id), liveOf(id)
  if not r and not lv then return end
  tt:AddDoubleLine(GOLD .. "The Vault|r", money(r and r[1]))
  if r and r[3] then tt:AddDoubleLine("   24h change", pct(r[3])) end
  if r and r[4] then tt:AddDoubleLine("   7-day average", money(r[4])) end
  if lv and lv[1] then tt:AddDoubleLine("   Live at the AH, " .. ago(lv[3]), money(lv[1])) end
  if r and r[5] and r[6] and (r[7] or 0) >= 2 then
    tt:AddLine(GREY .. "   Usually priciest ~" .. localHour(r[5]) .. ", cheapest ~" .. localHour(r[6]) .. "|r")
  end
end

if TooltipDataProcessor and Enum and Enum.TooltipDataType then
  TooltipDataProcessor.AddTooltipPostCall(Enum.TooltipDataType.Item, function(tt, d)
    if not d or not d.id or not tt.AddDoubleLine then return end
    pcall(addTooltip, tt, d.id) -- never break someone's tooltip
  end)
end

-- ---------- live checks at the Auction House ----------
local scan = { queue = {}, cur = nil, done = 0, total = 0, timer = nil }
local win -- forward

local function ahOpen()
  return AuctionHouseFrame and AuctionHouseFrame:IsShown()
end

local function watchIds()
  local d, out, seen = data(), {}, {}
  local src = (d and d.watch and #d.watch > 0) and d.watch or (d and d.track) or {}
  for _, id in ipairs(src) do
    id = tonumber(id)
    if id and not seen[id] then seen[id] = true; out[#out + 1] = id end
  end
  for id in pairs(db().extra or {}) do
    if not seen[id] then seen[id] = true; out[#out + 1] = id end
  end
  return out
end

-- Same rule as the website: average price of the cheapest 5% of units listed.
local function readCommodity(id)
  local total = C_AuctionHouse.GetCommoditySearchResultsQuantity(id) or 0
  local n = C_AuctionHouse.GetNumCommoditySearchResults(id) or 0
  if total <= 0 or n <= 0 then return nil end
  local need, got, sum = math.max(1, math.ceil(total * 0.05)), 0, 0
  for i = 1, n do
    local info = C_AuctionHouse.GetCommoditySearchResultInfo(id, i)
    if info and info.unitPrice and info.quantity then
      local take = math.min(info.quantity, need - got)
      sum = sum + take * info.unitPrice
      got = got + take
      if got >= need then break end
    end
  end
  if got == 0 then return nil end
  return math.floor(sum / got + 0.5), total
end

local nextQuery

local function finishOne(id, price, qty)
  if price then
    db().live[id] = { price, qty, time() }
  end
  scan.done = scan.done + 1
  scan.cur = nil
  if scan.timer then scan.timer:Cancel(); scan.timer = nil end
  if win and win:IsShown() then win:Refresh() end
  C_Timer.After(0.35, nextQuery)
end

nextQuery = function()
  if scan.cur then return end
  if not ahOpen() then
    if #scan.queue > 0 then say("Auction House closed, stopped the check.") end
    scan.queue = {}
    if win then win:Refresh() end
    return
  end
  local id = table.remove(scan.queue, 1)
  if not id then
    if scan.total > 0 then say(string.format("Checked %d item%s live. They go to The Vault next time you log out or /reload.", scan.done, scan.done == 1 and "" or "s")) end
    scan.total = 0
    if win then win:Refresh() end
    return
  end
  if C_AuctionHouse.IsThrottledMessageSystemReady and not C_AuctionHouse.IsThrottledMessageSystemReady() then
    table.insert(scan.queue, 1, id)
    C_Timer.After(0.5, nextQuery)
    return
  end
  scan.cur = id
  local sorts = { { sortOrder = Enum.AuctionHouseSortOrder.Price, reverseSort = false } }
  C_AuctionHouse.SendSearchQuery(C_AuctionHouse.MakeItemKey(id), sorts, false)
  scan.timer = C_Timer.NewTimer(6, function() scan.timer = nil; if scan.cur == id then finishOne(id, nil) end end)
end

local function startScan()
  if not ahOpen() then say("Open the Auction House first."); return end
  if scan.total > 0 and (#scan.queue > 0 or scan.cur) then say("Already checking…"); return end
  scan.queue, scan.done = watchIds(), 0
  scan.total = #scan.queue
  if scan.total == 0 then say("Your watchlist is empty. Star items on The Vault website, or /vault add <item link>."); return end
  if win then win:Refresh() end
  nextQuery()
end

-- ---------- window (/vault) ----------
local ROWS = 14

local function makeWindow()
  local f = CreateFrame("Frame", "TheVaultFrame", UIParent, "BackdropTemplate")
  f:SetSize(430, 92 + ROWS * 20)
  f:SetPoint("CENTER")
  f:SetFrameStrata("HIGH")
  f:SetMovable(true); f:EnableMouse(true); f:SetClampedToScreen(true)
  f:RegisterForDrag("LeftButton")
  f:SetScript("OnDragStart", f.StartMoving)
  f:SetScript("OnDragStop", f.StopMovingOrSizing)
  f:SetBackdrop({ bgFile = "Interface\\Buttons\\WHITE8x8", edgeFile = "Interface\\Buttons\\WHITE8x8", edgeSize = 1 })
  f:SetBackdropColor(0.043, 0.055, 0.067, 0.96)
  f:SetBackdropBorderColor(0.17, 0.19, 0.22, 1)
  tinsert(UISpecialFrames, "TheVaultFrame") -- Escape closes it
  f:Hide()

  local title = f:CreateFontString(nil, "OVERLAY", "GameFontNormalLarge")
  title:SetPoint("TOPLEFT", 12, -10)
  title:SetText("The " .. GOLD .. "Vault|r")

  local age = f:CreateFontString(nil, "OVERLAY", "GameFontDisableSmall")
  age:SetPoint("LEFT", title, "RIGHT", 10, -1)
  f.age = age

  local close = CreateFrame("Button", nil, f, "UIPanelCloseButton")
  close:SetPoint("TOPRIGHT", 2, 2)

  local heads = { { "Item", 12 }, { "Vault", 190 }, { "24h", 280 }, { "Live", 330 } }
  for _, h in ipairs(heads) do
    local fs = f:CreateFontString(nil, "OVERLAY", "GameFontDisableSmall")
    fs:SetPoint("TOPLEFT", h[2], -40)
    fs:SetText(h[1])
  end

  f.rows = {}
  for i = 1, ROWS do
    local row = CreateFrame("Button", nil, f)
    row:SetSize(406, 20)
    row:SetPoint("TOPLEFT", 12, -38 - i * 20)
    row:SetHighlightTexture("Interface\\Buttons\\WHITE8x8")
    row:GetHighlightTexture():SetVertexColor(1, 1, 1, 0.05)
    row.name = row:CreateFontString(nil, "OVERLAY", "GameFontHighlightSmall")
    row.name:SetPoint("LEFT", 0, 0); row.name:SetWidth(170); row.name:SetJustifyH("LEFT"); row.name:SetWordWrap(false)
    row.price = row:CreateFontString(nil, "OVERLAY", "GameFontHighlightSmall")
    row.price:SetPoint("LEFT", 178, 0)
    row.chg = row:CreateFontString(nil, "OVERLAY", "GameFontHighlightSmall")
    row.chg:SetPoint("LEFT", 268, 0)
    row.live = row:CreateFontString(nil, "OVERLAY", "GameFontHighlightSmall")
    row.live:SetPoint("LEFT", 318, 0)
    row:SetScript("OnEnter", function(self)
      if not self.id then return end
      GameTooltip:SetOwner(self, "ANCHOR_RIGHT")
      GameTooltip:SetItemByID(self.id)
      GameTooltip:Show()
    end)
    row:SetScript("OnLeave", GameTooltip_Hide)
    f.rows[i] = row
  end

  f.offset = 0
  f:EnableMouseWheel(true)
  f:SetScript("OnMouseWheel", function(self, delta)
    local n = #watchIds()
    self.offset = math.max(0, math.min(math.max(0, n - ROWS), self.offset - delta * 3))
    self:Refresh()
  end)

  local btn = CreateFrame("Button", nil, f, "UIPanelButtonTemplate")
  btn:SetSize(150, 24)
  btn:SetPoint("BOTTOMLEFT", 10, 10)
  btn:SetText("Check live prices")
  btn:SetScript("OnClick", startScan)
  f.btn = btn

  local status = f:CreateFontString(nil, "OVERLAY", "GameFontDisableSmall")
  status:SetPoint("LEFT", btn, "RIGHT", 10, 0)
  status:SetWidth(250); status:SetJustifyH("LEFT")
  f.status = status

  function f:Refresh()
    local d = data()
    self.age:SetText(d and d.at and d.at > 0 and ("prices " .. ago(d.at)) or "no price data yet")
    local ids = watchIds()
    for i = 1, ROWS do
      local row, id = self.rows[i], ids[i + self.offset]
      row.id = id
      if id then
        local r, lv = rec(id), liveOf(id)
        row.name:SetText(itemName(id))
        row.price:SetText(money(r and r[1]))
        row.chg:SetText(pct(r and r[3]))
        row.live:SetText(lv and (money(lv[1]) .. GREY .. " " .. ago(lv[3]) .. "|r") or (GREY .. "—|r"))
        row:Show()
      else
        row:Hide()
      end
    end
    if #ids == 0 then
      self.rows[1]:Show(); self.rows[1].id = nil
      self.rows[1].name:SetText(GREY .. "Star items on The Vault website to list them here.|r")
      self.rows[1].price:SetText(""); self.rows[1].chg:SetText(""); self.rows[1].live:SetText("")
      self.rows[1].name:SetWidth(400)
    else
      self.rows[1].name:SetWidth(170)
    end
    if scan.total > 0 and (#scan.queue > 0 or scan.cur) then
      self.btn:Disable()
      self.status:SetText(string.format("Checking %d of %d…", scan.done + 1, scan.total))
    elseif ahOpen() then
      self.btn:Enable()
      self.status:SetText(#ids .. " item" .. (#ids == 1 and "" or "s") .. " on your list")
    else
      self.btn:Disable()
      self.status:SetText("Open the Auction House to check live prices")
    end
  end

  return f
end

local function toggle()
  win = win or makeWindow()
  if win:IsShown() then win:Hide() else win:Show(); win:Refresh() end
end

-- A button on the Auction House window
local ahBtn
local function addAhButton()
  if ahBtn or not AuctionHouseFrame then return end
  ahBtn = CreateFrame("Button", nil, AuctionHouseFrame, "UIPanelButtonTemplate")
  ahBtn:SetSize(110, 22)
  ahBtn:SetPoint("TOPRIGHT", AuctionHouseFrame, "TOPRIGHT", -30, -1)
  ahBtn:SetText("The Vault")
  ahBtn:SetScript("OnClick", function() win = win or makeWindow(); win:Show(); win:Refresh() end)
end

-- ---------- slash command ----------
SLASH_THEVAULT1 = "/vault"
SlashCmdList.THEVAULT = function(msg)
  msg = strtrim(msg or "")
  local cmd, rest = msg:match("^(%S*)%s*(.-)$")
  cmd = (cmd or ""):lower()
  if cmd == "" then return toggle() end
  if cmd == "scan" or cmd == "check" then return startScan() end
  if cmd == "add" or cmd == "remove" then
    local id = tonumber(rest:match("item:(%d+)") or rest)
    if not id then say("Use /vault " .. cmd .. " followed by an item link (shift-click an item)."); return end
    db().extra = db().extra or {}
    db().extra[id] = (cmd == "add") or nil
    say((cmd == "add" and "Added " or "Removed ") .. itemName(id) .. (cmd == "add" and " to" or " from") .. " this character's in-game list.")
    if win and win:IsShown() then win:Refresh() end
    return
  end
  say("/vault opens the window · /vault scan checks your list live at the AH · /vault add|remove <item link>")
end

-- ---------- events ----------
local ev = CreateFrame("Frame")
ev:RegisterEvent("PLAYER_LOGIN")
ev:RegisterEvent("AUCTION_HOUSE_SHOW")
ev:RegisterEvent("AUCTION_HOUSE_CLOSED")
ev:RegisterEvent("COMMODITY_SEARCH_RESULTS_UPDATED")
ev:RegisterEvent("ITEM_SEARCH_RESULTS_UPDATED")
ev:RegisterEvent("GET_ITEM_INFO_RECEIVED")
ev:SetScript("OnEvent", function(_, e, arg)
  if e == "PLAYER_LOGIN" then
    db()
    -- forget live prices older than a day
    for id, v in pairs(db().live) do if type(v) ~= "table" or (v[3] or 0) < time() - 86400 then db().live[id] = nil end end
    local d = data()
    if not d or not d.at or d.at == 0 then
      say("No price data yet. Run The Vault uploader on this PC, then /reload. Type /vault for your watchlist.")
    elseif time() - d.at > 6 * 3600 then
      say("Prices are from " .. ago(d.at) .. ". Is The Vault uploader running? Type /vault for your watchlist.")
    else
      -- Deals on your watchlist: 10% or more under the 7-day average.
      local deals = {}
      for _, id in ipairs(watchIds()) do
        local r = rec(id)
        if r and r[1] and r[4] and r[1] <= r[4] * 0.9 then deals[#deals + 1] = { id, (r[1] / r[4] - 1) * 100 } end
      end
      table.sort(deals, function(a, b) return a[2] < b[2] end)
      local parts = {}
      for i = 1, math.min(3, #deals) do parts[#parts + 1] = itemName(deals[i][1]) .. " " .. pct(deals[i][2]) end
      say("Prices from " .. ago(d.at) .. "." .. (#parts > 0 and (" Under their 7-day average: " .. table.concat(parts, ", ") .. ".") or "") .. " /vault")
    end
  elseif e == "AUCTION_HOUSE_SHOW" then
    addAhButton()
    if win and win:IsShown() then win:Refresh() end
  elseif e == "AUCTION_HOUSE_CLOSED" then
    if scan.cur then finishOne(scan.cur, nil) end
    scan.queue = {}
    if win and win:IsShown() then win:Refresh() end
  elseif e == "COMMODITY_SEARCH_RESULTS_UPDATED" then
    if arg and arg == scan.cur then
      local ok, p, q = pcall(readCommodity, arg)
      finishOne(arg, ok and p or nil, ok and q or nil)
    end
  elseif e == "ITEM_SEARCH_RESULTS_UPDATED" then
    -- Not a commodity (gear, pets…): The Vault only follows commodities, so skip it.
    if scan.cur and type(arg) == "table" and arg.itemID == scan.cur then finishOne(scan.cur, nil) end
  elseif e == "GET_ITEM_INFO_RECEIVED" then
    if win and win:IsShown() then win:Refresh() end
  end
end)
