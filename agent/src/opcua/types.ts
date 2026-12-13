import type { OpcUaConfig } from '@industrix/contracts';

export type OpcUaNodeValue = { ok: true; value: unknown } | { ok: false; status: string };

/** A live OPC UA session. Only the Read service is exposed: there is deliberately no way to write or call methods. */
export interface OpcUaSession {
  read(nodeIds: readonly string[]): Promise<OpcUaNodeValue[]>;
  close(): Promise<void>;
}

export interface OpcUaConnector {
  connect(config: OpcUaConfig, password: string | undefined): Promise<OpcUaSession>;
}
