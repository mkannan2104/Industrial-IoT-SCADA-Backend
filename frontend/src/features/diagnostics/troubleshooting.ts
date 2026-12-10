import { DIAGNOSTIC_ERROR_CODES } from '@industrix/contracts';

/**
 * Field troubleshooting for the failure codes gateways report. Codes the console does not know are shown with
 * the gateway's own message and hint only.
 */
export const TROUBLESHOOTING: Record<string, string[]> = {
  // Set by the platform when the gateway does not answer in time.
  GATEWAY_NO_ACK: [
    'The gateway never acknowledged the request. Check that it is online and connected to the broker.',
    'Gateway firmware without connection-test support ignores the request; update the firmware.',
  ],
  GATEWAY_TIMEOUT: [
    'The gateway started the test but did not report a result before the deadline.',
    'A very long response timeout or a gateway restart during the test can cause this; check the gateway log and run again.',
  ],
  DELIVERY_FAILED: ['The request could not be delivered to the gateway through the broker. Check the broker and the gateway connection, then run again.'],
  CONFIG_INVALID: ['Review the protocol settings; the gateway could not use them as given.'],
  PROTOCOL_UNSUPPORTED: ['Update the gateway firmware to a version that supports connection tests for this protocol.'],
  REQUEST_EXPIRED: [
    'The request was delayed before reaching the gateway. Check the gateway clock (NTP) and its broker connection, then run again.',
  ],
  GATEWAY_BUSY: ['The gateway is already running a test. Wait for it to finish, then run again.'],
  SERIAL_PORT_NOT_FOUND: [
    'Check that the USB-RS485 adapter is plugged into the gateway and recognised (e.g. ls /dev/ttyUSB* /dev/serial/by-id).',
    'Prefer a /dev/serial/by-id/… path: ttyUSB numbers can change after a reboot or replug.',
    'On Windows gateways, check the COM port number in Device Manager.',
  ],
  SERIAL_PORT_BUSY: ['Another process holds the serial port (a second polling service or a terminal session). Stop it and run again.'],
  SERIAL_PORT_ACCESS_DENIED: ['Give the gateway service user access to the port (on Linux, membership of the dialout group).'],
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
    'Check the IP address, and that the gateway has a route to the device subnet/VLAN.',
    'Check the device network cable and link LEDs.',
  ],
  DNS_FAILURE: ['The gateway cannot resolve the host name. Use the IP address or fix the gateway DNS settings.'],
  TCP_CONNECT_REFUSED: [
    'The host is reachable but nothing accepts connections on that port. Check the port (502 for Modbus TCP, 4840 for OPC UA).',
    'Check that the protocol server is enabled on the device and that no firewall blocks the gateway.',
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
    'For Sign or Sign and encrypt, the server must trust the gateway application certificate.',
  ],
  OPCUA_AUTH_FAILED: [
    'Check the user name and that the server allows user-name logins with this security policy.',
    'The password is configured on the gateway; check it there.',
  ],
  OPCUA_SERVER_NOT_RUNNING: ['The server is starting, suspended or faulted. Check the server state on the device.'],
};

const PLATFORM_ERROR_CODES: Record<string, string> = {
  GATEWAY_NO_ACK: 'The gateway did not acknowledge the request',
  GATEWAY_TIMEOUT: 'The gateway did not report a result before the deadline',
  DELIVERY_FAILED: 'The request could not be delivered to the gateway',
};

/** Short description of a failure code, or null for codes the console does not know. */
export function errorDescription(code: string): string | null {
  return (DIAGNOSTIC_ERROR_CODES as Record<string, string>)[code] ?? PLATFORM_ERROR_CODES[code] ?? null;
}
