import path from "node:path";
import type { NextConfig } from "next";
import { routing } from "./src/i18n/routing";

const requestConfig = "./src/i18n/request.ts";

const nextConfig: NextConfig = {
  distDir: process.env.NEXT_DIST_DIR || ".next",
  images: {
    deviceSizes: [384, 640, 750, 828, 1080, 1200, 1920, 2048, 3840],
    minimumCacheTTL: 2678400,
  },
  turbopack: {
    resolveAlias: { "next-intl/config": requestConfig },
  },
  async headers() {
    return [
      {
        source: "/maplibre/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=86400, stale-while-revalidate=604800" }],
      },
      {
        source: "/data/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=3600, stale-while-revalidate=86400" }],
      },
      {
        source: "/logo.svg",
        headers: [{ key: "Cache-Control", value: "public, max-age=604800, stale-while-revalidate=2592000" }],
      },
    ];
  },
  async redirects() {
    return [{ source: `/:locale(${routing.locales.join("|")})/settings`, destination: "/:locale/account", permanent: false }];
  },
  webpack(config) {
    config.resolve.alias["next-intl/config"] = path.resolve(
      __dirname,
      requestConfig,
    );
    return config;
  },
};

export default nextConfig;
