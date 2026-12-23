"""Verdeling van een maanddoel over de dagen van de maand.

Hier voorspelt het model niet hoevéél er binnenkomt maar wannéér. De gebruiker
geeft het maandbedrag op, het model leert welk aandeel daarvan op welke dag
valt:

    dagbedrag = (maanddoel - al ontvangen) * aandeel / som van de aandelen

De deling door de som zorgt dat de dagen altijd samen precies het maanddoel
vormen, ook halverwege een maand.

De backtest gaat per hele maand: train op alle maanden ervoor, geef het echte
maandtotaal, en vergelijk de verdeling. De fouten daaruit voeden ook de
onzekerheidsband.
"""

from __future__ import annotations

import math
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass

import numpy as np
import pandas as pd
from sklearn.ensemble import GradientBoostingRegressor

from .models import Q_HI, Q_LO, _closed_days, _fit_predict, _pinball, make_features

MIN_TRAIN_MONTHS = 3
MIN_BACKTEST_MONTHS = 3
MIN_MONTHS = MIN_TRAIN_MONTHS + MIN_BACKTEST_MONTHS
MAX_BACKTEST_MONTHS = 12
MAX_MARGIN_PCT = 50.0
MAX_AMOUNT = 1e15

N_SIMULATIONS = 2000
# Een normale verdeling heeft 80% van zijn massa binnen ±1,2816 sd; zo betekent
# "± 5%" hetzelfde als de 80%-band in de grafiek.
Z80 = 1.2816

# Een dag wijkt "sterk af" als hij én veel groter/kleiner is dan gebruikelijk,
# én om een relevant deel van de maand gaat. Eén van beide levert ruis op.
UNUSUAL_FACTOR = 1.5
UNUSUAL_SHARE = 0.02
PROFILE_BANDWIDTH_DAYS = 1.5


class AllocationError(ValueError):
    """Ongeldig maanddoel, of te weinig historie om te verdelen."""


@dataclass(frozen=True)
class Target:
    amount: float
    margin_pct: float = 0.0


def make_target(amount, margin_pct=None) -> Target | None:
    """Valideert de invoer; None betekent: geen maanddoel opgegeven."""
    if amount is None:
        return None
    try:
        amount = float(amount)
        margin = float(margin_pct or 0.0)
    except (TypeError, ValueError):
        raise AllocationError("Maanddoel en marge moeten getallen zijn.")
    if not math.isfinite(amount) or not 0 < amount <= MAX_AMOUNT:
        raise AllocationError("Het maanddoel moet een bedrag groter dan nul zijn.")
    if not math.isfinite(margin) or not 0 <= margin <= MAX_MARGIN_PCT:
        raise AllocationError(f"De marge moet tussen 0 en {MAX_MARGIN_PCT:.0f}% liggen.")
    return Target(round(amount, 2), margin)


def monthly_shares(df: pd.DataFrame) -> pd.Series:
    """Aandeel van elke dag in zijn maandtotaal, alleen voor volledige maanden.

    Een half begonnen maand heeft nog geen bekend totaal, dus daar valt geen
    aandeel van te leren.
    """
    s = pd.Series(df["cashflow"].to_numpy(dtype=float), index=pd.DatetimeIndex(df["date"]))
    by_month = s.groupby(s.index.to_period("M"))
    total = by_month.transform("sum")
    complete = by_month.transform("size").to_numpy() == s.index.days_in_month.to_numpy()
    keep = complete & (total.to_numpy() > 0)
    return s[keep] / total[keep]


def complete_months(df: pd.DataFrame) -> int:
    return int(monthly_shares(df).index.to_period("M").nunique())


def _features(dates: pd.DatetimeIndex) -> pd.DataFrame:
    # Zonder tijdstrend: groei zit in het maandbedrag, niet in de verdeling.
    return make_features(dates).drop(columns="t")


def _holidays_closed(x: pd.DataFrame, y: np.ndarray) -> bool:
    """Staat het betalingsverkeer op feestdagen stil? Dat verschilt per dataset.

    Op veel Nederlandse feestdagen (Hemelvaart, Koningsdag) draait het
    betalingsverkeer gewoon door. De historie beslist dus; zonder feestdagen in
    de historie gaan we uit van gesloten.
    """
    weekday = x["is_weekend"].to_numpy() == 0
    holiday = x["is_holiday"].to_numpy() > 0
    on_holiday, normal = y[weekday & holiday], y[weekday & ~holiday]
    if not len(on_holiday) or not len(normal):
        return True
    return float(np.median(on_holiday)) < 0.25 * float(np.median(normal))


def normalise(raw: np.ndarray, closed: np.ndarray) -> np.ndarray:
    """Schaalt tot som 1; zonder bruikbaar signaal gelijk over de open dagen."""
    raw = np.clip(raw, 0, None)
    if raw.sum() <= 0:
        raw = (~closed).astype(float) if (~closed).any() else np.ones(len(raw))
    return raw / raw.sum()


