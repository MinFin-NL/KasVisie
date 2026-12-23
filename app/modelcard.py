"""Modelkaart: uitleg, herkomst en versiebeheer van de voorspelmodellen.

Opzet volgt de gangbare 'model card'-indeling en de vragen die het
Algoritmeregister van de Nederlandse overheid stelt: waarvoor is het bedoeld,
hoe werkt het, waarop is het getraind, hoe goed is het, en wat zijn de grenzen.

Twee dingen bepalen samen welke uitkomst je krijgt en worden daarom apart
vastgelegd:

* de **modelversie** — de code en instellingen (handmatig bijgehouden in
  CHANGELOG hieronder, met de bijbehorende commit);
* de **datavingerafdruk** — een hash van de dataset waarop getraind is.

Met dat paar is een prognose achteraf te herleiden.
"""

from __future__ import annotations

import hashlib
from datetime import date

import pandas as pd

from . import allocation, models
from .data import NL_HOLIDAYS

STATUS = "bèta"
CONTACT = "innovatiemanagementfinancien@minfin.nl"
OWNER = "Ministerie van Financiën — Innovatiemanagement"

# Versiegeschiedenis per model. Nieuwe regel bovenaan toevoegen bij elke
# wijziging die de uitkomst kan veranderen (features, hyperparameters,
# nabewerking). De commit maakt de wijziging terug te vinden.
CHANGELOG: dict[str, list[dict]] = {
    "gbr": [
        {
            "version": "1.2.0",
            "date": "2026-12-23",
            "commit": None,
            "changes": [
                "Maanddoel per maand, vooringevuld met wat het model verwacht en door de "
                "gebruiker aan te passen. Een apart verdeelmodel bepaalt welk aandeel op welke "
                "dag valt. De dagen tellen altijd op tot het maanddoel.",
                "Eigen backtest voor de verdeling, per hele maand, en een "
                "onzekerheidsband op basis van de fouten daaruit.",
                "Het maandtotaal dat het model voorstelt is gelijk aan 1.1.0; de verdeling "
                "over de dagen komt nu uit het verdeelmodel en kan dus verschillen.",
                "Modelkaart herzien: beschrijft nu de twee stappen, maandtotaal en verdeling.",
                "Binnen een maand met een maanddoel zijn alle dagen vrij bij te stellen, "
                "ook weekend- en feestdagen en ook tot nul.",
            ],
        },
        {
            "version": "1.1.0",
            "date": "2026-08-13",
            "commit": None,
            "changes": [
                "Alleen Gradient Boosting wordt nog aangeboden; de overige modellen "
                "zijn tijdelijk uit de selectie gehaald.",
                "Modelkaart en versieregistratie toegevoegd.",
                "Vergelijking met vorig jaar loopt nu 52 weken (364 dagen) terug in "
                "plaats van naar dezelfde kalenderdatum. Daarmee vallen de weekdagen "
                "gelijk; voorheen werd bijvoorbeeld een maandag tegen een zondag "
                "afgezet, wat het beeld sterk vertekende.",
            ],
        },
        {
            "version": "1.0.0",
            "date": "2026-07-13",
            "commit": "c7845e3",
            "changes": [
                "Eerste versie in het dashboard: quantile Gradient Boosting met "
                "kalenderkenmerken en een 80%-onzekerheidsband.",
                "Band wordt dichtgeknepen op weekend- en feestdagen.",
            ],
        },
    ],
}

PURPOSE = {
    "goal": "Een dagelijkse prognose van de kasontvangsten voor de lopende en de "
            "volgende maand, zodat de kaspositie vooruit te plannen is. Het "
            "model stelt een maandtotaal voor, dat de gebruiker kan vervangen door een "
            "eigen maanddoel, en verdeelt dat over de dagen.",
    "users": "Medewerkers kasbeheer en treasury binnen het Ministerie van Financiën.",
    "decision": "Het model doet geen uitspraken over personen en neemt geen besluiten. "
                "De uitkomst is een hulpmiddel bij een menselijke inschatting; de "
                "gebruiker kan elke dag handmatig bijstellen.",
    "not_for": [
        "Besluitvorming over individuen of organisaties.",
        "Verantwoording achteraf — gebruik daarvoor de gerealiseerde cijfers.",
        "Prognoses verder vooruit dan het einde van de volgende maand.",
    ],
}

