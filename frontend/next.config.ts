import type { NextConfig } from 'next';
import path from 'node:path';

const basePath = process.env.NEXT_PUBLIC_BASE_PATH || '';
// The pnpm workspace root: the lockfile and the hoisted node_modules live there,
// so both Turbopack and the standalone output tracing must start from it.
const workspaceRoot = path.resolve(__dirname, '..');

const nextConfig: NextConfig = {
  output: 'standalone',
  reactStrictMode: true,
  ...(basePath && { basePath }),

  // Turbopack is the default bundler in Next.js 16.
  turbopack: {
    root: workspaceRoot,
  },
  outputFileTracingRoot: workspaceRoot,

  poweredByHeader: false,

  // The panel must not be framed by other sites (clickjacking on admin actions).
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
          { key: 'Content-Security-Policy', value: "frame-ancestors 'self'" },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        ],
      },
    ];
  },

  images: {
    // /_next/image is public, so any allowed host turns it into an open image proxy.
    // Remote images are only mod/modpack icons from the Modrinth and CurseForge CDNs.
    remotePatterns: [
      { protocol: 'https', hostname: 'cdn.modrinth.com' },
      { protocol: 'https', hostname: '**.forgecdn.net' },
    ],
    // Optimize image formats
    formats: ['image/avif', 'image/webp'],
  },

  // Improve performance
  experimental: {
    optimizePackageImports: [
      'lucide-react',
      '@radix-ui/react-icons',
      'framer-motion',
      '@radix-ui/react-dialog',
      '@radix-ui/react-dropdown-menu',
      '@radix-ui/react-tabs',
      '@radix-ui/react-select',
      '@radix-ui/react-switch',
      '@radix-ui/react-accordion',
      '@radix-ui/react-alert-dialog',
      '@radix-ui/react-avatar',
      '@radix-ui/react-label',
      '@radix-ui/react-radio-group',
      '@radix-ui/react-slider',
      '@radix-ui/react-tooltip',
    ],
  },

  // Compiler optimizations (SWC is default in Next.js 16)
  compiler: {
    removeConsole: process.env.NODE_ENV === 'production' ? { exclude: ['error', 'warn'] } : false,
  },
};

export default nextConfig;
