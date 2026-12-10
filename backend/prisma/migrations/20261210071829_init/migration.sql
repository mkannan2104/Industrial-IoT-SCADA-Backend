-- CreateEnum
CREATE TYPE "Role" AS ENUM ('ADMIN', 'OPERATOR');

-- CreateEnum
CREATE TYPE "ConnectivityStatus" AS ENUM ('UNKNOWN', 'ONLINE', 'OFFLINE');

-- CreateEnum
CREATE TYPE "DeviceType" AS ENUM ('PLC', 'ENERGY_METER', 'SENSOR');

-- CreateEnum
CREATE TYPE "DeviceProtocol" AS ENUM ('MQTT', 'MODBUS_TCP', 'MODBUS_RTU', 'OPC_UA');

-- CreateEnum
CREATE TYPE "TagDataType" AS ENUM ('FLOAT', 'INTEGER', 'BOOLEAN');

-- CreateEnum
CREATE TYPE "DataQuality" AS ENUM ('GOOD', 'UNCERTAIN', 'BAD');

-- CreateEnum
CREATE TYPE "ConnectivityEntity" AS ENUM ('GATEWAY', 'DEVICE');

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "email" VARCHAR(254) NOT NULL,
    "password_hash" TEXT NOT NULL,
    "full_name" VARCHAR(120) NOT NULL,
    "role" "Role" NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "last_login_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "refresh_tokens" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "family_id" UUID NOT NULL,
    "token_hash" CHAR(64) NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "revoked_at" TIMESTAMPTZ(3),
    "replaced_by_id" UUID,
    "ip_address" VARCHAR(64),
    "user_agent" VARCHAR(512),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "refresh_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "plants" (
    "id" UUID NOT NULL,
    "code" VARCHAR(64) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "description" VARCHAR(1000),
    "location" VARCHAR(200),
    "timezone" VARCHAR(64) NOT NULL DEFAULT 'UTC',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "plants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "plant_assignments" (
    "user_id" UUID NOT NULL,
    "plant_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "plant_assignments_pkey" PRIMARY KEY ("user_id","plant_id")
);

