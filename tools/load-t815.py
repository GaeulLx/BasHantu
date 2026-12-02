"""Load compact T815 static GTFS into D1 as a single JSON config row.

Usage: python tools/load-t815.py
Reads snapshots/t815_compact.json (built by the profiling script),
uploads it to D1 table app_config, and prints a verification query.
"""
import json
import subprocess
import sys
import pathlib

ROOT = pathlib.Path(__file__).resolve().parent.parent
compact = json.loads((ROOT / "snapshots/t815_compact.json").read_text())

sql = (
    "CREATE TABLE IF NOT EXISTS app_config (key TEXT PRIMARY KEY, value TEXT, updated_ts INTEGER);"
)

payload = json.dumps(compact, separators=(",", ":"))
print(f"compact payload: {len(payload):,} bytes")

def wrangler(*args):
    # shell=True: npx is a .cmd shim on Windows, not a binary
    return subprocess.run(
        " ".join(["npx", "wrangler", "d1", "execute", "bashantu", *args]),
        cwd=str(ROOT), capture_output=True, text=True, shell=True)

# schema
r = wrangler("--remote", "--command", sql)
if "error" in r.stdout.lower() and "already" not in r.stdout.lower():
    print(r.stdout[-500:])

# write via a SQL file to avoid shell-escaping issues
sql_file = ROOT / "snapshots/_load.sql"
import datetime
ts = int(datetime.datetime.now().timestamp())
# escape single quotes in JSON (JSON has none, but be safe)
payload_sql = payload.replace("'", "''")
sql_file.write_text(
    f"INSERT INTO app_config (key, value, updated_ts) VALUES ('t815_static', '{payload_sql}', {ts}) "
    f"ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_ts = excluded.updated_ts;\n"
)
r = wrangler("--remote", "--file", str(sql_file))
if "error" in r.stdout.lower():
    print("LOAD ERROR:", r.stdout[-800:])
    sys.exit(1)

# verify
r = wrangler("--remote", "--command",
             "SELECT key, length(value) AS len, updated_ts FROM app_config")
print(r.stdout[r.stdout.find('"results"') : r.stdout.find('"success"')])

sql_file.unlink()
print("loaded OK")
