"""Build hourly actual vs forecast net positions per Core zone for the page.

Actual   = JAO netPos, Core-only: hub_<zone> plus the external HVDC virtual hubs that belong to the zone
           (e.g. DE + DE_DK1_VH + DE_NO2_BigHub ...), averaged per hour (15-minute MTUs since Oct 2025).
           Like the forecast, these sum to ~0 over the 12 Core zones.
Forecast = JAO d2CF coreNetPosition_<zone> (D-2 congestion forecast, hourly).

Writes docs/data/years/YYYY.json (hourly arrays per zone) and docs/data/meta.json.
"""
from __future__ import annotations

import json
import re
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data" / "raw"
OUT = ROOT / "docs" / "data"
TZ = "Europe/Amsterdam"
CORE = ["AT", "BE", "CZ", "DE", "FR", "HR", "HU", "NL", "PL", "RO", "SI", "SK"]
ZONE = {z: z for z in CORE} | {"DE": "DE_LU"}          # names used on the page
AL_HUBS = {"ALBE", "ALDE"}                              # ALEGrO: a Core-internal link, already inside hub_BE / hub_DE
GERMAN_TSOS = ["50Hertz", "Amprion", "TennetGmbh", "Transnet", "Creos"]


def load(dataset: str) -> pd.DataFrame:
    files = sorted((RAW / dataset).glob("*.csv.gz"))
    if not files:
        return pd.DataFrame()
    df = pd.concat([pd.read_csv(f) for f in files], ignore_index=True)
    df["dateTimeUtc"] = pd.to_datetime(df["dateTimeUtc"], utc=True)
    return df.drop_duplicates("dateTimeUtc", keep="last").set_index("dateTimeUtc").sort_index()


def actual_core(netpos: pd.DataFrame) -> pd.DataFrame:
    out = pd.DataFrame(index=netpos.index)
    vh_cols = {}
    for col in netpos.columns:
        m = re.fullmatch(r"hub_([A-Z]{2})_(.+)", col)          # e.g. hub_DE_DK1_VH -> parent DE
        if m and m.group(1) in CORE:
            vh_cols.setdefault(m.group(1), []).append(col)
    for z in CORE:
        base = pd.to_numeric(netpos.get(f"hub_{z}"), errors="coerce")
        extra = netpos[vh_cols.get(z, [])].apply(pd.to_numeric, errors="coerce").fillna(0).sum(axis=1) if vh_cols.get(z) else 0
        out[z] = base + extra
    return out


def main() -> None:
    netpos, d2cf = load("netpos"), load("d2cf")
    if netpos.empty or d2cf.empty:
        raise SystemExit("raw data missing - run scripts/fetch_jao.py first")
    act = actual_core(netpos).resample("h").mean()
    fc = pd.DataFrame({z: pd.to_numeric(d2cf.get(f"coreNetPosition_{z}"), errors="coerce") for z in CORE}).resample("h").mean()
    start = min(act.index.min(), fc.index.min())
    end = max(act.index.max(), fc.index.max())
    idx = pd.date_range(start, end, freq="h", tz="UTC")
    act, fc = act.reindex(idx), fc.reindex(idx)

    # sanity check printed in the workflow log: sums over the 12 zones should be ~0 for both
    print("mean |sum over zones| actual %.1f MW, forecast %.1f MW" %
          (act.sum(axis=1, min_count=12).abs().mean(), fc.sum(axis=1, min_count=12).abs().mean()))
    both = act.notna() & fc.notna()
    err = (act - fc).where(both)
    print("all-time MAE per zone (MW):", {z: round(float(err[z].abs().mean()), 0) for z in CORE})

    (OUT / "years").mkdir(parents=True, exist_ok=True)
    local_year = idx.tz_convert(TZ).year
    years = sorted(set(local_year))
    for y in years:
        sel = local_year == y
        sub_i = idx[sel]
        payload = {
            "start": sub_i[0].strftime("%Y-%m-%dT%H:%MZ"),
            "n": int(sel.sum()),
            "zones": {ZONE[z]: {
                "a": [None if pd.isna(v) else int(round(v)) for v in act[z].values[sel]],
                "f": [None if pd.isna(v) else int(round(v)) for v in fc[z].values[sel]],
            } for z in CORE},
        }
        (OUT / "years" / f"{y}.json").write_text(json.dumps(payload, separators=(",", ":")))
    last_both = both.all(axis=1)
    meta = {
        "generated": pd.Timestamp.now(tz="UTC").strftime("%Y-%m-%dT%H:%MZ"),
        "years": [int(y) for y in years],
        "first": idx[0].strftime("%Y-%m-%dT%H:%MZ"),
        "last": idx[-1].strftime("%Y-%m-%dT%H:%MZ"),
        "lastBoth": idx[last_both.values][-1].strftime("%Y-%m-%dT%H:%MZ") if last_both.any() else None,
        "zones": [ZONE[z] for z in CORE],
    }
    (OUT / "meta.json").write_text(json.dumps(meta, separators=(",", ":")))
    size = sum(f.stat().st_size for f in (OUT / "years").glob("*.json")) / 1e6
    print(f"wrote {len(years)} year files ({size:.1f} MB), {len(idx)} hours, {int(both.all(axis=1).sum())} hours with both values")


if __name__ == "__main__":
    main()
