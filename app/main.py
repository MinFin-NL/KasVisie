"""KasVisie - kasprognose-dashboard (FastAPI + statische frontend)."""

from __future__ import annotations

import os
from datetime import date as _date
from pathlib import Path

import pandas as pd
from fastapi import Body, FastAPI, HTTPException, UploadFile
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles

from . import allocation, export, modelcard, models
from .data import NL_HOLIDAYS, STORE, parse_csv

# De frontend heeft geen bouwstap: index.html, src/ en het NLDD Design System in
# vendor/ gaan zoals ze zijn naar de browser. vendor/nldd staat niet in git —
# scripts/fetch_nldd.py haalt het pakket op (lokaal en in de Dockerfile). In de
# container ligt de frontend niet naast de geïnstalleerde app (die draait uit
# site-packages), dus wijst de Dockerfile de map aan met KASVISIE_WEB.
WEB_ROOT = Path(
    os.environ.get("KASVISIE_WEB", Path(__file__).resolve().parent.parent)
)

# De modellen zijn deterministisch (random_state=0), dus een prognose hoeft per
# (dataset, model) maar één keer berekend te worden. Scheelt ~600 ms per klik.
_FORECAST_CACHE: dict[tuple[int, str], dict] = {}

# Het verdeelmodel (voor maanddoelen) kost met backtest ~1,5 s en hangt niet van
# het doel af: één keer trainen per dataset, daarna is verdelen vrijwel gratis.
_ALLOCATION_CACHE: dict[tuple[int, str], allocation.Fitted] = {}

# Vergelijking met vorig jaar loopt 52 weken terug, niet één kalenderjaar.
# Een jaar is 52 weken plus één dag, dus dezelfde kalenderdatum valt vorig jaar
# op een andere weekdag: een maandag zou tegen een zondag worden afgezet en een
# zaterdag tegen een vrijdag. Bij dagontvangsten die vooral van de weekdag
# afhangen vertekent dat het beeld volledig. 364 dagen houdt de weekdag gelijk
# en levert bovendien een vergelijkingsvenster met exact dezelfde verdeling
# werk- en weekenddagen.
LAST_YEAR_LAG = pd.Timedelta(weeks=52)

app = FastAPI(title="KasVisie", version="0.2.0")
STORE.load_default()


@app.get("/api/status")
def status() -> dict:
    return {
        **STORE.summary(),
        "models": [
            {"key": k, "label": v, "description": models.MODEL_DESCRIPTIONS.get(k, "")}
            for k, v in models.MODELS.items()
        ],
    }


@app.post("/api/upload")
async def upload(file: UploadFile) -> dict:
    raw = await file.read()
    try:
        df = parse_csv(raw)
    except (ValueError, UnicodeDecodeError) as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    STORE.set_frame(df, source=file.filename or "upload.csv")
    _FORECAST_CACHE.clear()
    return STORE.summary()


@app.post("/api/demo")
def demo() -> dict:
    STORE.load_demo()
    _FORECAST_CACHE.clear()
    return STORE.summary()


@app.get("/api/data")
def data() -> dict:
    if STORE.df is None:
        raise HTTPException(status_code=404, detail="Nog geen data geladen.")
    df = STORE.df
    return {
        **STORE.summary(),
        "records": [
            {
                "date": d.date().isoformat(),
                "cashflow": round(float(v), 2),
                "weekend": d.weekday() >= 5,
                "holiday": NL_HOLIDAYS.get(d.date()),
            }
            for d, v in zip(df["date"], df["cashflow"])
        ],
    }


@app.get("/api/forecast")
def forecast(
    model: str = "gbr",
    targetThis: float | None = None,
    targetNext: float | None = None,
    marginThis: float = 0.0,
    marginNext: float = 0.0,
) -> dict:
    """Dagprognose; met een maanddoel wordt dat bedrag over de maand verdeeld."""
    return _forecast_with_targets(model, {
        "this": {"amount": targetThis, "margin": marginThis},
        "next": {"amount": targetNext, "margin": marginNext},
    })