-- CreateTable
CREATE TABLE "gateways" (
    "id" UUID NOT NULL,
    "plant_id" UUID NOT NULL,
    "code" VARCHAR(64) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "description" VARCHAR(1000),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "status" "ConnectivityStatus" NOT NULL DEFAULT 'UNKNOWN',
    "last_seen_at" TIMESTAMPTZ(3),
    "status_changed_at" TIMESTAMPTZ(3),
    "offline_timeout_seconds" INTEGER,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "reported" JSONB NOT NULL DEFAULT '{}',
    "secret_hash" CHAR(64) NOT NULL,
    "credentials_issued_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "gateways_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "devices" (
    "id" UUID NOT NULL,
    "gateway_id" UUID NOT NULL,
    "plant_id" UUID NOT NULL,
    "code" VARCHAR(64) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "description" VARCHAR(1000),
    "type" "DeviceType" NOT NULL,
    "protocol" "DeviceProtocol" NOT NULL,
    "manufacturer" VARCHAR(120),
    "model" VARCHAR(120),
    "serial_number" VARCHAR(120),
    "protocol_config" JSONB NOT NULL DEFAULT '{}',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "status" "ConnectivityStatus" NOT NULL DEFAULT 'UNKNOWN',
    "last_seen_at" TIMESTAMPTZ(3),
    "status_changed_at" TIMESTAMPTZ(3),
    "offline_timeout_seconds" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "devices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tags" (
    "id" UUID NOT NULL,
    "device_id" UUID NOT NULL,
    "plant_id" UUID NOT NULL,
    "key" VARCHAR(64) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "description" VARCHAR(1000),
    "data_type" "TagDataType" NOT NULL,
    "unit" VARCHAR(32),
    "polling_interval_ms" INTEGER NOT NULL,
    "decimals" SMALLINT,
    "range_min" DOUBLE PRECISION,
    "range_max" DOUBLE PRECISION,
    "alarm_low" DOUBLE PRECISION,
    "warn_low" DOUBLE PRECISION,
    "warn_high" DOUBLE PRECISION,
    "alarm_high" DOUBLE PRECISION,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "tags_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "telemetry_readings" (
    "tag_id" UUID NOT NULL,
    "time" TIMESTAMPTZ(3) NOT NULL,
    "value" DOUBLE PRECISION NOT NULL,
    "quality" "DataQuality" NOT NULL,
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "telemetry_readings_pkey" PRIMARY KEY ("tag_id","time")
);

-- CreateTable
CREATE TABLE "tag_latest_values" (
    "tag_id" UUID NOT NULL,
    "time" TIMESTAMPTZ(3) NOT NULL,
    "value" DOUBLE PRECISION NOT NULL,
    "quality" "DataQuality" NOT NULL,
    "received_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "tag_latest_values_pkey" PRIMARY KEY ("tag_id")
);

-- CreateTable
CREATE TABLE "connectivity_events" (
    "id" UUID NOT NULL,
    "entity_type" "ConnectivityEntity" NOT NULL,
    "plant_id" UUID NOT NULL,
    "gateway_id" UUID NOT NULL,
    "device_id" UUID,
    "from_status" "ConnectivityStatus" NOT NULL,
    "to_status" "ConnectivityStatus" NOT NULL,
    "reason" VARCHAR(64) NOT NULL,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "connectivity_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" UUID NOT NULL,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actor_id" UUID,
    "actor_label" VARCHAR(254),
    "action" VARCHAR(64) NOT NULL,
    "entity_type" VARCHAR(32) NOT NULL,
    "entity_id" UUID,
    "plant_id" UUID,
    "ip_address" VARCHAR(64),
    "user_agent" VARCHAR(512),
    "details" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "refresh_tokens_token_hash_key" ON "refresh_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "refresh_tokens_user_id_idx" ON "refresh_tokens"("user_id");

-- CreateIndex
CREATE INDEX "refresh_tokens_family_id_idx" ON "refresh_tokens"("family_id");

-- CreateIndex
CREATE INDEX "refresh_tokens_expires_at_idx" ON "refresh_tokens"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "plants_code_key" ON "plants"("code");

-- CreateIndex
CREATE INDEX "plant_assignments_plant_id_idx" ON "plant_assignments"("plant_id");

-- CreateIndex
CREATE UNIQUE INDEX "gateways_code_key" ON "gateways"("code");

-- CreateIndex
CREATE INDEX "gateways_plant_id_idx" ON "gateways"("plant_id");

-- CreateIndex
CREATE INDEX "gateways_status_is_active_idx" ON "gateways"("status", "is_active");

-- CreateIndex
CREATE UNIQUE INDEX "gateways_id_plant_id_key" ON "gateways"("id", "plant_id");

-- CreateIndex
CREATE INDEX "devices_plant_id_idx" ON "devices"("plant_id");

-- CreateIndex
CREATE INDEX "devices_status_is_active_idx" ON "devices"("status", "is_active");

-- CreateIndex
CREATE UNIQUE INDEX "devices_gateway_id_code_key" ON "devices"("gateway_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "devices_id_plant_id_key" ON "devices"("id", "plant_id");

-- CreateIndex
CREATE INDEX "tags_plant_id_idx" ON "tags"("plant_id");

-- CreateIndex
CREATE UNIQUE INDEX "tags_device_id_key_key" ON "tags"("device_id", "key");

-- CreateIndex
CREATE INDEX "telemetry_readings_time_idx" ON "telemetry_readings"("time" DESC);

-- CreateIndex
CREATE INDEX "connectivity_events_plant_id_occurred_at_idx" ON "connectivity_events"("plant_id", "occurred_at" DESC);

-- CreateIndex
CREATE INDEX "connectivity_events_gateway_id_occurred_at_idx" ON "connectivity_events"("gateway_id", "occurred_at" DESC);

-- CreateIndex
CREATE INDEX "connectivity_events_device_id_occurred_at_idx" ON "connectivity_events"("device_id", "occurred_at" DESC);

-- CreateIndex
CREATE INDEX "audit_logs_occurred_at_idx" ON "audit_logs"("occurred_at" DESC);

-- CreateIndex
CREATE INDEX "audit_logs_entity_type_entity_id_idx" ON "audit_logs"("entity_type", "entity_id");

-- CreateIndex
CREATE INDEX "audit_logs_actor_id_idx" ON "audit_logs"("actor_id");

-- CreateIndex
CREATE INDEX "audit_logs_plant_id_occurred_at_idx" ON "audit_logs"("plant_id", "occurred_at" DESC);

-- CreateIndex
CREATE INDEX "audit_logs_action_idx" ON "audit_logs"("action");

-- AddForeignKey
ALTER TABLE "refresh_tokens" ADD CONSTRAINT "refresh_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "plant_assignments" ADD CONSTRAINT "plant_assignments_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "plant_assignments" ADD CONSTRAINT "plant_assignments_plant_id_fkey" FOREIGN KEY ("plant_id") REFERENCES "plants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gateways" ADD CONSTRAINT "gateways_plant_id_fkey" FOREIGN KEY ("plant_id") REFERENCES "plants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "devices" ADD CONSTRAINT "devices_gateway_id_plant_id_fkey" FOREIGN KEY ("gateway_id", "plant_id") REFERENCES "gateways"("id", "plant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "devices" ADD CONSTRAINT "devices_plant_id_fkey" FOREIGN KEY ("plant_id") REFERENCES "plants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tags" ADD CONSTRAINT "tags_device_id_plant_id_fkey" FOREIGN KEY ("device_id", "plant_id") REFERENCES "devices"("id", "plant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tags" ADD CONSTRAINT "tags_plant_id_fkey" FOREIGN KEY ("plant_id") REFERENCES "plants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "telemetry_readings" ADD CONSTRAINT "telemetry_readings_tag_id_fkey" FOREIGN KEY ("tag_id") REFERENCES "tags"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tag_latest_values" ADD CONSTRAINT "tag_latest_values_tag_id_fkey" FOREIGN KEY ("tag_id") REFERENCES "tags"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
