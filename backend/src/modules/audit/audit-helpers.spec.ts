import { describe, expect, it } from 'vitest';
import { diffFields, redactSecrets } from './audit.service.js';

describe('audit helpers', () => {
  it('redacts secret-looking keys at any depth', () => {
    expect(redactSecrets({ name: 'gw', password: 'x', nested: { apiToken: 'y', list: [{ secret: 'z', ok: 1 }] } })).toEqual({
      name: 'gw',
      password: '[REDACTED]',
      nested: { apiToken: '[REDACTED]', list: [{ secret: '[REDACTED]', ok: 1 }] },
    });
  });

  it('reports only changed fields', () => {
    expect(diffFields({ name: 'A', timezone: 'UTC', location: null }, { name: 'B', timezone: 'UTC', location: undefined })).toEqual({
      name: { from: 'A', to: 'B' },
    });
  });
});
