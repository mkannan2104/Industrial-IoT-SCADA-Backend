import { Module, type DynamicModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import type { AppConfig } from './config/app-config.js';
import { AppConfigModule } from './config/config.module.js';
import { ApiExceptionFilter } from './common/http/api-exception.filter.js';
import { EventsModule } from './common/events/events.module.js';
import { createLoggerModule } from './common/logging/logger.module.js';
import { PrismaModule } from './common/prisma/prisma.module.js';
import { AccessModule } from './modules/access/access.module.js';
import { AuditModule } from './modules/audit/audit.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { ConnectionTestsModule } from './modules/connection-tests/connection-tests.module.js';
import { GatewayConfigModule } from './modules/gateway-config/gateway-config.module.js';
import { DashboardModule } from './modules/dashboard/dashboard.module.js';
import { DeviceHealthModule } from './modules/device-health/device-health.module.js';
import { DevicesModule } from './modules/devices/devices.module.js';
import { GatewaysModule } from './modules/gateways/gateways.module.js';
import { HealthModule } from './modules/health/health.module.js';
import { MqttModule } from './modules/mqtt/mqtt.module.js';
import { PlantsModule } from './modules/plants/plants.module.js';
import { RealtimeModule } from './modules/realtime/realtime.module.js';
import { TagsModule } from './modules/tags/tags.module.js';
import { TelemetryModule } from './modules/telemetry/telemetry.module.js';
import { UsersModule } from './modules/users/users.module.js';

@Module({})
export class AppModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: AppModule,
      imports: [
        AppConfigModule.forRoot(config),
        createLoggerModule(config),
        ThrottlerModule.forRoot([{ name: 'default', ttl: 60_000, limit: 300 }]),
        PrismaModule,
        EventsModule,
        AuditModule,
        AccessModule,
        AuthModule,
        UsersModule,
        PlantsModule,
        GatewaysModule,
        DevicesModule,
        TagsModule,
        DeviceHealthModule,
        ConnectionTestsModule,
        GatewayConfigModule,
        TelemetryModule,
        MqttModule,
        DashboardModule,
        RealtimeModule,
        HealthModule,
      ],
      providers: [
        { provide: APP_GUARD, useClass: ThrottlerGuard },
        { provide: APP_FILTER, useClass: ApiExceptionFilter },
      ],
    };
  }
}
