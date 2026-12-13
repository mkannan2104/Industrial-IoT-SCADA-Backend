import type { TagDataType } from '@industrix/contracts';
import type { AgentError } from '../errors.js';

export interface PollTagBase {
  key: string;
  dataType: TagDataType;
  pollingIntervalMs: number;
}

export type TagReadResult = { key: string; ok: true; value: number | boolean } | { key: string; ok: false; error: AgentError };

/** Reads the current value of tags from the equipment. READ ONLY. */
export interface TagReader<T extends PollTagBase> {
  readTags(tags: readonly T[]): Promise<TagReadResult[]>;
  /** Releases the equipment connection (serial port / socket) without shutting the reader down; it reconnects on demand. */
  release(): Promise<void>;
  close(): Promise<void>;
}

export interface Reading {
  tag: string;
  value: number | boolean;
  /** Sample time (epoch ms). */
  at: number;
}

/** Where polled readings go (MQTT telemetry in production). */
export interface ReadingSink {
  publish(readings: readonly Reading[]): Promise<void>;
}

/** Applies the tag's data type: booleans as true/false, integers rounded, floats as they are. */
export function shapeValue(dataType: TagDataType, value: number | boolean): number | boolean {
  if (dataType === 'BOOLEAN') return typeof value === 'boolean' ? value : value !== 0;
  const n = typeof value === 'boolean' ? (value ? 1 : 0) : value;
  return dataType === 'INTEGER' ? Math.round(n) : n;
}