def fill_to_total(shares: np.ndarray, total: float) -> np.ndarray:
    """Bedragen op de cent, waarvan de som exact het totaal is."""
    values = np.round(shares * total, 2)
    values[int(np.argmax(values))] += round(total - float(values.sum()), 2)
    return np.round(values, 2)


class ShareModel:
    """Gradient Boosting op het aandeel van een dag in de maand."""

    def __init__(self, shares: pd.Series) -> None:
        dates = pd.DatetimeIndex(shares.index)
        x, y = _features(dates), shares.to_numpy()
        self.holidays_closed = _holidays_closed(x, y)
        closed = self.closed(dates)
        self._gbr = GradientBoostingRegressor(
            loss="absolute_error", n_estimators=200, max_depth=3, random_state=0
        ).fit(x, y)
        self._closed_level = max(0.0, float(np.median(y[closed]))) if closed.any() else 0.0
        self._open_dom = dates.day.to_numpy()[~closed]
        self._open_share = y[~closed]

    def closed(self, dates: pd.DatetimeIndex) -> np.ndarray:
        x = _features(dates)
        return _closed_days(x) if self.holidays_closed else x["is_weekend"].to_numpy() > 0

    def raw(self, dates: pd.DatetimeIndex) -> np.ndarray:
        """Aandelen vóór normalisatie, zodat een deel van de maand ook kan."""
        p = self._gbr.predict(_features(dates))
        # Gesloten dagen blijven op hun gebruikelijke (bijna-nul)niveau.
        p = np.where(self.closed(dates), np.minimum(p, self._closed_level), p)
        return np.clip(p, 0, None)

    def profile(self, dates: pd.DatetimeIndex) -> np.ndarray:
        """Gebruikelijk patroon: gemiddeld aandeel rond deze dag van de maand.

        Bewust simpel en navolgbaar; dient als referentie naast het model.
        """
        closed = self.closed(dates)
        dist = dates.day.to_numpy()[:, None] - self._open_dom[None, :]
        w = np.exp(-0.5 * (dist / PROFILE_BANDWIDTH_DAYS) ** 2)
        mean = (w @ self._open_share) / np.maximum(w.sum(axis=1), 1e-12)
        return np.clip(np.where(closed, self._closed_level, mean), 0, None)


class Errors:
    """Historische voorspelfouten, om de band uit te trekken.

    Open dagen: verhouding werkelijk/voorspeld, want een piekdag zit er in euro's
    verder naast dan een rustige dag. Gesloten dagen: het werkelijke aandeel zelf,
    want een verhouding tot nul zegt niets.
    """

    def __init__(self, ratios: np.ndarray, closed_shares: np.ndarray) -> None:
        self.ratios = ratios if len(ratios) else np.ones(1)
        self.closed_shares = closed_shares if len(closed_shares) else np.zeros(1)

    def simulate(self, raw: np.ndarray, closed: np.ndarray, n: int, seed: int = 0) -> np.ndarray:
        """n mogelijke verdelingen; elke rij telt op tot 1.

        Per rij opnieuw normaliseren is essentieel: ligt het totaal vast, dan
        betekent een hoge dag automatisch lagere andere dagen.
        """
        rng = np.random.default_rng(seed)
        sims = raw * rng.choice(self.ratios, size=(n, len(raw)))
        sims[:, closed] = rng.choice(self.closed_shares, size=(n, int(closed.sum())))
        totals = sims.sum(axis=1, keepdims=True)
        fallback = normalise(raw, closed)
        return np.where(totals > 0, sims / np.where(totals > 0, totals, 1), fallback)


def _errors(months: list[dict]) -> Errors:
    ratios = [m["actual"][~m["closed"]] / np.maximum(m["pred"][~m["closed"]], 1e-4) for m in months]
    closed = [m["actual"][m["closed"]] for m in months]
    return Errors(np.clip(np.concatenate(ratios), 0, 10), np.clip(np.concatenate(closed), 0, None))


@dataclass(frozen=True)
class Fitted:
    model: ShareModel
    errors: Errors
    metrics: dict


def _total_errors(df: pd.DataFrame, model_key: str, months) -> np.ndarray:
    """Relatieve fout (%) van het maandtotaal dat het dagmodel zelf voorspelt.

    Bepaalt de marge bij een voorgesteld maanddoel: zonder die marge zou de band
    doen alsof de eigen schatting van het model zeker is.
    """
    dates = pd.DatetimeIndex(df["date"])
    y = df["cashflow"].to_numpy(dtype=float)
    period = dates.to_period("M")

    def error(month) -> float:
        train, test = period < month, period == month
        pred = _fit_predict(model_key, dates[train], y[train], dates[test], bands=False)[0]
        return 100 * abs(float(pred.sum()) / float(y[test].sum()) - 1)

    with ThreadPoolExecutor() as pool:
        return np.array(list(pool.map(error, months)))


