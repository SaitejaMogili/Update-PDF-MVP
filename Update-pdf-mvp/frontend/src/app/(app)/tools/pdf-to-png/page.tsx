import type { Metadata } from "next";
import { Image as ImageIcon } from "lucide-react";
import { ToolPageShell } from "@/components/tool/tool-page-shell";
import { PdfToPngTool } from "./_components/pdf-to-png-tool";

export const metadata: Metadata = {
  title: "PDF to PNG — UpdatePDF",
};

export default function PdfToPngPage() {
  return (
    <ToolPageShell
      name="PDF to PNG"
      description="Convert every PDF page to a high-quality PNG image, bundled into a ZIP."
      icon={ImageIcon}
      gradient="linear-gradient(135deg, #2563EB 0%, #38BDF8 100%)"
      creditCost={1}
    >
      <PdfToPngTool />
    </ToolPageShell>
  );
}
