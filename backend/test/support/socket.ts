import { io, type Socket } from 'socket.io-client';
import { REALTIME_NAMESPACE, type ClientToServerEvents, type ServerToClientEvents } from '@industrix/contracts';

export type ClientSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

/** Connects to the realtime namespace. Resolves on connect, rejects with the server's connect_error. */
export function connectSocket(baseUrl: string, token?: string): Promise<ClientSocket> {
  return new Promise((resolve, reject) => {
    const socket: ClientSocket = io(`${baseUrl}${REALTIME_NAMESPACE}`, {
      auth: token ? { token } : {},
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
    });
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', (err) => {
      socket.close();
      reject(err);
    });
  });
}

/** Resolves with the first event of `name` that satisfies `predicate`. */
export function nextEvent<E extends keyof ServerToClientEvents>(
  socket: ClientSocket,
  name: E,
  predicate: (payload: Parameters<ServerToClientEvents[E]>[0]) => boolean = () => true,
  timeoutMs = 10_000,
): Promise<Parameters<ServerToClientEvents[E]>[0]> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.offAny(listener);
      reject(new Error(`No ${name} event within ${timeoutMs} ms`));
    }, timeoutMs);
    // onAny: Socket.IO's typed on() cannot take a listener for a generic event name.
    const listener = (event: string, payload: Parameters<ServerToClientEvents[E]>[0]) => {
      if (event !== name || !predicate(payload)) return;
      clearTimeout(timer);
      socket.offAny(listener);
      resolve(payload);
    };
    socket.onAny(listener);
  });
}
