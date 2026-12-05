import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // The workspace packages run as plain Node modules on the server: they read the
  // repo's .env, the mirror node and the local details store.
  serverExternalPackages: [
    "@wagewright/core",
    "@wagewright/hedera",
    "@wagewright/ens",
    "@hiero-ledger/sdk",
  ],
};

export default nextConfig;
