-- Gateways are removed: every device is its own MQTT client (code = MQTT username) and belongs to a plant.
-- Gateway-scoped data cannot be mapped onto devices automatically, so the migration refuses to run while
-- gateways or devices exist. Remove them first (or start from an empty database).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM gateways) OR EXISTS (SELECT 1 FROM devices) THEN
    RAISE EXCEPTION 'Cannot migrate: gateways or devices exist. Delete them first; their credentials cannot be converted.';
  END IF;
END
$$;

-- History rows of removed entities.
DELETE FROM connection_tests;
DELETE FROM connectivity_events;

-- Drop gateway relations.
ALTER TABLE "connection_tests" DROP CONSTRAINT "connection_tests_gateway_id_plant_id_fkey";
ALTER TABLE "connection_tests" DROP CONSTRAINT "connection_tests_device_id_fkey";
ALTER TABLE "devices" DROP CONSTRAINT "devices_gateway_id_plant_id_fkey";
DROP INDEX "connection_tests_gateway_id_requested_at_idx";
DROP INDEX "connectivity_events_gateway_id_occurred_at_idx";
DROP INDEX "devices_gateway_id_code_key";

-- Devices take over the gateway's identity.
ALTER TABLE "devices" DROP COLUMN "gateway_id";
ALTER TABLE "devices"
  ADD COLUMN "metadata" JSONB NOT NULL DEFAULT '{}',
  ADD COLUMN "reported" JSONB NOT NULL DEFAULT '{}',
  ADD COLUMN "secret_hash" CHAR(64) NOT NULL,
  ADD COLUMN "credentials_issued_at" TIMESTAMPTZ(3) NOT NULL;
CREATE UNIQUE INDEX "devices_code_key" ON "devices"("code");

-- Connection tests belong to a saved device.
ALTER TABLE "connection_tests" DROP COLUMN "gateway_id";
ALTER TABLE "connection_tests" ALTER COLUMN "device_id" SET NOT NULL;
ALTER TABLE "connection_tests" ADD CONSTRAINT "connection_tests_device_id_plant_id_fkey"
  FOREIGN KEY ("device_id", "plant_id") REFERENCES "devices"("id", "plant_id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "connectivity_events" DROP COLUMN "gateway_id";
ALTER TABLE "connectivity_events" ALTER COLUMN "device_id" SET NOT NULL;

-- Connectivity events only describe devices now.
ALTER TYPE "ConnectivityEntity" RENAME TO "ConnectivityEntity_old";
CREATE TYPE "ConnectivityEntity" AS ENUM ('DEVICE');
ALTER TABLE "connectivity_events" ALTER COLUMN "entity_type" TYPE "ConnectivityEntity" USING ('DEVICE'::"ConnectivityEntity");
DROP TYPE "ConnectivityEntity_old";

-- New communication protocols.
ALTER TYPE "DeviceProtocol" ADD VALUE IF NOT EXISTS 'RS232';
ALTER TYPE "DeviceProtocol" ADD VALUE IF NOT EXISTS 'ETHERNET';

DROP TABLE "gateways";
