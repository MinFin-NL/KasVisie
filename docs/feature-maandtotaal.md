# Feature: maandtotaal rechtstreeks voorspellen

**Status:** idee, nog niet getest

## Probleem

Het voorgestelde maanddoel is nu de som van dagvoorspellingen. Het dagmodel voorspelt
per dag de mediaan, en die negeert grote pieken grotendeels. Opgeteld valt het
maandtotaal daardoor vaak te laag uit.

Backtest op `data/cashflow_data.csv` (12 maanden): gemiddeld 28% ernaast, en in 9 van
de 12 maanden te laag. Dit bestand lijkt synthetisch; meet dus opnieuw op echte data.

## Voorstel

Voorspel het maandtotaal in één keer, op maandcijfers. De verdeling over de dagen
(stap 2, `app/allocation.py`) blijft zoals hij is.

Er zijn maar zo'n 24 maanden historie, dus begin met simpele kandidaten:

1. gemiddelde van de laatste maanden;
2. dezelfde maand vorig jaar × groeifactor;
3. een combinatie van 1 en 2.

## Aanpak

- Vergelijk de kandidaten met de huidige methode in dezelfde backtest van 12 maanden
  (`_total_errors` in `app/allocation.py`). Test ook twee maanden vooruit, want het
  voorstel geldt ook voor volgende maand.
- Vervang het totaal dat `_compute_forecast` in `app/main.py` aan
  `allocation.suggest` geeft. De marge volgt dan uit de fout van de nieuwe methode.
- Bepaal hoe al ontvangen bedragen meetellen in een lopende maand. Het voorstel mag
  nooit lager zijn dan wat er al binnen is.
- Werk de modelkaart en `CHANGELOG` bij.

De schermen hoeven niet te veranderen. Het dagmodel blijft nodig bij minder dan
6 volledige maanden historie.

## Klaar als

- óf een kandidaat op echte data een duidelijk kleinere gemiddelde fout heeft dan de
  huidige methode, en niet structureel te laag of te hoog zit;
- óf geen enkele kandidaat beter blijkt; dan blijft de huidige methode en leggen we dat hier vast.

## Open vraag

Vullen gebruikers meestal een eigen maanddoel in? Dan heeft dit weinig prioriteit.
