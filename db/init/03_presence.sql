-- Přítomnost v zónách Aqara FP2 (přes Home Assistant a MQTT bridge).
-- Ukládají se jen změny stavu: přišel (true) / odešel (false).

CREATE TABLE IF NOT EXISTS presence_events (
  id      SERIAL PRIMARY KEY,
  ts      TIMESTAMPTZ NOT NULL DEFAULT now(),  -- čas změny (UTC)
  zone    TEXT        NOT NULL,                -- např. 'stul'
  present BOOLEAN     NOT NULL
);

CREATE INDEX IF NOT EXISTS presence_events_zone_ts_idx
  ON presence_events (zone, ts DESC);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'web_reader') THEN
    GRANT SELECT ON presence_events TO web_reader;
  END IF;
END $$;
