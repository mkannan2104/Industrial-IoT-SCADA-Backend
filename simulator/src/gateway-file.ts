import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { z } from 'zod';
import { codeSchema } from '@industrix/contracts';

/**
 * Local file written by demo setup and read by the simulator. Contains the gateway secret, so it is
 * created with owner-only permissions and is ignored by git (simulator/.demo/).
 */
export const DEFAULT_GATEWAY_FILE = resolve(import.meta.dirname, '../.demo/gateway.json');

export const gatewayFileSchema = z.object({
  plantCode: codeSchema,
  gatewayCode: codeSchema,
  username: z.string().min(1),
  password: z.string().min(1),
  devices: z.array(z.object({ code: codeSchema, tags: z.array(z.string().min(1)).min(1) })).min(1),
  issuedAt: z.string(),
});
export type GatewayFile = z.infer<typeof gatewayFileSchema>;

export function readGatewayFile(path: string = DEFAULT_GATEWAY_FILE): GatewayFile {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (err) {
    throw new Error(`Cannot read ${path}. Run "npm run demo:setup" first.`, { cause: err });
  }
  const parsed = gatewayFileSchema.safeParse(JSON.parse(raw));
  if (!parsed.success) throw new Error(`Invalid gateway file ${path}: ${z.prettifyError(parsed.error)}`);
  return parsed.data;
}

export function writeGatewayFile(data: GatewayFile, path: string = DEFAULT_GATEWAY_FILE): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, `${JSON.stringify(gatewayFileSchema.parse(data), null, 2)}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
}
