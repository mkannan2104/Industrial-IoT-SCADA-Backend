#!/bin/sh
# Initialises the dynamic-security store on first start and keeps the backend
# service account password in sync with the environment on every start.
set -eu

: "${MQTT_SERVICE_USERNAME:?MQTT_SERVICE_USERNAME is required}"
: "${MQTT_SERVICE_PASSWORD:?MQTT_SERVICE_PASSWORD is required}"

DYNSEC_FILE=/mosquitto/data/dynamic-security.json

if [ ! -f "$DYNSEC_FILE" ]; then
  echo "Initialising dynamic security store for service account '$MQTT_SERVICE_USERNAME'"
  mosquitto_ctrl dynsec init "$DYNSEC_FILE" "$MQTT_SERVICE_USERNAME" "$MQTT_SERVICE_PASSWORD" > /dev/null
else
  mosquitto_ctrl -f "$DYNSEC_FILE" dynsec setClientPassword "$MQTT_SERVICE_USERNAME" "$MQTT_SERVICE_PASSWORD" > /dev/null
fi
chown -R mosquitto:mosquitto /mosquitto/data
chmod 600 "$DYNSEC_FILE"

exec /usr/sbin/mosquitto -c /mosquitto/config/mosquitto.conf
