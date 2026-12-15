import random
import sqlite3
import sys

c = sqlite3.connect(sys.argv[1], timeout=30)
rnd = random.Random(99)
alphabet = "abcdefghijklmnopqrstuvwxyz0123456789"
note = "".join(rnd.choice(alphabet) for _ in range(6_000_000))
c.execute(
    "INSERT INTO board_history (board_id, canvas_json, note_text, label) VALUES (1, '{}', ?1, 'qa-v3-seed')",
    (note,),
)
c.commit()
print("inserted third seed row")
print(
    "totals:",
    c.execute(
        "SELECT COUNT(*), COALESCE(SUM(LENGTH(COALESCE(canvas_z,''))+LENGTH(COALESCE(note_z,''))+LENGTH(canvas_json)+LENGTH(note_text)),0) FROM board_history"
    ).fetchone(),
)
