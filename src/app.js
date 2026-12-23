/* KasVisie frontend: drie schermen (gegevens, prognose, modelkaart) op één
   pagina, opgebouwd uit de web components van het NLDD Design System. Alle
   markup die hier gegenereerd wordt gebruikt nldd-*-elementen; eigen markup
   blijft beperkt tot wat geen component is (de grafiek en de twee panelen die
   zich daaraan verankeren). */

import KVChart from "./chart.js";

(function () {
  "use strict";

  const $ = (sel) => document.querySelector(sel);

  /* ── Geldweergave ──────────────────────────────────────────
     Alles in deze tool is een bedrag. Een kaal getal is niet te
     interpreteren, dus elke waarde krijgt een valutateken. */
  const money = (digits) =>
    new Intl.NumberFormat("nl-NL", {
      style: "currency", currency: "EUR",
      minimumFractionDigits: digits, maximumFractionDigits: digits,
    });
  const EUR0 = money(0), EUR2 = money(2);
  // minimumFractionDigits expliciet op 0: anders levert compacte notatie
  // aslabels als "€ 250,0" in plaats van "€ 250".
  const EUR_COMPACT = new Intl.NumberFormat("nl-NL", {
    style: "currency", currency: "EUR", notation: "compact",
    minimumFractionDigits: 0, maximumFractionDigits: 1,
  });

  // Centen alleen tonen waar ze betekenis hebben; boven de 10.000 zijn ze ruis.
  const fmtMoney = (v) =>
    v == null ? "–" : (Math.abs(v) >= 10000 ? EUR0 : EUR2).format(v);
  // Zonder valutateken, voor invoervelden; de eenheid staat in de kolomkop.
  const fmtAmount = (v) =>
    v.toLocaleString("nl-NL", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fmtMoney0 = (v) => (v == null ? "–" : EUR0.format(v));
  const fmtAxis = (v) => EUR_COMPACT.format(v);
  const fmtPct = (v) => (v == null ? "–" : `${v > 0 ? "+" : ""}${v.toFixed(1)}%`);

  const fmtShare = (v) => `${v.toLocaleString("nl-NL", { maximumFractionDigits: 1 })}%`;

  // Vaste decimaal: in een kolom onder elkaar moeten de komma's uitlijnen.
  const fmtShare1 = (v) => `${v.toLocaleString("nl-NL", {
    minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;

  const MONTH_NAMES = ["januari", "februari", "maart", "april", "mei", "juni",
    "juli", "augustus", "september", "oktober", "november", "december"];
  const monthLabel = (ym) => `${MONTH_NAMES[+ym.slice(5, 7) - 1]} ${ym.slice(0, 4)}`;
  const dateLabel = (iso) =>
    `${+iso.slice(8, 10)} ${MONTH_NAMES[+iso.slice(5, 7) - 1]} ${iso.slice(0, 4)}`;
  const shortDate = (iso) => `${+iso.slice(8, 10)} ${MONTH_NAMES[+iso.slice(5, 7) - 1].slice(0, 3)}`;

  const escapeHtml = (s) =>
    String(s).replace(/[&<>"']/g, (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  /* ── Bouwstenen ────────────────────────────────────────────
     Kleine helpers rond de componenten die hier het vaakst terugkomen, zodat
     de attribuutnamen op één plek staan. */

  // Paginabrede terugkoppeling. nldd-banner zet role en aria-live zelf op basis
  // van de variant; niet overschrijven.
  const banner = (variant, text, body) =>
    `<nldd-banner variant="${variant}" size="sm" text="${escapeHtml(text)}">${body || ""}</nldd-banner>`;

  const richText = (html, spacing) =>
    `<nldd-rich-text spacing="${spacing || "tight"}">${html}</nldd-rich-text>`;

  // Label-waardepaar. nldd-description-cell is precies dat; een <dl> zou het
  // met eigen CSS nabouwen.
  const defItem = (label, valueHtml) =>
    `<nldd-list-item size="sm">
       <nldd-description-cell>
         <span slot="title">${escapeHtml(label)}</span>
         <span slot="description">${valueHtml}</span>
       </nldd-description-cell>
     </nldd-list-item>`;

  const defList = (pairs, label) =>
    `<nldd-list variant="simple" dividers="never" accessible-label="${escapeHtml(label)}">
       ${pairs.map(([k, v]) => defItem(k, v)).join("")}
     </nldd-list>`;

  const card = (bodyHtml, gap) =>
    `<nldd-card><nldd-container padding="24" gap="${gap || 16}">${bodyHtml}</nldd-container></nldd-card>`;

  const heading = (level, size, text) =>
    `<nldd-title size="${size}"><h${level}>${escapeHtml(text)}</h${level}></nldd-title>`;

  const cell = (text, opts) => {
    const o = opts || {};
    return `<nldd-text-cell text="${escapeHtml(text)}"` +
      (o.align ? ` horizontal-alignment="${o.align}"` : "") +
      (o.color ? ` color="${o.color}"` : "") +
      (o.hideBelow ? ` hide-below="${o.hideBelow}"` : "") +
      (o.width ? ` width="${o.width}"` : "") +
      `></nldd-text-cell>`;
  };

  /* nldd-dropdown leest de zichtbare waarde uit het geslotte <select> bij
     slotchange en bij change. Nieuwe <option>-elementen in hetzélfde select
     vuren geen slotchange, dus het menu zou leeg blijven staan; het select
     wordt daarom als geheel vervangen. Dat is precies de weg die het component
     wél waarneemt, en het houdt de browser eigenaar van toetsenbord,
     formulierwaarde en toegankelijkheid. */
  function fillSelect(id, options, value, onChange) {
    const old = document.getElementById(id);
    const select = document.createElement("select");
    for (const a of old.attributes) select.setAttribute(a.name, a.value);
    select.innerHTML = options
      .map(([v, label]) => `<option value="${escapeHtml(v)}">${escapeHtml(label)}</option>`)
      .join("");
    if (value != null) select.value = value;
    select.addEventListener("change", onChange);
    old.replaceWith(select);
    return select;
  }

  /* Bijstellingen: een sleep of invoer verandert de prognose met een verhouding
     die uitdooft over latere dagen. De verhouding wordt begrensd, anders laat
     één actie op een dag met een prognose van bijna nul het totaal ontploffen. */
  const RATIO_MIN = 0.2, RATIO_MAX = 5, DECAY_DAYS = 7;
  const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
  const round2 = (v) => Math.round(v * 100) / 100;

  /* Bedrag uit een vrij tekstveld, in dezelfde notaties als de CSV-upload:
     "12.500.000", "12500000,50" en "12500000.50". null als het geen getal is. */
  function parseAmount(text) {
    let t = text.replace(/[€\s']/g, "");
    if (t.includes(",")) t = t.replace(/\./g, "").replace(",", ".");
    else if (/^\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, "");
    return /^\d+(\.\d+)?$/.test(t) ? round2(Number(t)) : null;
  }

  const fmtTarget = (v) => v.toLocaleString("nl-NL", { maximumFractionDigits: 2 });

  const HINT_START = "Klik een prognosepunt aan voor een exacte waarde, of sleep het omhoog of " +
    "omlaag voor een snelle schatting; ";
  const HINT_KEYS = " Met het toetsenbord: Tab naar een punt, pijltjes voor stappen van 1% " +
    "(Shift: 10%), Enter voor exacte invoer, Delete om te wissen.";

  /* Is deze dag bij te stellen? Met een maanddoel elke dag die nog moet komen,
     ook weekend en feestdag. Zonder maanddoel alleen dagen met een prognose van
     betekenis, omdat een bijstelling dan als verhouding doorwerkt. */
  function canAdjust(fc, d) {
    if (d.actual != null || d.pred == null) return false;
    if (fc.targets[d.date.slice(0, 7)]) return true;
    return d.pred > 0 && d.pred >= (fc.dragFloor || 0) && !d.weekend && !d.holiday;
  }

  // Toegestane waarden voor een dag: [laagste, hoogste].
  function adjustRange(fc, d) {
    const target = fc.targets[d.date.slice(0, 7)];
    return target ? [0, target.amount] : [RATIO_MIN * d.pred, RATIO_MAX * d.pred];
  }

  // Nederlandse notatie: 0,2× in plaats van 0.2×.
  const fmtFactor = (v) => v.toLocaleString("nl-NL");

  /* Onderscheidbaar en CVD-veilig; wijkt af van de basisreeksen (blauw, rood,
     groen) zodat scenariolijnen niet met het model verward worden. */
  const SCENARIO_COLORS = ["#8a1408", "#5b3a9e", "#b3560a", "#00706b", "#7a1a5c"];

  async function api(path, opts) {
    const res = await fetch(path, opts);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.detail || `Fout ${res.status}`);
    return body;
  }

  /* ── Navigatie ─────────────────────────────────────────── */
  const SCREENS = {
    "#data": { section: "#screen-data", tab: "#tab-data", show: () => dataScreen.show() },
    "#grafiek": { section: "#screen-grafiek", tab: "#tab-grafiek", show: () => graphScreen.show() },
    "#model": { section: "#screen-model", tab: "#tab-model", show: () => modelScreen.show() },
  };

  function route() {
    const current = SCREENS[location.hash] ? location.hash : "#grafiek";
    for (const [hash, s] of Object.entries(SCREENS)) {
      const active = hash === current;
      $(s.section).hidden = !active;
      // nldd-menu-bar-item zet zelf aria-current="page" op de link.
      $(s.tab).toggleAttribute("current", active);
    }
    SCREENS[current].show();
  }

  /* Melding over de actualiteit van de dataset. De app rekent vanaf de laatste
     meetdag; als die ver achterloopt moet dat expliciet zichtbaar zijn. */
  function freshnessBanner(info) {
    if (!info) return "";
    // De samenvatting noemt de laatste meetdag "end", de prognose
    // "lastObservation"; beide schermen gebruiken deze melding.
    const last = info.end || info.lastObservation;
    if (info.staleDays == null || !last) return "";
    if (info.staleDays <= 2) return "";
    const variant = info.staleDays > 31 ? "warning" : "accent";
    return banner(
      variant,
      `Data loopt t/m ${dateLabel(last)} — ${info.staleDays} dagen geleden.`,
      richText(`<p>De prognose start daarom op
        ${escapeHtml(dateLabel(info.forecastStart || last))}, niet vandaag.</p>`, "flat")
    );
  }

  /* ── Scherm 1: gegevens ────────────────────────────────── */
  const dataScreen = {
    records: null,

    async show() {
      if (!this.records) await this.reload();
    },

    async reload() {
      try {
        const data = await api("api/data");
        this.records = data.records;
        this.renderSummary(data);
        this.renderMonthSelect();
        this.renderTable();
      } catch (err) {
        this.alert(err.message, true);
      }
    },

    renderSummary(s) {
      $("#dataset-summary").innerHTML = [
        ["Bron", escapeHtml(s.source)],
        ["Aantal dagen", String(s.rows)],
        ["Periode", `${escapeHtml(s.start)} t/m ${escapeHtml(s.end)}`],
        ["Status", s.ready ? "voldoende data voor prognose" : "te weinig data (min. 60 dagen)"],
      ].map(([k, v]) => defItem(k, v)).join("");
      $("#data-freshness").innerHTML = freshnessBanner(s);
    },

    renderMonthSelect() {
      const months = [...new Set(this.records.map((r) => r.date.slice(0, 7)))];
      fillSelect(
        "table-month",
        months.map((m) => [m, monthLabel(m)]),
        months[months.length - 1],
        () => this.renderTable()
      );
    },

    renderTable() {
      const month = $("#table-month").value;
      const days = ["ma", "di", "wo", "do", "vr", "za", "zo"];
      const table = $("#data-table");
      // De kopregel staat in de HTML en blijft staan; alleen de gegevensrijen
      // worden vervangen.
      for (const row of table.querySelectorAll("nldd-table-row:not([slot])")) row.remove();

      const rows = this.records
        .filter((r) => r.date.startsWith(month))
        .map((r) => {
          const dow = days[(new Date(r.date).getDay() + 6) % 7];
          const closed = r.weekend || r.holiday;
          const tag = r.holiday
            ? `<nldd-tag size="sm" color="warning" text="${escapeHtml(r.holiday)}"></nldd-tag>`
            : r.weekend ? `<nldd-tag size="sm" text="weekend"></nldd-tag>` : "";
          // Gesloten dagen krijgen secundaire tekstkleur én een tag: de kleur
          // alleen zou de enige drager van de informatie zijn (WCAG 1.4.1).
          const color = closed ? "secondary" : null;
          return `<nldd-table-row>
            ${cell(r.date, { color })}
            ${cell(dow, { color, hideBelow: "md" })}
            ${cell(EUR2.format(r.cashflow), { align: "right", color })}
            <nldd-cell hide-below="md" width="full">${tag}</nldd-cell>
          </nldd-table-row>`;
        })
        .join("");
      table.insertAdjacentHTML("beforeend", rows);
    },

    alert(msg, isError) {
      $("#upload-alert").innerHTML = banner(isError ? "critical" : "success", msg);
    },
  };

  /* nldd-file-field verpakt een verborgen native input en meldt de keuze via
     event.detail.files; de gekozen naam toont het component zelf. */
  let uploadFile = null;
  $("#upload-file").addEventListener("change", (evt) => {
    const files = (evt.detail && evt.detail.files) || [];
    uploadFile = files.length ? files[0] : null;
    $("#upload-alert").innerHTML = "";
  });

  $("#upload-form").addEventListener("submit", async (evt) => {
    evt.preventDefault();
    if (!uploadFile) {
      dataScreen.alert("Kies eerst een CSV-bestand.", true);
      return;
    }
    const fd = new FormData();
    fd.append("file", uploadFile);
    $("#upload-alert").innerHTML = "";
    const bar = $("#upload-progress");
    Object.assign(bar, { value: 0, indeterminate: false, hidden: false });
    try {
      const s = await new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("POST", "api/upload");


        xhr.upload.onprogress = (e) => {
          if (e.lengthComputable) bar.value = Math.round((e.loaded / e.total) * 100);
        };
        xhr.upload.onload = () => { bar.indeterminate = true; };
        xhr.onload = () => {
          // Zelf parsen i.p.v. responseType "json": de F5-portal op acc wikkelt
          // XHR in, en een 200 zonder samenvatting is dan geen geslaagde upload.
          let body = {};
          try { body = JSON.parse(xhr.responseText); } catch { /* geen JSON */ }
          if (xhr.status < 200 || xhr.status >= 300) reject(new Error(body.detail || `Fout ${xhr.status}`));
          else if (!body.source) reject(new Error("Onverwacht antwoord van de server."));
          else resolve(body);
        };
        xhr.onerror = () => reject(new Error("Upload mislukt: geen verbinding."));
        xhr.send(fd);
      });
      dataScreen.alert(`Geüpload: ${s.source} (${s.rows} dagen).`);
      dataScreen.records = null;
      graphScreen.invalidate();
      // De modelkaart beschrijft de dataset; die is nu een andere.
      modelScreen.loadedFor = null;
      await dataScreen.reload();
    } catch (err) {
      dataScreen.alert(err.message, true);
    } finally {
      bar.hidden = true;
    }
  });

  $("#btn-demo").addEventListener("click", async () => {
    const s = await api("api/demo", { method: "POST" });
    dataScreen.alert(`Demo-data geladen (${s.rows} dagen).`);
    dataScreen.records = null;
    graphScreen.invalidate();
    modelScreen.loadedFor = null;
    await dataScreen.reload();
  });

  /* ── Scherm 2: prognose ────────────────────────────────── */
  const graphScreen = {
    cache: {}, // model + maanddoelen -> forecast-respons
    target: { amount: null, margin: null }, // eigen maanddoel voor deze maand
    renderSeq: 0,
    scenarios: [], // [{id, name, color, adjustments: {datum: waarde}}]
    activeId: null,
    modelsLoaded: false,
    seq: 0,
    clampedCount: 0,
    focusDate: null, // laatst gefocuste punt, om focus te herstellen na hertekenen
    editorDate: null,
    lastInfo: null,

    invalidate() {
      this.cache = {};
      this.scenarios = [];
      this.activeId = null;
      this.sharesMessage(null);
      this.sharesShape = null;
      // Een doel hoort bij de maanden van de oude dataset.
      this.lastForecast = null;
      this.suggestions = null;
      this.resetTarget();
      this.closeEditor();
    },

    /* ── Scenariobeheer ───────────────────────────────────── */
    ensureScenario() {
      if (!this.scenarios.length) this.addScenario();
      if (!this.scenarios.some((s) => s.id === this.activeId)) {
        this.activeId = this.scenarios[0].id;
      }
      return this.active();
    },

    active() {
      return this.scenarios.find((s) => s.id === this.activeId) || null;
    },

    addScenario(from) {
      const id = `sc${++this.seq}`;
      const used = new Set(this.scenarios.map((s) => s.color));
      const color = SCENARIO_COLORS.find((c) => !used.has(c)) ||
        SCENARIO_COLORS[this.scenarios.length % SCENARIO_COLORS.length];
      const scenario = {
        id,
        name: from ? `${from.name} (kopie)`.slice(0, 60) : `Scenario ${this.seq}`,
        color,
        adjustments: from ? { ...from.adjustments } : {},
      };
      this.scenarios.push(scenario);
      this.activeId = id;
      return scenario;
    },

    /* ── Bijstellingspad ──────────────────────────────────────
       Zonder maanddoel bewegen latere dagen mee met een exponentieel
       uitdovende factor (halfwaardetijd ± 5 dagen). Met een maanddoel ligt het
       maandtotaal vast: dan verdelen de overige dagen van die maand, ook de
       eerdere, het verschil naar rato van hun prognose. Een bijstelling werkt
       nooit door van of naar een maand met een maanddoel.
       Zonder maanddoel is de verhouding begrensd en doen dagen onder de vloer
       (weekend, feestdag) niet mee — daar is een verhouding betekenisloos. Met
       een maanddoel is elk bedrag toegestaan: het totaal kan niet ontploffen. */
    computePath(fc, adjustments) {
      const days = fc.days;
      const floor = fc.dragFloor || 0;
      const targets = fc.targets || {};
      const ymOf = (i) => days[i].date.slice(0, 7);
      const base = days.map((d) => (d.pred != null ? d.pred : null));
      const adj = base.slice();
      const touched = days.map(() => false);
      const offTarget = {}; // maand -> bedrag boven (+) of onder (−) het maanddoel
      let clamped = 0;

      const entries = Object.entries(adjustments)
        .map(([date, value]) => [days.findIndex((d) => d.date === date), value])
        .filter(([i]) => i >= 0 && canAdjust(fc, days[i]))
        .sort((a, b) => a[0] - b[0]);

      for (const [idx, value] of entries.filter(([i]) => !targets[ymOf(i)])) {
        // Deler nooit onder de vloer: anders schiet de verhouding naar oneindig.
        const denom = Math.max(adj[idx], floor, 1e-6);
        const raw = value / denom;
        const ratio = clamp(raw, RATIO_MIN, RATIO_MAX);
        if (Math.abs(raw - ratio) > 1e-9) clamped++;
        for (let i = idx; i < adj.length; i++) {
          if (adj[i] == null || targets[ymOf(i)]) continue;
          touched[i] = true;
          const decay = Math.exp(-(i - idx) / DECAY_DAYS);
          adj[i] = Math.max(0, adj[i] * (1 + (ratio - 1) * decay));
          // Ook cumulatief begrenzen: losse bijstellingen zijn elk begrensd,
          // maar zonder deze grens stapelen ze multiplicatief door.
          adj[i] = clamp(adj[i], RATIO_MIN * base[i], RATIO_MAX * base[i]);
        }
      }

      for (const ym of Object.keys(targets)) {
        const pinned = new Map(entries.filter(([i]) => ymOf(i) === ym));
        if (!pinned.size) continue;
        const month = days.map((_, i) => i).filter((i) => ymOf(i) === ym && base[i] != null);
        const sum = (list) => list.reduce((acc, i) => acc + adj[i], 0);
        const total = sum(month);
        for (const [i, value] of pinned) {
          adj[i] = round2(Math.max(0, value));
        }
        const free = month.filter((i) => !pinned.has(i) && base[i] >= floor && base[i] > 0);
        const fixed = month.filter((i) => !free.includes(i));
        // Nooit negatief: vragen de bijstellingen samen meer dan het doel, dan
        // gaan de andere dagen naar nul en melden we de overschrijding.
        const factor = free.length ? Math.max(0, total - sum(fixed)) / sum(free) : 0;
        for (const i of free) adj[i] = round2(adj[i] * factor);
        let rest = round2(total - sum(month));
        if (free.length && Math.abs(rest) < 1) {
          // Afrondingscenten op de grootste vrije dag, zodat het precies klopt.
          const top = free.reduce((a, i) => (adj[i] > adj[a] ? i : a), free[0]);
          if (adj[top] + rest >= 0) { adj[top] = round2(adj[top] + rest); rest = 0; }
        }
        if (Math.abs(rest) >= 0.01) offTarget[ym] = -rest;
        for (const i of month) touched[i] = true;
      }

      return {
        // Alleen een lijn waar iets is bijgesteld; elders zou hij de
        // prognoselijn alleen maar overtekenen.
        values: days.map((_, i) => (touched[i] && base[i] != null ? round2(adj[i]) : null)),
        clamped,
        count: entries.length,
        offTarget,
      };
    },

    /* ── Maanddoel ────────────────────────────────────────────
       Alleen voor deze maand in te vullen, in de eerste tegel; de volgende
       maand volgt altijd het voorstel van het model. Vooringevuld met wat het
       model zelf verwacht; null betekent: volg dat voorstel. De marge van het
       voorstel is de gemeten fout van het model; bij een eigen bedrag kent
       alleen de gebruiker de onzekerheid, dus dan 0.
       Eén doel voor alle scenario's samen: het is het uitgangspunt van de
       prognose, de scenario's zijn de afwijkingen daarop. */
    resetTarget() {
      this.target = { amount: null, margin: null };
      $("#target-card").hidden = true; // tot de nieuwe prognose er is
      $("#target-amount").value = "";
      this.targetError(null);
    },

    targetError(message) {
      $("#target-error").textContent = message || "";
      $("#target-amount").invalid = Boolean(message);
    },

    // Wat er nu geldt: het eigen bedrag, of anders het voorstel van het model.
    effectiveTarget() {
      const t = this.target;
      const suggestion = (this.suggestions || {}).this;
      if (t.amount == null && !suggestion) return null;
      return {
        amount: t.amount ?? suggestion.amount,
        margin: t.margin ?? (t.amount == null ? suggestion.marginPct : 0),
      };
    },

    targetPayload() {
      const out = {};
      const current = this.effectiveTarget();
      const next = (this.suggestions || {}).next;
      if (current) out.this = current;
      if (next) out.next = { amount: next.amount, margin: next.marginPct };
      return out;
    },

    targetQuery() {
      const q = new URLSearchParams();
      for (const [slot, t] of Object.entries(this.targetPayload())) {
        const key = slot === "this" ? "This" : "Next";
        q.set(`target${key}`, t.amount);
        q.set(`margin${key}`, t.margin);
      }
      return q.toString();
    },

    commitTarget() {
      const text = String($("#target-amount").value || "").trim();
      const t = this.target;
      if (!text) {
        // Leeg: terug naar het voorstel; het veld wordt bij het tekenen gevuld.
        this.targetError(null);
        t.amount = null;
        t.margin = null;
      } else {
        const amount = parseAmount(text);
        const fc = this.lastForecast;
        const received = fc ? fc.days
          .filter((d) => d.date.slice(0, 7) === fc.thisMonth)
          .reduce((acc, d) => acc + (d.actual || 0), 0) : 0;
        let error = null;
        if (amount == null || amount <= 0) error = "Vul een bedrag groter dan nul in, bijvoorbeeld 12.500.000.";
        else if (amount < round2(received)) {
          error = `Er is deze maand al ${fmtMoney(received)} ontvangen. Vul een hoger bedrag in.`;
        }
        this.targetError(error);
        // Bij een fout blijft het vorige geldige doel staan; de melding zegt
        // waarom de grafiek niet meebeweegt.
        if (error) return;
        const suggestion = (this.suggestions || {}).this;
        const next = suggestion && suggestion.amount === amount ? null : amount;
        if (next !== t.amount) t.margin = null; // de oude marge hoorde bij het oude bedrag
        t.amount = next;
      }
      this.sharesMessage(null);
      this.closeEditor();
      this.render();
    },

    commitMargin(value) {
      const margin = clamp(Number(value) || 0, 0, 50);
      const current = this.effectiveTarget();
      if (!current || current.margin === margin) return;
      this.target.margin = margin;
      this.render();
    },

    /* De eerste tegel: het maandtotaal, direct aan te passen. Bij te weinig
       historie is er geen maanddoel en staat er alleen het verwachte bedrag. */
    renderTarget(fc, total, note) {
      const { available, months, monthsNeeded } = fc.targetSupport;
      const month = monthLabel(fc.thisMonth);
      const current = this.effectiveTarget();
      const field = $("#target-amount");
      $("#target-card").hidden = false;
      $("#target-field").hidden = !available;
      $("#target-static-label").hidden = available;
      $("#target-static").hidden = available;
      $("#margin-field").hidden = !available;
      $("#target-field").label = `Maanddoel ${month} (€)`;
      $("#margin-field").label = `Marge ${month} (± %)`;
      $("#target-static-label").textContent = `Verwacht — ${month}`;
      $("#target-static").textContent = fmtMoney0(total);
      // Een foute invoer laten staan, zodat de gebruiker hem kan verbeteren.
      if (!field.invalid) field.value = current ? fmtTarget(current.amount) : "";
      $("#target-margin").value = current ? current.margin : 0;

      const parts = [note.text];
      if (!available) {
        parts.push(`aanpassen kan vanaf ${monthsNeeded} volledige maanden historie (nu ${months})`);
      } else if (this.target.amount != null && fc.suggestions.this) {
        parts.push(`model verwacht ${fmtMoney0(fc.suggestions.this.amount)}; maak het veld leeg om dat terug te zetten`);
      }
      $("#target-note").textContent = parts.filter(Boolean).join(" · ");
      $("#target-note").setAttribute("color", note.state || "secondary");
    },

    /* Een afwijkende dag wordt gemeld en niet gladgestreken: het kan een echte
       piek zijn, en juist die dagen kosten geld als ze gemist worden. */
    renderUnusual(days) {
      const list = days.filter((d) => d.unusual);
      $("#unusual-days").innerHTML = list.length
        ? banner("accent",
            `${list.length} ${list.length > 1 ? "dagen wijken" : "dag wijkt"} sterk af van het gebruikelijke patroon`,
            richText(`<ul>${list.map((d) =>
              `<li>${escapeHtml(dateLabel(d.date))}: ${fmtMoney(d.pred)}, gebruikelijk ${fmtMoney(d.profile)}</li>`
            ).join("")}</ul>`))
        : "";
    },

    async show() {
      if (!this.modelsLoaded) {
        this.skeleton(true);
        const status = await api("api/status");
        this.models = status.models || [];
        this.modelKey = this.models.length ? this.models[0].key : "gbr";

        // Eén model: geen keuzemenu, alleen de naam. Biedt de server er later
        // meer aan, dan verschijnt het menu zonder verdere aanpassing.
        const single = this.models.length <= 1;
        $("#model-select-wrapper").hidden = single;
        $("#model-static-wrapper").hidden = !single;
        if (single) {
          $("#model-static").textContent = this.models.length ? this.models[0].label : "–";
        } else {
          fillSelect(
            "model-select",
            this.models.map((m) => [m.key, m.label]),
            this.modelKey,
            (evt) => {
              this.modelKey = evt.target.value;
              this.renderModelDescription();
              this.render();
            }
          );
        }
        this.modelsLoaded = true;
        this.renderModelDescription();
      }
      this.ensureScenario();
      await this.render();
    },

    renderModelDescription() {
      const m = (this.models || []).find((x) => x.key === this.modelKey);
      $("#model-description").textContent = m ? m.description : "";
    },

    /* Placeholders in plaats van een leeg vlak: een prognose kost tot ~600 ms
       en zonder feedback lijkt de applicatie in die tijd stuk. */
    skeleton(on) {
      $("#chart-card").classList.toggle("is-busy", on);
      if (!on) return;
      if ($("#kpi-row").dataset.state !== "skeleton") {
        $("#kpi-row").dataset.state = "skeleton";
        $("#kpi-row").innerHTML = Array.from({ length: $("#target-card").hidden ? 3 : 2 }, () =>
          card(`<nldd-activity-indicator size="24" timing="instant"
                                         text="Kengetallen laden"></nldd-activity-indicator>`)
        ).join("");
      }
    },

    async forecast() {
      const model = this.modelKey;
      const cache = this.cache;
      const load = async (key) => {
        if (!cache[key]) {
          this.skeleton(true);
          $("#graph-status").textContent = "Prognose berekenen…";
          try {
            cache[key] = await api(`api/forecast?${key}`);
          } finally {
            $("#graph-status").textContent = "";
          }
        }
        return cache[key];
      };
      // Eerst de basisprognose: die levert het voorstel voor de maanddoelen.
      const base = await load(`model=${model}`);
      // Intussen een andere dataset geladen? Dan hoort dit voorstel daar niet bij.
      if (cache === this.cache) this.suggestions = base.suggestions;
      const query = this.targetQuery();
      return query ? load(`model=${model}&${query}`) : base;
    },

    async render() {
      // Twee wijzigingen kort na elkaar: alleen de laatste mag tekenen, anders
      // kan een trager antwoord het nieuwere doel overschrijven.
      const seq = ++this.renderSeq;
      let fc;
      try {
        fc = await this.forecast();
        if (seq !== this.renderSeq) return;
      } catch (err) {
        if (seq !== this.renderSeq) return;
        this.skeleton(false);
        $("#kpi-row").dataset.state = "error";
        $("#kpi-row").innerHTML = banner("critical", err.message);
        return;
      }
      this.skeleton(false);
      $("#kpi-row").dataset.state = "ready";
      this.ensureScenario();

      const showNext = $("#toggle-next-month").checked;
      const showLastYear = $("#toggle-last-year").checked;
      const showTotals = $("#toggle-totals").checked;
      const floor = fc.dragFloor || 0;

      // Paden over de volle horizon; daarna pas filteren voor de weergave.
      const paths = new Map();
      let clamped = 0;
      for (const s of this.scenarios) {
        const p = this.computePath(fc, s.adjustments);
        paths.set(s.id, p);
        if (s.id === this.activeId) clamped = p.clamped;
      }
      this.clampedCount = clamped;
      this.offTarget = Object.keys(paths.get(this.activeId).offTarget).length > 0;

      const keep = fc.days.map((d) => showNext || d.date.slice(0, 7) === fc.thisMonth);
      let days = fc.days.filter((_, i) => keep[i]);
      if (!showLastYear) days = days.map((d) => ({ ...d, lastYearActual: null }));

      const hasTarget = Object.keys(fc.targets).length > 0;
      $("#toggle-profile").hidden = !hasTarget;
      $("#chart-hint").textContent = HINT_START + (hasTarget
        ? "de andere dagen van die maand verdelen het verschil, zodat het maandtotaal gelijk blijft."
        : "latere dagen bewegen evenredig mee. Weekend- en feestdagen zijn niet bij te stellen.") + HINT_KEYS;
      this.renderUnusual(days);
      if (!$("#toggle-profile").checked) days = days.map((d) => ({ ...d, profile: null }));

      const chartScenarios = this.scenarios
        .filter((s) => paths.get(s.id).count > 0)
        .map((s) => ({
          id: s.id, name: s.name, color: s.color,
          active: s.id === this.activeId,
          values: paths.get(s.id).values.filter((_, i) => keep[i]),
        }));

      // Totalen: realisatie wint, daarna het actieve scenario, daarna de basis.
      const activePath = paths.get(this.activeId);
      const expected = (d, i) => d.actual ?? activePath.values[i] ?? d.pred;
      const totals = (pred) => fc.days.reduce(
        (acc, d, i) => acc + (pred(d, i) ? (expected(d, i) ?? 0) : 0), 0);
      const inThis = (d) => d.date.slice(0, 7) === fc.thisMonth;
      const totThis = totals((d) => inThis(d));
      const totNext = totals((d) => !inThis(d));

      $("#graph-freshness").innerHTML = freshnessBanner(fc);
      // De totalen volgen het actieve scenario; dat moet op de tegel staan,
      // anders verandert het bedrag zonder dat het label meebeweegt. Het pad
      // heeft alleen waarden in de maanden die door een bijstelling geraakt zijn.
      const s = this.active();
      const note = (ym) => {
        const target = fc.targets[ym];
        const off = activePath.offTarget[ym];
        const parts = [];
        if (off) {
          // In de eerste tegel staat het doel zelf, dus het verwachte totaal hoort erbij.
          const basis = ym === fc.thisMonth ? "het maanddoel" : "de verwachting van het model";
          parts.push((ym === fc.thisMonth ? `verwacht ${fmtMoney0(totThis)}, ` : "") +
            `${fmtMoney(Math.abs(off))} ${off > 0 ? "boven" : "onder"} ${basis}`);
        } else if (target) {
          parts.push(`${target.suggested ? "voorstel van het model" : "eigen maanddoel"}${target.marginPct ? `, marge ± ${target.marginPct.toLocaleString("nl-NL")}%` : ""}`);
        }
        if (fc.days.some((d, i) => d.date.slice(0, 7) === ym && activePath.values[i] != null)) {
          // Met een maanddoel staat elke maand op zichzelf; zonder doel werkt
          // een bijstelling door in de volgende maand en telt hij daar mee.
          const n = target
            ? Object.keys(s.adjustments).filter((date) => date.startsWith(ym)).length
            : activePath.count;
          parts.push(`incl. ${n} bijstelling${n > 1 ? "en" : ""} · ${s.name}`);
        }
        return { text: parts.join(" · "), state: off ? "warning" : null };
      };
      const nextMonthYm = (fc.days.map((d) => d.date.slice(0, 7))
        .find((ym) => ym !== fc.thisMonth)) || fc.thisMonth;
      this.renderTarget(fc, totThis, note(fc.thisMonth));
      this.renderKpis(fc, totNext, showNext, note(nextMonthYm));
      this.renderTotals(fc, showTotals, {
        totThis, totNext,
        lyThis: fc.totals.thisMonthLastYear,
        lyNext: fc.totals.nextMonthLastYear,
      });
      this.renderScenarioTabs(paths);

      const focused = document.activeElement;
      const chartHadFocus = !focused || focused === document.body || $("#chart").contains(focused);
      const info = KVChart($("#chart"), days, {
        forecastStart: fc.forecastStart,
        thisMonth: fc.thisMonth,
        tooltipEl: $("#chart-tooltip"),
        isEditable: (d) => canAdjust(fc, d),
        // Op een dag van (bijna) nul zijn stappen van 1% niets; neem dan een
        // doorsnee dag. dragFloor is 2% van de mediane dag.
        stepBase: (d) => (d.pred >= floor && d.pred > 0 ? d.pred : floor * 50 || 1),
        maxValue: (d) => adjustRange(fc, d)[1],
        scenarios: chartScenarios,
        // Alleen terugzetten als de focus in de grafiek zat, niet als de
        // gebruiker intussen in de tabel of de zijbalk werkt.
        focusDate: chartHadFocus ? this.focusDate : null,
        fmtMoney,
        fmtAxis,
        onAdjust: (date, value) => this.setAdjustment(date, value),
        onRemove: (date) => this.removeAdjustment(date),
        onOpenEditor: (date) => this.openEditor(date, fc),
      });
      this.lastInfo = info;
      this.lastForecast = fc;
      this.renderLegend(info, days);
      this.renderAdjustInfo(fc);
      this.sharesArgs = [fc, fc.days.map(expected)];
      this.renderShares();
      if (this.editorDate) this.positionEditor();

      // Bij één model staat de naam al bovenaan de zijbalk; niet herhalen.
      const modelPart = (this.models || []).length > 1 ? `Model: ${fc.modelLabel} · ` : "";
      $("#graph-meta").textContent =
        `${modelPart}prognose vanaf ${dateLabel(fc.forecastStart)} · backtest: ${
          Object.keys(fc.targets).length === 2 ? "" : "laatste 28 dagen"}${
          Object.keys(fc.targets).length === 1 ? ", " : ""}${
          hasTarget ? `verdeling over ${fc.allocationMetrics.months} maanden` : ""}`;
    },

    /* ── Bijstellingen muteren ────────────────────────────── */
    setAdjustment(date, value) {
      const s = this.ensureScenario();
      this.sharesMessage(null);
      s.adjustments[date] = value;
      this.render();
    },

    removeAdjustment(date) {
      const s = this.active();
      if (!s) return;
      this.sharesMessage(null);
      delete s.adjustments[date];
      if (this.editorDate === date) this.closeEditor();
      this.render();
    },

    /* ── Scenariotabs ─────────────────────────────────────────
       nldd-tab-bar regelt selectie, rollen en pijltjesnavigatie zelf; hier
       staat alleen welke tabs er zijn. */
    renderScenarioTabs(paths) {
      $("#scenario-tabs").innerHTML = this.scenarios.map((s) => {
        const count = paths ? paths.get(s.id).count : 0;
        const isActive = s.id === this.activeId;
        return `<nldd-tab-bar-item data-id="${escapeHtml(s.id)}"
                  text="${escapeHtml(s.name)} (${count})" ${isActive ? "selected" : ""}>
          <span slot="icon" class="kv-scenario-dot"
                style="background:${escapeHtml(s.color)}"></span>
        </nldd-tab-bar-item>`;
      }).join("");

      const nameInput = $("#scenario-name");
      // Alleen bijwerken als een ánder scenario actief werd; anders springt de
      // cursor weg terwijl de gebruiker de naam typt.
      if (this._nameFor !== this.activeId) {
        this._nameFor = this.activeId;
        const s = this.active();
        nameInput.value = s ? s.name : "";
      }
      $("#btn-del-scenario").disabled = this.scenarios.length <= 1;
    },

    /* ── Samenvatting van de bijstellingen onder de tabel ── */
    renderAdjustInfo(fc) {
      const s = this.active();
      const entries = Object.keys(s.adjustments)
        .map((date) => fc.days.find((d) => d.date === date))
        .filter((d) => d && d.pred != null);

      const n = entries.length;
      const clampNote = this.clampedCount
        ? ` ${this.clampedCount} bijstelling${this.clampedCount > 1 ? "en zijn" : " is"} begrensd
           tot maximaal ${fmtFactor(RATIO_MAX)}× of minimaal ${fmtFactor(RATIO_MIN)}× de modelprognose.`
        : "";
      $("#adjust-info").innerHTML = n
        ? `<strong>${n} bijstelling${n > 1 ? "en" : ""}</strong> in dit scenario — ${
             this.offTarget
               ? "de dagen tellen niet meer op tot het maandtotaal; pas een bijstelling aan."
             : entries.every((d) => fc.targets[d.date.slice(0, 7)])
               ? "de andere dagen verdelen het verschil binnen het maandtotaal."
               : entries.some((d) => fc.targets[d.date.slice(0, 7)])
                 ? "latere dagen bewegen mee; in een maand met een vast totaal verdelen de andere dagen het verschil."
                 : "latere dagen bewegen evenredig mee."}${clampNote}`
        : "";
      $("#btn-reset-adjust").hidden = n === 0;
    },

    /* ── Exacte invoer voor één dag ───────────────────────── */
    openEditor(date, fc) {
      const forecast = fc || this.lastForecast;
      const day = forecast && forecast.days.find((d) => d.date === date);
      if (!day || day.pred == null) return;
      const s = this.ensureScenario();
      this.editorDate = date;
      const [low, high] = adjustRange(forecast, day);

      const current = s.adjustments[date] != null ? s.adjustments[date] : day.pred;
      $("#editor-title").textContent = dateLabel(date);
      $("#editor-base").innerHTML =
        `Modelprognose: <strong>${fmtMoney(day.pred)}</strong><br>
         Toegestaan: ${fmtMoney(low)} – ${fmtMoney(high)}`;
      const input = $("#editor-value");
      input.min = round2(low);
      input.max = round2(high);
      // Stap fijn genoeg om centen te kunnen zetten, ook bij grote bedragen.
      input.step = 0.01;
      input.value = Math.round(current * 100) / 100;
      $("#editor-remove").hidden = s.adjustments[date] == null;

      $("#point-editor").hidden = false;
      this.updateEditorDelta();
      this.positionEditor();
      this.focusEditorInput();
    },

    /* Ontsnappingsluik: de native input van nldd-number-field zit in de shadow
       DOM en er is geen focus()-API. Defensief zoeken, met een terugval als de
       interne structuur verandert. */
    focusEditorInput() {
      const field = $("#editor-value");
      const native =
        (field.shadowRoot && field.shadowRoot.querySelector("input")) ||
        field.querySelector("input");
      if (!native) { field.focus(); return; }
      native.focus();
      native.select();
    },

    editorValue() {
      const field = $("#editor-value");
      const native =
        (field.shadowRoot && field.shadowRoot.querySelector("input")) ||
        field.querySelector("input");
      // Tijdens het typen staat de tussenstand in de native input; het
      // component commit pas bij blur of Enter.
      const raw = native ? native.value : field.value;
      return parseFloat(raw);
    },

    updateEditorDelta() {
      const fc = this.lastForecast;
      const day = fc && fc.days.find((d) => d.date === this.editorDate);
      if (!day) return;
      const value = this.editorValue();
      const el = $("#editor-delta");
      if (!isFinite(value)) { el.textContent = ""; return; }
      const pct = day.pred ? ((value - day.pred) / day.pred) * 100 : 0;
      const [low, high] = adjustRange(fc, day);
      const outside = value < low - 0.005 || value > high + 0.005;
      el.textContent = outside
        ? `${fmtPct(pct)} — buiten bereik, wordt begrensd`
        : `${fmtPct(pct)} t.o.v. de modelprognose`;
      el.setAttribute("color", outside ? "warning" : "secondary");
    },

    positionEditor() {
      const box = $("#point-editor");
      if (box.hidden || !this.lastInfo || !this.lastInfo.pointRect) return;
      const rect = this.lastInfo.pointRect(this.editorDate);
      const wrap = $(".kv-chart-wrap");
      if (!rect) return;
      const wrapRect = wrap.getBoundingClientRect();
      const left = rect.left - wrapRect.left + wrap.scrollLeft + 14;
      const top = rect.top - wrapRect.top + 14;
      box.style.left =
        Math.max(8, Math.min(left, wrap.scrollLeft + wrap.clientWidth - box.offsetWidth - 8)) + "px";
      box.style.top =
        Math.max(8, Math.min(top, wrap.clientHeight - box.offsetHeight - 8)) + "px";
    },

    closeEditor(refocus) {
      const date = this.editorDate;
      $("#point-editor").hidden = true;
      this.editorDate = null;
      if (refocus && date && this.lastInfo && this.lastInfo.pointRect) {
        this.focusDate = date;
        const svg = $("#chart");
        const c = svg.querySelector(`circle[data-date="${date}"]`);
        if (c) c.focus({ preventScroll: true });
      }
    },

    applyEditor() {
      const value = this.editorValue();
      if (!isFinite(value) || value < 0) return;
      const date = this.editorDate;
      this.closeEditor();
      this.focusDate = date;
      this.setAdjustment(date, value);
    },

    /* ── Export ───────────────────────────────────────────── */
    async exportAs(fmt) {
      const status = $("#export-status");
      const fc = this.lastForecast || (await this.forecast());
      status.textContent = "Bestand maken…";
      try {
        const scenarios = this.scenarios
          .map((s) => {
            const { values, count } = this.computePath(fc, s.adjustments);
            if (!count) return null;
            const path = {};
            fc.days.forEach((d, i) => { if (values[i] != null) path[d.date] = values[i]; });
            return { name: s.name, path };
          })
          .filter(Boolean);

        const res = await fetch("api/export", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ format: fmt, model: fc.model, targets: this.targetPayload(), scenarios }),
        });
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          throw new Error(body.detail || `Export mislukt (${res.status})`);
        }
        const blob = await res.blob();
        const match = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") || "");
        const name = match ? match[1] : `kasvisie-prognose.${fmt}`;
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
        status.textContent = `${name} gedownload${scenarios.length ? ` (${scenarios.length} scenario's)` : ""}.`;
      } catch (err) {
        status.textContent = err.message;
      }
    },

    renderKpis(fc, totNext, showNext, noteNext) {
      // Hebben beide maanden een doel, dan komt de hele band uit het
      // verdeelmodel en hoort daar ook de bijbehorende meting bij.
      const a = fc.allocationMetrics;
      const m = Object.keys(fc.targets).length === 2 ? a : fc.metrics;
      const cov = m.coverage_pct;
      const target = m.coverage_target;
      // Een band van 80% hoort ~80% van de dagen te bevatten. Te laag betekent
      // overmoedig, te hoog betekent nutteloos breed. Beide zijn geen succes.
      const off = cov - target;
      const state = Math.abs(off) <= 2 ? "success" : "warning";
      const covNote = Math.abs(off) <= 2
        ? "goed gekalibreerd"
        : off < 0 ? "band te smal — model is overmoedig" : "band te breed — weinig informatief";

      const kpis = [
        ...(showNext
          ? [{ label: "Verwacht — volgende maand", value: fmtMoney0(totNext), note: noteNext.text, state: noteNext.state }]
          : []),
        { label: `Binnen band (doel: ${target}%)`, value: `${cov}%`, note: covNote, state },
        ...(a ? [{
          label: "Verdeling op de juiste dag",
          value: fmtShare(100 - a.misplaced_pct),
          note: `backtest over ${a.months} maanden; gebruikelijk patroon: ${fmtShare(100 - a.misplaced_profile_pct)}`,
        }] : []),
      ];
      $("#kpi-row").innerHTML = kpis.map((k) => card(`
        <nldd-text size="sm" color="secondary">${escapeHtml(k.label)}</nldd-text>
        <nldd-text size="lg" weight="bold" class="kv-kpi__value">${escapeHtml(k.value)}</nldd-text>
        ${k.note
          ? `<nldd-text size="xs" color="${k.state || "secondary"}">${escapeHtml(k.note)}</nldd-text>`
          : ""}`, 4)).join("");
    },

    renderTotals(fc, show, t) {
      const panel = $("#totals-panel");
      panel.hidden = !show;
      if (!show) return;
      const pct = (now, then) => (then ? fmtPct(((now - then) / then) * 100) : "–");
      const row = (label, now, then) => `<nldd-table-row>
        ${cell(label)}
        ${cell(fmtMoney0(now), { align: "right" })}
        ${cell(fmtMoney0(then), { align: "right" })}
        ${cell(pct(now, then), { align: "right" })}
      </nldd-table-row>`;
      const lag = fc.lastYearLagDays || 364;
      panel.innerHTML = `<nldd-container padding="24" gap="16">
        ${heading(2, 3, "Totale volumes t.o.v. vorig jaar")}
        <nldd-table accessible-label="Totale volumes ten opzichte van vorig jaar"
                    columns="minmax(140px, 1fr) minmax(150px, 1fr) minmax(140px, 1fr) 110px">
          <nldd-table-row slot="header">
            ${cell("Periode")}
            ${cell("Verwacht/gerealiseerd", { align: "right" })}
            ${cell("Vorig jaar", { align: "right" })}
            ${cell("Verschil", { align: "right" })}
          </nldd-table-row>
          ${row(monthLabel(fc.thisMonth), t.totThis, t.lyThis)}
          ${row("volgende maand", t.totNext, t.lyNext)}
        </nldd-table>
        <nldd-text size="sm" color="secondary">
          "Vorig jaar" is de periode van ${lag} dagen (${Math.round(lag / 7)} weken) eerder, zodat
          de weekdagen gelijk lopen en beide periodes evenveel werk- en weekenddagen bevatten.
        </nldd-text>
      </nldd-container>`;
    },

    /* ── Dagen in dit scenario ────────────────────────────────
       Eén tabel om te zien én te wijzigen: bedrag en aandeel per dag, volgens
       het actieve scenario. De noemer is het maandtotaal zoals het op de tegel
       staat, dus de aandelen zijn samen altijd 100%.

       Een aandeel is alleen in te vullen als er een maanddoel is. Zonder doel
       verschuift het totaal met elke bijstelling mee, en dan zou het ingevulde
       percentage na toepassen niet meer kloppen. */
    renderShares() {
      const [fc, values] = this.sharesArgs;
      const s = this.active();
      const months = [...new Set(fc.days.map((d) => d.date.slice(0, 7)))];
      if (this.sharesMonths !== months.join()) {
        this.sharesMonths = months.join();
        fillSelect("shares-month", months.map((m) => [m, monthLabel(m)]), months[0], () => {
          this.sharesMessage(null);
          this.renderShares();
        });
      }
      const ym = $("#shares-month").value;
      const target = fc.targets[ym];
      const editable = (d) => canAdjust(fc, d);
      const rows = fc.days
        .map((d, i) => ({ d, value: values[i] ?? 0 }))
        .filter((row) => row.d.date.startsWith(ym));
      const total = rows.reduce((acc, row) => acc + row.value, 0);
      this.sharesTotal = total;
      const share = (v) => (total > 0 ? (100 * v) / total : 0);

      /* Alleen opnieuw opbouwen als de vorm verandert (ander scenario, andere
         maand of dataset, doel erbij of eraf). Anders de waarden ter plekke bijwerken: rijen
         vervangen zou bij Tab de focus uit het volgende veld slaan. */
      const table = $("#shares-table");
      const shape = [this.activeId, Boolean(target), ...rows.map(({ d }) => d.date + editable(d) + (d.actual != null))].join();
      if (this.sharesShape !== shape) {
        this.sharesShape = shape;
        for (const row of table.querySelectorAll("nldd-table-row:not([slot])")) row.remove();
        table.insertAdjacentHTML("beforeend",
          rows.map(({ d }) => this.shareRow(d, editable(d), Boolean(target))).join(""));
      }

      let running = 0;
      const rowEls = table.querySelectorAll("nldd-table-row:not([slot])");
      rows.forEach(({ d, value }, i) => {
        running += value;
        const pinned = s.adjustments[d.date] != null && editable(d);
        const set = (key, text) => {
          const el = rowEls[i].querySelector(`[data-col="${key}"]`);
          if (el.localName !== "nldd-text-field") { el.setAttribute("text", text); return; }
          el.dataset.shown = text;
          // Niet over een half getypte waarde heen schrijven.
          if (el.dataset.dirty) return;
          el.value = text;
          el.invalid = false;
        };
        set("model", d.actual != null ? "–" : fmtMoney(d.pred));
        set("amount", fmtAmount(value));
        set("share", fmtShare1(share(value)));
        set("running", fmtShare1(share(running)));
        rowEls[i].querySelector("[data-pinned]").hidden = !pinned;
      });

      const basis = target && !this.offTarget
        ? `${target.suggested ? "het voorgestelde maandtotaal" : "het maanddoel"} van ${fmtMoney(total)}`
        : `het verwachte maandtotaal van ${fmtMoney(total)}`;
      $("#shares-summary").textContent =
        `Percentages van ${basis}. ` + (target
          ? "Pas een bedrag of percentage aan; de andere dagen verdelen het verschil. "
          : "Pas een bedrag aan; latere dagen bewegen mee. Met een maanddoel kun je ook percentages invullen. ") +
        "Maak een veld leeg om terug te gaan naar het model.";
    },

    shareRow(d, canEdit, canEditShare) {
      const names = ["zo", "ma", "di", "wo", "do", "vr", "za"];
      const color = d.weekend || d.holiday ? "secondary" : null;
      const label = escapeHtml(dateLabel(d.date));
      const col = (key, hideBelow) =>
        `<nldd-text-cell data-col="${key}"${color ? ` color="${color}"` : ""}` +
        `${hideBelow ? ` hide-below="${hideBelow}"` : ""}></nldd-text-cell>`;
      const field = (key, name) => `<nldd-cell width="full">
          <nldd-text-field size="sm" keyboard="decimal" autocomplete="off" data-col="${key}"
                           data-date="${d.date}" accessible-label="${name} ${label}"></nldd-text-field>
        </nldd-cell>`;
      const tag = d.holiday
        ? `<nldd-tag size="sm" color="warning" text="${escapeHtml(d.holiday)}"></nldd-tag>`
        : d.weekend ? `<nldd-tag size="sm" text="weekend"></nldd-tag>` : "";
      return `<nldd-table-row>
        ${cell(shortDate(d.date), { color })}
        ${cell(names[new Date(d.date).getUTCDay()], { color, hideBelow: "md" })}
        ${col("model", "md")}
        ${canEdit ? field("amount", "Bedrag in euro voor") : col("amount")}
        ${canEdit && canEditShare ? field("share", "Percentage van de maand voor") : col("share")}
        ${col("running", "md")}
        <nldd-cell hide-below="md" width="full">
          <nldd-container layout="wrap" gap="4" vertical-alignment="center">
            ${tag}
            ${d.actual != null ? `<nldd-tag size="sm" color="success" text="ontvangen"></nldd-tag>` : ""}
            <nldd-container layout="row" gap="4" vertical-alignment="center" data-pinned hidden>
              <nldd-tag size="sm" color="accent" text="bijgesteld"></nldd-tag>
              <nldd-button variant="neutral-transparent" size="xs" data-remove="${d.date}" text="Herstel"
                           accessible-label="Bijstelling van ${label} ongedaan maken"></nldd-button>
            </nldd-container>
          </nldd-container>
        </nldd-cell>
      </nldd-table-row>`;
    },

    sharesMessage(text) {
      $("#shares-status").innerHTML = text ? banner("warning", text) : "";
    },

    commitShare(field) {
      const { date, col, shown } = field.dataset;
      const text = String(field.value || "").trim();
      delete field.dataset.dirty;
      this.sharesMessage(null);
      field.invalid = false;
      if (text === shown) return;
      if (!text) {
        field.value = shown; // blijft staan als er niets te herstellen viel
        this.removeAdjustment(date);
        return;
      }
      const number = parseAmount(text.replace("%", ""));
      if (number == null || (col === "share" && number > 100)) {
        field.invalid = true;
        // Houd de foute invoer staan, zodat de gebruiker hem kan verbeteren.
        field.dataset.dirty = "1";
        this.sharesMessage(`${dateLabel(date)}: ${col === "share"
          ? "vul een percentage tussen 0 en 100 in, bijvoorbeeld 12,5."
          : "vul een bedrag in, bijvoorbeeld 1.250.000."}`);
        return;
      }
      const wanted = col === "share" ? round2((number / 100) * this.sharesTotal) : number;
      const day = this.lastForecast.days.find((d) => d.date === date);
      const [low, high] = adjustRange(this.lastForecast, day);
      const value = round2(clamp(wanted, low, high));
      this.setAdjustment(date, value);
      // Ná het toepassen: elke wijziging wist eerst de vorige melding.
      if (Math.abs(value - wanted) > 0.01) {
        this.sharesMessage(`${dateLabel(date)} is begrensd tot ${fmtMoney(value)}: ` +
          (this.lastForecast.targets[date.slice(0, 7)]
            ? "één dag kan niet meer zijn dan het maandtotaal."
            : `een bijstelling mag ${fmtFactor(RATIO_MIN)}× tot ${fmtFactor(RATIO_MAX)}× de modelwaarde zijn.`));
      }
    },

    /* De legenda volgt wat er daadwerkelijk getekend is; anders staat er een
       regel voor een lijn die nergens in beeld is. */
    renderLegend(info, days) {
      const items = (info ? info.series : []).map(
        (s) => `<span><span class="swatch swatch--${s.swatch}" style="border-color:${s.color}"></span>${s.label}</span>`
      );
      for (const s of (info ? info.scenarios : [])) {
        items.push(`<span><span class="swatch swatch--solid" style="border-color:${s.color}"></span>${escapeHtml(s.name)}</span>`);
      }
      if (days.some((d) => d.lo != null && d.hi != null)) {
        items.push(`<span><span class="swatch swatch--band"></span>Onzekerheidsband (80%)</span>`);
      }
      if (days.some((d) => d.weekend || d.holiday)) {
        items.push(`<span><span class="swatch swatch--shade"></span>Weekend / feestdag</span>`);
      }
      $("#chart-legend").innerHTML = items.join("");
    },
  };

  /* ── Scherm 3: modelkaart ──────────────────────────────
     Uitleg, herkomst en versiebeheer van het model: waarvoor het bedoeld is,
     hoe het werkt, waarop het getraind is, hoe goed het presteert en waar de
     grenzen liggen. */
  const modelScreen = {
    loadedFor: null,

    async show() {
      const key = graphScreen.modelKey || "gbr";
      if (this.loadedFor === key) return;
      $("#model-card").innerHTML = card(
        `<nldd-activity-indicator size="24" timing="instant"
                                  text="Modelkaart laden" show-text></nldd-activity-indicator>`);
      try {
        const modelcard = await api(`api/modelcard?model=${key}`);
        this.loadedFor = key;
        this.render(modelcard);
      } catch (err) {
        $("#model-card").innerHTML = banner("critical", err.message);
      }
    },

    render(c) {
      $("#model-card").innerHTML = [
        this.header(c),
        `<nldd-container layout="grid" column-count="2" sm-column-count="1" gap="24">
           ${this.purpose(c)}${this.limits(c)}
         </nldd-container>`,
        this.howItWorks(c),
        this.allocation(c),
        // Eerst de meting van wat de gebruiker ziet. Het dagmodel toont zijn
        // eigen band alleen als er te weinig historie is voor een verdeling.
        ...(c.allocation.metrics ? [this.allocationPerformance(c)] : [this.performance(c)]),
        this.trainingData(c),
        this.changelog(c),
      ].join("");
    },

    header(c) {
      return card(`
        <nldd-title size="2">
          <h1>${escapeHtml(c.label)}</h1>
          <span slot="end" class="kv-modelcard__title">
            <nldd-tag color="accent" text="versie ${escapeHtml(c.version)}"></nldd-tag>
            <nldd-tag color="warning" text="${escapeHtml(c.status)}"></nldd-tag>
            ${c.available ? "" : `<nldd-tag text="niet actief"></nldd-tag>`}
          </span>
        </nldd-title>
        <nldd-text>${escapeHtml(c.description)}</nldd-text>
        ${defList([
          ["Eigenaar", escapeHtml(c.owner)],
          ["Contact", `<nldd-link size="sm" href="mailto:${escapeHtml(c.contact)}"
                                  text="${escapeHtml(c.contact)}"></nldd-link>`],
          ["Laatst gewijzigd", c.updated ? escapeHtml(dateLabel(c.updated)) : "–"],
          ["Kaart opgemaakt", escapeHtml(dateLabel(c.generatedOn))],
        ], "Herkomst van het model")}`);
    },

    purpose(c) {
      const p = c.purpose;
      return card(`
        ${heading(2, 3, "Doel en toepassing")}
        ${richText(`
          <dl>
            <dt>Waarvoor</dt><dd>${escapeHtml(p.goal)}</dd>
            <dt>Voor wie</dt><dd>${escapeHtml(p.users)}</dd>
            <dt>Rol in besluiten</dt><dd>${escapeHtml(p.decision)}</dd>
          </dl>
          <h3>Niet bedoeld voor</h3>
          <ul>${p.not_for.map((x) => `<li>${escapeHtml(x)}</li>`).join("")}</ul>`)}`);
    },

    limits(c) {
      return card(`
        ${heading(2, 3, "Beperkingen en risico's")}
        ${richText(`<ul>${c.limitations.map((x) => `<li>${escapeHtml(x)}</li>`).join("")}</ul>`)}`);
    },

    howItWorks(c) {
      const h = c.howItWorks;
      return card(`
        ${heading(2, 3, "Hoe het werkt")}
        ${richText(`<p>
          Het model leert uit de eigen historie hoe de ontvangsten samenhangen met de kalender.
          Dat gaat in twee stappen:</p>
          <ol>
            <li><strong>Maandtotaal.</strong> Een dagmodel schat de ontvangsten per dag. De som is
              het voorgestelde maandtotaal, dat de gebruiker kan vervangen door een eigen maanddoel.</li>
            <li><strong>Verdeling.</strong> Een tweede model bepaalt welk percentage van dat
              maandtotaal op welke dag valt. Samen is dat altijd 100%.</li>
          </ol>`)}

        ${heading(3, 4, "Instellingen")}
        ${defList(h.hyperparameters.map((p) => [p.name, escapeHtml(p.value)]), "Instellingen van het model")}

        ${heading(3, 4, "Kenmerken die het model gebruikt")}
        <!-- nldd-table is zijn eigen scroll-container: onder de minimale
             kolombreedtes scrollt hij horizontaal in plaats van de
             kenmerknamen middenin af te breken ("is_weeke nd"). -->
        <nldd-table accessible-label="Kenmerken die het model gebruikt"
                    columns="minmax(180px, 1fr) minmax(200px, 1fr) minmax(260px, 2fr)">
          <nldd-table-row slot="header">
            ${cell("Kenmerk")}${cell("Betekenis")}${cell("Waarom")}
          </nldd-table-row>
          ${h.features.map((f) => `<nldd-table-row>
            <nldd-cell width="full"><code>${escapeHtml(f.name)}</code></nldd-cell>
            ${cell(f.label)}
            ${cell(f.why)}
          </nldd-table-row>`).join("")}
        </nldd-table>
        <nldd-text size="sm" color="secondary">
          Het model gebruikt geen gegevens over personen of organisaties — alleen de kalender
          en de eigen historische reeks.
        </nldd-text>

        ${heading(3, 4, "Nabewerking van het dagmodel (stap 1)")}
        ${richText(`<ul>${h.postprocessing.map((x) => `<li>${escapeHtml(x)}</li>`).join("")}</ul>`)}

        ${heading(3, 4, "Vergelijking met vorig jaar")}
        <nldd-text>${escapeHtml(h.comparison || "")}</nldd-text>`);
    },

    trainingData(c) {
      const t = c.trainingData;
      if (!t.available) {
        return card(`${heading(2, 3, "Trainingsdata")}
          <nldd-text>Geen dataset geladen.</nldd-text>`);
      }
      // Nul op een gewone werkdag kan een aangevulde ontbrekende dag zijn.
      const suspect = t.zeroOnOpenDays > 0
        ? banner("accent",
            `${t.zeroOnOpenDays} werkdag${t.zeroOnOpenDays > 1 ? "en hebben" : " heeft"} een bedrag van € 0.`,
            richText(`<p>Dat kan een echte nuldag zijn, maar ook een dag die in het
              bronbestand ontbrak en met nul is aangevuld.</p>`, "flat"))
        : "";
      return card(`
        ${heading(2, 3, "Trainingsdata")}
        ${defList([
          ["Bron", escapeHtml(t.source)],
          ["Periode", `${escapeHtml(dateLabel(t.start))} t/m ${escapeHtml(dateLabel(t.end))}`],
          ["Aantal dagen", String(t.days)],
          ["Waarvan weekend", String(t.weekendDays)],
          ["Waarvan feestdag", String(t.holidayDays)],
          ["Dagen met € 0", String(t.zeroDays)],
          ["Gemiddelde per dag", fmtMoney(t.mean)],
          ["Mediaan per dag", fmtMoney(t.median)],
          ["Hoogste dag", fmtMoney(t.max)],
          ["Traint op", escapeHtml(t.trainedOn)],
          ["Datavingerafdruk", `<code class="kv-fingerprint">${escapeHtml(t.fingerprint)}</code>`],
        ], "Kenmerken van de trainingsdata")}
        ${suspect}
        <nldd-text size="sm" color="secondary">
          De vingerafdruk is een hash over alle datums en bedragen. Samen met de modelversie
          legt hij vast welke prognose uit welke gegevens is ontstaan; beide staan ook in de
          export.
        </nldd-text>`);
    },

    performance(c) {
      const m = c.performance;
      if (!m) {
        return card(`${heading(2, 3, "Prestaties")}
          <nldd-text>Nog geen backtest beschikbaar — er is te weinig data voor een
          prognose.</nldd-text>`);
      }
      const off = m.coverage_pct - m.coverage_target;
      const ok = Math.abs(off) <= 2;
      const note = ok ? "goed gekalibreerd"
        : off < 0 ? "band te smal — het model is overmoedig"
        : "band te breed — weinig informatief";
      const tile = (label, value, hint, state) => card(`
        <nldd-text size="sm" color="secondary">${escapeHtml(label)}</nldd-text>
        <nldd-text size="lg" weight="bold" class="kv-kpi__value">${escapeHtml(value)}</nldd-text>
        <nldd-text size="xs" color="${state || "secondary"}">${escapeHtml(hint)}</nldd-text>`, 4);
      return card(`
        ${heading(2, 3, "Prestaties")}
        <nldd-text>
          Gemeten met een backtest: het model wordt getraind zonder de laatste
          ${c.howItWorks.backtestDays} dagen en moet die vervolgens voorspellen.
        </nldd-text>
        <div class="kv-kpi-row">
          ${tile(`Binnen band (doel: ${m.coverage_target}%)`, `${m.coverage_pct}%`, note,
                 ok ? "success" : "warning")}
          ${tile("Pinball-loss", String(m.pinball),
                 "lager is beter; alleen vergelijkbaar binnen dezelfde dataset")}
        </div>
        <nldd-text size="sm" color="secondary">
          "Binnen band" is het aandeel dagen waarop de werkelijke ontvangst tussen de onder- en
          bovengrens viel. Bij een ${m.coverage_target}%-band hoort dat rond de
          ${m.coverage_target}% te liggen: lager betekent dat het model zichzelf te zeker
          inschat, hoger dat de band zo ruim is dat hij weinig zegt.
        </nldd-text>`);
    },

    allocation(c) {
      const a = c.allocation;
      const m = a.metrics;
      return card(`
        ${heading(2, 3, "Verdeling over de dagen (stap 2)")}
        <nldd-text>${escapeHtml(a.summary)}</nldd-text>
        ${richText(`<ul>${a.steps.map((x) => `<li>${escapeHtml(x)}</li>`).join("")}</ul>`)}`);
    },

    allocationPerformance(c) {
      const m = c.allocation.metrics;
      const tile = (label, value, hint) => card(`
        <nldd-text size="sm" color="secondary">${escapeHtml(label)}</nldd-text>
        <nldd-text size="lg" weight="bold" class="kv-kpi__value">${escapeHtml(value)}</nldd-text>
        <nldd-text size="xs" color="secondary">${escapeHtml(hint)}</nldd-text>`, 4);
      return card(`
        ${heading(2, 3, "Prestaties")}
        <nldd-text>
          Gemeten met een backtest over de laatste ${m.months} volledige maanden. Elke maand is
          voorspeld met alleen de maanden ervoor.
        </nldd-text>
        <div class="kv-kpi-row">
          ${tile("Fout van het voorgestelde maandtotaal", fmtShare(m.total_error_pct),
                 "gemiddeld per maand; vervalt als het eigen maanddoel klopt")}
          ${tile("Maandbedrag op een andere dag dan voorspeld", fmtShare(m.misplaced_pct),
                 `met alleen het gebruikelijke patroon: ${fmtShare(m.misplaced_profile_pct)}`)}
          ${tile(`Dagen binnen de band (doel: ${m.coverage_target}%)`, `${m.coverage_pct}%`,
                 "gemeten met het echte maandtotaal als doel")}
        </div>
        ${defList([
          ["Grootste misser op één dag, gemiddeld per maand (deel van het maandbedrag)", fmtShare(m.worst_day_pct)],
          ["Grootste verschil in opgetelde stand, gemiddeld per maand", fmtShare(m.cumulative_gap_pct)],
          ["Marge bij het voorstel (80% van de maanden zat binnen)", `± ${fmtShare(m.total_margin_pct)}`],
          ["Ontvangsten op feestdagen, volgens de historie", m.holidays_closed ? "nauwelijks" : "ja"],
        ], "Overige metingen")}
        <nldd-text size="sm" color="secondary">
          De twee fouten staan los van elkaar. De verdeling is gemeten met het echte maandtotaal
          als doel; zit het maanddoel ernaast, dan komt die fout er in de dagbedragen nog bij. De
          percentages per dag veranderen daar niet door zolang er nog niets ontvangen is.
        </nldd-text>`);
    },

    changelog(c) {
      return card(`
        ${heading(2, 3, "Versiegeschiedenis")}
        <ol class="kv-changelog">
          ${c.changelog.map((e, i) => `<li class="kv-changelog__item">
            <div class="kv-changelog__head">
              <nldd-tag color="${i === 0 ? "accent" : "neutral"}"
                        text="${escapeHtml(e.version)}"></nldd-tag>
              <nldd-text size="sm" color="secondary">${escapeHtml(dateLabel(e.date))}</nldd-text>
              ${i === 0 ? `<nldd-text size="xs" color="accent" weight="medium">huidige versie</nldd-text>` : ""}
              ${e.commit ? `<code class="kv-fingerprint">${escapeHtml(e.commit)}</code>` : ""}
            </div>
            ${richText(`<ul>${e.changes.map((x) => `<li>${escapeHtml(x)}</li>`).join("")}</ul>`)}
          </li>`).join("")}
        </ol>
        <nldd-text size="sm" color="secondary">
          Elke wijziging die de uitkomst kan veranderen — kenmerken, instellingen of
          nabewerking — krijgt een nieuwe versie.
        </nldd-text>`);
    },
  };

  /* ── Bediening ─────────────────────────────────────────── */
  // Het modelkeuzemenu krijgt zijn listener in fillSelect: het <select> wordt
  // bij het vullen vervangen, dus een listener van tevoren zou meeverdwijnen.
  // nldd-switch-field meldt de nieuwe stand in event.detail.checked; de
  // eigenschap op het element is dan al bijgewerkt.
  for (const id of ["#toggle-next-month", "#toggle-last-year", "#toggle-profile", "#toggle-totals"]) {
    $(id).addEventListener("change", () => graphScreen.render());
  }

  $("#target-amount").addEventListener("change", () => graphScreen.commitTarget());
  // nldd-number-field vuurt geen change na typen, en focusout blijft uit als
  // Tab naar zijn eigen knoppen gaat. Dus op input, met een korte wachttijd.
  let marginTimer;
  $("#target-margin").addEventListener("input", (evt) => {
    const margin = evt.currentTarget;
    clearTimeout(marginTimer);
    marginTimer = setTimeout(() => graphScreen.commitMargin(margin.value), 300);
  });

  $("#btn-reset-adjust").addEventListener("click", () => {
    const s = graphScreen.active();
    if (!s) return;
    s.adjustments = {};
    graphScreen.sharesMessage(null);
    graphScreen.closeEditor();
    graphScreen.render();
  });

  $("#btn-add-scenario").addEventListener("click", () => {
    graphScreen.addScenario();
    graphScreen.closeEditor();
    graphScreen.render();
  });

  $("#btn-dup-scenario").addEventListener("click", () => {
    graphScreen.addScenario(graphScreen.active());
    graphScreen.closeEditor();
    graphScreen.render();
  });

  $("#btn-del-scenario").addEventListener("click", () => {
    if (graphScreen.scenarios.length <= 1) return;
    graphScreen.scenarios = graphScreen.scenarios.filter((s) => s.id !== graphScreen.activeId);
    graphScreen.activeId = graphScreen.scenarios[0].id;
    graphScreen._nameFor = null;
    graphScreen.closeEditor();
    graphScreen.render();
  });

  // nldd-tab-bar regelt de selectie en de pijltjesnavigatie; hier alleen wat
  // er daarna moet gebeuren.
  $("#scenario-tabs").addEventListener("tabchange", (evt) => {
    const item = evt.detail && evt.detail.item;
    if (!item || !item.dataset.id) return;
    graphScreen.sharesMessage(null);
    graphScreen.activeId = item.dataset.id;
    graphScreen.closeEditor();
    graphScreen.render();
  });

  $("#scenario-name").addEventListener("input", (evt) => {
    const s = graphScreen.active();
    if (!s) return;
    const value = (evt.detail && evt.detail.value) ?? evt.target.value;
    s.name = String(value).slice(0, 60);
    graphScreen.renderScenarioTabs(null);
  });
  // Tabtellers kloppen weer zodra het veld verlaten wordt.
  $("#scenario-name").addEventListener("change", () => graphScreen.render());

  $("#shares-table").addEventListener("click", (evt) => {
    const remove = evt.target.closest("[data-remove]");
    if (!remove) return;
    graphScreen.sharesMessage(null);
    // De knop verdwijnt na herstel; zet de focus op het veld van die dag.
    const field = $(`#shares-table nldd-text-field[data-col="amount"][data-date="${remove.dataset.remove}"]`);
    if (field) field.focus();
    graphScreen.removeAdjustment(remove.dataset.remove);
  });
  $("#shares-table").addEventListener("input", (evt) => {
    if (evt.target.dataset.date) evt.target.dataset.dirty = "1";
  });
  $("#shares-table").addEventListener("change", (evt) => {
    if (evt.target.dataset.date) graphScreen.commitShare(evt.target);
  });
  $("#shares-table").addEventListener("keydown", (evt) => {
    const field = evt.target;
    if (evt.key !== "Escape" || !field.dataset.date) return;
    delete field.dataset.dirty;
    field.value = field.dataset.shown;
    field.invalid = false;
    graphScreen.sharesMessage(null);
  });

  /* Exacte invoer */
  $("#editor-value").addEventListener("input", () => graphScreen.updateEditorDelta());
  $("#editor-apply").addEventListener("click", () => graphScreen.applyEditor());
  $("#editor-cancel").addEventListener("click", () => graphScreen.closeEditor(true));
  $("#editor-remove").addEventListener("click", () => {
    const date = graphScreen.editorDate;
    graphScreen.closeEditor();
    graphScreen.removeAdjustment(date);
  });
  // keydown is composed, dus toetsen in het invoerveld bereiken het paneel ook
  // vanuit de shadow DOM van nldd-number-field.
  $("#point-editor").addEventListener("keydown", (evt) => {
    if (evt.key === "Enter") { evt.preventDefault(); graphScreen.applyEditor(); }
    if (evt.key === "Escape") { evt.preventDefault(); graphScreen.closeEditor(true); }
  });
  for (const btn of document.querySelectorAll(".kv-editor__quick nldd-button[data-pct]")) {
    btn.addEventListener("click", () => {
      const field = $("#editor-value");
      const pct = +btn.dataset.pct;
      const base = graphScreen.editorValue();
      if (!isFinite(base)) return;
      field.value = Math.round(base * (1 + pct / 100) * 100) / 100;
      graphScreen.updateEditorDelta();
      graphScreen.focusEditorInput();
    });
  }

  // Onthouden welk punt focus had, zodat toetsenbodiening na het hertekenen
  // niet terugspringt naar het eerste punt.
  $("#chart").addEventListener("focusin", (evt) => {
    if (evt.target.dataset && evt.target.dataset.date) {
      graphScreen.focusDate = evt.target.dataset.date;
    }
  });

  $("#btn-export-csv").addEventListener("click", () => graphScreen.exportAs("csv"));
  $("#btn-export-xlsx").addEventListener("click", () => graphScreen.exportAs("xlsx"));

  // De grafiek rekent met de containerbreedte, dus opnieuw tekenen bij resize.
  let resizeTimer;
  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (!$("#screen-grafiek").hidden) graphScreen.render();
    }, 150);
  });

  window.addEventListener("hashchange", route);
  if (!location.hash) location.hash = "#grafiek";
  route();
})();
