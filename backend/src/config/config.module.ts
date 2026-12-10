import { Global, Module, type DynamicModule } from '@nestjs/common';
import { buildConfig, type AppConfig } from './app-config.js';

export const APP_CONFIG = Symbol('APP_CONFIG');

@Global()
@Module({})
export class AppConfigModule {
  static forRoot(config?: AppConfig): DynamicModule {
    return {
      module: AppConfigModule,
      providers: [{ provide: APP_CONFIG, useFactory: () => config ?? buildConfig() }],
      exports: [APP_CONFIG],
    };
  }
}
