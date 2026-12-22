import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Fonts read at runtime by src/lib/pdf/fonts.ts must be deployed with every route that renders PDFs.
  outputFileTracingIncludes: {
    "/api/tools/cheque": ["./src/assets/fonts/**/*"],
    "/api/tools/invoice": ["./src/assets/fonts/**/*"],
    "/api/invoices/[id]/generate": ["./src/assets/fonts/**/*"],
    "/api/templates/[slug]/render": ["./src/assets/fonts/**/*"],
  },
};

export default nextConfig;
