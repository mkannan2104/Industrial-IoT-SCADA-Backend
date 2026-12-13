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

export const deviceRoleName = (deviceCode: string) => `industrix-device-${deviceCode}`;

/** Role of the backend service account that allows it to send connection-test requests and configuration notices to devices. */
export const SERVICE_ROLE = 'industrix-service';

/** Role of the platform collector's service account (publishes PLATFORM device data on its own namespace only). */
export const COLLECTOR_ROLE = 'industrix-collector';

export interface DynsecAcl {
  acltype: 'publishClientSend' | 'publishClientReceive' | 'subscribePattern' | 'subscribeLiteral' | 'unsubscribePattern';
  topic: string;
  priority: number;
  allow: boolean;
}

export const getRoleDataSchema = z.object({
  role: z.object({
    rolename: z.string(),
    acls: z.array(z.object({ acltype: z.string(), topic: z.string(), priority: z.number().optional(), allow: z.boolean() })).default([]),
  }),
});
export const getClientDataSchema = z.object({
  client: z.object({ username: z.string(), roles: z.array(z.object({ rolename: z.string(), priority: z.number().optional() })).default([]) }),
});

export const listClientsDataSchema = z.object({ clients: z.array(z.union([z.string(), z.object({ username: z.string() })])).default([]) });
export const listRolesDataSchema = z.object({ roles: z.array(z.union([z.string(), z.object({ rolename: z.string() })])).default([]) });
