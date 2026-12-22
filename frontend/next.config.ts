import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Load pdf.js from node_modules at runtime instead of bundling it, so its worker module
  // (imported by src/lib/pdf-text.ts) resolves the same way it does in plain Node.
  serverExternalPackages: ["pdfjs-dist"],
  // Fonts read at runtime by src/lib/pdf/fonts.ts must be deployed with every route that renders PDFs.
  outputFileTracingIncludes: {
    "/api/tools/cheque": ["./src/assets/fonts/**/*"],
    "/api/tools/invoice": ["./src/assets/fonts/**/*"],
    "/api/invoices/[id]/generate": ["./src/assets/fonts/**/*"],
    "/api/templates/[slug]/render": ["./src/assets/fonts/**/*"],
  },
};

export default nextConfig;
