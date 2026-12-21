import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Fonts read at runtime by src/lib/pdf/fonts.ts must be deployed with these routes.
  outputFileTracingIncludes: {
    "/api/tools/cheque": ["./src/assets/fonts/**/*"],
    "/api/templates/[slug]/render": ["./src/assets/fonts/**/*"],
  },
};

export default nextConfig;
