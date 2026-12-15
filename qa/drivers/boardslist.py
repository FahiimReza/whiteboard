import sqlite3
import sys

path = sys.argv[1]
c = sqlite3.connect("file:" + path + "?mode=ro", uri=True)
for r in c.execute("SELECT id, name, deleted_at FROM boards ORDER BY id"):
    print(r)
