// API pro vlastní dashboard: čte měření z PostgreSQL a vrací JSON.
// Připojení k DB se bere z proměnných PGHOST, PGPORT, PGDATABASE, PGUSER, PGPASSWORD.
import 'dotenv/config';
import express from 'express';
import pg from 'pg';

const app = express();
const pool = new pg.Pool();
// Povolená zařízení (z URL bereme jen hodnoty z tohoto seznamu).
// online = do kolika sekund od posledního měření je zařízení "online".
const DEVICES = {
  'co2-sensor':  { online: 120 },   // stolní společník, posílá každých 30 s
  'em300-venku': { online: 1500 },  // LoRaWAN senzor venku (zapůjčený kit, historická data)
  'venku':       { online: 7200 },  // Zigbee senzor RETLUX RSH 309 přes Home Assistant;
                                    // posílá při změně, za stálého počasí i jen jednou za hodinu
};
const DEFAULT_DEVICE = 'co2-sensor';
const device = (q) => (Object.hasOwn(DEVICES, q) ? q : DEFAULT_DEVICE);
const PORT = process.env.PORT || 8080;

// Povolené rozsahy (ochrana proti SQL injection: z URL bereme jen klíč).
// bucket = po kolika sekundách se hodnoty průměrují, aby graf neměl tisíce bodů.
const RANGES = {
  '1h':  { interval: '1 hour',   bucket: 60 },
  '24h': { interval: '24 hours', bucket: 300 },
  '7d':  { interval: '7 days',   bucket: 1800 },
};
const range = (q) => RANGES[q] ?? RANGES['24h'];

// Poslední měření
app.get('/api/latest', async (req, res, next) => {
  const DEVICE = device(req.query.device);
  try {
    const { rows } = await pool.query(
      `SELECT ts, co2, temperature, humidity
         FROM sensor_data
        WHERE device = $1
        ORDER BY ts DESC
        LIMIT 1`,
      [DEVICE]
    );
    res.json(rows[0] ?? null);
  } catch (err) { next(err); }
});

// Časová řada pro graf, průměrovaná do "kbelíků" (?device=…&range=…)
app.get('/api/history', async (req, res, next) => {
  const r = range(req.query.range);
  const DEVICE = device(req.query.device);
  try {
    const { rows } = await pool.query(
      `SELECT to_timestamp(floor(extract(epoch FROM ts) / $3) * $3) AS t,
              round(avg(co2))::int                         AS co2,
              round(avg(temperature)::numeric, 1)::float   AS temperature,
              round(avg(humidity)::numeric, 1)::float      AS humidity
         FROM sensor_data
        WHERE device = $1 AND ts > now() - $2::interval
        GROUP BY t
        ORDER BY t`,
      [DEVICE, r.interval, r.bucket]
    );
    res.json(rows);
  } catch (err) { next(err); }
});

// Statistiky za období
app.get('/api/stats', async (req, res, next) => {
  const r = range(req.query.range);
  const DEVICE = device(req.query.device);
  try {
    const { rows } = await pool.query(
      `SELECT round(avg(co2))::int AS avg_co2,
              max(co2)::int        AS max_co2,
              min(co2)::int        AS min_co2,
              count(*)::int        AS samples,
              count(*) FILTER (WHERE co2 > 1000)::int AS samples_over_1000
         FROM sensor_data
        WHERE device = $1 AND ts > now() - $2::interval`,
      [DEVICE, r.interval]
    );
    const s = rows[0];
    // Nejnižší a nejvyšší teplota v období i s časem, kdy nastala
    const extremes = await pool.query(
      `SELECT (SELECT json_build_object('value', temperature, 'ts', ts)
                 FROM sensor_data
                WHERE device = $1 AND ts > now() - $2::interval AND temperature IS NOT NULL
                ORDER BY temperature ASC, ts DESC LIMIT 1) AS min_temp,
              (SELECT json_build_object('value', temperature, 'ts', ts)
                 FROM sensor_data
                WHERE device = $1 AND ts > now() - $2::interval AND temperature IS NOT NULL
                ORDER BY temperature DESC, ts DESC LIMIT 1) AS max_temp`,
      [DEVICE, r.interval]
    );
    Object.assign(s, extremes.rows[0]);
    // deska posílá každých 30 s → 2 vzorky = 1 minuta
    s.minutes_over_1000 = Math.round(s.samples_over_1000 / 2);
    res.json(s);
  } catch (err) { next(err); }
});