def _base_forecast(model: str) -> dict:
    if model not in models.MODELS:
        raise HTTPException(status_code=400, detail=f"Onbekend model '{model}'.")
    if not STORE.ready:
        raise HTTPException(status_code=409, detail="Te weinig data voor een prognose (minimaal 60 dagen).")

    key = (STORE.version, model)
    if key not in _FORECAST_CACHE:
        _FORECAST_CACHE[key] = _compute_forecast(model)
    return _FORECAST_CACHE[key]


def _fitted_allocation(model: str) -> allocation.Fitted:
    key = (STORE.version, model)
    if key not in _ALLOCATION_CACHE:
        _ALLOCATION_CACHE[key] = allocation.fit(STORE.df, model)
    return _ALLOCATION_CACHE[key]


def _forecast_with_targets(model: str, raw_targets) -> dict:
    base = _base_forecast(model)
    raw_targets = raw_targets or {}
    if not isinstance(raw_targets, dict):
        raise HTTPException(status_code=400, detail="Maanddoelen moeten een object zijn.")
    try:
        targets = {}
        for slot in ("this", "next"):
            item = raw_targets.get(slot) or {}
            if not isinstance(item, dict):
                raise allocation.AllocationError("Elk maanddoel moet een object zijn.")
            target = allocation.make_target(item.get("amount"), item.get("margin"))
            if target:
                targets[slot] = target
        return _apply_targets(base, targets) if targets else base
    except allocation.AllocationError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


def _apply_targets(base: dict, targets: dict[str, allocation.Target]) -> dict:
    """Vervangt in de maanden met een maanddoel de prognose door de verdeling."""
    # Kopie per dag: de basisprognose staat in de cache en mag niet wijzigen.
    days = [dict(d) for d in base["days"]]
    applied = {}
    fitted = _fitted_allocation(base["model"])
    for slot, target in targets.items():
        rows = [d for d in days if (d["date"][:7] == base["thisMonth"]) == (slot == "this")]
        ym = rows[0]["date"][:7]
        received = round(sum(d["actual"] for d in rows if d["actual"] is not None), 2)
        if target.amount < received:
            raise allocation.AllocationError(
                f"Het maanddoel voor {ym} is lager dan wat er al ontvangen is "
                f"(€ {received:.2f})."
            )
        open_rows = [d for d in rows if d["actual"] is None]
        dates = pd.DatetimeIndex([d["date"] for d in open_rows])
        result = allocation.allocate(fitted, dates, target, received)
        for row, r in zip(open_rows, result.itertuples()):
            row |= {
                "pred": round(float(r.pred), 2),
                "lo": round(float(r.lo), 2),
                "hi": round(float(r.hi), 2),
                "profile": round(float(r.profile), 2),
                "unusual": bool(r.unusual),
            }
        suggestion = base["suggestions"].get(slot)
        applied[ym] = {
            "amount": target.amount,
            "marginPct": target.margin_pct,
            "received": received,
            # Voorstel van het model of een bedrag van de gebruiker: dat
            # verschil hoort zichtbaar te zijn, op het scherm en in de export.
            "suggested": bool(suggestion) and target.amount == suggestion["amount"],
        }

    totals = dict(base["totals"])
    for slot, target in targets.items():
        totals["thisMonth" if slot == "this" else "nextMonth"] = target.amount
    return {
        **base,
        "days": days,
        "dragFloor": _drag_floor(days),
        "totals": totals,
        "targets": applied,
        "allocationMetrics": fitted.metrics,
    }


def _drag_floor(days: list[dict]) -> float:
    """Ondergrens waaronder een dag structureel gesloten is (weekend/feestdag).

    Schaalvrij, zodat de guard ook klopt bij bedragen in miljoenen.
    """
    positive = [r["pred"] for r in days if r.get("pred") is not None and r["pred"] > 0]
    return round(0.02 * float(pd.Series(positive).median()), 6) if positive else 0.0


