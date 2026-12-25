import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  typedRoutes: true,
  // The API contract lives in ../server/src/contract, outside this app's root.
  experimental: { externalDir: true },
  // `npm run typecheck` and the repository's `eslint .` already check types and lint; the build does not repeat them.
  typescript: { ignoreBuildErrors: true },
  eslint: { ignoreDuringBuilds: true },
  // A client-side link keeps the document it left, so the frame policy cannot sit on the report page alone: every page of the dashboard
  // lets a frame show only its own files, and a report's script cannot send its frame to another address. The API proxy keeps the server's policy.
  headers: () =>
    Promise.resolve([
      {
        source: '/((?!swarmloop-api).*)',
        headers: [{ key: 'Content-Security-Policy', value: "frame-src 'self'" }],
      },
    ]),
};

export default nextConfig;