// Je senzor online? (poslední měření mladší než 2 minuty)
app.get('/api/status', async (req, res, next) => {
  const DEVICE = device(req.query.device);
  try {
    const { rows } = await pool.query(
      `SELECT max(ts) AS last_seen,
              extract(epoch FROM now() - max(ts))::int AS age_seconds
         FROM sensor_data
        WHERE device = $1`,
      [DEVICE]
    );
    const s = rows[0];
    s.online = s.age_seconds !== null && s.age_seconds < DEVICES[DEVICE].online;
    res.json(s);
  } catch (err) { next(err); }
});

// ---------- Přehledy: větrání, výhled CO2, denní skóre, noc vs. den, přítomnost ----------

// Poslední větrání + výhled, kdy CO2 překročí další hranici
app.get('/api/insights', async (req, res, next) => {
  try {
    // 1minutové průměry za 48 h
    const { rows } = await pool.query(
      `SELECT to_timestamp(floor(extract(epoch FROM ts) / 60) * 60) AS t,
              avg(co2)::float AS v
         FROM sensor_data
        WHERE device = 'co2-sensor' AND ts > now() - interval '48 hours' AND co2 IS NOT NULL
        GROUP BY t
        ORDER BY t`
    );
    res.json({ ventilation: lastVentilation(rows), forecast: forecast(rows) });
  } catch (err) { next(err); }
});

// Větrání = pokles CO2 aspoň o 250 ppm a o 25 % během nejvýš 30 minut.
// Mezery delší než 10 min (senzor nebo server neběžel) se nepřeklenují.
function lastVentilation(rows) {
  const MIN = 60_000, WINDOW = 30 * MIN, GAP = 10 * MIN;
  const pts = rows.map((r) => ({ t: new Date(r.t).getTime(), v: r.v }));
  let last = null;
  for (let i = 0; i < pts.length; i++) {
    let minIdx = i;
    for (let j = i + 1; j < pts.length; j++) {
      if (pts[j].t - pts[i].t > WINDOW || pts[j].t - pts[j - 1].t > GAP) break;
      if (pts[j].v < pts[minIdx].v) minIdx = j;
    }
    const drop = pts[i].v - pts[minIdx].v;
    if (minIdx > i && drop >= Math.max(250, 0.25 * pts[i].v)) {
      // začátek = nejvyšší bod před minimem, konec = minimum (případně ještě klesá dál)
      let peak = i;
      for (let k = i; k < minIdx; k++) if (pts[k].v > pts[peak].v) peak = k;
      let end = minIdx;
      while (end + 1 < pts.length && pts[end + 1].v <= pts[end].v &&
             pts[end + 1].t - pts[end].t <= GAP) end++;
      last = {
        start: new Date(pts[peak].t).toISOString(),
        end: new Date(pts[end].t).toISOString(),
        from: Math.round(pts[peak].v),
        to: Math.round(pts[end].v),
      };
      i = end; // další větrání hledáme až za tímto
    }
  }
  return last;
}

