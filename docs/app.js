/* Core net position forecast error: actual (JAO netPos) vs D2CF forecast, per zone, any period.
   All statistics are computed in the browser from hourly data (docs/data/years/*.json). */
(() => {
  "use strict";
  const H = 3600e3;
  const NAMES = { AT: "Austria", BE: "Belgium", CZ: "Czechia", DE_LU: "Germany–Luxembourg", FR: "France", HR: "Croatia",
    HU: "Hungary", NL: "Netherlands", PL: "Poland", RO: "Romania", SI: "Slovenia", SK: "Slovakia" };
  const short = (z) => z.replace("_", "-");
  const MID = "#efefef";
  const POS = [MID, "#fbd3d3", "#f4a3a3", "#ec6b6b", "#d63a3b", "#9e2223"];   // actual above forecast
  const NEG = [MID, "#cce3fd", "#84b9f3", "#338ced", "#1b64be", "#0e3d7e"];   // actual below forecast
  const SEQ = ["#f3effb", "#d9cdf3", "#b7a3e6", "#8f74d3", "#6a4bb8", "#45308a"];
  const dark = matchMedia && matchMedia("(prefers-color-scheme: dark)").matches;
  const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  const $ = (s) => document.querySelector(s);

  const state = { period: "last90", zone: "DE_LU", compare: [], lines: "both", hourMetric: "mae", metric: "bias", view: "values", sortKey: "mae", sortDir: -1 };
  // categorical series colours for comparing zones (validated 8-slot palette, light / dark steps); a zone keeps its colour while shown
  const SERIES = dark ? ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23", "#9887ef", "#eb6263"]
    : ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"];
  const MAXZ = SERIES.length;
  const slots = {};
  let META, GEO, CONTEXT, T0, N, map, zoneLayer, labelLayer;
  const A = {}, F = {}, zoneShapes = {}, labelPts = {}, charts = {};
  let dayKey, days, dayStart, lastBothDay, localHour;

  // ---------- formatting ----------
  const fmt = (v, d = 0) => (v == null || !isFinite(v) ? "–" : Number(v).toLocaleString("en-GB", { minimumFractionDigits: d, maximumFractionDigits: d }));
  const mw = (v, signed = false) => (v == null || !isFinite(v) ? "–" : `${signed && v > 0 ? "+" : v < 0 ? "−" : ""}${fmt(Math.abs(v))} MW`);
  const num = (v, signed = false) => mw(v, signed).replace(" MW", "");
  const pct = (x) => (x == null || !isFinite(x) ? "–" : `${fmt(x * 100, 0)}%`);
  const fmtDate = (d) => new Date(d + "T12:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  const fmtMonth = (ym) => new Date(ym + "-15T12:00:00Z").toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
  const fmtHour = (ms) => new Date(ms).toLocaleString("en-GB", { timeZone: "Europe/Brussels", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

  // Brussels offset (CET/CEST) without Intl in the hot loop: DST from last Sunday of March to last Sunday of October, 01:00 UTC
  const dstCache = {};
  function dstBounds(y) {
    if (dstCache[y]) return dstCache[y];
    const lastSun = (m) => { const d = new Date(Date.UTC(y, m + 1, 0)); return Date.UTC(y, m, d.getUTCDate() - d.getUTCDay(), 1); };
    return (dstCache[y] = [lastSun(2), lastSun(9)]);
  }
  function offsetH(ms) { const y = new Date(ms).getUTCFullYear(), [a, b] = dstBounds(y); return ms >= a && ms < b ? 2 : 1; }

  function hexRgb(h) { const n = parseInt(h.slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255]; }
  function mix(a, b, t) { const A1 = hexRgb(a), B1 = hexRgb(b); return "#" + A1.map((x, i) => Math.round(x + (B1[i] - x) * t).toString(16).padStart(2, "0")).join(""); }
  function ramp(arr, t) { t = Math.max(0, Math.min(1, t)); const x = t * (arr.length - 1), i = Math.min(arr.length - 2, Math.floor(x)); return mix(arr[i], arr[i + 1], x - i); }
  function niceMax(v) { if (!(v > 0)) return 1; const p = 10 ** Math.floor(Math.log10(v)); for (const m of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * p >= v) return m * p; return 10 * p; }
  function niceStep(v) { const p = 10 ** Math.floor(Math.log10(v)); for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p; return 10 * p; }

  // ---------- data ----------
  const get = (u) => fetch(u, { cache: "no-cache" }).then((r) => { if (!r.ok) throw new Error(`${u}: ${r.status}`); return r.json(); });
  async function loadAll() {
    META = await get("data/meta.json");
    [GEO, CONTEXT] = await Promise.all([get("data/core_zones.geojson"), get("data/context.geojson").catch(() => null)]);
    T0 = Date.parse(META.first); N = Math.round((Date.parse(META.last) - T0) / H) + 1;
    for (const z of META.zones) { A[z] = new Float64Array(N).fill(NaN); F[z] = new Float64Array(N).fill(NaN); }
    const files = await Promise.all(META.years.map((y) => get(`data/years/${y}.json`)));
    for (const f of files) {
      const off = Math.round((Date.parse(f.start) - T0) / H);
      for (const [z, s] of Object.entries(f.zones)) {
        for (let i = 0; i < s.a.length; i++) { if (s.a[i] != null) A[z][off + i] = s.a[i]; if (s.f[i] != null) F[z][off + i] = s.f[i]; }
      }
    }
    // local (Brussels) day of every hour
    dayKey = new Array(N); localHour = new Uint8Array(N); days = []; dayStart = [];
    for (let i = 0; i < N; i++) {
      const ms = T0 + i * H, l = new Date(ms + offsetH(ms) * H), k = l.toISOString().slice(0, 10);
      dayKey[i] = k; localHour[i] = l.getUTCHours();
      if (!days.length || days[days.length - 1] !== k) { days.push(k); dayStart.push(i); }
    }
    dayStart.push(N);
    const lb = META.lastBoth ? Math.round((Date.parse(META.lastBoth) - T0) / H) : N - 1;
    lastBothDay = days.indexOf(dayKey[lb]);
  }

  // ---------- periods ----------
  function resolvePeriod(p) {
    const n = days.length, end = lastBothDay;
    const first = (d) => days.findIndex((x) => x >= d);
    const last = (d) => { for (let i = n - 1; i >= 0; i--) if (days[i] <= d) return i; return -1; };
    let d0 = 0, d1 = end, label = "All time";
    if (p.startsWith("last")) { const k = +p.slice(4); d0 = Math.max(0, end - k + 1); label = k === 365 ? "Last 12 months" : `Last ${k} days`; }
    else if (p.startsWith("y")) { const y = p.slice(1); d0 = first(`${y}-01-01`); d1 = Math.min(end, last(`${y}-12-31`)); label = y; }
    else if (p.startsWith("m")) { const m = p.slice(1); d0 = first(`${m}-01`); d1 = Math.min(end, last(`${m}-31`)); label = fmtMonth(m); }
    else if (p.startsWith("c")) { const [a, b] = p.slice(1).split("_"); d0 = first(a); d1 = Math.min(end, last(b)); label = "Custom"; }
    if (d0 < 0 || d1 < 0 || d1 < d0) { d0 = 0; d1 = end; label = "All time"; }
    return { d0, d1, h0: dayStart[d0], h1: dayStart[d1 + 1] - 1, label, from: days[d0], to: days[d1], ndays: d1 - d0 + 1 };
  }
  function shiftPeriod(dir) {
    const p = state.period, r = resolvePeriod(p);
    if (p.startsWith("m")) {
      const [y, m] = p.slice(1).split("-").map(Number), d = new Date(Date.UTC(y, m - 1 + dir, 15));
      const k = d.toISOString().slice(0, 7);
      if (k >= days[0].slice(0, 7) && k <= days[lastBothDay].slice(0, 7)) setPeriod("m" + k);
      return;
    }
    if (p.startsWith("y")) { const y = +p.slice(1) + dir; if (META.years.includes(y)) setPeriod("y" + y); return; }
    const len = r.ndays;
    let d0 = r.d0 + dir * len, d1 = r.d1 + dir * len;
    if (d0 < 0) { d0 = 0; d1 = len - 1; }
    if (d1 > lastBothDay) { d1 = lastBothDay; d0 = Math.max(0, d1 - len + 1); }
    setPeriod(`c${days[d0]}_${days[d1]}`);
  }
  function setPeriod(p) { state.period = p; render(); }

  // ---------- statistics ----------
  function stats(z, h0, h1) {
    const a = A[z], f = F[z];
    let n = 0, se = 0, sae = 0, sse = 0, sa = 0, sf = 0, saa = 0, sff = 0, saf = 0, sabsA = 0, dirOk = 0, maxE = 0, maxAt = -1;
    const errs = [];
    for (let i = h0; i <= h1; i++) {
      const x = a[i], y = f[i];
      if (!(x === x) || !(y === y)) continue;
      const e = x - y; n++; se += e; sae += Math.abs(e); sse += e * e;
      sa += x; sf += y; saa += x * x; sff += y * y; saf += x * y; sabsA += Math.abs(x);
      if ((x >= 0) === (y >= 0)) dirOk++;
      if (Math.abs(e) > Math.abs(maxE)) { maxE = e; maxAt = i; }
      errs.push(e);
    }
    if (!n) return null;
    const abs = errs.map(Math.abs).sort((p, q) => p - q);
    const sorted = Float64Array.from(errs).sort();
    const quant = (p) => { const h = (n - 1) * p, lo = Math.floor(h), hi = Math.min(n - 1, lo + 1); return sorted[lo] + (sorted[hi] - sorted[lo]) * (h - lo); };
    const cov = saf / n - (sa / n) * (sf / n), va = saa / n - (sa / n) ** 2, vf = sff / n - (sf / n) ** 2;
    return { n, bias: se / n, mae: sae / n, rmse: Math.sqrt(sse / n), p95: abs[Math.min(n - 1, Math.floor(0.95 * n))], maxE, maxAt,
      p1: quant(0.01), p99: quant(0.99),
      dir: dirOk / n, r: va > 0 && vf > 0 ? cov / Math.sqrt(va * vf) : NaN, meanA: sa / n, meanF: sf / n, rel: sae / Math.max(1, sabsA), errs, sorted };
  }

  // ---------- map ----------
  function buildMap() {
    map = L.map("map", { zoomSnap: 0.25, minZoom: 4, maxZoom: 8, scrollWheelZoom: false, maxBounds: [[30, -20], [66, 45]] });
    map.attributionControl.addAttribution("Borders: Natural Earth");
    if (CONTEXT) L.geoJSON(CONTEXT, { interactive: false, style: { weight: 0.8, color: css("--surface"), fillColor: css("--land"), fillOpacity: 1 } }).addTo(map);
    zoneLayer = L.geoJSON(GEO, {
      style: () => ({ weight: 1, color: dark ? "#191919" : "#ffffff", fillOpacity: 0.85, fillColor: MID }),
      onEachFeature: (f, layer) => {
        const z = f.properties.zone; zoneShapes[z] = layer; labelPts[z] = f.properties.label;
        layer.on("click", () => selectZone(z));
        layer.on("mouseover", () => layer.setStyle({ weight: 2.5 }));
        layer.on("mouseout", () => layer.setStyle({ weight: z === state.zone ? 2.5 : 1 }));
      },
    }).addTo(map);
    map.fitBounds(zoneLayer.getBounds(), { padding: [8, 8] });
    labelLayer = L.layerGroup().addTo(map);
  }
  function metricVal(s) { return s ? s[state.metric] : NaN; }
  function metricFmt(s) { if (!s) return "n/a"; return state.metric === "rel" ? pct(s.rel) : mw(s[state.metric], state.metric === "bias"); }
  function renderMap(all) {
    const vals = Object.values(all).filter(Boolean).map(metricVal).filter(isFinite);
    const diverging = state.metric === "bias";
    const max = state.metric === "rel" ? Math.max(0.05, ...vals) : niceMax(Math.max(...vals.map(Math.abs)));
    labelLayer.clearLayers();
    for (const [z, layer] of Object.entries(zoneShapes)) {
      const s = all[z], v = metricVal(s);
      const t = isFinite(v) ? v / max : 0;
      const fill = !isFinite(v) ? "#cccccc" : diverging ? ramp(v >= 0 ? POS : NEG, Math.abs(t)) : ramp(SEQ, t);
      layer.setStyle({ fillColor: fill, weight: z === state.zone ? 2.5 : 1, color: z === state.zone ? css("--text") : dark ? "#191919" : "#ffffff" });
      layer.unbindTooltip();
      if (s) layer.bindTooltip(`<b>${NAMES[z]}</b><br>Bias ${mw(s.bias, true)} · MAE ${mw(s.mae)}<br>RMSE ${mw(s.rmse)} · direction right ${pct(s.dir)}`, { sticky: true });
      const light = Math.abs(t) > 0.62;
      L.marker(labelPts[z], { interactive: false, icon: L.divIcon({ className: "", iconSize: [0, 0],
        html: `<div class="zone-label${light ? " light" : ""}">${short(z)}<br><span class="val">${metricFmt(s)}</span></div>` }) }).addTo(labelLayer);
    }
    const unit = state.metric === "rel" ? (v) => pct(v) : (v) => mw(v, diverging);
    $("#legend").innerHTML = diverging
      ? `<div>Bias (actual − forecast)</div><div class="bar" style="background:linear-gradient(90deg,${[...NEG].reverse().concat(POS.slice(1)).join(",")})"></div>
         <div class="ticks"><span>${unit(-max)}</span><span>0</span><span>${unit(max)}</span></div>
         <div class="ends"><span>◀ below forecast</span><span>above ▶</span></div>`
      : `<div>${{ mae: "Mean absolute error", rmse: "Root mean square error", rel: "MAE relative to mean |net position|" }[state.metric]}</div>
         <div class="bar" style="background:linear-gradient(90deg,${SEQ.join(",")})"></div>
         <div class="ticks"><span>0</span><span>${unit(max)}</span></div>`;
  }

  // ---------- table ----------
  function renderTable(all) {
    const rows = META.zones.map((z) => ({ z, s: all[z] })).filter((r) => r.s);
    const key = state.sortKey, dirn = state.sortDir;
    const val = (r) => (key === "zone" ? r.z : key === "bias" ? Math.abs(r.s.bias) : key === "maxE" ? Math.abs(r.s.maxE) : r.s[key]);
    rows.sort((p, q) => { const a = val(p), b = val(q); return (a > b ? 1 : a < b ? -1 : 0) * dirn; });
    const th = (k, l, title) => `<th data-k="${k}" title="${title || ""}">${l}${state.sortKey === k ? (state.sortDir > 0 ? " ▲" : " ▼") : ""}</th>`;
    $("#table").innerHTML = `<thead><tr>${th("zone", "Zone")}${th("bias", "Bias (MW)", "sorted by absolute bias")}${th("mae", "MAE")}${th("rmse", "RMSE")}${th("p1", "P1", "1st percentile of the error: 1% of hours are below this")}${th("p99", "P99", "99th percentile of the error: 1% of hours are above this")}${th("p95", "P95 |e|", "95th percentile of |error|")}${th("maxE", "Max")}${th("dir", "Direction")}${th("r", "r", "correlation")}</tr></thead><tbody>` +
      rows.map(({ z, s }) => `<tr data-z="${z}" class="${z === state.zone ? "sel" : ""}"><td>${short(z)}</td><td>${num(s.bias, true)}</td><td>${num(s.mae)}</td><td>${num(s.rmse)}</td>
        <td>${num(s.p1, true)}</td><td>${num(s.p99, true)}</td><td>${num(s.p95)}</td><td>${num(s.maxE, true)}</td><td>${pct(s.dir)}</td><td>${fmt(s.r, 2)}</td></tr>`).join("") + "</tbody>";
    $("#table").querySelectorAll("th").forEach((h) => h.addEventListener("click", () => {
      const k = h.dataset.k; state.sortDir = state.sortKey === k ? -state.sortDir : k === "zone" || k === "dir" || k === "r" || k === "p1" ? 1 : -1; state.sortKey = k; renderTable(all);
    }));
    $("#table").querySelectorAll("tbody tr").forEach((tr) => tr.addEventListener("click", () => selectZone(tr.dataset.z)));
    const maes = rows.map((r) => r.s.mae);
    $("#core-summary").textContent = rows.length ? `Average MAE over zones ${mw(maes.reduce((a, b) => a + b, 0) / maes.length)} · ${fmt(rows[0].s.n)} hours` : "";
  }

  // ---------- zone detail ----------
  function chartColors() { return { acc: css("--accent"), text2: css("--text-2"), border: css("--border"), text: css("--text"), imp: css("--imp") }; }
  function mkChart(id, cfg) { if (charts[id]) charts[id].destroy(); charts[id] = new Chart($(id), cfg); return charts[id]; }
  const baseScales = (c, xcfg = {}) => ({
    x: { grid: { display: false }, ticks: { color: c.text2, maxRotation: 0, autoSkip: true }, ...xcfg },
    y: { grid: { color: (ctx) => (ctx.tick.value === 0 ? c.text2 : c.border) }, ticks: { color: c.text2, callback: (v) => fmt(v) } },
  });

  function renderDetail(r) {
    const z = state.zone, s = stats(z, r.h0, r.h1);
    $("#zone-title").textContent = `${NAMES[z]} (${short(z)})`;
    $("#zone-pills").innerHTML = META.zones.map((k) => `<button data-z="${k}" class="${k === z ? "on" : ""}">${short(k)}</button>`).join("");
    $("#zone-pills").querySelectorAll("button").forEach((b) => b.addEventListener("click", () => selectZone(b.dataset.z)));
    assignSlots([z, ...state.compare]); renderSeriesZones();
    if (!s) { $("#zone-stats").innerHTML = `<p class="note">No overlapping data in this period.</p>`; Object.values(charts).forEach((c) => c.destroy()); return; }
    const tile = (k, v, sub = "") => `<div class="stat"><div class="k">${k}</div><div class="v">${v}</div>${sub ? `<div class="k">${sub}</div>` : ""}</div>`;
    $("#zone-stats").innerHTML = tile("Bias", mw(s.bias, true), "actual − forecast") + tile("MAE", mw(s.mae), `${pct(s.rel)} of mean |NP|`) +
      tile("RMSE", mw(s.rmse)) + tile("P1 error", mw(s.p1, true), "1% of hours below") + tile("P99 error", mw(s.p99, true), "1% of hours above") +
      tile("P95 |error|", mw(s.p95)) + tile("Largest error", mw(s.maxE, true), s.maxAt >= 0 ? fmtHour(T0 + s.maxAt * H) : "") +
      tile("Direction right", pct(s.dir), "same sign as actual") + tile("Correlation", fmt(s.r, 2)) +
      tile("Mean actual / forecast", `${mw(s.meanA, true)}`, `forecast ${mw(s.meanF, true)}`) + tile("Hours", fmt(s.n));
    const c = chartColors();

    // time series: hourly up to ~2 months, daily means beyond; the selected zone plus any compared zones
    const hourly = r.ndays <= 62;
    const shown = [z, ...state.compare];
    const multi = shown.length > 1;
    function seriesFor(k) {
      const ptsA = [], ptsF = [], ptsE = [];
      if (hourly) {
        for (let i = r.h0; i <= r.h1; i++) {
          const x = T0 + i * H, a = A[k][i], f = F[k][i];
          ptsA.push({ x, y: a === a ? a : null }); ptsF.push({ x, y: f === f ? f : null }); ptsE.push({ x, y: a === a && f === f ? a - f : null });
        }
      } else {
        for (let d = r.d0; d <= r.d1; d++) {
          let sa = 0, sf = 0, na = 0, nf = 0, se = 0, ne = 0;
          for (let i = dayStart[d]; i < dayStart[d + 1]; i++) {
            const a = A[k][i], f = F[k][i];
            if (a === a) { sa += a; na++; } if (f === f) { sf += f; nf++; } if (a === a && f === f) { se += a - f; ne++; }
          }
          const x = Date.parse(days[d] + "T12:00:00Z");
          ptsA.push({ x, y: na ? sa / na : null }); ptsF.push({ x, y: nf ? sf / nf : null }); ptsE.push({ x, y: ne ? se / ne : null });
        }
      }
      return { ptsA, ptsF, ptsE };
    }
    const S = Object.fromEntries(shown.map((k) => [k, seriesFor(k)]));
    const res = hourly ? "hourly" : "daily average";
    $("#series-title").textContent = state.view === "values"
      ? `Actual vs forecast net position (${res})${multi ? ` · ${shown.length} zones` : ""}`
      : `Forecast error, actual − forecast (${res})${multi ? ` · ${shown.length} zones` : ""}`;
    const convention = state.view === "values" ? "Net position: > 0 export, < 0 import (MW). " : "Error = actual − forecast: > 0 the zone exported more (or imported less) than forecast (MW). ";
    $("#series-note").textContent = convention + (multi ? (state.view === "values" ? `${state.lines === "both" ? "Solid: actual, dashed: forecast. " : ""}Colours as on the zone buttons above. ` : "Colours as on the zone buttons above. ") : "") +
      `Drag across the chart to zoom, Shift + drag to pan.${hourly ? "" : " Longer periods are shown as daily averages; zoom in and use the zoomed range to see hours."}`;
    $("#lines-seg").hidden = state.view !== "values";
    const xFmt = (v) => new Date(v).toLocaleDateString("en-GB", { timeZone: "Europe/Brussels", day: "numeric", month: "short", ...(hourly && r.ndays <= 3 ? { hour: "2-digit" } : {}), ...(r.ndays > 400 ? { year: "2-digit" } : {}) });
    const showA = state.lines !== "f", showF = state.lines !== "a";
    let datasets;
    if (!multi) {
      const { ptsA, ptsF, ptsE } = S[z];
      datasets = state.view === "values"
        ? [showA && { label: "Actual", data: ptsA, borderColor: c.acc, borderWidth: 1.6, pointRadius: 0, spanGaps: false },
           showF && { label: "Forecast (D2CF)", data: ptsF, borderColor: c.text2, borderWidth: 1.4, borderDash: [5, 4], pointRadius: 0, spanGaps: false }].filter(Boolean)
        : [{ label: "Error", data: ptsE, borderColor: c.acc, borderWidth: 1.2, pointRadius: 0, spanGaps: false,
             fill: { target: { value: 0 }, above: "rgba(214,58,59,0.25)", below: "rgba(27,100,190,0.25)" } }];
    } else {
      datasets = [];
      for (const k of shown) {
        const col = zoneColor(k), base = { borderColor: col, backgroundColor: col, pointRadius: 0, spanGaps: false };
        if (state.view === "values") {
          if (showA) datasets.push({ ...base, label: `${short(k)} actual`, data: S[k].ptsA, borderWidth: 1.6 });
          if (showF) datasets.push({ ...base, label: `${short(k)} forecast`, data: S[k].ptsF, borderWidth: 1.4, borderDash: showA ? [5, 4] : [] });
        } else datasets.push({ ...base, label: `${short(k)} error`, data: S[k].ptsE, borderWidth: 1.3 });
      }
    }
    const ptsA = S[z].ptsA;
    const seriesScales = baseScales(c, { type: "linear", min: xmin0(), max: xmax0(), ticks: { color: c.text2, maxRotation: 0, maxTicksLimit: 8, callback: (v) => xFmt(v) } });
    seriesScales.y.title = { display: true, color: c.text2, font: { size: 11 },
      text: state.view === "values" ? "◀ import   ·   MW   ·   export ▶" : "◀ below forecast   ·   MW   ·   above forecast ▶" };
    function xmin0() { return ptsA.length ? ptsA[0].x : 0; }
    function xmax0() { return ptsA.length ? ptsA[ptsA.length - 1].x : 1; }
    const xmin = ptsA.length ? ptsA[0].x : 0, xmax = ptsA.length ? ptsA[ptsA.length - 1].x : 1;
    mkChart("#c-series", {
      type: "line", data: { datasets },
      options: { responsive: true, maintainAspectRatio: false, animation: false, parsing: false, normalized: true,
        interaction: { mode: "index", intersect: false },
        plugins: {
          legend: { display: !multi && state.view === "values", labels: { color: c.text, boxWidth: 14 } },
          tooltip: { callbacks: { title: (it) => (hourly ? fmtHour(it[0].parsed.x) : fmtDate(new Date(it[0].parsed.x).toISOString().slice(0, 10))), label: (it) => `${it.dataset.label}: ${mw(it.parsed.y, true)}` } },
          zoom: { limits: { x: { min: xmin, max: xmax } }, pan: { enabled: true, mode: "x", modifierKey: "shift" },
            zoom: { drag: { enabled: true, backgroundColor: "rgba(27,100,190,0.12)" }, mode: "x" } },
        },
        scales: seriesScales },
    });

    // histogram: bars for one zone; one line per zone, on common bins, when comparing
    if (multi) renderHistMulti(); else {
    const sorted = s.sorted, q = (x) => sorted[Math.min(sorted.length - 1, Math.floor(x * sorted.length))];
    const lo = q(0.005), hi = q(0.995), step = niceStep(Math.max(10, (hi - lo) / 30));
    const b0 = Math.floor(lo / step) * step, nb = Math.max(1, Math.ceil((hi - b0) / step));
    const counts = new Array(nb).fill(0);
    for (const e of s.errs) counts[Math.max(0, Math.min(nb - 1, Math.floor((e - b0) / step)))]++;
    // dashed markers at P1 and P99 (bins are categories, so interpolate between bin centres)
    const pMarks = { id: "pmarks", afterDatasetsDraw(ch) {
      const xs = ch.scales.x, ya = ch.chartArea, ctx = ch.ctx;
      const px = (v) => { const c0 = xs.getPixelForValue(0), w = nb > 1 ? xs.getPixelForValue(1) - c0 : ya.right - ya.left; return c0 + ((v - b0) / step - 0.5) * w; };
      ctx.save(); ctx.strokeStyle = c.text; ctx.fillStyle = c.text; ctx.lineWidth = 1.5; ctx.setLineDash([4, 3]); ctx.font = "11px system-ui, sans-serif"; ctx.textBaseline = "middle";
      for (const [lab, v, inward] of [["P1", s.p1, 1], ["P99", s.p99, -1]]) {
        const x = Math.max(ya.left, Math.min(ya.right, px(v))), t = `${lab} ${mw(v, true)}`, w = ctx.measureText(t).width;
        ctx.beginPath(); ctx.moveTo(x, ya.top); ctx.lineTo(x, ya.bottom); ctx.stroke();
        // label sits beside the line, towards the centre of the distribution, kept inside the plot
        let tx = inward > 0 ? x + 4 : x - 4 - w; tx = Math.max(ya.left + 2, Math.min(ya.right - w - 2, tx));
        ctx.fillText(t, tx, ya.top - 9);
      }
      ctx.restore();
    } };
    mkChart("#c-hist", {
      type: "bar", plugins: [pMarks],
      data: { labels: counts.map((_, i) => b0 + i * step), datasets: [{ data: counts.map((v) => (100 * v) / s.n), backgroundColor: counts.map((_, i) => (b0 + (i + 0.5) * step >= 0 ? "#ec6b6b" : "#338ced")), borderRadius: 2, barPercentage: 1, categoryPercentage: 0.95 }] },
      options: { responsive: true, maintainAspectRatio: false, animation: false, layout: { padding: { top: 18 } }, plugins: { legend: { display: false },
        tooltip: { callbacks: { title: (it) => `${fmt(+it[0].label)} … ${fmt(+it[0].label + step)} MW`, label: (it) => `${fmt(it.parsed.y, 1)}% of hours` } } },
        scales: { x: { grid: { display: false }, ticks: { color: c.text2, maxRotation: 0, autoSkip: true, maxTicksLimit: 9, callback: function (v) { return fmt(+this.getLabelForValue(v)); } } },
          y: { grid: { color: c.border }, ticks: { color: c.text2, callback: (v) => v + "%" } } } },
    });
    $("#hist-note").textContent = `Bins of ${fmt(step)} MW; the outer 0.5% on each side are counted in the end bins. Red: actual above forecast. Dashed lines: P1 and P99, with 98% of hours between them.`;
    }
    function renderHistMulti() {
      const SS = shown.map((k) => [k, stats(k, r.h0, r.h1)]).filter(([, t]) => t);
      const q = (t, x) => t.sorted[Math.min(t.n - 1, Math.floor(x * t.n))];
      const lo = Math.min(...SS.map(([, t]) => q(t, 0.005))), hi = Math.max(...SS.map(([, t]) => q(t, 0.995)));
      const step = niceStep(Math.max(10, (hi - lo) / 30)), b0 = Math.floor(lo / step) * step, nb = Math.max(1, Math.ceil((hi - b0) / step));
      const labels = Array.from({ length: nb }, (_, i) => b0 + i * step);
      const datasets = SS.map(([k, t]) => {
        const cnt = new Array(nb).fill(0);
        for (const e of t.errs) cnt[Math.max(0, Math.min(nb - 1, Math.floor((e - b0) / step)))]++;
        return { label: short(k), data: cnt.map((v) => (100 * v) / t.n), borderColor: zoneColor(k), backgroundColor: zoneColor(k), borderWidth: 2, pointRadius: 0, pointHoverRadius: 4, tension: 0.15 };
      });
      mkChart("#c-hist", {
        type: "line", data: { labels, datasets },
        options: { responsive: true, maintainAspectRatio: false, animation: false, interaction: { mode: "index", intersect: false },
          plugins: { legend: { labels: { color: c.text, boxWidth: 14, boxHeight: 2 } },
            tooltip: { callbacks: { title: (it) => `${fmt(+it[0].label)} … ${fmt(+it[0].label + step)} MW`, label: (it) => `${it.dataset.label}: ${fmt(it.parsed.y, 1)}% of hours` } } },
          scales: { x: { grid: { color: (ctx) => (labels[ctx.index] === 0 ? c.text2 : "transparent") }, ticks: { color: c.text2, maxRotation: 0, autoSkip: true, maxTicksLimit: 9, callback: function (v) { return fmt(+this.getLabelForValue(v)); } } },
            y: { grid: { color: c.border }, ticks: { color: c.text2, callback: (v) => v + "%" } } } },
      });
      $("#hist-note").textContent = `Share of hours per ${fmt(step)} MW bin, same bins for every zone; the outer 0.5% are counted in the end bins. ` +
        `P1 / P99: ${SS.map(([k, t]) => `${short(k)} ${num(t.p1, true)} / ${num(t.p99, true)}`).join(" · ")} MW.`;
    }

    // by hour of day: bias bars + MAE line for one zone; one line per zone for the chosen measure when comparing
    const byHour = (k) => {
      const hb = new Array(24).fill(0), hm = new Array(24).fill(0), hn = new Array(24).fill(0);
      for (let i = r.h0; i <= r.h1; i++) { const a = A[k][i], f = F[k][i]; if (a === a && f === f) { const h = localHour[i]; hb[h] += a - f; hm[h] += Math.abs(a - f); hn[h]++; } }
      return { hb, hm, hn };
    };
    $("#hour-seg").hidden = !multi;
    document.querySelectorAll("[data-hm]").forEach((b) => b.classList.toggle("on", b.dataset.hm === state.hourMetric));
    if (multi) {
      const isBias = state.hourMetric === "bias";
      mkChart("#c-hour", {
        type: "line",
        data: { labels: Array.from({ length: 24 }, (_, h) => String(h).padStart(2, "0")), datasets: shown.map((k) => {
          const { hb, hm, hn } = byHour(k), src = isBias ? hb : hm;
          return { label: short(k), data: src.map((v, h) => (hn[h] ? v / hn[h] : null)), borderColor: zoneColor(k), backgroundColor: zoneColor(k), borderWidth: 2, pointRadius: 2 };
        }) },
        options: { responsive: true, maintainAspectRatio: false, animation: false, interaction: { mode: "index", intersect: false },
          plugins: { legend: { labels: { color: c.text, boxWidth: 14, boxHeight: 2 } }, tooltip: { callbacks: { title: (it) => `${it[0].label}:00–${it[0].label}:59`, label: (it) => `${it.dataset.label}: ${mw(it.parsed.y, isBias)}` } } },
          scales: baseScales(c) },
      });
      $("#hour-note").textContent = isBias ? "Mean error (actual − forecast) per hour of day, per zone." : "Mean absolute error per hour of day, per zone.";
    } else {
    const { hb, hm, hn } = byHour(z);
    $("#hour-note").textContent = "Bars: bias. Line: MAE.";
    mkChart("#c-hour", {
      type: "bar",
      data: { labels: hb.map((_, h) => String(h).padStart(2, "0")), datasets: [
        { type: "bar", label: "Bias", data: hb.map((v, h) => (hn[h] ? v / hn[h] : null)), backgroundColor: hb.map((v) => (v >= 0 ? "#ec6b6b" : "#338ced")), borderRadius: 2, order: 2 },
        { type: "line", label: "MAE", data: hm.map((v, h) => (hn[h] ? v / hn[h] : null)), borderColor: c.text, borderWidth: 2, pointRadius: 2, order: 1 }] },
      options: { responsive: true, maintainAspectRatio: false, animation: false, interaction: { mode: "index", intersect: false },
        plugins: { legend: { labels: { color: c.text, boxWidth: 14 } }, tooltip: { callbacks: { title: (it) => `${it[0].label}:00–${it[0].label}:59`, label: (it) => `${it.dataset.label}: ${mw(it.parsed.y, it.dataset.label === "Bias")}` } } },
        scales: baseScales(c) },
    });
    }

    // by month
    const mk = new Map();
    for (let i = r.h0; i <= r.h1; i++) { const a = A[z][i], f = F[z][i]; if (a === a && f === f) { const k = dayKey[i].slice(0, 7); const o = mk.get(k) || { b: 0, m: 0, n: 0 }; o.b += a - f; o.m += Math.abs(a - f); o.n++; mk.set(k, o); } }
    const months = [...mk.keys()].sort();
    $("#month-title").textContent = `Error by month · ${short(z)}`;
    const mc = mkChart("#c-month", {
      type: "bar",
      data: { labels: months, datasets: [
        { type: "bar", label: "Bias", data: months.map((k) => mk.get(k).b / mk.get(k).n), backgroundColor: months.map((k) => (mk.get(k).b >= 0 ? "#ec6b6b" : "#338ced")), borderRadius: 2, order: 2 },
        { type: "line", label: "MAE", data: months.map((k) => mk.get(k).m / mk.get(k).n), borderColor: c.text, borderWidth: 2, pointRadius: 2, order: 1 }] },
      options: { responsive: true, maintainAspectRatio: false, animation: false, interaction: { mode: "index", intersect: false },
        onClick: (ev, els) => { if (els.length) setPeriod("m" + months[els[0].index]); },
        plugins: { legend: { labels: { color: c.text, boxWidth: 14 } }, tooltip: { callbacks: { title: (it) => fmtMonth(it[0].label), label: (it) => `${it.dataset.label}: ${mw(it.parsed.y, it.dataset.label === "Bias")}` } } },
        scales: baseScales(c, { ticks: { color: c.text2, maxRotation: 0, autoSkip: true, callback: function (v) { const l = this.getLabelForValue(v); return l.slice(5) === "01" || months.length <= 14 ? (months.length <= 14 ? fmtMonth(l).slice(0, 3) : l.slice(0, 4)) : ""; } } }) },
    });
    void mc;
  }

  function selectZone(z) {
    if (z === state.zone) return;
    // keep the same set of zones on the chart: a compared zone that becomes the selected one swaps places with it
    const i = state.compare.indexOf(z);
    if (i >= 0) state.compare[i] = state.zone;
    state.zone = z; render();
  }

  // ---------- zone comparison in the time series ----------
  function assignSlots(shown) {
    for (const k of Object.keys(slots)) if (!shown.includes(k)) delete slots[k];
    for (const k of shown) if (!(k in slots)) { const used = new Set(Object.values(slots)); let i = 0; while (used.has(i)) i++; slots[k] = i; }
  }
  const zoneColor = (k) => SERIES[slots[k] ?? 0];
  function renderSeriesZones() {
    const shown = [state.zone, ...state.compare], full = shown.length >= MAXZ;
    $("#series-zones").innerHTML = META.zones.map((k) => {
      const on = shown.includes(k), main = k === state.zone;
      const only = main && shown.length === 1;
      const title = only ? "At least one zone stays on the chart" : main ? "Remove from the chart (the details below move to the next zone on the chart)" : on ? "Remove from the chart" : full ? `Up to ${MAXZ} zones at once` : "Add to the chart";
      return `<button data-z="${k}" class="${on ? "in" : ""}${only ? " main" : ""}" ${only || (!on && full) ? "disabled" : ""} title="${title}" aria-pressed="${on}">` +
        `${on ? `<i class="dot" style="background:${zoneColor(k)}"></i>` : ""}${short(k)}</button>`;
    }).join("");
    $("#series-zones").querySelectorAll("button:not([disabled])").forEach((b) => b.addEventListener("click", () => toggleCompare(b.dataset.z)));
    $("#compare-clear").hidden = !state.compare.length;
    document.querySelectorAll("[data-l]").forEach((b) => b.classList.toggle("on", b.dataset.l === state.lines));
  }
  function toggleCompare(k) {
    // removing the selected zone: the first other zone on the chart becomes the selected one
    if (k === state.zone) { if (state.compare.length) { state.zone = state.compare.shift(); render(); } return; }
    const i = state.compare.indexOf(k);
    if (i >= 0) state.compare.splice(i, 1);
    else if (state.compare.length + 1 < MAXZ) state.compare.push(k);
    render();
  }

  // ---------- controls ----------
  function buildControls() {
    const ys = [...new Set(days.slice(0, lastBothDay + 1).map((d) => d.slice(0, 4)))];
    const ms = [...new Set(days.slice(0, lastBothDay + 1).map((d) => d.slice(0, 7)))].reverse();
    $("#year").insertAdjacentHTML("beforeend", ys.map((y) => `<option value="y${y}">${y}</option>`).join(""));
    $("#month").insertAdjacentHTML("beforeend", ms.map((m) => `<option value="m${m}">${fmtMonth(m)}</option>`).join(""));
    for (const id of ["#from", "#to"]) { $(id).min = days[0]; $(id).max = days[lastBothDay]; }
    document.querySelectorAll("#quick .chip").forEach((b) => b.addEventListener("click", () => setPeriod(b.dataset.p)));
    $("#year").addEventListener("change", (e) => e.target.value && setPeriod(e.target.value));
    $("#month").addEventListener("change", (e) => e.target.value && setPeriod(e.target.value));
    $("#apply").addEventListener("click", () => { const a = $("#from").value, b = $("#to").value; if (a && b) setPeriod(`c${a < b ? a : b}_${a < b ? b : a}`); });
    $("#prev").addEventListener("click", () => shiftPeriod(-1));
    $("#next").addEventListener("click", () => shiftPeriod(1));
    document.querySelectorAll("[data-m]").forEach((b) => b.addEventListener("click", () => { state.metric = b.dataset.m; render(); }));
    document.querySelectorAll("[data-v]").forEach((b) => b.addEventListener("click", () => { state.view = b.dataset.v; render(); }));
    $("#compare-clear").addEventListener("click", () => { state.compare = []; render(); });
    document.querySelectorAll("[data-l]").forEach((b) => b.addEventListener("click", () => { state.lines = b.dataset.l; render(); }));
    document.querySelectorAll("[data-hm]").forEach((b) => b.addEventListener("click", () => { state.hourMetric = b.dataset.hm; render(); }));
    $("#zoom-reset").addEventListener("click", () => charts["#c-series"] && charts["#c-series"].resetZoom());
    $("#zoom-apply").addEventListener("click", () => {
      const ch = charts["#c-series"]; if (!ch) return;
      const toDay = (ms) => { const l = new Date(ms + offsetH(ms) * H); return l.toISOString().slice(0, 10); };
      const a = toDay(ch.scales.x.min), b = toDay(ch.scales.x.max);
      setPeriod(`c${a}_${b}`);
    });
    document.addEventListener("keydown", (e) => {
      if (/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) || e.altKey || e.ctrlKey || e.metaKey) return;
      const zi = META.zones.indexOf(state.zone);
      if (e.key === "ArrowLeft") { shiftPeriod(-1); e.preventDefault(); }
      else if (e.key === "ArrowRight") { shiftPeriod(1); e.preventDefault(); }
      else if (e.key === "ArrowUp") { selectZone(META.zones[(zi + META.zones.length - 1) % META.zones.length]); e.preventDefault(); }
      else if (e.key === "ArrowDown") { selectZone(META.zones[(zi + 1) % META.zones.length]); e.preventDefault(); }
    });
  }
  function syncControls(r) {
    const p = state.period;
    document.querySelectorAll("#quick .chip").forEach((b) => b.classList.toggle("on", b.dataset.p === p));
    $("#year").value = p.startsWith("y") ? p : ""; $("#month").value = p.startsWith("m") ? p : "";
    $("#from").value = r.from; $("#to").value = r.to; $("#apply").classList.toggle("on", p.startsWith("c"));
    document.querySelectorAll("[data-m]").forEach((b) => b.classList.toggle("on", b.dataset.m === state.metric));
    document.querySelectorAll("[data-v]").forEach((b) => b.classList.toggle("on", b.dataset.v === state.view));
    $("#prev").disabled = r.d0 <= 0; $("#next").disabled = r.d1 >= lastBothDay;
    $("#range-label").textContent = `${r.label} · ${fmtDate(r.from)} – ${fmtDate(r.to)} · ${fmt(r.ndays)} days`;
  }

  // ---------- URL ----------
  function readHash() {
    const h = new URLSearchParams(location.hash.slice(1));
    if (h.get("p")) state.period = h.get("p");
    if (h.get("z") && META.zones.includes(h.get("z"))) state.zone = h.get("z");
    if (["bias", "mae", "rmse", "rel"].includes(h.get("m"))) state.metric = h.get("m");
    if (h.get("v") === "error") state.view = "error";
    if (h.get("c")) state.compare = [...new Set(h.get("c").split(",").filter((k) => META.zones.includes(k) && k !== state.zone))].slice(0, MAXZ - 1);
    if (["a", "f"].includes(h.get("l"))) state.lines = h.get("l");
    if (h.get("hm") === "bias") state.hourMetric = "bias";
  }
  function writeHash() {
    const h = new URLSearchParams({ p: state.period, z: state.zone });
    if (state.metric !== "bias") h.set("m", state.metric);
    if (state.view !== "values") h.set("v", state.view);
    if (state.compare.length) h.set("c", state.compare.join(","));
    if (state.lines !== "both") h.set("l", state.lines);
    if (state.hourMetric !== "mae") h.set("hm", state.hourMetric);
    history.replaceState(null, "", "#" + h.toString());
  }

  function render() {
    const r = resolvePeriod(state.period);
    syncControls(r);
    const all = {};
    for (const z of META.zones) all[z] = stats(z, r.h0, r.h1);
    renderMap(all);
    renderTable(all);
    renderDetail(r);
    writeHash();
  }

  async function init() {
    try { await loadAll(); }
    catch (e) { $("#range-label").textContent = `Could not load data (${e.message}). Has the GitHub Action run yet?`; return; }
    $("#generated").textContent = `Last update ${META.generated.replace("T", " ").replace("Z", " UTC")}.`;
    readHash();
    buildMap();
    buildControls();
    render();
  }
  init();
})();
