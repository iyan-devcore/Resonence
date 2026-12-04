import type { NextConfig } from "next";
import path from "path";

const nextConfig: NextConfig = {
  /* config options here */
  devIndicators: false,
  // pdfkit reads its font metrics from node_modules at runtime
  serverExternalPackages: ["pdfkit"],
  outputFileTracingRoot: path.resolve(__dirname),
  experimental: {
    proxyClientMaxBodySize: "20mb",
  },
  turbopack: {
    root: path.resolve(__dirname),
  },
};

export default nextConfig;

