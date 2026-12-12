import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
import type { NextConfig } from 'next';

// Next.js only reads .env files from the project directory. In this monorepo the shared .env lives at the
// repository root; load it for local development without overriding variables that are already set.
const rootEnv = resolve(import.meta.dirname, '../.env');
if (existsSync(rootEnv)) {
  for (const [key, value] of Object.entries(parseEnv(readFileSync(rootEnv, 'utf8')))) {
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

function requiredUrl(name: string): string {
  const value = process.env[name];
  if (!value || !URL.canParse(value)) {
    throw new Error(`${name} must be set to an absolute URL (copy .env.example to .env, or pass it as a build argument)`);
  }
  return value.replace(/\/$/, '');
}

const backend = requiredUrl('BACKEND_INTERNAL_URL');
const socketUrl = requiredUrl('NEXT_PUBLIC_SOCKET_URL');

const nextConfig: NextConfig = {
  output: 'standalone',
  outputFileTracingRoot: resolve(import.meta.dirname, '..'),
  transpilePackages: ['@industrix/contracts'],
  poweredByHeader: false,
  reactStrictMode: true,
  env: {
    NEXT_PUBLIC_SOCKET_URL: socketUrl,
  },
  turbopack: {
    root: resolve(import.meta.dirname, '..'),
    rules: {
      '*.css': {
        loaders: ['@tailwindcss/turbopack'],
        as: '*.css',
      },
    },
  },
  // Same-origin API: the browser talks to /api/* on this server, which proxies to the backend. This keeps
  // the httpOnly refresh cookie first-party (path /api/v1/auth) and avoids exposing the backend URL.
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${backend}/api/:path*` }];
  },
  // The live monitoring board is the home page; keep links to its old address working.
  async redirects() {
    return [{ source: '/monitoring', destination: '/', permanent: true }];
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        ],
      },
    ];
  },
};

export default nextConfig;