FEATURES = [
    ("dow", "Weekdag (0 = maandag)", "Ontvangsten verschillen sterk per weekdag."),
    ("dom", "Dag van de maand", "Vangt vaste betaalmomenten binnen de maand op."),
    ("month", "Maandnummer", "Seizoenseffecten over het jaar."),
    ("is_weekend", "Weekend (ja/nee)", "Op zaterdag en zondag is er nauwelijks verkeer."),
    ("is_holiday", "Nederlandse feestdag (ja/nee)", "Op feestdagen kunnen de ontvangsten afwijken van een gewone werkdag."),
    ("settlement_window", "Betaalvenster: 24e t/m 29e", "Rond het maandeinde piekt de afwikkeling."),
    ("days_to_eom", "Dagen tot einde maand", "Maakt de aanloop naar het maandeinde expliciet."),
    ("t", "Tijdstrend in jaren", "Vangt geleidelijke groei of krimp op. Alleen in stap 1."),
]

HYPERPARAMETERS = [
    ("Algoritme", "GradientBoostingRegressor (scikit-learn)"),
    ("Stap 1: maandtotaal", "voorspelt euro's per dag (mediaan); de som is het voorgestelde maandtotaal"),
    ("Stap 2: verdeling", "voorspelt het aandeel van elke dag (absolute fout), daarna geschaald tot 100%"),
    ("Onzekerheidsband", "10%- en 90%-grens van 2.000 gesimuleerde verdelingen"),
    ("Aantal bomen", "200"),
    ("Maximale diepte", "3"),
    ("random_state", "0 — vaste waarde, dus dezelfde data geeft dezelfde uitkomst"),
]

# Geen modelstap, maar wel een keuze die het beeld bepaalt en dus vastgelegd
# hoort te zijn.
COMPARISON = (
    "De vergelijking met vorig jaar loopt 52 weken (364 dagen) terug, niet naar "
    "dezelfde kalenderdatum. Een jaar is 52 weken plus één dag, dus dezelfde datum "
    "valt vorig jaar op een andere weekdag; bij dagontvangsten die sterk van de "
    "weekdag afhangen zou een maandag dan tegen een zondag worden afgezet. Met deze "
    "correctie blijft de weekdag gelijk en bevatten beide periodes evenveel werk- "
    "en weekenddagen."
)

# Geldt voor het dagmodel (stap 1); de nabewerking van de verdeling staat in
# ALLOCATION.
POSTPROCESSING = [
    "Op weekend- en feestdagen wordt de voorspelling begrensd op het mediane niveau "
    "van gesloten dagen in de trainingsdata.",
    "Negatieve voorspellingen worden op nul gezet.",
    "Bij te weinig historie voor een verdeling toont de applicatie deze dagprognose zelf, met "
    "een band uit twee extra modellen voor de 10%- en 90%-grens.",
]

ALLOCATION = {
    "summary": "Gradient Boosting leert hier niet het bedrag maar het aandeel van elke dag in "
               "het maandtotaal. Wat er van het maanddoel nog moet binnenkomen, wordt naar die "
               "aandelen verdeeld. Dit bepaalt de dagbedragen en percentages op het scherm.",
    "steps": [
        "Getraind op volledige maanden, met dezelfde kenmerken behalve de tijdstrend: "
        "groei zit in het maanddoel, niet in de verdeling.",
        "De aandelen worden gedeeld door hun som, zodat de dagen precies optellen tot "
        "het maanddoel. Al ontvangen bedragen gaan er eerst af.",
        "Weekenddagen blijven op hun gebruikelijke niveau. Voor feestdagen bepaalt de "
        "historie of er normaal gesproken ontvangsten zijn.",
        "De band komt uit gesimuleerde verdelingen met de fouten uit de backtest, die "
        "elk weer optellen tot het maanddoel. De marge verbreedt de band. Bij het "
        "voorstel van het model is dat de gemeten fout van zijn eigen maandtotalen.",
        "Het gebruikelijke patroon is het gemiddelde aandeel rond dezelfde dag van de "
        "maand. Dagen die daar sterk van afwijken worden gemeld, niet aangepast.",
    ],
}

