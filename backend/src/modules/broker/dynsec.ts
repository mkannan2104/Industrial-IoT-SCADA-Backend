import { z } from 'zod';

/** Mosquitto dynamic-security control API (https://mosquitto.org/documentation/dynamic-security/). */
export const DYNSEC_TOPIC = '$CONTROL/dynamic-security/v1';
export const DYNSEC_RESPONSE_TOPIC = '$CONTROL/dynamic-security/v1/response';

export interface DynsecCommand {
  command: string;
  correlationData?: string;
  [key: string]: unknown;
}

export const dynsecResponsesSchema = z.object({
  responses: z
    .array(z.object({ command: z.string(), correlationData: z.string().optional(), error: z.string().optional(), data: z.unknown().optional() }))
    .default([]),
});

export type DynsecResponse = z.infer<typeof dynsecResponsesSchema>['responses'][number];

export const gatewayRoleName = (gatewayCode: string) => `industrix-gateway-${gatewayCode}`;
