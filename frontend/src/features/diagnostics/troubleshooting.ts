import { DIAGNOSTIC_ERROR_CODES } from '@industrix/contracts';

/**
 * Field troubleshooting for the failure codes the platform collector and remote agents report. Codes the console
 * does not know are shown with the reported message and hint only.
 */
export const TROUBLESHOOTING: Record<string, string[]> = {
  // Set by the platform when the collector does not answer in time (devices with platform collection, unsaved settings).
  COLLECTOR_NO_ACK: [
    'The platform collector never acknowledged the request. Check that it is running (docker compose ps collector) and connected to the broker.',
    'Restart it with docker compose up -d collector and check its log (docker compose logs collector), then run again.',
  ],
  COLLECTOR_TIMEOUT: [
    'The platform collector started the test but did not report a result before the deadline.',
    'A very long response timeout or a collector restart during the test can cause this; check the collector log (docker compose logs collector) and run again.',
  ],
  COLLECTOR_BUSY: ['The platform collector is already running as many tests as it allows. Wait a few seconds, then run again.'],
  // Set by the platform when a remote agent does not answer in time.
  DEVICE_NO_ACK: [
    'The remote agent never acknowledged the request. Check that it is running and connected to the broker.',
    'Start the agent with the credentials shown when the device was switched to Remote agent (rotate the credentials if they are lost).',
    'Agent versions without connection-test support ignore the request; update the agent.',
  ],
  DEVICE_TIMEOUT: [
    'The remote agent started the test but did not report a result before the deadline.',
    'A very long response timeout or an agent restart during the test can cause this; check the agent log and run again.',
  ],
  DELIVERY_FAILED: ['The request could not be delivered through the broker. Check the broker and the collector or agent connection, then run again.'],
  CONFIG_INVALID: ['Review the protocol settings; they could not be used as given.'],
  PROTOCOL_UNSUPPORTED: ['Update the collector or remote agent to a version that supports connection tests for this protocol.'],
  REQUEST_EXPIRED: [
    'The request was delayed before it was executed. Check the clock (NTP) of the collector or agent machine and its broker connection, then run again.',
  ],
  DEVICE_BUSY: ['The remote agent is already running a test. Wait for it to finish, then run again.'],
  SERIAL_PORT_NOT_FOUND: [
    'Check that the USB-RS485 adapter is plugged into the machine that runs the test (the server for platform collection, the agent machine for a remote agent) and recognised (e.g. ls /dev/ttyUSB* /dev/serial/by-id).',
    'Prefer a /dev/serial/by-id/… path: ttyUSB numbers can change after a reboot or replug.',
    'For platform collection the port must also be passed through to the collector container. On Windows agents, check the COM port number in Device Manager.',
  ],
  SERIAL_PORT_BUSY: ['Another process holds the serial port (a second polling service or a terminal session). Stop it and run again.'],
  SERIAL_PORT_ACCESS_DENIED: ['Give the collector or agent service user access to the port (on Linux, membership of the dialout group).'],
  SERIAL_CONFIG_FAILED: ['The adapter rejected the line settings. Check that it supports this baud rate and parity combination.'],
  RS485_NO_RESPONSE: [
    'Check A/B (D+/D−) wiring polarity; swapped A and B lines are the most common cause.',
    'Fit 120 Ω termination resistors at both ends of the bus only, and check that the bus has biasing.',
    'Confirm the slave ID matches the address set on the device.',
    'Baud rate, parity, data bits and stop bits must match the device exactly.',
    'Check that the device is powered and the common/shield conductor is connected.',
  ],
  RS485_CRC_ERROR: [
    'Corrupted frames usually mean a baud rate or parity mismatch with another device on the bus.',
    'Check termination at both ends, biasing, cable length and routing away from power cables.',
    'Ground the cable shield at one end only.',
  ],
  RS485_WRONG_SLAVE: ['Another device answered: two devices probably share the same slave ID. Give each device a unique address.'],
  HOST_UNREACHABLE: [
    'Check the IP address, and that the server (platform collection) or the agent machine has a route to the device subnet/VLAN.',
    'Check the device network cable and link LEDs.',
  ],
  DNS_FAILURE: ['The host name cannot be resolved. Use the IP address or fix the DNS settings of the collector or agent machine.'],
  TCP_CONNECT_REFUSED: [
    'The host is reachable but nothing accepts connections on that port. Check the port (502 for Modbus TCP, 4840 for OPC UA).',
    'Check that the protocol server is enabled on the device and that no firewall blocks the collector or agent.',
  ],
  TCP_TIMEOUT: [
    'A firewall may be dropping packets, or the device is on another subnet/VLAN.',
    'For slow devices or links, increase the response timeout.',
  ],
  MODBUS_EXCEPTION: [
    'The device is reachable and answered, so the line and addressing work.',
    'The exception usually means the probed register or function is not supported by this device.',
  ],
  MODBUS_INVALID_RESPONSE: [
    'Something answered that does not speak Modbus on this port, or a TCP-to-RTU converter is using a different unit ID.',
  ],
  OPCUA_HANDSHAKE_FAILED: ['Check that the endpoint URL points at an OPC UA server (host, port and path).'],
  OPCUA_SECURITY_MISMATCH: [
    'Choose a security mode and policy that the server offers (see the endpoints step).',
    'For Sign or Sign and encrypt, the server must trust the application certificate of the collector or agent.',
  ],
  OPCUA_AUTH_FAILED: [
    'Check the user name and that the server allows user-name logins with this security policy.',
    'The password is never stored in the platform; check it where it is configured (collector or agent).',
  ],
  OPCUA_SERVER_NOT_RUNNING: ['The server is starting, suspended or faulted. Check the server state on the device.'],
};

const PLATFORM_ERROR_CODES: Record<string, string> = {
  COLLECTOR_NO_ACK: 'The platform collector did not acknowledge the request',
  COLLECTOR_TIMEOUT: 'The platform collector did not report a result before the deadline',
  DEVICE_NO_ACK: 'The remote agent did not acknowledge the request',
  DEVICE_TIMEOUT: 'The remote agent did not report a result before the deadline',
  DELIVERY_FAILED: 'The test request could not be delivered',
};

/** Shown when a test cannot start because the platform collector is not running. */
export const COLLECTOR_OFFLINE_GUIDANCE =
  'The platform collector is not running. It is the service that connects to your equipment; start it (docker compose up -d collector) and try again.';

/** Short description of a failure code, or null for codes the console does not know. */
export function errorDescription(code: string): string | null {
  return (DIAGNOSTIC_ERROR_CODES as Record<string, string>)[code] ?? PLATFORM_ERROR_CODES[code] ?? null;
}
