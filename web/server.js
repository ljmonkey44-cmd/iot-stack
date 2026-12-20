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
