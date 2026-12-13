import type { DiagnosticErrorCode } from '@industrix/contracts';

/** Codes the agent uses beyond the contract's well-known set; the console shows unknown codes verbatim. */
export type AgentErrorCode = DiagnosticErrorCode | 'SERIAL_OPEN_FAILED' | 'LINK_CLOSED' | 'LINK_BACKOFF' | 'OPCUA_READ_FAILED' | 'UNEXPECTED';

/** Failure on the field side (equipment, serial line, network) with a stable machine-readable code. */
export class AgentError extends Error {
  readonly code: AgentErrorCode;

  constructor(code: AgentErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'AgentError';
    this.code = code;
  }
}

/** Troubleshooting hint shown next to a failed connection test. */
export const ERROR_HINTS: Partial<Record<AgentErrorCode, string>> = {
  CONFIG_INVALID: 'Open the device in the console and complete its protocol settings.',
  PROTOCOL_UNSUPPORTED: 'This agent reads Modbus (RTU, TCP, RS-232, Ethernet) and OPC UA devices only.',
  SERIAL_PORT_NOT_FOUND: 'Check the serial port path in the device settings and that the adapter is plugged into the agent machine (ls /dev/tty*). In Docker, map it with --device.',
  SERIAL_PORT_BUSY: 'Another program holds the port. Stop it (or a second agent) and retry.',
  SERIAL_PORT_ACCESS_DENIED: 'Add the agent user to the dialout group (or run the container with --group-add dialout) and make the device node readable.',
  SERIAL_CONFIG_FAILED: 'The driver rejected the baud rate, data bits, parity or stop bits. Check them against the equipment.',
  SERIAL_OPEN_FAILED: 'The serial port could not be opened. See the message for the operating system error.',
  RS485_NO_RESPONSE: 'Check wiring (A/B swapped?), termination, baud rate/parity/stop bits and the slave address.',
  RS485_CRC_ERROR: 'Frames arrive corrupted: check cable length, shielding, termination and matching baud rate/parity.',
  RS485_WRONG_SLAVE: 'A different slave answered: check the slave address and that no other device shares it on the bus.',
  HOST_UNREACHABLE: 'Check the IP address, network route and firewall between the agent and the device.',
  DNS_FAILURE: 'Check the host name, or use the device IP address.',
  TCP_CONNECT_REFUSED: 'Nothing listens on that port: check the port, that the Modbus TCP/OPC UA service is enabled and the connection limit is not exhausted.',
  TCP_TIMEOUT: 'The device did not answer in time: check the address, firewall and the timeout setting.',
  MODBUS_EXCEPTION: 'The device rejected the request: check register type, address and quantity against its register map.',
  MODBUS_INVALID_RESPONSE: 'The reply is not valid Modbus: check the unit ID, port and that the device speaks Modbus on it.',
  OPCUA_HANDSHAKE_FAILED: 'Check the endpoint URL and that the OPC UA server is running.',
  OPCUA_SECURITY_MISMATCH: 'Use a security mode/policy the server offers (see its endpoint list). For Sign/SignAndEncrypt the server must trust the agent certificate and the agent must trust the server certificate (see docs/AGENT.md, OPC UA security).',
  OPCUA_AUTH_FAILED: 'Check the user name and the password in INDUSTRIX_OPCUA_PASSWORD on the agent.',
  OPCUA_SERVER_NOT_RUNNING: 'The server is up but not in the Running state; check the server.',
};

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function errorCode(error: unknown): AgentErrorCode {
  return error instanceof AgentError ? error.code : 'UNEXPECTED';
}

interface NodeErrorLike {
  code?: unknown;
  message?: unknown;
}

function nodeErrorParts(error: unknown): { code: string; message: string } {
  const e: NodeErrorLike = typeof error === 'object' && error !== null ? error : {};
  return { code: typeof e.code === 'string' ? e.code : '', message: typeof e.message === 'string' ? e.message : String(error) };
}

/** Maps a socket error to the well-known diagnostic codes. */
export function mapSocketError(error: unknown, target: string): AgentError {
  if (error instanceof AgentError) return error;
  const { code, message } = nodeErrorParts(error);
  switch (code) {
    case 'ECONNREFUSED':
      return new AgentError('TCP_CONNECT_REFUSED', `Connection to ${target} refused`, { cause: error });
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
    case 'EAI_NODATA':
    case 'EAI_NONAME':
      return new AgentError('DNS_FAILURE', `Host name of ${target} could not be resolved`, { cause: error });
    case 'EHOSTUNREACH':
    case 'ENETUNREACH':
    case 'EHOSTDOWN':
    case 'ENETDOWN':
      return new AgentError('HOST_UNREACHABLE', `${target} is unreachable (${code})`, { cause: error });
    case 'ETIMEDOUT':
      return new AgentError('TCP_TIMEOUT', `Connection to ${target} timed out`, { cause: error });
    default:
      return new AgentError('HOST_UNREACHABLE', `Connection to ${target} failed${code ? ` (${code})` : ''}: ${message}`, { cause: error });
  }
}

/** Maps a serial port open error (serialport / OS) to the well-known diagnostic codes. */
export function mapSerialOpenError(error: unknown, path: string): AgentError {
  if (error instanceof AgentError) return error;
  const { code, message } = nodeErrorParts(error);
  const text = `${code} ${message}`;
  if (/ENOENT|No such file|File not found|cannot find/i.test(text)) {
    return new AgentError('SERIAL_PORT_NOT_FOUND', `Serial port ${path} does not exist`, { cause: error });
  }
  if (/EACCES|EPERM|Permission denied|Access denied/i.test(text)) {
    return new AgentError('SERIAL_PORT_ACCESS_DENIED', `No permission to open ${path}`, { cause: error });
  }
  if (/EBUSY|EAGAIN|Resource temporarily unavailable|Resource busy|Cannot lock port|in use/i.test(text)) {
    return new AgentError('SERIAL_PORT_BUSY', `${path} is in use by another process`, { cause: error });
  }
  if (/Invalid|Unsupported|baud|setting|EINVAL/i.test(text)) {
    return new AgentError('SERIAL_CONFIG_FAILED', `Port ${path} rejected the line settings: ${message}`, { cause: error });
  }
  return new AgentError('SERIAL_OPEN_FAILED', `Could not open ${path}: ${message}`, { cause: error });
}

export function withTimeout<T>(promise: Promise<T>, ms: number, onTimeout: () => AgentError): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(onTimeout()), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}
