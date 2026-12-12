-- Where each tag's value comes from on the device (validated against the device protocol by the API),
-- and the read-only probe a connection test sent to the gateway.

-- AlterTable
ALTER TABLE "tags" ADD COLUMN     "source" JSONB;

-- AlterTable
ALTER TABLE "connection_tests" ADD COLUMN     "probe" JSONB NOT NULL DEFAULT '{}';

-- A source, when present, is a JSON object (its fields are validated by the API per protocol).
ALTER TABLE "tags" ADD CONSTRAINT "tags_source_object_chk" CHECK ("source" IS NULL OR jsonb_typeof("source") = 'object');
