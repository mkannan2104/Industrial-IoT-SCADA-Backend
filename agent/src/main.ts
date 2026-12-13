import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import { Agent } from './agent.js';
import { systemClock } from './clock.js';
import { EnvError, loadDotEnv, parseAgentConfig } from './env.js';
import { createFieldIo } from './field-io.js';
import { createLogger } from './logger.js';
import { connectMqtt } from './mqtt/port.js';

function readVersion(): string {
  const manifest = JSON.parse(readFileSync(resolve(import.meta.dirname, '../package.json'), 'utf8')) as unknown;
  return z.object({ version: z.string() }).parse(manifest).version;
}

async function main(): Promise<number> {
  loadDotEnv([process.cwd(), resolve(import.meta.dirname, '../..')]);
  let config;
  try {
    config = parseAgentConfig(process.env);
  } catch (error) {
    process.stderr.write(`${error instanceof EnvError ? error.message : String(error)}\nSee docs/AGENT.md for the settings.\n`);
    return 2;
  }
  const logger = createLogger(config.logLevel);
  const agent = new Agent({
    config,
    logger,
    clock: systemClock,
    fetch: (input, init) => fetch(input, init),
    io: createFieldIo(logger),
    connectMqtt,
    version: readVersion(),
  });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => agent.requestShutdown(signal));
  }
  process.on('unhandledRejection', (reason) => {
    logger.fatal({ err: reason instanceof Error ? reason.message : String(reason) }, 'unhandled promise rejection');
    agent.requestShutdown('unhandled rejection', 1);
  });
  process.on('uncaughtException', (error) => {
    logger.fatal({ err: error.message }, 'uncaught exception');
    agent.requestShutdown('uncaught exception', 1);
  });
  return agent.run();
}

main().then(
  (code) => {
    process.exitCode = code;
    // Safety net: serial ports or sockets must not keep a finished agent alive.
    setTimeout(() => process.exit(code), 5000).unref();
  },
  (error: unknown) => {
    process.stderr.write(`Fatal: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  },
);
