'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { ShieldCheck } from 'lucide-react';
import { changePasswordSchema, updateProfileSchema, type AuthUser, type ChangePasswordInput, type PlantDto, type UpdateProfileInput } from '@industrix/contracts';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { DescriptionList } from '@/components/ui/description-list';
import { FormAlert, FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/status-badge';
import { useToast } from '@/components/ui/toast';
import { applyApiError, useFormAlert } from '@/hooks/use-api-form';
import { useSession } from '@/hooks/use-session';
import { api } from '@/lib/api';
import { timeZoneLabel } from '@/lib/format';
import { qk } from '@/lib/query-keys';
import { session } from '@/lib/session';

function ProfileForm({ user }: { user: AuthUser }) {
  const toast = useToast();
  const [alert, setAlert] = useFormAlert();
  const form = useForm<UpdateProfileInput>({ resolver: zodResolver(updateProfileSchema), values: { fullName: user.fullName } });
  const { register, formState: { errors, isSubmitting, isDirty } } = form;
  const submit = form.handleSubmit(async (v) => {
    setAlert(null);
    try {
      const updated = await api.patch<AuthUser>('/auth/me', v);
      session.setUser({ ...user, ...updated });
      toast.success('Profile updated');
    } catch (err) {
      setAlert(applyApiError(err, form.setError, ['fullName']));
    }
  });
  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4">
      <FormAlert message={alert} />
      <FormField label="Email" htmlFor="me-email" hint="Ask an administrator to change your email.">
        <Input id="me-email" readOnly value={user.email} />
      </FormField>
      <FormField label="Full name" htmlFor="me-name" error={errors.fullName?.message} required>
        <Input id="me-name" autoComplete="name" aria-invalid={!!errors.fullName} {...register('fullName')} />
      </FormField>
      <div><Button type="submit" variant="primary" loading={isSubmitting} disabled={!isDirty}>Save profile</Button></div>
    </form>
  );
}

function PasswordForm() {
  const toast = useToast();
  const [alert, setAlert] = useFormAlert();
  const form = useForm<ChangePasswordInput>({ resolver: zodResolver(changePasswordSchema), defaultValues: { currentPassword: '', newPassword: '' } });
  const { register, formState: { errors, isSubmitting } } = form;
  const submit = form.handleSubmit(async (v) => {
    setAlert(null);
    try {
      await api.postNoContent('/auth/change-password', v);
      form.reset();
      toast.success('Password changed', 'Your other sessions were signed out.');
    } catch (err) {
      setAlert(applyApiError(err, form.setError, ['currentPassword', 'newPassword']));
    }
  });
  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4">
      <FormAlert message={alert} />
      <FormField label="Current password" htmlFor="pw-current" error={errors.currentPassword?.message} required>
        <Input id="pw-current" type="password" autoComplete="current-password" aria-invalid={!!errors.currentPassword} {...register('currentPassword')} />
      </FormField>
      <FormField label="New password" htmlFor="pw-new" error={errors.newPassword?.message} required hint="12+ characters with upper, lower case and a digit">
        <Input id="pw-new" type="password" autoComplete="new-password" aria-invalid={!!errors.newPassword} {...register('newPassword')} />
      </FormField>
      <div><Button type="submit" variant="primary" loading={isSubmitting}>Change password</Button></div>
    </form>
  );
}

function PlantScope({ user }: { user: AuthUser }) {
  const params = { pageSize: 100, sortBy: 'name' };
  const q = useQuery({ queryKey: qk.plants.list(params), queryFn: ({ signal }) => api.list<PlantDto>('/plants', params, signal), enabled: user.plantIds !== null });
  if (user.plantIds === null) return <span>All plants</span>;
  if (user.plantIds.length === 0) return <span className="text-text-muted">No plants assigned</span>;
  if (!q.data) return <span className="text-text-muted">{user.plantIds.length} plants</span>;
  const names = q.data.data.filter((p) => user.plantIds!.includes(p.id)).map((p) => p.name);
  return <span>{names.join(', ') || `${user.plantIds.length} plants`}</span>;
}

export function Settings() {
  const { user } = useSession();
  if (!user) return null;
  return (
    <PageContainer>
      <PageHeader title="Settings" description="Your profile, password and access." />
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <Card title="Profile"><ProfileForm user={user} /></Card>
        <Card title="Password" description="Changing it signs out your other sessions."><PasswordForm /></Card>
        <Card title="Access">
          <DescriptionList
            columns={2}
            items={[
              { label: 'Role', value: <Badge tone={user.role === 'ADMIN' ? 'accent' : 'unknown'} dot={false}>{user.role === 'ADMIN' ? 'Administrator' : 'Operator'}</Badge> },
              { label: 'Plant scope', value: <PlantScope user={user} /> },
              { label: 'Display time zone', value: timeZoneLabel() },
            ]}
          />
        </Card>
        <Card title="Monitoring only — no equipment control">
          <div className="flex gap-3 text-base text-text-muted">
            <ShieldCheck className="mt-0.5 size-5 shrink-0 text-accent" aria-hidden />
            <p>
              INDUSTRIX receives telemetry published by devices over MQTT and never writes to PLCs, meters or sensors. There are no setpoints,
              commands or remote actions in this console; equipment is operated from its own control system.
            </p>
          </div>
        </Card>
      </div>
    </PageContainer>
  );
}
