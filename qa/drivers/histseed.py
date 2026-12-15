import random
import sqlite3
import sys

path = sys.argv[1]
mode = sys.argv[2]
c = sqlite3.connect(path)

if mode == "seed":
    rnd = random.Random(1234)
    alphabet = "abcdefghijklmnopqrstuvwxyz0123456789"
    for i in range(2):
        note = "".join(rnd.choice(alphabet) for _ in range(6_000_000))
        c.execute(
            "INSERT INTO board_history (board_id, canvas_json, note_text, label) VALUES (1, '{}', ?1, 'qa-v3-seed')",
            (note,),
        )
        print("inserted seed row", i)
    c.commit()
elif mode == "check":
    print("user_version:", c.execute("PRAGMA user_version").fetchone()[0])
    print(
        "seed rows:",
        c.execute(
            "SELECT COUNT(*), COALESCE(SUM(LENGTH(note_z)),0), COALESCE(SUM(LENGTH(note_text)),0) FROM board_history WHERE label='qa-v3-seed'"
        ).fetchone(),
    )
    print(
        "totals:",
        c.execute(
            "SELECT COUNT(*), COALESCE(SUM(LENGTH(COALESCE(canvas_z,''))+LENGTH(COALESCE(note_z,''))+LENGTH(canvas_json)+LENGTH(note_text)),0) FROM board_history"
        ).fetchone(),
    )
elif mode == "clean":
    c.execute("DELETE FROM board_history WHERE label='qa-v3-seed'")
    c.commit()
    print("cleaned; snapshots left:", c.execute("SELECT COUNT(*) FROM board_history").fetchone()[0])
    print(
        "totals:",
        c.execute(
            "SELECT COUNT(*), COALESCE(SUM(LENGTH(COALESCE(canvas_z,''))+LENGTH(COALESCE(note_z,''))+LENGTH(canvas_json)+LENGTH(note_text)),0) FROM board_history"
        ).fetchone(),
    )
