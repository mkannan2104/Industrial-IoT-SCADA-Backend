/** Mosquitto dynamic-security control API (https://mosquitto.org/documentation/dynamic-security/). */
export const DYNSEC_TOPIC = '$CONTROL/dynamic-security/v1';
export const DYNSEC_RESPONSE_TOPIC = '$CONTROL/dynamic-security/v1/response';

export interface DynsecCommand {
  command: string;
  correlationData?: string;
  [key: string]: unknown;
}

export interface DynsecResponse {
  command: string;
  correlationData?: string;
  error?: string;
  data?: unknown;
}

export const gatewayRoleName = (gatewayCode: string) => `industrix-gateway-${gatewayCode}`;
