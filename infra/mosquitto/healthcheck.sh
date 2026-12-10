#!/bin/sh
# Healthy when the broker accepts an authenticated connection and serves $SYS.
exec mosquitto_sub -h 127.0.0.1 -p 1883 -u "$MQTT_SERVICE_USERNAME" -P "$MQTT_SERVICE_PASSWORD" \
  -t '$SYS/broker/version' -C 1 -W 3 > /dev/null
