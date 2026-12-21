import type { Metadata } from "next";
import { Copy } from "lucide-react";
import { ToolPageShell } from "@/components/tool/tool-page-shell";
import { DuplicatePagesTool } from "./_components/duplicate-pages-tool";

export const metadata: Metadata = {
  title: "Duplicate PDF Pages — UpdatePDF",
};

export default function DuplicatePagesPage() {
  return (
    <ToolPageShell
      name="Duplicate Pages"
      description="Make extra copies of selected pages, inserted right after the originals."
      icon={Copy}
      gradient="linear-gradient(135deg, #2563EB 0%, #38BDF8 100%)"
      creditCost={1}
    >
      <DuplicatePagesTool />
    </ToolPageShell>
  );
}
