import type { NextConfig } from "next";
import path from "path";

const nextConfig: NextConfig = {
  /* config options here */
  devIndicators: false,
  outputFileTracingRoot: path.resolve(__dirname),
  experimental: {
    proxyClientMaxBodySize: "20mb",
  },
  turbopack: {
    root: path.resolve(__dirname),
  },
};

export default nextConfig;

