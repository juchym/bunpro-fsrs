# Generates fsrs6-anki-26.11.json: Anki 26.11 memory states for dated answer histories.
# Run from this folder (it writes the JSON next to itself): `cd test/fixtures && python3 -I fsrs6-fixtures.py`, with the `anki` package 26.11 installed.
"""Reference FSRS-6 memory states from Anki 26.11 for dated answer histories."""
import json, os, tempfile
from anki.collection import Collection

DAY = 86_400_000
HISTORIES = {
    "good once": [(0, 3)],
    "again once": [(0, 1)],
    "lesson (again, good same day)": [(0, 1), (0, 3)],
    "lesson then goods": [(0, 1), (0, 3), (1, 3), (4, 3), (12, 3)],
    "lesson, lapse with same-day wrap-up": [(0, 1), (0, 3), (1, 3), (6, 1), (6, 3), (8, 3)],
    "two lesson misses": [(0, 1), (0, 1), (0, 1), (0, 3), (2, 3)],
    "long gaps": [(0, 3), (30, 3), (230, 3)],
    "same-day goods": [(0, 3), (0, 3), (0, 3)],
    "late lapse, two wrap-up misses": [(0, 3), (10, 3), (70, 1), (70, 1), (70, 3)],
    "spike history": [(0, 1), (0, 3), (3, 3), (10, 3), (18, 1), (18, 3), (21, 3)],
}

def run(params):
    d = tempfile.mkdtemp()
    col = Collection(os.path.join(d, "c.anki2"))
    col.set_config("fsrs", True)
    conf = col.decks.get_config(1)
    if params:
        conf["fsrsParams6"] = params
    col.decks.update_config(conf)
    used = list(conf.get("fsrsParams6") or [])
    m = col.models.by_name("Basic")
    noon = (col.sched.day_cutoff - 16 * 3600) * 1000  # mid-day, far from the rollover
    out = []
    for k, (name, hist) in enumerate(HISTORIES.items()):
        n = col.new_note(m); n["Front"] = name; n["Back"] = "y"
        col.add_note(n, 1)
        cid = n.cards()[0].id
        last = hist[-1][0]
        rows = []
        for i, (day, ease) in enumerate(hist):
            rid = noon + (day - last - 1) * DAY + i * 60_000 + k * 10
            kind = 0 if i == 0 else 1
            rows.append((rid, cid, -1, ease, 1, 0, 2500, 5000, kind))
        col.db.executemany("insert into revlog (id,cid,usn,ease,ivl,lastIvl,factor,time,type) values (?,?,?,?,?,?,?,?,?)", rows)
        c = col.get_card(cid); c.type = 2; c.queue = 2; c.ivl = 1; c.factor = 2500; c.due = col.sched.today; col.update_card(c)
        r = col._backend.compute_memory_state(cid)
        out.append({"name": name, "answers": [{"day": dd, "grade": g} for dd, g in hist],
                    "stability": r.state.stability, "difficulty": r.state.difficulty})
    col.close()
    return used, out

default_used, default_cases = run(None)
print("default params from Anki:", default_used)

CUSTOM = [0.4, 1.8, 4.5, 15.0, 7.0, 0.6, 2.0, 0.01, 1.5, 0.2, 1.1, 1.8, 0.08, 0.3, 1.9, 0.5, 2.2, 0.4, 0.15, 0.1, 0.3]
custom_used, custom_cases = run(CUSTOM)
assert custom_used == CUSTOM or all(abs(a-b) < 1e-6 for a, b in zip(custom_used, CUSTOM)), custom_used
json.dump({"anki": "26.11", "default": default_cases, "custom": {"params": CUSTOM, "cases": custom_cases}},
          open("fsrs6-anki-26.11.json", "w"), indent=1)
for k, cases in (("default", default_cases), ("custom", custom_cases)):
    for c in cases: print(k, c["name"], round(c["stability"], 4), round(c["difficulty"], 4))
