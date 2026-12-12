# Core net position forecast error

You can access the webpage at [this link](https://giacomobastianel.github.io/NPF_diff_Core/#p=last90&z=DE_LU)

How far are the **forecast net positions** used in Core flow-based capacity calculation (the D-2 congestion forecast,
D2CF) from the **actual day-ahead net positions**? This page compares the two for every Core bidding zone and every
hour since flow-based go-live (9 June 2022), for any period you choose.

- **Map** coloured by bias, MAE, RMSE or MAE relative to the mean |net position|
- **Table** per zone: bias, MAE, RMSE, P95 |error|, largest error, share of hours with the right direction, correlation
- **Zone detail**: actual vs forecast (or the error) over time with drag-to-zoom, the error distribution, the error by
  hour of day and by month (click a month to jump to it)
- **Moving around**: period chips, year / month / custom range, ◀ ▶ to slide the period (or the ← → keys), ↑ ↓ to switch
  zone, "use zoomed range as period" on the chart, and links to every section. The view is kept in the URL.

## Definitions

- **Forecast**: JAO Core `d2CF` → `coreNetPosition_<zone>` (hourly). These sum to ~0 over the 12 Core zones.
- **Actual**: JAO Core `netPos` → `hub_<zone>` plus the HVDC virtual hubs that belong to the zone (e.g. DE + DE_DK1_VH +
  DE_NO2_BigHub + DE_SE4_Baltic + DE_DK2_BigHub), so that exchanges with non-Core regions are excluded the same way. ALEGrO
  (ALBE/ALDE) stays inside BE and DE. Since October 2025 the 15-minute values are averaged per hour.
- **Error** = actual − forecast. A positive bias means the zone exported more (or imported less) than forecast.

## How it works

```
GitHub Action (13:29 and 19:29 CET)
  scripts/fetch_jao.py  -> data/raw/{netpos,d2cf}/YYYY-MM.csv.gz   raw JAO data
  scripts/build.py      -> docs/data/years/YYYY.json               hourly actual & forecast per zone
GitHub Pages serves docs/ — all statistics are computed in the browser for the selected period.
```

## Setup

1. **Settings → Actions → General → Workflow permissions**: *Read and write permissions*.
2. **Actions → Update data → Run workflow** (first run downloads the full history).
3. **Settings → Pages**: *Deploy from a branch*, `main`, folder `/docs` (or `/ (root)`, which redirects).

Data: [JAO Publication Tool](https://publicationtool.jao.eu/core/). Borders: Natural Earth.
