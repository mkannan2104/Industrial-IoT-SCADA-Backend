import { pino, type Logger } from 'pino';

export type { Logger };

/** Structured JSON logs on stdout. Credentials are redacted wherever they could appear in a log object. */
export function createLogger(level: string): Logger {
  return pino({
    level,
    base: { service: 'industrix-agent' },
    redact: {
      paths: ['secret', 'password', 'deviceSecret', 'authorization', 'headers.authorization', '*.secret', '*.password', '*.authorization'],
      censor: '[redacted]',
    },
  });
}

export function silentLogger(): Logger {
  return pino({ level: 'silent' });
}
