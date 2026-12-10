import { defineConfig } from 'vitest/config';

const infraProject = (name: string, include: string) => ({
  extends: true as const,
  test: {
    name,
    include: [include],
    globalSetup: ['test/setup/global-setup.ts'],
    // Files share one database and broker; run them one at a time.
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 90_000,
  },
});

export default defineConfig({
  test: {
    environment: 'node',
    projects: [
      { extends: true, test: { name: 'unit', include: ['src/**/*.spec.ts'] } },
      infraProject('integration', 'test/integration/**/*.int-spec.ts'),
      infraProject('e2e', 'test/e2e/**/*.e2e-spec.ts'),
    ],
  },
});
