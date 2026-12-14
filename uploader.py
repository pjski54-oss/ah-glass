#!/usr/bin/env python3
"""The Vault auto-uploader (formerly AH Glass).

Watches your TradeSkillMaster.lua and sends your gold, sales, buys, expired and cancelled
auctions to your private My Gold page whenever WoW saves the file (logout or /reload).
Other players' names, your guild and your TSM settings never leave this computer.

  python ah_glass_uploader.py            run now (keeps watching)
  python ah_glass_uploader.py --install  start it hidden with Windows from now on
  python ah_glass_uploader.py --uninstall
  python ah_glass_uploader.py --once     upload once and stop
  python ah_glass_uploader.py --wow "D:\\Games\\World of Warcraft"   if WoW isn't found

Standard library only. Your private key is filled in below by the My Gold page.
"""
import glob, json, os, re, string, sys, time, urllib.error, urllib.request

KEY = "__KEY__"
SITE = "__SITE__"
CHECK_EVERY = 20  # seconds
HERE = os.path.dirname(os.path.abspath(__file__))
LOG = os.path.join(HERE, "ah_glass_uploader.log")
CONF = os.path.join(HERE, "ah_glass_uploader.json")


def log(msg):
    line = time.strftime("%Y-%m-%d %H:%M:%S ") + msg
    try:
        print(line, flush=True)
    except Exception:
        pass  # no console when running hidden
    try:
        with open(LOG, "a", encoding="utf-8") as f:
            f.write(line + "\n")
        if os.path.getsize(LOG) > 500_000:
            with open(LOG, encoding="utf-8") as f:
                tail = f.readlines()[-500:]
            with open(LOG, "w", encoding="utf-8") as f:
                f.writelines(tail)
    except OSError:
        pass


# ---------- find the TSM file ----------
def wow_roots():
    conf = {}
    try:
        with open(CONF, encoding="utf-8") as f:
            conf = json.load(f)
    except (OSError, ValueError):
        pass
    if conf.get("wow"):
        yield conf["wow"]
    drives = [f"{d}:\\" for d in string.ascii_uppercase if os.path.exists(f"{d}:\\")] if os.name == "nt" else ["/"]
    for d in drives:
        for sub in ("Program Files (x86)", "Program Files", "", "Games", "Battle.net", "Blizzard", "Program Files (x86)\\Battle.net"):
            yield os.path.join(d, sub, "World of Warcraft")
    home = os.path.expanduser("~")
    yield os.path.join(home, "Applications", "World of Warcraft")  # Mac
    yield "/Applications/World of Warcraft"


def find_files():
    found = []
    for root in wow_roots():
        pattern = os.path.join(root, "_retail_", "WTF", "Account", "*", "SavedVariables", "TradeSkillMaster.lua")
        for p in glob.glob(pattern):
            if p not in found:
                found.append(p)
    return found


# ---------- read it (same rules as the My Gold page) ----------
LUA_STR = r'"((?:[^"\\]|\\.)*)"'


def csv_block(src, name):
    rows = []
    for m in re.finditer(r'\["r@([^@"]+)@internalData@' + name + r'"\] = ' + LUA_STR, src):
        lines = m.group(2).split("\\n")
        head = lines[0].split(",")
        for line in lines[1:]:
            if not line:
                continue
            row = dict(zip(head, line.split(",")))
            row["realm"] = m.group(1)
            rows.append(row)
    return rows


def num(v):
    try:
        return int(v)
    except (TypeError, ValueError):
        try:
            return float(v)
        except (TypeError, ValueError):
            return 0


