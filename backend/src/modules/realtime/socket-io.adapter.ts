import type { INestApplicationContext } from '@nestjs/common';
import { IoAdapter } from '@nestjs/platform-socket.io';
import type { Server, ServerOptions } from 'socket.io';

/** Applies runtime configuration (CORS, payload limits) to the Socket.IO server. */
export class ConfiguredIoAdapter extends IoAdapter {
  constructor(
    app: INestApplicationContext,
    private readonly corsOrigins: string[],
  ) {
    super(app);
  }

  override createIOServer(port: number | undefined, options?: ServerOptions): Server {
    const configured: Partial<ServerOptions> = {
      ...options,
      cors: { origin: this.corsOrigins, credentials: false },
      // Clients only send small control messages.
      maxHttpBufferSize: 16 * 1024,
      pingInterval: 20_000,
      pingTimeout: 20_000,
    };
    return super.createIOServer(port, configured as ServerOptions);
  }
}
