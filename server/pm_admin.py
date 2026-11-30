#!/usr/bin/env python3
"""Beer market admin. Run on the box as the smolback user:
  sudo -u smolback /opt/smolback/venv/bin/python /opt/smolback/pm_admin.py add NAME [--admin]
  sudo -u smolback /opt/smolback/venv/bin/python /opt/smolback/pm_admin.py links
  sudo -u smolback /opt/smolback/venv/bin/python /opt/smolback/pm_admin.py rekey NAME
  sudo -u smolback /opt/smolback/venv/bin/python /opt/smolback/pm_admin.py grant NAME BEERS
  sudo -u smolback /opt/smolback/venv/bin/python /opt/smolback/pm_admin.py setall BEERS
  sudo -u smolback /opt/smolback/venv/bin/python /opt/smolback/pm_admin.py devices
"""
import os, sqlite3, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import pm

DB = os.environ.get("SMOLBACK_DB", "/opt/smolback/data/smol.db")
con = sqlite3.connect(DB)
pm.init(con)
cmd, *args = sys.argv[1:] or ["links"]
if cmd == "add":
    con.execute("INSERT INTO pm_users(name, key, is_admin, balance) VALUES(?,?,?,?)",
                (args[0], pm.new_key(), int("--admin" in args), pm.START_BALANCE))
elif cmd == "setall":
    con.execute("UPDATE pm_users SET balance=?", (float(args[0]),))
elif cmd == "rekey":
    con.execute("UPDATE pm_users SET key=? WHERE name=?", (pm.new_key(), args[0]))
elif cmd == "grant":
    con.execute("UPDATE pm_users SET balance=balance+? WHERE name=?", (float(args[1]), args[0]))
elif cmd == "devices":
    import time
    for name, ua, ip, first, last in con.execute(
            "SELECT u.name, d.ua, d.ip, d.first_seen, d.last_seen FROM pm_devices d"
            " JOIN pm_users u ON u.id=d.user_id ORDER BY u.name, d.first_seen"):
        f = lambda ms: time.strftime("%Y-%m-%d %H:%M", time.gmtime(ms / 1000))
        print(f"{name:10} {pm.short_ua(ua):18} {ip:16} first {f(first)}  last {f(last)}")
    sys.exit()
elif cmd != "links":
    sys.exit(__doc__)
con.commit()
for name, key, adm, bal in con.execute("SELECT name, key, is_admin, balance FROM pm_users ORDER BY id"):
    print(f"{name}{' (admin)' if adm else ''}  {bal:.2f} beers  {pm.PAGE_URL}?k={key}")
