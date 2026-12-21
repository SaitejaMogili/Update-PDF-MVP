import type { Metadata } from "next";
import { FileType } from "lucide-react";
import { ToolPageShell } from "@/components/tool/tool-page-shell";
import { PdfToTextTool } from "./_components/pdf-to-text-tool";

export const metadata: Metadata = {
  title: "PDF to Text — UpdatePDF",
};

export default function PdfToTextPage() {
  return (
    <ToolPageShell
      name="PDF to Text"
      description="Extract every word from a PDF into a plain .txt file you can search, edit, or paste anywhere."
      icon={FileType}
      gradient="linear-gradient(135deg, #2563EB 0%, #38BDF8 100%)"
      creditCost={1}
    >
      <PdfToTextTool />
    </ToolPageShell>
  );
}
