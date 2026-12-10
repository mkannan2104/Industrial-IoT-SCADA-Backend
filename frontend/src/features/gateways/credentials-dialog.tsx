'use client';

import { Check, Copy, ShieldAlert } from 'lucide-react';
import { useState } from 'react';
import type { GatewayCredentials } from '@industrix/contracts';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { Modal } from '@/components/ui/modal';
import { useToast } from '@/components/ui/toast';
import { formatDateTime } from '@/lib/format';

function CopyField({ label, value, secret }: { label: string; value: string; secret?: boolean }) {
  const [copied, setCopied] = useState(false);
  const toast = useToast();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error('Copy failed', 'Select the value and copy it manually.');
    }
  };
  return (
    <div className="flex flex-col gap-1">
      <span className="text-sm font-medium text-text-muted">{label}</span>
      <div className="flex items-center gap-2">
        <code className={`min-w-0 flex-1 break-all rounded-md border border-border bg-surface-sunken px-2.5 py-1.5 font-mono text-sm ${secret ? 'select-all' : ''}`}>{value}</code>
        <IconButton label={copied ? `${label} copied` : `Copy ${label.toLowerCase()}`} icon={copied ? <Check className="size-3.5 text-online" /> : <Copy className="size-3.5" />} onClick={() => void copy()} />
      </div>
    </div>
  );
}

/**
 * Shows freshly issued MQTT credentials. The password is only held in component state while the dialog is open;
 * closing it discards the secret for good.
 */
export function CredentialsDialog({ credentials, gatewayName, onClose }: { credentials: GatewayCredentials | null; gatewayName: string; onClose: () => void }) {
  const [acknowledged, setAcknowledged] = useState(false);
  const close = () => {
    setAcknowledged(false);
    onClose();
  };
  return (
    <Modal
      open={!!credentials}
      onOpenChange={(o) => { if (!o && acknowledged) close(); }}
      title={`MQTT credentials — ${gatewayName}`}
      description={credentials ? `Issued ${formatDateTime(credentials.issuedAt)}` : undefined}
      footer={
        <>
          <label className="mr-auto inline-flex items-center gap-2 text-sm text-text">
            <input type="checkbox" checked={acknowledged} onChange={(e) => setAcknowledged(e.target.checked)} className="size-4 accent-[var(--ix-accent)]" />
            I have stored the password securely
          </label>
          <Button variant="primary" disabled={!acknowledged} onClick={close}>Done</Button>
        </>
      }
    >
      {credentials && (
        <div className="flex flex-col gap-4">
          <div role="alert" className="flex gap-2.5 rounded-md border border-warn/40 bg-warn-soft px-3 py-2.5 text-base text-text">
            <ShieldAlert className="mt-0.5 size-4 shrink-0 text-warn" aria-hidden />
            <p>
              This password is shown <strong>only once</strong> and cannot be retrieved later. Configure the gateway now or store it in a secrets manager.
              If it is lost, rotate the credentials.
            </p>
          </div>
          <CopyField label="Username" value={credentials.username} />
          <CopyField label="Password" value={credentials.password} secret />
          <CopyField label="Topic prefix" value={credentials.topicPrefix} />
          <p className="text-sm text-text-subtle">
            The gateway may only publish under <span className="font-mono">{credentials.topicPrefix}/…</span> (telemetry, status and metadata).
          </p>
        </div>
      )}
    </Modal>
  );
}