// Lineární regrese posledních 20 minut: o kolik ppm za minutu CO2 roste
function forecast(rows) {
  const now = Date.now();
  const pts = rows
    .map((r) => ({ t: new Date(r.t).getTime(), v: r.v }))
    .filter((p) => now - p.t <= 20 * 60_000);
  if (pts.length < 10 || now - pts[pts.length - 1].t > 5 * 60_000) return null;
  const n = pts.length;
  const mx = pts.reduce((a, p) => a + p.t, 0) / n;
  const my = pts.reduce((a, p) => a + p.v, 0) / n;
  let num = 0, den = 0;
  for (const p of pts) { num += (p.t - mx) * (p.v - my); den += (p.t - mx) ** 2; }
  const slope = (num / den) * 60_000; // ppm za minutu
  const current = pts[n - 1].v;
  const next = [1000, 1200, 1600, 2000].find((x) => x > current) ?? null;
  const minutes = slope > 1 && next ? Math.round((next - current) / slope) : null;
  return { current: Math.round(current), slope: Math.round(slope * 10) / 10, next, minutes };
}

// Den po dni za posledních 7 dní (místní čas) + průměr v noci a ve dne
app.get('/api/daily', async (req, res, next) => {
  const NIGHT = `(extract(hour FROM ts AT TIME ZONE 'Europe/Prague') >= 22
                  OR extract(hour FROM ts AT TIME ZONE 'Europe/Prague') < 7)`;
  const SINCE = `((date_trunc('day', now() AT TIME ZONE 'Europe/Prague') - interval '6 days')
                  AT TIME ZONE 'Europe/Prague')`;
  try {
    const days = await pool.query(
      `SELECT to_char(ts AT TIME ZONE 'Europe/Prague', 'YYYY-MM-DD') AS day,
              round(avg(co2))::int AS avg_co2,
              round(100.0 * count(*) FILTER (WHERE co2 > 1000) / count(*))::int AS pct_over
         FROM sensor_data
        WHERE device = 'co2-sensor' AND co2 IS NOT NULL AND ts >= ${SINCE}
        GROUP BY day
        ORDER BY day`
    );
    const dn = await pool.query(
      `SELECT round(avg(co2) FILTER (WHERE ${NIGHT}))::int     AS night_avg,
              round(avg(co2) FILTER (WHERE NOT ${NIGHT}))::int AS day_avg
         FROM sensor_data
        WHERE device = 'co2-sensor' AND co2 IS NOT NULL AND ts >= ${SINCE}`
    );
    res.json({ days: days.rows, ...dn.rows[0] });
  } catch (err) { next(err); }
});

// Přítomnost u stolu (FP2 přes Home Assistant): stav před začátkem období + změny v něm
app.get('/api/presence', async (req, res, next) => {
  const r = range(req.query.range);
  try {
    const before = await pool.query(
      `SELECT present FROM presence_events
        WHERE zone = 'stul' AND ts <= now() - $1::interval
        ORDER BY ts DESC LIMIT 1`,
      [r.interval]
    );
    const events = await pool.query(
      `SELECT ts, present FROM presence_events
        WHERE zone = 'stul' AND ts > now() - $1::interval
        ORDER BY ts`,
      [r.interval]
    );
    res.json({ initial: before.rows[0]?.present ?? false, events: events.rows });
  } catch (err) {
    // tabulka zatím neexistuje → stránka funguje dál, jen bez přítomnosti
    if (err.code === '42P01') return res.json({ initial: false, events: [] });
    next(err);
  }
});

// Trasa GPS trackeru (?range=…): poslední známá poloha + body za období
app.get('/api/track', async (req, res, next) => {
  const r = range(req.query.range);
  try {
    const last = await pool.query(
      `SELECT ts, lat, lon, battery
         FROM gps_data
        WHERE device = 'tracker'
        ORDER BY ts DESC
        LIMIT 1`
    );
    const points = await pool.query(
      `SELECT ts, lat, lon
         FROM gps_data
        WHERE device = 'tracker' AND ts > now() - $1::interval
        ORDER BY ts
        LIMIT 5000`,
      [r.interval]
    );
    res.json({ last: last.rows[0] ?? null, points: points.rows });
  } catch (err) { next(err); }
});

// Stránka (HTML, JS) ze složky public
app.use(express.static('public'));

// Chyby: do logu podrobně, ven jen obecná hláška
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: 'Chyba serveru' });
});

app.listen(PORT, () => console.log(`Dashboard běží na http://localhost:${PORT}`));
