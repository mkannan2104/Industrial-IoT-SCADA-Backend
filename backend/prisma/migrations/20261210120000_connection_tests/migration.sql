-- CreateEnum
CREATE TYPE "ConnectionTestStatus" AS ENUM ('PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED', 'TIMED_OUT');

-- CreateTable
CREATE TABLE "connection_tests" (
    "id" UUID NOT NULL,
    "plant_id" UUID NOT NULL,
    "gateway_id" UUID NOT NULL,
    "device_id" UUID,
    "protocol" "DeviceProtocol" NOT NULL,
    "config" JSONB NOT NULL DEFAULT '{}',
    "status" "ConnectionTestStatus" NOT NULL DEFAULT 'PENDING',
    "steps" JSONB NOT NULL DEFAULT '[]',
    "summary" VARCHAR(500),
    "error_code" VARCHAR(64),
    "error_message" VARCHAR(500),
    "error_hint" VARCHAR(1000),
    "metrics" JSONB NOT NULL DEFAULT '{}',
    "requested_by_id" UUID,
    "requested_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "accepted_at" TIMESTAMPTZ(3),
    "finished_at" TIMESTAMPTZ(3),
    "expires_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "connection_tests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "connection_tests_device_id_requested_at_idx" ON "connection_tests"("device_id", "requested_at" DESC);

-- CreateIndex
CREATE INDEX "connection_tests_gateway_id_requested_at_idx" ON "connection_tests"("gateway_id", "requested_at" DESC);

-- CreateIndex
CREATE INDEX "connection_tests_status_expires_at_idx" ON "connection_tests"("status", "expires_at");

-- AddForeignKey
ALTER TABLE "connection_tests" ADD CONSTRAINT "connection_tests_gateway_id_plant_id_fkey" FOREIGN KEY ("gateway_id", "plant_id") REFERENCES "gateways"("id", "plant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "connection_tests" ADD CONSTRAINT "connection_tests_device_id_fkey" FOREIGN KEY ("device_id") REFERENCES "devices"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "connection_tests" ADD CONSTRAINT "connection_tests_requested_by_id_fkey" FOREIGN KEY ("requested_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Integrity rules not expressible in the Prisma schema.
ALTER TABLE "connection_tests"
  ADD CONSTRAINT "connection_tests_expiry_after_request" CHECK ("expires_at" > "requested_at"),
  ADD CONSTRAINT "connection_tests_finished_after_request" CHECK ("finished_at" IS NULL OR "finished_at" >= "requested_at"),
  ADD CONSTRAINT "connection_tests_error_code_format" CHECK ("error_code" IS NULL OR "error_code" ~ '^[A-Z][A-Z0-9_]{1,63}$'),
  ADD CONSTRAINT "connection_tests_final_has_finish" CHECK (("status" IN ('SUCCEEDED', 'FAILED', 'TIMED_OUT')) = ("finished_at" IS NOT NULL));