def fit(df: pd.DataFrame, model_key: str = "gbr") -> Fitted:
    """Traint het verdeelmodel en meet het met een backtest per hele maand."""
    shares = monthly_shares(df)
    period = shares.index.to_period("M")
    months = period.unique()
    if len(months) < MIN_MONTHS:
        raise AllocationError(
            f"Voor een maanddoel zijn minimaal {MIN_MONTHS} volledige maanden historie nodig; "
            f"deze dataset heeft er {len(months)}."
        )

    n_test = min(MAX_BACKTEST_MONTHS, len(months) - MIN_TRAIN_MONTHS)

    def test(month) -> dict:
        dates = pd.DatetimeIndex(shares.index[period == month])
        m = ShareModel(shares[period < month])
        closed = m.closed(dates)
        return {
            "actual": shares[dates].to_numpy(),
            "raw": m.raw(dates),
            "pred": normalise(m.raw(dates), closed),
            "profile": normalise(m.profile(dates), closed),
            "closed": closed,
        }

    with ThreadPoolExecutor() as pool:
        tested = list(pool.map(test, months[-n_test:]))
    total_errors = _total_errors(df, model_key, months[-n_test:])

    def misplaced(key: str) -> float:
        # Halve som van de absolute verschillen: het deel van het maandbedrag
        # dat op een andere dag viel dan voorspeld.
        return float(np.mean([50 * np.abs(t[key] - t["actual"]).sum() for t in tested]))

    inside, pinball = [], []
    for i, t in enumerate(tested):
        # De fouten van de maand zelf tellen niet mee, anders keurt de band
        # zijn eigen vlees.
        sims = _errors(tested[:i] + tested[i + 1:]).simulate(t["raw"], t["closed"], N_SIMULATIONS)
        lo, hi = np.quantile(sims, [Q_LO, Q_HI], axis=0)
        lo, hi = np.minimum(lo, t["pred"]), np.maximum(hi, t["pred"])
        inside.append((t["actual"] >= lo - 1e-9) & (t["actual"] <= hi + 1e-9))
        pinball.append(50 * (_pinball(t["actual"], lo, Q_LO) + _pinball(t["actual"], hi, Q_HI)))

    metrics = {
        "months": n_test,
        "total_error_pct": round(float(total_errors.mean()), 1),
        "total_margin_pct": round(float(np.quantile(total_errors, Q_HI - Q_LO)), 1),
        "misplaced_pct": round(misplaced("pred"), 1),
        "misplaced_profile_pct": round(misplaced("profile"), 1),
        "worst_day_pct": round(float(np.mean(
            [100 * np.abs(t["pred"] - t["actual"]).max() for t in tested])), 1),
        "cumulative_gap_pct": round(float(np.mean(
            [100 * np.abs(np.cumsum(t["pred"] - t["actual"])).max() for t in tested])), 1),
        "pinball_pct": round(float(np.mean(pinball)), 3),
        "coverage_pct": round(100 * float(np.concatenate(inside).mean())),
        "coverage_target": round(100 * (Q_HI - Q_LO)),
    }
    model = ShareModel(shares)
    # Voor de modelkaart: wat de historie over feestdagen heeft uitgewezen.
    metrics["holidays_closed"] = model.holidays_closed
    return Fitted(model, _errors(tested), metrics)


def suggest(fitted: Fitted, expected_total: float, received: float) -> dict | None:
    """Voorstel voor het maanddoel: wat het dagmodel nu voor de maand verwacht.

    De marge is de gemeten fout van zulke maandtotalen. Wat al ontvangen is,
    staat vast, dus de marge geldt alleen naar rato van wat nog moet komen.
    """
    if not expected_total or expected_total <= 0:
        return None
    open_part = min(1.0, max(0.0, 1 - received / expected_total))
    margin = min(MAX_MARGIN_PCT, fitted.metrics["total_margin_pct"] * open_part)
    return {"amount": expected_total, "marginPct": float(round(margin))}


def allocate(fitted: Fitted, dates: pd.DatetimeIndex, target: Target, received: float) -> pd.DataFrame:
    """Verdeelt wat er van het maanddoel nog moet binnenkomen over `dates`."""
    remaining = round(target.amount - received, 2)
    closed = fitted.model.closed(dates)
    raw = fitted.model.raw(dates)
    shares = normalise(raw, closed)
    profile = normalise(fitted.model.profile(dates), closed)
    pred = fill_to_total(shares, remaining)

    # Onzekerheid over de verdeling én, met een marge, over het doel zelf.
    sims = fitted.errors.simulate(raw, closed, N_SIMULATIONS)
    z = np.random.default_rng(1).standard_normal((N_SIMULATIONS, 1))
    total = target.amount * (1 + z * target.margin_pct / 100 / Z80)
    lo, hi = np.quantile(sims * np.clip(total - received, 0, None), [Q_LO, Q_HI], axis=0)

    ratio = (shares + 1e-12) / (profile + 1e-12)
    unusual = (
        ~closed
        & (np.abs(shares - profile) * remaining >= UNUSUAL_SHARE * target.amount)
        & ((ratio >= UNUSUAL_FACTOR) | (ratio <= 1 / UNUSUAL_FACTOR))
    )
    return pd.DataFrame({
        "date": dates,
        "pred": pred,
        "lo": np.minimum(lo, pred),
        "hi": np.maximum(hi, pred),
        "profile": profile * remaining,
        "unusual": unusual,
    })
