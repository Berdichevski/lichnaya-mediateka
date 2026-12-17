import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  poweredByHeader: false,
  async headers() {
    return [
      { source: '/:path*', headers: [
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'X-Frame-Options', value: 'DENY' },
        // Enables SharedArrayBuffer for the multithreaded ffmpeg.wasm core.
        // The app only embeds same-origin assets, so cross-origin isolation is safe here.
        { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
        { key: 'Cross-Origin-Embedder-Policy', value: 'require-corp' },
        { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        // Deliberately compatible with inline hydration and the AVI WASM worker.
        { key: 'Content-Security-Policy', value: "base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'" },
      ] },
      { source: '/api/:path*', headers: [{ key: 'Cache-Control', value: 'no-store' }] },
      { source: '/auth', headers: [{ key: 'Cache-Control', value: 'no-store' }] },
      { source: '/profile', headers: [{ key: 'Cache-Control', value: 'no-store' }] },
      { source: '/', headers: [{ key: 'Cache-Control', value: 'no-store' }] },
      { source: '/studio/:path*', headers: [{ key: 'Cache-Control', value: 'no-store' }] },
      { source: '/watch/:path*', headers: [{ key: 'Cache-Control', value: 'no-store' }] },
      { source: '/title/:path*', headers: [{ key: 'Cache-Control', value: 'no-store' }] },
    ];
  },
};

export default nextConfig;
