-- TimescaleDB conversion of telemetry_readings with a plain-PostgreSQL fallback, plus CHECK
-- constraints that the Prisma schema language cannot express.
--
-- Fallback: when the timescaledb extension is not installed on the server, telemetry_readings stays
-- a regular table. It keeps the (tag_id, time) primary key and the time index, and every query in
-- the application uses standard SQL (date_bin instead of time_bucket), so behaviour is identical;
-- only large-volume performance and future retention/compression policies differ.

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'timescaledb') THEN
    CREATE EXTENSION IF NOT EXISTS timescaledb;
    -- Default indexes are disabled: the primary key (tag_id, time) and the Prisma-managed
    -- time index already cover per-tag range scans and global recency queries.
    PERFORM create_hypertable(
      'telemetry_readings',
      by_range('time', INTERVAL '1 day'),
      create_default_indexes => false,
      if_not_exists => true
    );
    RAISE NOTICE 'telemetry_readings converted to a TimescaleDB hypertable';
  ELSE
    RAISE NOTICE 'TimescaleDB is not available: telemetry_readings remains a regular table';
  END IF;
END
$$;

ALTER TABLE users
  ADD CONSTRAINT users_email_lowercase CHECK (email = lower(email));

ALTER TABLE plants
  ADD CONSTRAINT plants_code_format CHECK (code ~ '^[A-Za-z0-9][A-Za-z0-9_-]{1,63}$');

ALTER TABLE gateways
  ADD CONSTRAINT gateways_code_format CHECK (code ~ '^[A-Za-z0-9][A-Za-z0-9_-]{1,63}$'),
  ADD CONSTRAINT gateways_offline_timeout_range CHECK (offline_timeout_seconds IS NULL OR offline_timeout_seconds BETWEEN 10 AND 86400);

ALTER TABLE devices
  ADD CONSTRAINT devices_code_format CHECK (code ~ '^[A-Za-z0-9][A-Za-z0-9_-]{1,63}$'),
  ADD CONSTRAINT devices_offline_timeout_range CHECK (offline_timeout_seconds IS NULL OR offline_timeout_seconds BETWEEN 10 AND 86400);

ALTER TABLE tags
  ADD CONSTRAINT tags_key_format CHECK (key ~ '^[A-Za-z0-9][A-Za-z0-9_-]{1,63}$'),
  ADD CONSTRAINT tags_polling_interval_range CHECK (polling_interval_ms BETWEEN 100 AND 3600000),
  ADD CONSTRAINT tags_range_order CHECK (range_min IS NULL OR range_max IS NULL OR range_min < range_max);

ALTER TABLE telemetry_readings
  ADD CONSTRAINT telemetry_readings_value_finite CHECK (value <> 'NaN'::float8 AND value <> 'Infinity'::float8 AND value <> '-Infinity'::float8);