def _compute_forecast(model: str) -> dict:
    df = STORE.df
    last_obs = df["date"].max()
    forecast_start = last_obs + pd.Timedelta(days=1)  # eerste dag zonder realisatie
    month_start = forecast_start.replace(day=1)
    next_month_end = (month_start + pd.offsets.MonthEnd(2)).normalize()

    horizon = pd.date_range(forecast_start, next_month_end, freq="D")
    fc = models.forecast(model, df, horizon)
    metrics = models.backtest(model, pd.DatetimeIndex(df["date"]), df["cashflow"].to_numpy(dtype=float))

    actuals = df.set_index("date")["cashflow"]
    fc = fc.set_index("date")

    def day_row(d: pd.Timestamp) -> dict:
        ly = d - LAST_YEAR_LAG
        ly_val = actuals.get(ly)
        row = {
            "date": d.date().isoformat(),
            "weekend": d.weekday() >= 5,
            "holiday": NL_HOLIDAYS.get(d.date()),
            "actual": round(float(actuals[d]), 2) if d in actuals.index else None,
            "lastYearActual": round(float(ly_val), 2) if ly_val is not None and not pd.isna(ly_val) else None,
            # Welke dag er precies tegenover staat; zichtbaar in de tooltip.
            "lastYearDate": ly.date().isoformat() if ly_val is not None and not pd.isna(ly_val) else None,
        }
        if d in fc.index:
            row |= {k: round(float(fc.loc[d, k]), 2) for k in ("pred", "lo", "hi")}
        return row

    all_days = pd.date_range(month_start, next_month_end, freq="D")
    days = [day_row(d) for d in all_days]

    def month_total(rows: list[dict], key: str) -> float | None:
        vals = [r["actual"] if r["actual"] is not None else r.get(key) for r in rows]
        if any(v is None for v in vals):
            return None
        return round(sum(vals), 2)

    this_rows = [r for r in days if r["date"][:7] == f"{month_start:%Y-%m}"]
    next_rows = [r for r in days if r["date"][:7] != f"{month_start:%Y-%m}"]

    def ly_total(rows: list[dict]) -> float | None:
        vals = [r["lastYearActual"] for r in rows]
        vals = [v for v in vals if v is not None]
        return round(sum(vals), 2) if vals else None

    months_available = allocation.complete_months(df)
    totals = {"this": month_total(this_rows, "pred"), "next": month_total(next_rows, "pred")}
    suggestions = {}
    if months_available >= allocation.MIN_MONTHS:
        for slot, rows in (("this", this_rows), ("next", next_rows)):
            received = sum(r["actual"] for r in rows if r["actual"] is not None)
            suggestion = allocation.suggest(_fitted_allocation(model), totals[slot], received)
            if suggestion:
                suggestions[slot] = suggestion

    real_today = _date.today()
    return {
        "model": model,
        "modelLabel": models.MODELS[model],
        # De eerste dag zonder realisatie. Dit is nadrukkelijk niet "vandaag":
        # bij verouderde data liggen die dagen ver uit elkaar.
        "forecastStart": forecast_start.date().isoformat(),
        "lastObservation": last_obs.date().isoformat(),
        "today": real_today.isoformat(),
        "staleDays": (real_today - last_obs.date()).days,
        "currency": "EUR",
        "dragFloor": _drag_floor(days),
        # Modelversie plus vingerafdruk van de trainingsset: samen maken die
        # een prognose achteraf herleidbaar.
        "modelVersion": modelcard.version(model),
        "dataFingerprint": modelcard.data_fingerprint(df),
        "lastYearLagDays": int(LAST_YEAR_LAG.days),
        "thisMonth": f"{month_start:%Y-%m}",
        "days": days,
        "totals": {
            "thisMonth": totals["this"],
            "nextMonth": totals["next"],
            "thisMonthLastYear": ly_total(this_rows),
            "nextMonthLastYear": ly_total(next_rows),
        },
        # Maand -> maanddoel; leeg zolang het model zelf het niveau voorspelt.
        "targets": {},
        # Vooringevuld maanddoel: het totaal dat het model zelf verwacht.
        "suggestions": suggestions,
        "targetSupport": {
            "available": months_available >= allocation.MIN_MONTHS,
            "months": months_available,
            "monthsNeeded": allocation.MIN_MONTHS,
            "maxMarginPct": allocation.MAX_MARGIN_PCT,
        },
        "metrics": {**metrics, "coverage_target": round(100 * (models.Q_HI - models.Q_LO))},
    }


