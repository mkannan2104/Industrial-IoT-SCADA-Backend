import { Injectable } from '@nestjs/common';
import type { IngestionStatsDto, IngestResult } from '@industrix/contracts';

/** Process-local ingestion counters (reset on restart). Exposed to administrators and health checks. */
@Injectable()
export class IngestionStatsService {
  private readonly startedAt = new Date();
  private readonly broker = { connected: false, lastConnectedAt: null as Date | null, lastError: null as string | null, reconnects: 0 };
  private readonly messages = { received: 0, processed: 0, rejected: 0, retried: 0 };
  private readonly readings = { accepted: 0, duplicates: 0, rejected: 0 };
  private readonly rejectionsByReason = new Map<string, number>();
  private lastMessageAt: Date | null = null;

  brokerConnected(): void {
    if (this.broker.lastConnectedAt) this.broker.reconnects++;
    this.broker.connected = true;
    this.broker.lastConnectedAt = new Date();
    this.broker.lastError = null;
  }

  brokerDisconnected(error?: string): void {
    this.broker.connected = false;
    if (error) this.broker.lastError = error.slice(0, 300);
  }

  get isBrokerConnected(): boolean {
    return this.broker.connected;
  }

  messageReceived(): void {
    this.messages.received++;
    this.lastMessageAt = new Date();
  }

  messageRetried(): void {
    this.messages.retried++;
  }

  messageRejected(code: string): void {
    this.messages.rejected++;
    this.bump(code);
  }

  messageProcessed(result?: IngestResult): void {
    this.messages.processed++;
    if (!result) return;
    this.readings.accepted += result.accepted;
    this.readings.duplicates += result.duplicates;
    this.readings.rejected += result.rejected.length;
    for (const r of result.rejected) this.bump(r.reason);
  }

  snapshot(): IngestionStatsDto {
    return {
      startedAt: this.startedAt.toISOString(),
      broker: {
        connected: this.broker.connected,
        lastConnectedAt: this.broker.lastConnectedAt?.toISOString() ?? null,
        lastError: this.broker.lastError,
        reconnects: this.broker.reconnects,
      },
      messages: { ...this.messages },
      readings: { ...this.readings },
      rejectionsByReason: Object.fromEntries(this.rejectionsByReason),
      lastMessageAt: this.lastMessageAt?.toISOString() ?? null,
    };
  }

  private bump(reason: string): void {
    // Bounded: reasons come from a closed set of codes.
    this.rejectionsByReason.set(reason, (this.rejectionsByReason.get(reason) ?? 0) + 1);
  }
}
