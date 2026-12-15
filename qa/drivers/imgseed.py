import base64
import hashlib
import json
import sqlite3
import sys

path = sys.argv[1]
mode = sys.argv[2]
c = sqlite3.connect(path)

if mode == "seed":
    row = c.execute("SELECT json FROM canvas_snapshots WHERE board_id=1").fetchone()
    orig = row[0] if row else '{"elements":[]}'
    open(sys.argv[3], "w").write(orig)
    data = json.loads(orig)
    url = "data:image/png;base64," + base64.b64encode(b"live-migration-image").decode()
    data["files"] = {url: {"id": url, "mimeType": "image/png", "created": 1, "dataURL": url}}
    new = json.dumps(data)
    c.execute("INSERT INTO canvas_snapshots (board_id, json) VALUES (1, ?1) ON CONFLICT(board_id) DO UPDATE SET json=excluded.json", (new,))
    c.execute("INSERT INTO board_history (board_id, canvas_json, note_text, label) VALUES (1, ?1, '', 'qa-migration-seed')", (new,))
    c.commit()
    print("seeded, expected hash:", hashlib.sha256(b"live-migration-image").hexdigest())
    print("user_version before:", c.execute("PRAGMA user_version").fetchone()[0])
elif mode == "check":
    print("user_version:", c.execute("PRAGMA user_version").fetchone()[0])
    print("images:", c.execute("SELECT hash, mime, LENGTH(data) FROM images").fetchall())
    j = c.execute("SELECT json FROM canvas_snapshots WHERE board_id=1").fetchone()[0]
    print("stored has data:image:", "data:image" in j)
    print("stored has wbHash:", "wbHash" in j)
    h = c.execute("SELECT canvas_json FROM board_history WHERE label='qa-migration-seed'").fetchone()
    print("history has data:image:", bool(h) and "data:image" in h[0])
elif mode == "restore":
    orig = open(sys.argv[3]).read()
    c.execute("UPDATE canvas_snapshots SET json=?1 WHERE board_id=1", (orig,))
    c.execute("DELETE FROM board_history WHERE label='qa-migration-seed'")
    c.execute("DELETE FROM images WHERE hash=?1", (hashlib.sha256(b"live-migration-image").hexdigest(),))
    c.commit()
    print("restored; images left:", c.execute("SELECT COUNT(*) FROM images").fetchone()[0])