@app.get("/api/modelcard")
def model_card(model: str = "gbr") -> dict:
    known = {**models.MODELS, **models.FUTURE_MODELS}
    if model not in known:
        raise HTTPException(status_code=400, detail=f"Onbekend model '{model}'.")
    # Metrieken alleen als er genoeg data is; de kaart zelf staat los daarvan.
    metrics = None
    if model in models.MODELS and STORE.ready:
        metrics = _base_forecast(model)["metrics"]
    allocation_metrics = None
    if metrics and allocation.complete_months(STORE.df) >= allocation.MIN_MONTHS:
        allocation_metrics = _fitted_allocation(model).metrics
    return modelcard.build(model, STORE, metrics, allocation_metrics)


CONTENT_TYPES = {
    "csv": "text/csv; charset=utf-8",
    "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
}


@app.post("/api/export")
def export_forecast(payload: dict = Body(...)) -> Response:
    """Exporteert de prognosehorizon plus één kolom per scenario."""
    fmt = str(payload.get("format", "csv")).lower()
    if fmt not in CONTENT_TYPES:
        raise HTTPException(status_code=400, detail=f"Onbekend formaat '{fmt}'.")

    model = str(payload.get("model", "gbr"))
    # Hergebruikt de cache en de validatie; met dezelfde maanddoelen als op het scherm.
    fc = _forecast_with_targets(model, payload.get("targets"))

    valid_dates = {d["date"] for d in fc["days"]}
    try:
        scenarios = export.clean_scenarios(payload.get("scenarios"), valid_dates)
    except export.ExportError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    table = export.build_table(fc, scenarios)
    body = export.to_csv(table) if fmt == "csv" else export.to_xlsx(table, fc, scenarios)
    name = export.filename(fc, fmt)
    return Response(
        content=body,
        media_type=CONTENT_TYPES[fmt],
        headers={"Content-Disposition": f'attachment; filename="{name}"'},
    )


INDEX_HTML = WEB_ROOT / "index.html"
SRC_DIR = WEB_ROOT / "src"
VENDOR_DIR = WEB_ROOT / "vendor"

if not INDEX_HTML.is_file() or not SRC_DIR.is_dir():
    # Meteen falen is duidelijker dan een 404 op de startpagina.
    raise RuntimeError(
        f"Frontend niet gevonden in {WEB_ROOT} (index.html + src/). Zet KASVISIE_WEB."
    )
if not (VENDOR_DIR / "nldd" / "nldd.min.js").is_file():
    raise RuntimeError(
        "NLDD Design System niet gevonden in vendor/nldd. "
        "Draai `python scripts/fetch_nldd.py`."
    )


@app.get("/")
def index() -> FileResponse:
    return FileResponse(INDEX_HTML)


# Alleen deze twee mappen gaan naar de browser; de rest van de repo (app/,
# data/) blijft buiten bereik. Na de /api-routes gemount, dus die winnen.
app.mount("/src", StaticFiles(directory=SRC_DIR), name="src")
app.mount("/vendor", StaticFiles(directory=VENDOR_DIR), name="vendor")
