import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ConfirmDialog } from './confirm-dialog';

function Harness({ onConfirm }: { onConfirm: () => unknown }) {
  const [open, setOpen] = useState(true);
  return (
    <>
      <span data-testid="state">{open ? 'open' : 'closed'}</span>
      <ConfirmDialog open={open} onOpenChange={setOpen} title="Deactivate gateway?" description="It will be disconnected." confirmLabel="Deactivate" tone="danger" onConfirm={onConfirm} />
    </>
  );
}

describe('ConfirmDialog', () => {
  it('renders an accessible alert dialog', () => {
    render(<Harness onConfirm={vi.fn()} />);
    const dialog = screen.getByRole('alertdialog', { name: 'Deactivate gateway?' });
    expect(dialog).toHaveAccessibleDescription('It will be disconnected.');
  });

  it('closes after a successful confirmation', async () => {
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    render(<Harness onConfirm={onConfirm} />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Deactivate' }));
    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('closed'));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('stays open and disables actions while pending, and stays open when the action fails', async () => {
    let reject: (e: Error) => void = () => undefined;
    const onConfirm = vi.fn(() => new Promise((_, r) => (reject = r)));
    render(<Harness onConfirm={onConfirm} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Deactivate' }));
    expect(screen.getByRole('button', { name: /Deactivate/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    reject(new Error('boom'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Deactivate' })).toBeEnabled());
    expect(screen.getByTestId('state')).toHaveTextContent('open');
  });

  it('cancels without running the action', async () => {
    const onConfirm = vi.fn();
    render(<Harness onConfirm={onConfirm} />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByTestId('state')).toHaveTextContent('closed');
    expect(onConfirm).not.toHaveBeenCalled();
  });
});