def parse_tsm(src):
    if not re.search(r"TradeSkillMasterDB\s*=", src):
        raise ValueError("not a TradeSkillMaster.lua file")
    limit = time.time() + 86400  # skip glitched rows dated in the future
    tx = []

    def add(kind, rows, price=True):
        for r in rows:
            t = num(r.get("time"))
            if not (0 < t <= limit):
                continue
            tx.append({"k": kind, "i": r.get("itemString"), "q": num(r.get("quantity")),
                       "p": num(r.get("price")) if price else 0, "pl": r.get("player"), "t": t,
                       "src": r.get("source") if price else "Auction"})

    add("sold", csv_block(src, "csvSales"))
    add("bought", csv_block(src, "csvBuys"))
    add("expired", csv_block(src, "csvExpired"), price=False)
    add("cancelled", csv_block(src, "csvCancelled"), price=False)

    chars = {}
    for m in re.finditer(r'\["s@([^"@]+?) - (Alliance|Horde|Neutral) - ([^"@]+)@internalData@money"\] = (\d+)', src):
        chars[m.group(1) + "-" + m.group(3)] = {"name": m.group(1), "realm": m.group(3), "faction": m.group(2), "money": int(m.group(4))}

    def gold_log(text):
        out = []
        for line in text.split("\\n")[1:]:
            if line:
                a, b = line.split(",")[:2]
                out.append([num(a), num(b)])
        return out

    logs = {}
    for m in re.finditer(r'\["s@([^"@]+?) - (?:Alliance|Horde|Neutral) - ([^"@]+)@internalData@goldLog"\] = ' + LUA_STR, src):
        logs[m.group(1) + "-" + m.group(2)] = gold_log(m.group(3))
    wb = re.search(r'\["g@ @internalData@warbankGoldLog"\] = ' + LUA_STR, src)
    if wb:
        logs["Warbank"] = gold_log(wb.group(1))
    wbm = re.search(r'\["g@ @internalData@warbankMoney"\] = (\d+)', src)

    listed = []
    for m in re.finditer(r'\["s@([^"@]+?) - (?:Alliance|Horde|Neutral) - ([^"@]+)@internalData@auctionQuantity"\] = \{([^}]*)\}', src):
        for e in re.finditer(r'\["([^"]+)"\] = (\d+)', m.group(3)):
            listed.append({"i": e.group(1), "q": int(e.group(2)), "pl": m.group(1)})

    return {"v": 1, "at": int(time.time() * 1000), "tx": tx, "chars": chars, "logs": logs,
            "warbank": int(wbm.group(1)) if wbm else 0, "listed": listed}


# ---------- send ----------
def upload(path):
    with open(path, encoding="utf-8", errors="replace") as f:
        data = parse_tsm(f.read())
    body = json.dumps({"key": KEY, "data": data, "merge": True}).encode()
    req = urllib.request.Request(SITE.rstrip("/") + "/api/mygold", data=body, method="POST",
                                 headers={"Content-Type": "application/json", "User-Agent": "AH-Glass-uploader"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            res = json.load(r)
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"site said {e.code}: {e.read().decode(errors='replace')[:200]}")
    n = lambda k: sum(1 for x in data["tx"] if x["k"] == k)
    log(f"Uploaded {os.path.basename(os.path.dirname(os.path.dirname(path)))}: {n('sold')} sales, {n('bought')} buys, "
        f"{len(data['chars'])} characters ({res.get('sales', '?')} sales saved in total)")


# ---------- start with Windows ----------
def startup_file():
    return os.path.join(os.environ.get("APPDATA", ""), "Microsoft", "Windows", "Start Menu", "Programs", "Startup", "AH Glass uploader.vbs")


def install():
    if os.name != "nt":
        sys.exit("--install is for Windows. On a Mac, add it to Login Items instead.")
    pyw = os.path.join(os.path.dirname(sys.executable), "pythonw.exe")
    if not os.path.exists(pyw):
        pyw = sys.executable
    script = os.path.abspath(__file__)
    with open(startup_file(), "w", encoding="utf-8") as f:
        f.write(f'CreateObject("Wscript.Shell").Run """{pyw}"" ""{script}""", 0, False\n')
    os.startfile(startup_file())
    print("Installed. It now runs hidden every time Windows starts, and it's running now.")
    print(f"Activity is written to {LOG}")


def uninstall():
    try:
        os.remove(startup_file())
        print("Removed from Windows startup. (If it's running now, it stops at the next restart,")
        print("or end 'pythonw.exe' in Task Manager.)")
    except FileNotFoundError:
        print("It wasn't set to start with Windows.")


# ---------- main ----------
def main():
    args = sys.argv[1:]
    if "--install" in args:
        return install()
    if "--uninstall" in args:
        return uninstall()
    if "--wow" in args:
        i = args.index("--wow")
        if i + 1 < len(args):
            with open(CONF, "w", encoding="utf-8") as f:
                json.dump({"wow": args[i + 1]}, f)
    if KEY == "__KEY__" or len(KEY) < 24:
        sys.exit("This copy has no private key. Download the uploader from your My Gold page.")

    files = find_files()
    if not files:
        msg = 'Couldn\'t find TradeSkillMaster.lua. Run again with --wow "path to your World of Warcraft folder".'
        log(msg)
        sys.exit(msg)
    for p in files:
        log(f"Watching {p}")

    seen = {}
    while True:
        for p in find_files() or files:
            try:
                mt = os.path.getmtime(p)
            except OSError:
                continue
            if seen.get(p) == mt or time.time() - mt < 5:  # unchanged, or WoW still writing it
                continue
            try:
                upload(p)
                seen[p] = mt
            except Exception as e:  # keep running; try again next round
                log(f"Upload failed: {e}")
        if "--once" in args:
            return
        time.sleep(CHECK_EVERY)


if __name__ == "__main__":
    main()
