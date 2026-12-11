import json, pandas as pd
from jao import JaoPublicationToolClient
c = JaoPublicationToolClient()
for day in ["2022-06-15", "2025-06-15", "2026-12-08"]:
    d = pd.Timestamp(day, tz="Europe/Amsterdam"); e = d + pd.Timedelta(hours=23, minutes=59)
    for name, fn in [("d2CF", lambda: c.query_d2cf(d, e)), ("netPos", lambda: c.query_net_position_fromto(d, e)),
                     ("refprog", lambda: c.query_refprog(d, e)), ("referenceNetPosition", lambda: c.query_reference_netposition(d, e))]:
        try:
            recs = fn()
        except Exception as ex:
            print(f"### {name} {day}: ERROR {ex!r}"); continue
        print(f"### {name} {day}: {len(recs)} records")
        if recs:
            print("KEYS:", list(recs[0].keys()))
            print("FIRST:", json.dumps(recs[0], default=str)[:2500])
            print("TIMES:", [r.get("dateTimeUtc") for r in recs[:6]])
