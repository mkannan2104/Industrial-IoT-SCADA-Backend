import { VersioningType, type INestApplication } from '@nestjs/common';
import { NestApplicationContextOptions } from '@nestjs/common/interfaces/nest-application-context-options.interface.js';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module.js';
import type { AppConfig } from './config/app-config.js';
import { createValidationPipe } from './common/http/validation.js';
import { ConfiguredIoAdapter } from './modules/realtime/socket-io.adapter.js';

/** Builds and configures the application (shared by main.ts and the end-to-end tests). */
export async function createApp(config: AppConfig, opts: { bufferLogs?: boolean } = {}): Promise<INestApplication> {
  // Buffer framework logs until the structured logger is attached.
  const options = Object.assign(new NestApplicationContextOptions(), { bufferLogs: opts.bufferLogs ?? true });
  const app = await NestFactory.create<NestExpressApplication>(AppModule.forRoot(config), options);
  app.useLogger(app.get(Logger));
  app.set('trust proxy', config.http.trustProxyHops);
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(cookieParser());
  app.useBodyParser('json', { limit: '256kb' });
  app.enableCors({ origin: config.http.corsOrigins, credentials: true, methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'] });
  app.setGlobalPrefix('api');
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  app.useGlobalPipes(createValidationPipe());
  app.useWebSocketAdapter(new ConfiguredIoAdapter(app, config.http.corsOrigins));
  app.enableShutdownHooks();

  if (config.http.swaggerEnabled) {
    const doc = new DocumentBuilder()
      .setTitle('INDUSTRIX API')
      .setDescription(
        'Industrial IoT monitoring platform. All endpoints except /auth/login, /auth/refresh, /auth/logout, /health/* and /ingest/* require a bearer access token. ' +
          'This MVP is a monitoring platform: it exposes no equipment control.',
      )
      .setVersion('1.0')
      .addBearerAuth()
      .addBasicAuth()
      .build();
    SwaggerModule.setup('api/docs', app, () => SwaggerModule.createDocument(app, doc), { jsonDocumentUrl: 'api/docs/openapi.json' });
  }
  return app;
}
