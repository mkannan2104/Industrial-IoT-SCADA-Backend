import { lookup } from 'node:dns/promises';
import { AgentError, mapSocketError } from './errors.js';
import type { Logger } from './logger.js';
import type { ByteLink } from './modbus/link.js';
import { SerialLink, TcpLink, type SerialLineSettings, type TcpLinkOptions } from './modbus/link.js';
import { createNodeOpcUaConnector } from './opcua/client.js';
import type { OpcUaConnector } from './opcua/types.js';

/** Everything that touches the plant: sockets, serial ports, DNS, OPC UA. Injected so the rest is testable. */
export interface FieldIo {
  tcpLink(options: TcpLinkOptions): ByteLink;
  serialLink(settings: SerialLineSettings): ByteLink;
  /** Resolves a host name (or passes an IP through) to an address. */
  resolveHost(host: string): Promise<string>;
  opcUa: OpcUaConnector;
}

export function createFieldIo(logger: Logger): FieldIo {
  return {
    tcpLink: (options) => new TcpLink(options),
    serialLink: (settings) => new SerialLink(settings),
    async resolveHost(host) {
      try {
        return (await lookup(host)).address;
      } catch (error) {
        throw mapSocketError(error, host);
      }
    },
    opcUa: createNodeOpcUaConnector(logger),
  };
}

export function hostAndPortOfEndpoint(endpointUrl: string): { host: string; port: number } {
  if (!URL.canParse(endpointUrl.replace(/^opc\.tcp:/, 'http:'))) {
    throw new AgentError('CONFIG_INVALID', `Endpoint URL ${endpointUrl} is not valid`);
  }
  const url = new URL(endpointUrl.replace(/^opc\.tcp:/, 'http:'));
  const host = url.hostname.replace(/^\[|\]$/g, '');
  return { host, port: url.port ? Number(url.port) : 4840 };
}
