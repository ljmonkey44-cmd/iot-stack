// Frontend dashboardu: stahuje data z /api a vykresluje je.
// Dvě zařízení: pokoj (stolní společník, CO2) a venek (Zigbee senzor RETLUX RSH 309 přes Home Assistant).
const ROOM = 'co2-sensor';
const OUT = 'venku';
const REFRESH_MS = 30_000;
let currentRange = '24h';
let co2Chart, tempChart, humChart, scoreChart;
const BUCKET = { '1h': 60, '24h': 300, '7d': 1800 }; // stejné jako na serveru

// ---------- pomocné funkce ----------
const $ = (id) => document.getElementById(id);
const fmtTime = (iso, withDate) =>
  new Date(iso).toLocaleString('cs-CZ', withDate
    ? { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' }
    : { hour: '2-digit', minute: '2-digit' });
const fmt1 = (v) => v.toFixed(1).replace('.', ',');

async function getJSON(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.json();
}

// Absolutní vlhkost v g/m³ (kolik vody je ve vzduchu doopravdy).
// Díky ní jde porovnat vzduch venku a uvnitř, i když mají jinou teplotu.
function absHumidity(t, rh) {
  return (6.112 * Math.exp((17.67 * t) / (t + 243.5)) * rh * 2.1674) / (273.15 + t);
}

// Barva karty podle hodnoty: 'good' | 'warn' | 'bad'
const STYLES = {
  good: 'border-emerald-700/60 bg-emerald-950/40',
  warn: 'border-amber-600/60 bg-amber-950/40',
  bad:  'border-red-600/60 bg-red-950/40',
  none: 'border-slate-800 bg-slate-900',
};
const ALL_STYLE_CLASSES = [...new Set(Object.values(STYLES).join(' ').split(' '))];
function setLevel(cardId, level) {
  const card = $(cardId);
  card.classList.remove(...ALL_STYLE_CLASSES);
  card.classList.add(...STYLES[level].split(' '));
}

// Stupně CO2: úroveň (barva karty), text pod hodnotou a nadpis karty Větrání
const CO2_STEPS = [
  { max: 1000,     level: 'good', hint: 'Vzduch je v pořádku',  vent: null },
  { max: 1200,     level: 'warn', hint: 'Čas vyvětrat',         vent: 'Vyvětrej' },
  { max: 1600,     level: 'warn', hint: 'V blízké době vyvětrej', vent: 'Brzy vyvětrej' },
  { max: 2000,     level: 'bad',  hint: 'Vyvětrej',             vent: 'Vyvětrej' },
  { max: Infinity, level: 'bad',  hint: 'Můžeš ještě dýchat?',  vent: 'Můžeš ještě dýchat?' },
];
const co2Step = (v) => CO2_STEPS.find((s) => v < s.max);
function co2Level(v)  { return co2Step(v).level; }
function tempLevel(v) { return v >= 19 && v <= 25 ? 'good' : v >= 17 && v <= 27 ? 'warn' : 'bad'; }
function humLevel(v)  { return v >= 40 && v <= 60 ? 'good' : v >= 30 && v <= 70 ? 'warn' : 'bad'; }

const TEMP_HINT = { good: 'Příjemná teplota', warn: 'Mimo komfortní rozsah', bad: 'Výrazně mimo komfort' };
const HUM_HINT  = { good: 'Ideální vlhkost', warn: (v) => v < 40 ? 'Sušší vzduch' : 'Vlhčí vzduch',
                    bad: (v) => v < 30 ? 'Velmi suchý vzduch' : 'Riziko plísní' };
const hint = (map, level, v) => typeof map[level] === 'function' ? map[level](v) : map[level];

function setStatus(dotId, textId, s, label) {
  $(dotId).className = `h-2 w-2 rounded-full ${s.online ? 'bg-emerald-400' : 'bg-red-500'}`;
  if (s.age_seconds == null) { $(textId).textContent = `${label}: zatím bez dat`; return; }
  $(textId).textContent = s.online
    ? `${label} online`
    : `${label} offline (${Math.round(s.age_seconds / 60)} min)`;
}

// ---------- aktuální hodnoty ----------
async function loadLatest() {
  const [room, roomStatus, out, outStatus] = await Promise.all([
    getJSON(`/api/latest?device=${ROOM}`),
    getJSON(`/api/status?device=${ROOM}`),
    getJSON(`/api/latest?device=${OUT}`),
    getJSON(`/api/status?device=${OUT}`),
  ]);

  // Pokoj
  if (room) {
    $('co2').textContent  = Math.round(room.co2);
    $('temp').textContent = fmt1(room.temperature);
    $('hum').textContent  = Math.round(room.humidity);
    const lc = co2Level(room.co2), lt = tempLevel(room.temperature), lh = humLevel(room.humidity);
    setLevel('card-co2', lc);  $('co2-hint').textContent  = co2Step(room.co2).hint;
    setLevel('card-temp', lt); $('temp-hint').textContent = hint(TEMP_HINT, lt, room.temperature);
    setLevel('card-hum', lh);  $('hum-hint').textContent  = hint(HUM_HINT, lh, room.humidity);
    $('updated').textContent = `Poslední měření: ${fmtTime(room.ts, true)}`;
  }
  setStatus('status-dot', 'status-text', roomStatus, 'Senzor v pokoji');
  setStatus('out-status-dot', 'out-status-text', outStatus, 'Venkovní senzor');

  // Venek a porovnání
  if (!out) {
    $('vent-title').textContent = 'Čekám na data';
    $('vent-text').textContent = 'Venkovní senzor zatím nic neposlal.';
    setLevel('card-vent', 'none');
    return;
  }
  $('out-temp').textContent = fmt1(out.temperature);
  $('out-hum').textContent  = Math.round(out.humidity);
  const ahOut = absHumidity(out.temperature, out.humidity);
  $('out-abs').textContent = `${fmt1(ahOut)} g vody v m³ vzduchu`;

  if (!room) return;
  const diff = room.temperature - out.temperature;
  $('out-temp-diff').textContent = Math.abs(diff) < 0.5
    ? 'Stejně jako v pokoji'
    : `O ${fmt1(Math.abs(diff))} °C ${diff > 0 ? 'chladněji' : 'tepleji'} než v pokoji`;

  // Doporučení k větrání: CO2 + co větrání udělá s vlhkostí v pokoji
  const ahIn = absHumidity(room.temperature, room.humidity);
  const drier = ahOut < ahIn;
  const humEffect = drier
    ? 'Venku je sušší vzduch, vlhkost v pokoji klesne.'
    : 'Venku je vlhčí vzduch, vlhkost v pokoji stoupne.';

  const step = co2Step(room.co2);
  if (step.vent) {
    $('vent-title').textContent = step.vent;
    $('vent-text').textContent = `CO₂ je ${Math.round(room.co2)} ppm. ${humEffect}`;
    setLevel('card-vent', step.level);
  } else if (room.humidity > 60 && drier) {
    $('vent-title').textContent = 'Vyvětrej kvůli vlhkosti';
    $('vent-text').textContent = humEffect;
    setLevel('card-vent', 'warn');
  } else {
    $('vent-title').textContent = 'Není potřeba';
    $('vent-text').textContent = `CO₂ je v pořádku. ${humEffect}`;
    setLevel('card-vent', 'good');
  }
}

// ---------- grafy ----------
const gridColor = 'rgba(148,163,184,0.12)';
const tickColor = '#94a3b8';
const baseOptions = {
  responsive: true,
  maintainAspectRatio: false,
  interaction: { mode: 'index', intersect: false },
  spanGaps: true,
  plugins: { legend: { labels: { color: tickColor, boxWidth: 12 } } },
  scales: {
    x: { ticks: { color: tickColor, maxTicksLimit: 8 }, grid: { display: false } },
    y: { ticks: { color: tickColor }, grid: { color: gridColor } },
  },
};
const line = (label, data, color, extra = {}) => ({
  label, data, borderColor: color, tension: 0.3, pointRadius: 0, borderWidth: 2, ...extra,
});

// Spojí dvě časové řady podle času (každé zařízení měří v jiném rytmu)
function merge(a, b) {
  const ma = new Map(a.map((r) => [r.t, r]));
  const mb = new Map(b.map((r) => [r.t, r]));
  const keys = [...new Set([...ma.keys(), ...mb.keys()])].sort();
  return keys.map((t) => ({ t, room: ma.get(t), out: mb.get(t) }));
}

function upsert(chart, canvasId, data, options = baseOptions) {
  if (chart) { chart.data = data; chart.update('none'); return chart; }
  return new Chart($(canvasId), { type: 'line', data, options });
}

// Graf CO2 má navíc skrytou osu 0–1 pro pruh „u stolu“
const co2Options = {
  ...baseOptions,
  scales: { ...baseOptions.scales, p: { axis: 'y', display: false, min: 0, max: 1 } },
  plugins: {
    ...baseOptions.plugins,
    tooltip: {
      filter: (item) => item.dataset.yAxisID !== 'p' || item.raw === 1,
      callbacks: { label: (item) => item.dataset.yAxisID === 'p'
        ? 'U stolu' : `${item.dataset.label}: ${item.formattedValue}` },
    },
  },
};

// Pro každý kbelík grafu: byl jsi v něm aspoň chvíli u stolu? (1 = ano)
function presenceSeries(rows, p, bucketSec) {
  const ev = p.events.map((e) => ({ t: new Date(e.ts).getTime(), v: e.present }));
  let state = p.initial, k = 0;
  return rows.map((r) => {
    const t0 = new Date(r.t).getTime(), t1 = t0 + bucketSec * 1000;
    while (k < ev.length && ev[k].t < t0) { state = ev[k].v; k++; }
    let any = state;
    for (let j = k; j < ev.length && ev[j].t < t1; j++) if (ev[j].v) any = true;
    return any ? 1 : 0;
  });
}

async function loadHistory() {
  const [roomRows, outRows, presence] = await Promise.all([
    getJSON(`/api/history?device=${ROOM}&range=${currentRange}`),
    getJSON(`/api/history?device=${OUT}&range=${currentRange}`),
    getJSON(`/api/presence?range=${currentRange}`).catch(() => ({ initial: false, events: [] })),
  ]);
  const rows = merge(roomRows, outRows);
  const labels = rows.map((r) => fmtTime(r.t, currentRange === '7d'));
  const pick = (who, key) => rows.map((r) => r[who]?.[key] ?? null);
  const atDesk = presenceSeries(rows, presence, BUCKET[currentRange]);

  co2Chart = upsert(co2Chart, 'chart-co2', {
    labels,
    datasets: [
      line('CO₂ v pokoji (ppm)', pick('room', 'co2'), '#f59e0b',
        { backgroundColor: 'rgba(245,158,11,0.12)', fill: true }),
      line('Limit 1000 ppm', rows.map(() => 1000), '#ef4444',
        { borderDash: [6, 6], borderWidth: 1, fill: false }),
      ...(atDesk.includes(1) ? [{
        label: 'U stolu', data: atDesk, yAxisID: 'p', stepped: true, fill: 'origin',
        backgroundColor: 'rgba(56,189,248,0.10)', borderWidth: 0, pointRadius: 0,
      }] : []),
    ],
  }, co2Options);
  tempChart = upsert(tempChart, 'chart-temp', {
    labels,
    datasets: [
      line('Pokoj (°C)', pick('room', 'temperature'), '#f97316'),
      line('Venku (°C)', pick('out', 'temperature'), '#38bdf8'),
    ],
  });
  humChart = upsert(humChart, 'chart-hum', {
    labels,
    datasets: [
      line('Pokoj (%)', pick('room', 'humidity'), '#34d399'),
      line('Venku (%)', pick('out', 'humidity'), '#a78bfa'),
    ],
  });
}

// ---------- statistiky (CO2 v pokoji) ----------
async function loadStats() {
  const s = await getJSON(`/api/stats?device=${ROOM}&range=${currentRange}`);
  $('s-avg').textContent = s.avg_co2 != null ? `${s.avg_co2} ppm` : '–';
  $('s-min').textContent = s.min_co2 != null ? `${s.min_co2} ppm` : '–';
  $('s-max').textContent = s.max_co2 != null ? `${s.max_co2} ppm` : '–';
  const m = s.minutes_over_1000;
  $('s-over').textContent = m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;

  // Nejnižší a nejvyšší teplota venku za zvolené období
  const o = await getJSON(`/api/stats?device=${OUT}&range=${currentRange}`);
  const label = { '1h': 'hodinu', '24h': '24 h', '7d': '7 dní' }[currentRange];
  $('out-temp-range').textContent = o.min_temp && o.max_temp
    ? `Min ${fmt1(o.min_temp.value)} °C (${fmtTime(o.min_temp.ts, currentRange === '7d')}) · ` +
      `max ${fmt1(o.max_temp.value)} °C (${fmtTime(o.max_temp.ts, currentRange === '7d')}) za ${label}`
    : '\u00a0';
}

// ---------- přehledy: větrání, výhled, noc vs. den ----------
function ago(iso) {
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (min < 60) return `před ${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return min % 60 ? `před ${h} h ${min % 60} min` : `před ${h} h`;
  return `před ${Math.floor(h / 24)} d ${h % 24} h`;
}

async function loadInsights() {
  const { ventilation: v, forecast: f } = await getJSON('/api/insights');

  if (v) {
    $('ins-vent').textContent = ago(v.end);
    $('ins-vent-text').textContent =
      `CO₂ kleslo z ${v.from} na ${v.to} ppm (${fmtTime(v.start)}–${fmtTime(v.end)}).`;
  } else {
    $('ins-vent').textContent = 'Za 48 h ne';
    $('ins-vent-text').textContent = 'V datech není žádný výrazný pokles CO₂.';
  }

  if (!f) {
    $('ins-fc').textContent = 'Málo dat';
    $('ins-fc-text').textContent = 'Potřebuji aspoň 10 minut čerstvých měření.';
  } else if (f.slope <= -5) {
    $('ins-fc').textContent = 'Klesá';
    $('ins-fc-text').textContent = `O ${fmt1(-f.slope)} ppm za minutu, nejspíš větráš.`;
  } else if (f.minutes != null && f.minutes <= 180) {
    $('ins-fc').textContent = `Za ~${f.minutes} min`;
    $('ins-fc-text').textContent = `překročí ${f.next} ppm (roste o ${fmt1(f.slope)} ppm/min).`;
  } else {
    $('ins-fc').textContent = 'Stabilní';
    $('ins-fc-text').textContent = f.next
      ? `Další hranice ${f.next} ppm v dohledné době nehrozí.`
      : 'CO₂ se teď výrazně nemění.';
  }
}

// Známka dne podle podílu času nad 1000 ppm
const GRADES = [
  { max: 5,        grade: 'A', color: '#34d399' },
  { max: 15,       grade: 'B', color: '#a3e635' },
  { max: 30,       grade: 'C', color: '#facc15' },
  { max: 50,       grade: 'D', color: '#fb923c' },
  { max: Infinity, grade: 'E', color: '#ef4444' },
];
const gradeOf = (pct) => GRADES.find((g) => pct < g.max);

async function loadDaily() {
  const d = await getJSON('/api/daily');
  const labels = d.days.map((x) => new Date(`${x.day}T12:00:00`)
    .toLocaleDateString('cs-CZ', { weekday: 'short', day: 'numeric', month: 'numeric' }));
  const grades = d.days.map((x) => gradeOf(x.pct_over));
  const data = {
    labels,
    datasets: [{
      label: '% času nad 1000 ppm',
      data: d.days.map((x) => x.pct_over),
      backgroundColor: grades.map((g) => g.color),
      borderRadius: 6,
    }],
  };
  const options = {
    responsive: true, maintainAspectRatio: false,
    plugins: {
      legend: { display: false },
      tooltip: { callbacks: { label: (i) =>
        `Známka ${grades[i.dataIndex].grade}: ${i.raw} % času nad 1000 ppm, průměr ${d.days[i.dataIndex].avg_co2} ppm` } },
    },
    scales: {
      x: { ticks: { color: tickColor }, grid: { display: false } },
      y: { min: 0, max: 100, ticks: { color: tickColor, callback: (v) => `${v} %` }, grid: { color: gridColor } },
    },
  };
  if (scoreChart) { scoreChart.data = data; scoreChart.update('none'); }
  else scoreChart = new Chart($('chart-score'), { type: 'bar', data, options });

  const today = d.days[d.days.length - 1];
  $('score-today').textContent = today
    ? `Dnes: ${gradeOf(today.pct_over).grade} (${today.pct_over} % času nad 1000 ppm)` : '\u00a0';

  // Noc (22–7 h) vs. den
  if (d.night_avg != null && d.day_avg != null) {
    $('ins-dn').textContent = `${d.night_avg} / ${d.day_avg} ppm`;
    const ratio = Math.round((d.night_avg / d.day_avg - 1) * 100);
    $('ins-dn-text').textContent = ratio >= 10
      ? `V noci je CO₂ o ${ratio} % vyšší než ve dne. Zkus spát s pootevřeným oknem.`
      : ratio <= -10
        ? `V noci je vzduch o ${-ratio} % lepší než ve dne.`
        : 'V noci i ve dne je vzduch podobný.';
  } else {
    $('ins-dn').textContent = '–';
    $('ins-dn-text').textContent = 'Zatím málo dat pro noc i den.';
  }
}

// ---------- přepínání rozsahu (platí pro všechny grafy) ----------
function highlightRange() {
  document.querySelectorAll('#ranges button').forEach((b) => {
    const active = b.dataset.range === currentRange;
    b.classList.toggle('bg-slate-950', active);
    b.classList.toggle('text-white', active);
  });
}
document.querySelectorAll('#ranges button').forEach((b) =>
  b.addEventListener('click', () => {
    currentRange = b.dataset.range;
    highlightRange();
    loadHistory().catch(console.error);
    loadStats().catch(console.error);
  }));

// ---------- start a automatické obnovování ----------
async function refresh() {
  try {
    // přehledy nesmí shodit zbytek stránky
    loadInsights().catch(console.error);
    loadDaily().catch(console.error);
    await Promise.all([loadLatest(), loadHistory(), loadStats()]);
  } catch (err) {
    console.error(err);
    $('status-dot').className = 'h-2 w-2 rounded-full bg-red-500';
    $('status-text').textContent = 'Nelze načíst data';
  }
}
highlightRange();
refresh();
setInterval(refresh, REFRESH_MS);
