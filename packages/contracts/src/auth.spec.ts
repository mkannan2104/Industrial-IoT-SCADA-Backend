import { describe, expect, it } from 'vitest';
import { changePasswordSchema, loginSchema, passwordSchema } from './auth.js';

describe('auth contracts', () => {
  it('normalises the email before validating it', () => {
    expect(loginSchema.parse({ email: '  Admin@Plant.Example ', password: 'x' }).email).toBe('admin@plant.example');
    expect(loginSchema.safeParse({ email: 'not an email', password: 'x' }).success).toBe(false);
  });

  it('enforces password strength', () => {
    expect(passwordSchema.safeParse('Short1A').success).toBe(false);
    expect(passwordSchema.safeParse('alllowercase123').success).toBe(false);
    expect(passwordSchema.safeParse('Sufficient-Pass-1').success).toBe(true);
  });

  it('requires the new password to differ', () => {
    const same = changePasswordSchema.safeParse({ currentPassword: 'Same-Password-1', newPassword: 'Same-Password-1' });
    expect(same.success).toBe(false);
  });
});
