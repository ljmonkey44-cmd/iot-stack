// Frontend dashboardu: stahuje data z /api a vykresluje je.
const REFRESH_MS = 30_000;
let currentRange = '24h';
let co2Chart, climateChart;

// ---------- pomocné funkce ----------
const $ = (id) => document.getElementById(id);
const fmtTime = (iso, withDate) =>
  new Date(iso).toLocaleString('cs-CZ', withDate
    ? { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' }
    : { hour: '2-digit', minute: '2-digit' });

async function getJSON(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.json();
}

// Barva karty podle hodnoty: 'good' | 'warn' | 'bad'
const STYLES = {
  good: 'border-emerald-700/60 bg-emerald-950/40',
  warn: 'border-amber-600/60 bg-amber-950/40',
  bad:  'border-red-600/60 bg-red-950/40',
};
function setLevel(cardId, level) {
  const card = $(cardId);
  card.classList.remove(...Object.values(STYLES).join(' ').split(' '), 'border-slate-800', 'bg-slate-900');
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

// ---------- aktuální hodnoty a stav ----------
async function loadLatest() {
  const [d, s] = await Promise.all([getJSON('/api/latest'), getJSON('/api/status')]);
  if (!d) return;

  $('co2').textContent  = Math.round(d.co2);
  $('temp').textContent = d.temperature.toFixed(1).replace('.', ',');
  $('hum').textContent  = Math.round(d.humidity);

  const lc = co2Level(d.co2), lt = tempLevel(d.temperature), lh = humLevel(d.humidity);
  setLevel('card-co2', lc);  $('co2-hint').textContent  = hint(CO2_HINT, lc, d.co2);
  setLevel('card-temp', lt); $('temp-hint').textContent = hint(TEMP_HINT, lt, d.temperature);
  setLevel('card-hum', lh);  $('hum-hint').textContent  = hint(HUM_HINT, lh, d.humidity);

  $('updated').textContent = `Poslední měření: ${fmtTime(d.ts, true)}`;
  $('status-dot').className  = `h-2 w-2 rounded-full ${s.online ? 'bg-emerald-400' : 'bg-red-500'}`;
  $('status-text').textContent = s.online
    ? 'Senzor online'
    : `Senzor offline (${Math.round(s.age_seconds / 60)} min)`;
}

// ---------- grafy ----------
const gridColor = 'rgba(148,163,184,0.12)';
const tickColor = '#94a3b8';
const baseOptions = {
  responsive: true,
  maintainAspectRatio: false,
  interaction: { mode: 'index', intersect: false },
  plugins: { legend: { labels: { color: tickColor, boxWidth: 12 } } },
  scales: {
    x: { ticks: { color: tickColor, maxTicksLimit: 8 }, grid: { display: false } },
    y: { ticks: { color: tickColor }, grid: { color: gridColor } },
  },
};

async function loadHistory() {
  const rows = await getJSON(`/api/history?range=${currentRange}`);
  const labels = rows.map((r) => fmtTime(r.t, currentRange === '7d'));

  const co2Data = {
    labels,
    datasets: [
      { label: 'CO₂ (ppm)', data: rows.map((r) => r.co2), borderColor: '#f59e0b',
        backgroundColor: 'rgba(245,158,11,0.12)', fill: true, tension: 0.3, pointRadius: 0, borderWidth: 2 },
      { label: 'Limit 1000 ppm', data: rows.map(() => 1000), borderColor: '#ef4444',
        borderDash: [6, 6], pointRadius: 0, borderWidth: 1, fill: false },
    ],
  };
  const climateData = {
    labels,
    datasets: [
      { label: 'Teplota (°C)', data: rows.map((r) => r.temperature), borderColor: '#38bdf8',
        yAxisID: 'y', tension: 0.3, pointRadius: 0, borderWidth: 2 },
      { label: 'Vlhkost (%)', data: rows.map((r) => r.humidity), borderColor: '#34d399',
        yAxisID: 'y1', tension: 0.3, pointRadius: 0, borderWidth: 2 },
    ],
  };

  if (!co2Chart) {
    co2Chart = new Chart($('chart-co2'), { type: 'line', data: co2Data, options: baseOptions });
    climateChart = new Chart($('chart-climate'), {
      type: 'line', data: climateData,
      options: { ...baseOptions, scales: {
        x: baseOptions.scales.x,
        y:  { position: 'left',  ticks: { color: '#38bdf8' }, grid: { color: gridColor } },
        y1: { position: 'right', ticks: { color: '#34d399' }, grid: { display: false } },
      } },
    });
  } else {
    co2Chart.data = co2Data;         co2Chart.update('none');
    climateChart.data = climateData; climateChart.update('none');
  }
}

// ---------- statistiky ----------
async function loadStats() {
  const s = await getJSON(`/api/stats?range=${currentRange}`);
  $('s-avg').textContent = s.avg_co2 != null ? `${s.avg_co2} ppm` : '–';
  $('s-min').textContent = s.min_co2 != null ? `${s.min_co2} ppm` : '–';
  $('s-max').textContent = s.max_co2 != null ? `${s.max_co2} ppm` : '–';
  const m = s.minutes_over_1000;
  $('s-over').textContent = m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
}

// ---------- přepínání rozsahu ----------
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
