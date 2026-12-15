import sqlite3
import sys

path = sys.argv[1]
c = sqlite3.connect("file:" + path + "?mode=ro", uri=True)
print("user_version=", c.execute("PRAGMA user_version").fetchone()[0])
print("boards=", c.execute("SELECT COUNT(*) FROM boards").fetchone()[0])
print("fts_zebra=", c.execute("SELECT COUNT(*) FROM search_fts WHERE search_fts MATCH 'zebra'").fetchone()[0])
print("fts_zebra2=", c.execute("SELECT COUNT(*) FROM search_fts WHERE search_fts MATCH 'zebra2'").fetchone()[0])
print("triggers=", [r[0] for r in c.execute("SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE 'trg_fts%'")])
cols = [r[1] for r in c.execute("PRAGMA table_info(boards)")]
print("boards_cols_has_deleted_at=", "deleted_at" in cols)
