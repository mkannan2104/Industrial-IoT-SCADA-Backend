import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api-error';
import { LoginForm } from './login-form';

async function fill(email: string, password: string) {
  const user = userEvent.setup();
  if (email) await user.type(screen.getByLabelText('Email'), email);
  if (password) await user.type(screen.getByLabelText('Password'), password);
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
}

describe('LoginForm', () => {
  it('validates the email and password before calling the API', async () => {
    const onLogin = vi.fn();
    render(<LoginForm onLogin={onLogin} />);
    await fill('not-an-email', '');
    expect(await screen.findByText('Enter a valid email address')).toBeInTheDocument();
    expect(screen.getByText('Password is required')).toBeInTheDocument();
    expect(screen.getByLabelText('Email')).toHaveAttribute('aria-invalid', 'true');
    expect(onLogin).not.toHaveBeenCalled();
  });

  it('submits normalised credentials', async () => {
    const onLogin = vi.fn().mockResolvedValue(undefined);
    render(<LoginForm onLogin={onLogin} />);
    await fill('  Admin@Industrix.Local ', 'secret');
    await waitFor(() => expect(onLogin).toHaveBeenCalledWith({ email: 'admin@industrix.local', password: 'secret' }));
  });

  it('shows invalid credentials as a form error without revealing which field was wrong', async () => {
    const onLogin = vi.fn().mockRejectedValue(new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid email or password'));
    render(<LoginForm onLogin={onLogin} />);
    await fill('a@b.co', 'wrong');
    expect(await screen.findByRole('alert')).toHaveTextContent('Email or password is incorrect.');
  });

  it('maps rate limiting and network failures to readable messages', async () => {
    const onLogin = vi.fn().mockRejectedValueOnce(new ApiError(429, 'RATE_LIMITED', 'ThrottlerException')).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    render(<LoginForm onLogin={onLogin} />);
    await fill('a@b.co', 'pw');
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many attempts');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Cannot reach the server'));
  });

  it('puts server field issues on the matching field', async () => {
    const onLogin = vi.fn().mockRejectedValue(new ApiError(400, 'VALIDATION_FAILED', 'Invalid', [{ path: 'email', message: 'Unknown domain' }]));
    render(<LoginForm onLogin={onLogin} />);
    await fill('a@b.co', 'pw');
    expect(await screen.findByText('Unknown domain')).toBeInTheDocument();
    expect(screen.queryByText('Invalid')).not.toBeInTheDocument();
  });
});
