export type MessageRejectionCode =
  | 'INVALID_TOPIC'
  | 'PAYLOAD_TOO_LARGE'
  | 'INVALID_JSON'
  | 'SCHEMA_VIOLATION'
  | 'PLANT_MISMATCH'
  | 'INACTIVE_PLANT'
  | 'UNKNOWN_DEVICE'
  | 'INACTIVE_DEVICE'
  | 'UNKNOWN_REQUEST';

/**
 * The whole message is invalid and must not be retried. The MQTT transport acknowledges it
 * (so the broker does not redeliver it forever) after logging and counting it.
 */
export class MessageRejectedError extends Error {
  constructor(
    readonly code: MessageRejectionCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}
