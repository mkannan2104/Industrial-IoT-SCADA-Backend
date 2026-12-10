'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import type { z } from 'zod';
import { createUserSchema, resetUserPasswordSchema, updateUserSchema, type UserDto } from '@industrix/contracts';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { FormAlert, FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { Select } from '@/components/ui/select';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/states';
import { applyApiError, useFormAlert } from '@/hooks/use-api-form';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/api-error';
import { qk } from '@/lib/query-keys';
import { usePlantOptions } from '../shared/options';
import { useMutationToast } from '../shared/use-mutation-toast';

export const ROLE_OPTIONS = [
  { value: 'OPERATOR', label: 'Operator — read-only access to assigned plants' },
  { value: 'ADMIN', label: 'Administrator — full access to every plant' },
];

function PlantChecklist({ selected, onChange }: { selected: string[]; onChange: (ids: string[]) => void }) {
  const plants = usePlantOptions();
  if (plants.isError) return <ErrorState error={plants.error} onRetry={() => void plants.refetch()} />;
  if (plants.isLoading) return <LoadingState label="Loading plants" />;
  if (plants.plants.length === 0) return <EmptyState title="No plants yet" description="Create plants first, then assign them." />;
  return (
    <ul className="flex max-h-64 flex-col divide-y divide-border overflow-y-auto rounded-md border border-border">
      {plants.plants.map((p) => (
        <li key={p.id} className="px-3 py-2">
          <Checkbox
            id={`up-${p.id}`}
            checked={selected.includes(p.id)}
            onCheckedChange={(on) => onChange(on ? [...selected, p.id] : selected.filter((x) => x !== p.id))}
            label={`${p.name} (${p.code})${p.isActive ? '' : ' — inactive'}`}
          />
        </li>
      ))}
    </ul>
  );
}

type CreateValues = z.input<typeof createUserSchema>;
type CreateOutput = z.output<typeof createUserSchema>;

export function CreateUserModal({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const [alert, setAlert] = useFormAlert();
  const form = useForm<CreateValues, unknown, CreateOutput>({
    resolver: zodResolver(createUserSchema),
    defaultValues: { email: '', fullName: '', role: 'OPERATOR', password: '', plantIds: [] },
  });
  const role = useWatch({ control: form.control, name: 'role' });
  const plantIds = useWatch({ control: form.control, name: 'plantIds' }) ?? [];
  const m = useMutationToast({
    mutationFn: (v: CreateOutput) => api.post<UserDto>('/users', v),
    invalidate: [qk.users.root, qk.plants.root],
    success: (u) => `User ${u.email} created`,
    toastErrors: false,
  });
  const { register, formState: { errors, isSubmitting } } = form;
  const submit = form.handleSubmit(async (v) => {
    setAlert(null);
    try {
      await m.mutateAsync(v.role === 'ADMIN' ? { ...v, plantIds: [] } : v);
      onOpenChange(false);
      form.reset();
    } catch (err) {
      setAlert(applyApiError(err, form.setError, ['email', 'fullName', 'role', 'password', 'plantIds']));
    }
  });
  return (
    <Modal
      open={open}
      onOpenChange={(o) => { setAlert(null); onOpenChange(o); }}
      size="lg"
      title="Create user"
      description="Share the initial password through a secure channel; the user should change it after signing in."
      footer={
        <>
          <Button onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button variant="primary" type="submit" form="user-create-form" loading={isSubmitting}>Create user</Button>
        </>
      }
    >
      <form id="user-create-form" onSubmit={submit} noValidate className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2"><FormAlert message={alert} /></div>
        <FormField label="Email" htmlFor="u-email" error={errors.email?.message} required>
          <Input id="u-email" type="email" autoComplete="off" aria-invalid={!!errors.email} {...register('email')} />
        </FormField>
        <FormField label="Full name" htmlFor="u-name" error={errors.fullName?.message} required>
          <Input id="u-name" aria-invalid={!!errors.fullName} {...register('fullName')} />
        </FormField>
        <FormField label="Role" htmlFor="u-role" error={errors.role?.message} required>
          <Select id="u-role" options={ROLE_OPTIONS} {...register('role')} />
        </FormField>
        <FormField label="Initial password" htmlFor="u-pass" error={errors.password?.message} required hint="12+ characters with upper, lower case and a digit">
          <Input id="u-pass" type="password" autoComplete="new-password" aria-invalid={!!errors.password} {...register('password')} />
        </FormField>
        {role === 'OPERATOR' && (
          <div className="flex flex-col gap-1.5 sm:col-span-2">
            <span className="text-sm font-medium text-text-muted">Plant access</span>
            <PlantChecklist selected={plantIds} onChange={(ids) => form.setValue('plantIds', ids, { shouldDirty: true })} />
          </div>
        )}
      </form>
    </Modal>
  );
}

type EditValues = z.input<typeof updateUserSchema>;
type EditOutput = z.output<typeof updateUserSchema>;

export function EditUserModal({ user, onClose, isSelf }: { user: UserDto | null; onClose: () => void; isSelf: boolean }) {
  const [alert, setAlert] = useFormAlert();
  const form = useForm<EditValues, unknown, EditOutput>({
    resolver: zodResolver(updateUserSchema),
    values: { fullName: user?.fullName ?? '', role: user?.role ?? 'OPERATOR' },
  });
  const m = useMutationToast({
    mutationFn: (v: EditOutput) => api.patch<UserDto>(`/users/${user!.id}`, isSelf ? { fullName: v.fullName } : v),
    invalidate: [qk.users.root, qk.plants.root],
    success: 'User updated',
    toastErrors: false,
  });
  const { register, formState: { errors, isSubmitting } } = form;
  const submit = form.handleSubmit(async (v) => {
    setAlert(null);
    try {
      await m.mutateAsync(v);
      onClose();
    } catch (err) {
      setAlert(applyApiError(err, form.setError, ['fullName', 'role']));
    }
  });
  return (
    <Modal
      open={!!user}
      onOpenChange={(o) => { if (!o) { setAlert(null); onClose(); } }}
      title={`Edit ${user?.email ?? 'user'}`}
      description="Changing the role signs the user out of their current sessions."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form="user-edit-form" loading={isSubmitting}>Save changes</Button>
        </>
      }
    >
      <form id="user-edit-form" onSubmit={submit} noValidate className="flex flex-col gap-4">
        <FormAlert message={alert} />
        <FormField label="Full name" htmlFor="ue-name" error={errors.fullName?.message} required>
          <Input id="ue-name" aria-invalid={!!errors.fullName} {...register('fullName')} />
        </FormField>
        <FormField label="Role" htmlFor="ue-role" error={errors.role?.message} hint={isSelf ? 'You cannot change your own role' : undefined}>
          <Select id="ue-role" options={ROLE_OPTIONS} disabled={isSelf} {...register('role')} />
        </FormField>
      </form>
    </Modal>
  );
}

type ResetValues = z.input<typeof resetUserPasswordSchema>;

export function ResetPasswordModal({ user, onClose }: { user: UserDto | null; onClose: () => void }) {
  const [alert, setAlert] = useFormAlert();
  const form = useForm<ResetValues>({ resolver: zodResolver(resetUserPasswordSchema), defaultValues: { password: '' } });
  const m = useMutationToast({
    mutationFn: (v: ResetValues) => api.postNoContent(`/users/${user!.id}/reset-password`, v),
    invalidate: [qk.users.root],
    success: 'Password reset. The user was signed out of every session.',
    toastErrors: false,
  });
  const { register, formState: { errors, isSubmitting } } = form;
  const close = () => {
    form.reset();
    setAlert(null);
    onClose();
  };
  const submit = form.handleSubmit(async (v) => {
    setAlert(null);
    try {
      await m.mutateAsync(v);
      close();
    } catch (err) {
      setAlert(applyApiError(err, form.setError, ['password']));
    }
  });
  return (
    <Modal
      open={!!user}
      onOpenChange={(o) => !o && close()}
      size="sm"
      title={`Reset password — ${user?.email ?? ''}`}
      description="Sets a new password and ends all of the user's sessions."
      footer={
        <>
          <Button onClick={close}>Cancel</Button>
          <Button variant="danger" type="submit" form="user-reset-form" loading={isSubmitting}>Reset password</Button>
        </>
      }
    >
      <form id="user-reset-form" onSubmit={submit} noValidate className="flex flex-col gap-4">
        <FormAlert message={alert} />
        <FormField label="New password" htmlFor="ur-pass" error={errors.password?.message} required hint="12+ characters with upper, lower case and a digit">
          <Input id="ur-pass" type="password" autoComplete="new-password" aria-invalid={!!errors.password} {...register('password')} />
        </FormField>
      </form>
    </Modal>
  );
}

export function AssignPlantsModal({ user, onClose }: { user: UserDto | null; onClose: () => void }) {
  const [selected, setSelected] = useState<string[]>([]);
  const [forUser, setForUser] = useState<string | null>(null);
  const [alert, setAlert] = useState<string | null>(null);
  // Re-seed the selection whenever a different user is opened (render-time state sync, no effect needed).
  if (user && user.id !== forUser) {
    setForUser(user.id);
    setSelected(user.plants.map((p) => p.id));
    setAlert(null);
  }
  const m = useMutationToast({
    mutationFn: (plantIds: string[]) => api.put<UserDto>(`/users/${user!.id}/plants`, { plantIds }),
    invalidate: [qk.users.root, qk.plants.root],
    success: 'Plant access updated',
    toastErrors: false,
  });
  const close = () => {
    setForUser(null);
    onClose();
  };
  const save = async () => {
    setAlert(null);
    try {
      await m.mutateAsync(selected);
      close();
    } catch (err) {
      setAlert(errorMessage(err));
    }
  };
  return (
    <Modal
      open={!!user}
      onOpenChange={(o) => !o && close()}
      title={`Plant access — ${user?.fullName ?? ''}`}
      description="The operator can view equipment and telemetry of the selected plants only."
      footer={
        <>
          <Button onClick={close}>Cancel</Button>
          <Button variant="primary" onClick={() => void save()} loading={m.isPending}>Save access</Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <FormAlert message={alert} />
        <PlantChecklist selected={selected} onChange={setSelected} />
      </div>
    </Modal>
  );
}