LIMITATIONS = [
    "Een eigen maanddoel is een aanname van de gebruiker. Het model controleert niet of het "
    "bedrag realistisch is; een verkeerd doel werkt door in elke dag.",
    "Het model kent alleen de kalender en de eigen historie. Beleidswijzigingen, "
    "incidentele grote posten of externe schokken zitten er niet in.",
    "Het voorgestelde maandtotaal is een ruwe schatting; de gemeten fout staat bij de "
    "prestaties. Wie het maandbedrag beter kent, vult beter een eigen maanddoel in.",
    "Omdat de dagen samen vastliggen op het maanddoel, werkt een misser op één dag door "
    "in de andere dagen.",
    "De onzekerheidsband is gekalibreerd op het verleden. Bij een structuurbreuk "
    "klopt de band niet meer. Een eigen maanddoel met marge 0 telt als zeker.",
    "Handmatige bijstellingen zijn aannames van de gebruiker, geen modeluitkomst. "
    "Ze worden in de export apart als scenariokolom bijgehouden.",
    f"De verdeling is getest op maximaal {allocation.MAX_BACKTEST_MONTHS} maanden. Dat zijn "
    "weinig waarnemingen: één afwijkende maand beïnvloedt de cijfers merkbaar.",
    f"Bij minder dan {allocation.MIN_MONTHS} volledige maanden historie is er geen maanddoel "
    "en geen verdeling in percentages.",
    "Bij minder dan 60 dagen historie weigert de applicatie een prognose te maken.",
]


def data_fingerprint(df: pd.DataFrame) -> str:
    """Korte hash over datums en bedragen; identificeert de trainingsset."""
    if df is None or df.empty:
        return "—"
    payload = "\n".join(
        f"{d.date().isoformat()}:{float(v):.4f}" for d, v in zip(df["date"], df["cashflow"])
    )
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()[:10]


def version(model_key: str) -> str:
    entries = CHANGELOG.get(model_key)
    return entries[0]["version"] if entries else "0.0.0"


def training_data(store) -> dict:
    """Feitelijke beschrijving van de dataset waarop nu getraind wordt."""
    df = store.df
    if df is None or df.empty:
        return {"available": False}

    dates = pd.DatetimeIndex(df["date"])
    values = df["cashflow"].to_numpy(dtype=float)
    weekend = (dates.dayofweek >= 5)
    holiday = pd.Series([d.date() in NL_HOLIDAYS for d in dates]).to_numpy()
    closed = weekend | holiday
    zero = values == 0.0

    return {
        "available": True,
        "source": store.source,
        "start": dates.min().date().isoformat(),
        "end": dates.max().date().isoformat(),
        "days": int(len(df)),
        "weekendDays": int(weekend.sum()),
        "holidayDays": int(holiday.sum()),
        "zeroDays": int(zero.sum()),
        # Nulwaarden op een gewone werkdag zijn verdacht: dat kan een echte
        # nuldag zijn, maar ook een ontbrekende dag die met 0 is aangevuld.
        "zeroOnOpenDays": int((zero & ~closed).sum()),
        "mean": round(float(values.mean()), 2),
        "median": round(float(pd.Series(values).median()), 2),
        "max": round(float(values.max()), 2),
        "fingerprint": data_fingerprint(df),
        "trainedOn": "Maandtotaal: alle beschikbare dagen. Verdeling: alleen volledige "
                     f"maanden ({allocation.complete_months(df)}).",
    }


def build(model_key: str, store, metrics: dict | None,
          allocation_metrics: dict | None = None) -> dict:
    """Stelt de volledige modelkaart samen."""
    entries = CHANGELOG.get(model_key, [])
    return {
        "key": model_key,
        "label": models.MODELS.get(model_key) or models.FUTURE_MODELS.get(model_key, model_key),
        "description": models.MODEL_DESCRIPTIONS.get(model_key, ""),
        "version": version(model_key),
        "status": STATUS,
        "updated": entries[0]["date"] if entries else None,
        "owner": OWNER,
        "contact": CONTACT,
        "available": model_key in models.MODELS,
        "generatedOn": date.today().isoformat(),
        "purpose": PURPOSE,
        "howItWorks": {
            "features": [{"name": n, "label": l, "why": w} for n, l, w in FEATURES],
            "hyperparameters": [{"name": n, "value": v} for n, v in HYPERPARAMETERS],
            "postprocessing": POSTPROCESSING,
            "comparison": COMPARISON,
            "backtestDays": models.BACKTEST_DAYS,
            "quantiles": [models.Q_LO, models.Q_HI],
        },
        "trainingData": training_data(store),
        "performance": metrics,
        "allocation": {
            **ALLOCATION,
            "metrics": allocation_metrics,
            "monthsNeeded": allocation.MIN_MONTHS,
        },
        "limitations": LIMITATIONS,
        "changelog": entries,
    }
