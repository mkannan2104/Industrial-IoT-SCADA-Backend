import 'reflect-metadata';
import { buildConfig, ConfigValidationError } from './config/app-config.js';
import { loadEnvFiles } from './config/load-env.js';
import { createApp } from './bootstrap.js';

loadEnvFiles();

let config;
try {
  config = buildConfig();
} catch (err) {
  if (err instanceof ConfigValidationError) {
    process.stderr.write(`${err.message}\n`);
    process.exit(1);
  }
  throw err;
}

const app = await createApp(config);
await app.listen(config.port, '0.0.0.0');
