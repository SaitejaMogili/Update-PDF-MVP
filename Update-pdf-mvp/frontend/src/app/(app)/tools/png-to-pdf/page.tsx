import type { Metadata } from "next";
import { FileImage } from "lucide-react";
import { ToolPageShell } from "@/components/tool/tool-page-shell";
// Reuse the same multi-image tool — the API accepts PNG, JPG, and WebP.
import { JpgToPdfTool } from "../jpg-to-pdf/_components/jpg-to-pdf-tool";

export const metadata: Metadata = {
  title: "PNG to PDF — UpdatePDF",
};

export default function PngToPdfPage() {
  return (
    <ToolPageShell
      name="PNG to PDF"
      description="Combine PNG (and JPG / WebP) images into a single PDF — one image per page."
      icon={FileImage}
      gradient="linear-gradient(135deg, #2563EB 0%, #38BDF8 100%)"
      creditCost={1}
    >
      <JpgToPdfTool />
    </ToolPageShell>
  );
}
