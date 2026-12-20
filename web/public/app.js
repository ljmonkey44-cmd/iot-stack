// Frontend dashboardu: stahuje data z /api a vykresluje je.
// Dvě zařízení: pokoj (stolní společník, CO2) a venek (Zigbee senzor RETLUX RSH 309 přes Home Assistant).
const ROOM = 'co2-sensor';
const OUT = 'venku';
const REFRESH_MS = 30_000;
let currentRange = '24h';
let co2Chart, tempChart, humChart;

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

function co2Level(v)  { return v < 1000 ? 'good' : v < 1500 ? 'warn' : 'bad'; }
function tempLevel(v) { return v >= 19 && v <= 25 ? 'good' : v >= 17 && v <= 27 ? 'warn' : 'bad'; }
function humLevel(v)  { return v >= 40 && v <= 60 ? 'good' : v >= 30 && v <= 70 ? 'warn' : 'bad'; }

const CO2_HINT  = { good: 'Vzduch je v pořádku', warn: 'Čas vyvětrat', bad: 'Vyvětrej co nejdřív' };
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
    setLevel('card-co2', lc);  $('co2-hint').textContent  = hint(CO2_HINT, lc, room.co2);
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

  if (room.co2 >= 1000) {
    $('vent-title').textContent = room.co2 >= 1500 ? 'Vyvětrej hned' : 'Vyvětrej';
    $('vent-text').textContent = `CO₂ je ${Math.round(room.co2)} ppm. ${humEffect}`;
    setLevel('card-vent', room.co2 >= 1500 ? 'bad' : 'warn');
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

function upsert(chart, canvasId, data) {
  if (chart) { chart.data = data; chart.update('none'); return chart; }
  return new Chart($(canvasId), { type: 'line', data, options: baseOptions });
}

async function loadHistory() {
  const [roomRows, outRows] = await Promise.all([
    getJSON(`/api/history?device=${ROOM}&range=${currentRange}`),
    getJSON(`/api/history?device=${OUT}&range=${currentRange}`),
  ]);
  const rows = merge(roomRows, outRows);
  const labels = rows.map((r) => fmtTime(r.t, currentRange === '7d'));
  const pick = (who, key) => rows.map((r) => r[who]?.[key] ?? null);

  co2Chart = upsert(co2Chart, 'chart-co2', {
    labels,
    datasets: [
      line('CO₂ v pokoji (ppm)', pick('room', 'co2'), '#f59e0b',
        { backgroundColor: 'rgba(245,158,11,0.12)', fill: true }),
      line('Limit 1000 ppm', rows.map(() => 1000), '#ef4444',
        { borderDash: [6, 6], borderWidth: 1, fill: false }),
    ],
  });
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

// ---------- GPS tracker: mapa s trasou ----------
let map, trackLine, lastMarker, trackRange = null;
function initMap() {
  map = L.map('map', { zoomControl: true }).setView([49.99, 14.67], 13); // výchozí pohled: Říčany
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    attribution: '&copy; OpenStreetMap',
    maxZoom: 19,
  }).addTo(map);
  trackLine = L.polyline([], { color: '#38bdf8', weight: 3, opacity: 0.8 }).addTo(map);
}

async function loadTrack() {
  if (!map) initMap();
  const { last, points } = await getJSON(`/api/track?range=${currentRange}`);
  if (!last) {
    $('track-info').textContent = 'Zatím žádná poloha';
    return;
  }
  const line = points.map((p) => [p.lat, p.lon]);
  trackLine.setLatLngs(line);

  const pos = [last.lat, last.lon];
  const popup = `Poslední poloha<br>${fmtTime(last.ts, true)}`;
  if (!lastMarker) {
    lastMarker = L.circleMarker(pos, { radius: 8, color: '#f8fafc', weight: 2, fillColor: '#38bdf8', fillOpacity: 1 }).addTo(map);
  }
  lastMarker.setLatLng(pos).bindPopup(popup);

  // Přiblížit jen při prvním načtení nebo změně rozsahu, ať mapa neskáče při obnovování
  if (trackRange !== currentRange) {
    if (line.length > 1) map.fitBounds(trackLine.getBounds(), { padding: [30, 30], maxZoom: 17 });
    else map.setView(pos, 16);
    trackRange = currentRange;
  }

  const battery = last.battery != null ? ` · baterie ${Math.round(last.battery)} %` : '';
  $('track-info').textContent = `Naposledy ${fmtTime(last.ts, true)}${battery} · ${points.length} bodů`;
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
    loadTrack().catch(console.error);
  }));

// ---------- start a automatické obnovování ----------
async function refresh() {
  try {
    loadTrack().catch((err) => { // mapa nesmí shodit zbytek stránky
      console.error(err);
      $('track-info').textContent = 'Mapu nelze načíst';
    });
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
