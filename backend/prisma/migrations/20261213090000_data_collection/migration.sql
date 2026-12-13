-- Data collection modes. The platform collector reads PLATFORM devices directly (no per-device credentials);
-- REMOTE_AGENT devices keep their own MQTT identity and an agent near the equipment.
CREATE TYPE "DataCollection" AS ENUM ('PLATFORM', 'REMOTE_AGENT');
CREATE TYPE "ConnectionTestExecutor" AS ENUM ('COLLECTOR', 'AGENT');

ALTER TABLE "devices"
  ADD COLUMN "collection" "DataCollection" NOT NULL DEFAULT 'PLATFORM',
  ALTER COLUMN "secret_hash" DROP NOT NULL,
  ALTER COLUMN "credentials_issued_at" DROP NOT NULL;

-- Existing devices are read by the platform from now on: their credentials are revoked here, and the backend
-- removes their broker clients and roles at start-up (BrokerProvisioningService reconcile).
UPDATE "devices" SET "collection" = 'PLATFORM', "secret_hash" = NULL, "credentials_issued_at" = NULL;

-- Only remote-agent devices have credentials, and they always have both values.
ALTER TABLE "devices" ADD CONSTRAINT "devices_collection_credentials" CHECK (
  ("collection" = 'REMOTE_AGENT' AND "secret_hash" IS NOT NULL AND "credentials_issued_at" IS NOT NULL)
  OR ("collection" = 'PLATFORM' AND "secret_hash" IS NULL AND "credentials_issued_at" IS NULL)
);
CREATE INDEX "devices_collection_idx" ON "devices"("collection");

-- Connection tests: who ran them; tests of unsaved settings (collector only) have no device.
ALTER TABLE "connection_tests" ADD COLUMN "executed_by" "ConnectionTestExecutor" NOT NULL DEFAULT 'AGENT';
ALTER TABLE "connection_tests" ALTER COLUMN "device_id" DROP NOT NULL;
-- The composite (device_id, plant_id) foreign key stays; it is checked whenever device_id is set (MATCH SIMPLE).
ALTER TABLE "connection_tests" ADD CONSTRAINT "connection_tests_plant_id_fkey"
  FOREIGN KEY ("plant_id") REFERENCES "plants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "connection_tests" ADD CONSTRAINT "connection_tests_agent_has_device" CHECK ("executed_by" = 'COLLECTOR' OR "device_id" IS NOT NULL);
CREATE INDEX "connection_tests_executed_by_status_idx" ON "connection_tests"("executed_by", "status");
