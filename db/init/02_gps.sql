-- Polohy GPS trackeru (LoRaWAN, Milesight AT101).
-- Spouští se automaticky jen při prvním startu Postgresu (prázdný volume).

CREATE TABLE IF NOT EXISTS gps_data (
  id      SERIAL PRIMARY KEY,
  ts      TIMESTAMPTZ      NOT NULL DEFAULT now(),  -- čas příjmu (UTC)
  device  TEXT             NOT NULL,                -- např. 'tracker'
  lat     DOUBLE PRECISION NOT NULL,                -- zeměpisná šířka
  lon     DOUBLE PRECISION NOT NULL,                -- zeměpisná délka
  battery REAL,                                     -- %
  motion  TEXT                                      -- stav pohybu z kodeku
);

CREATE INDEX IF NOT EXISTS gps_data_device_ts_idx
  ON gps_data (device, ts DESC);

-- Web čte jako web_reader (jen SELECT); roli zakládá správce ručně,
-- proto se oprávnění přidělí jen tehdy, když už existuje.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'web_reader') THEN
    GRANT SELECT ON gps_data TO web_reader;
  END IF;
END $$;
