'use client';

import { Check, Copy, PlugZap, ShieldAlert } from 'lucide-react';
import { useState } from 'react';
import type { DeviceCredentials, DeviceDto } from '@industrix/contracts';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { Modal } from '@/components/ui/modal';
import { useToast } from '@/components/ui/toast';
import { formatDateTime } from '@/lib/format';
import { ConnectionTestDialog } from '../diagnostics/connection-test-dialog';
import { buildTarget, initialTargetDraft } from '../diagnostics/test-target';
import { useConnectionTestRunner } from '../diagnostics/use-connection-test';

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

/** Environment for the device agent: the issued credentials plus the two addresses the browser can (or cannot) know. */
export const BROKER_PLACEHOLDER = 'mqtt://<broker-host>:1883';

export function agentEnvBlock(credentials: DeviceCredentials, apiUrl: string): string {
  return [
    `INDUSTRIX_API_URL=${apiUrl}`,
    `INDUSTRIX_MQTT_URL=${BROKER_PLACEHOLDER}`,
    `INDUSTRIX_DEVICE_CODE=${credentials.username}`,
    `INDUSTRIX_DEVICE_SECRET=${credentials.password}`,
  ].join('\n');
}

function AgentSetup({ credentials }: { credentials: DeviceCredentials }) {
  const [copied, setCopied] = useState(false);
  const toast = useToast();
  const env = agentEnvBlock(credentials, window.location.origin);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(env);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error('Copy failed', 'Select the block and copy it manually.');
    }
  };
  return (
    <section aria-labelledby="agent-setup-title" className="flex flex-col gap-2 rounded-md border border-border bg-surface-muted p-3">
      <div className="flex items-center justify-between gap-2">
        <h3 id="agent-setup-title" className="text-base font-medium text-text">Start the device agent</h3>
        <Button size="sm" icon={copied ? <Check className="size-3.5 text-online" /> : <Copy className="size-3.5" />} onClick={() => void copy()}>
          {copied ? 'Environment copied' : 'Copy environment'}
        </Button>
      </div>
      <p className="text-sm text-text-muted">
        Give the agent these environment variables. Replace <span className="font-mono">&lt;broker-host&gt;</span> with the address of your MQTT broker as reachable from the agent.
      </p>
      <pre aria-label="Device agent environment" className="overflow-x-auto whitespace-pre rounded-md border border-border bg-surface-sunken px-2.5 py-2 font-mono text-sm">{env}</pre>
      <p className="text-sm text-text-subtle">
        Then run <code className="font-mono">docker compose --profile agent up -d agent</code> or <code className="font-mono">npm run agent</code>.
      </p>
    </section>
  );
}

/**
 * Shows freshly issued MQTT credentials of a remote-agent device (creation, switch to Remote agent, rotation). The password is only held by the caller's state while the dialog is open;
 * closing it discards the secret for good (it is never written to the query cache). With the device, the dialog also
 * offers a connection test and the agent start-up environment.
 */
export function CredentialsDialog({ credentials, device, onClose }: { credentials: DeviceCredentials | null; device: DeviceDto | null; onClose: () => void }) {
  const [acknowledged, setAcknowledged] = useState(false);
  const [testOpen, setTestOpen] = useState(false);
  const runner = useConnectionTestRunner();
  const testable = !!device && device.protocol !== 'MQTT';
  const defaultTarget = device ? buildTarget(device.protocol, initialTargetDraft, false, []) : null;
  const close = () => {
    setAcknowledged(false);
    setTestOpen(false);
    onClose();
  };
  const startTest = () => {
    if (!device) return;
    runner.run({ deviceId: device.id });
    setTestOpen(true);
  };
  return (
    <>
      <Modal
        open={!!credentials}
        onOpenChange={(o) => { if (!o && acknowledged) close(); }}
        title={`MQTT credentials — ${device?.name ?? ''}`}
        description={credentials ? `Issued ${formatDateTime(credentials.issuedAt)}` : undefined}
        footer={
          <>
            <label className="mr-auto inline-flex items-center gap-2 text-sm text-text">
              <input type="checkbox" checked={acknowledged} onChange={(e) => setAcknowledged(e.target.checked)} className="size-4 accent-[var(--ix-accent)]" />
              I have stored the password securely
            </label>
            {testable && <Button icon={<PlugZap className="size-3.5" />} onClick={startTest}>Test connection</Button>}
            <Button variant="primary" disabled={!acknowledged} onClick={close}>Done</Button>
          </>
        }
      >
        {credentials && (
          <div className="flex flex-col gap-4">
            <div role="alert" className="flex gap-2.5 rounded-md border border-warn/40 bg-warn-soft px-3 py-2.5 text-base text-text">
              <ShieldAlert className="mt-0.5 size-4 shrink-0 text-warn" aria-hidden />
              <p>
                This password is shown <strong>only once</strong> and cannot be retrieved later. The device&apos;s agent needs it to connect to the broker: configure the agent now or store the password in a secrets manager.
                If it is lost, rotate the credentials.
              </p>
            </div>
            <CopyField label="Username" value={credentials.username} />
            <CopyField label="Password" value={credentials.password} secret />
            <CopyField label="Topic prefix" value={credentials.topicPrefix} />
            <p className="text-sm text-text-subtle">
              The device may only publish under <span className="font-mono">{credentials.topicPrefix}/…</span> (telemetry, status and metadata).
            </p>
            <AgentSetup credentials={credentials} />
          </div>
        )}
      </Modal>
      {testable && device && (
        <ConnectionTestDialog
          open={testOpen && !!credentials}
          onOpenChange={setTestOpen}
          runner={runner}
          context={{
            protocol: device.protocol,
            config: device.protocolConfig,
            device: device.code,
            executedBy: device.collection === 'PLATFORM' ? 'COLLECTOR' : 'AGENT',
            target: defaultTarget?.success ? defaultTarget.label : undefined,
          }}
        />
      )}
    </>
  );
}
