import type { Metadata } from "next";
import { ArrowDownUp } from "lucide-react";
import { ToolPageShell } from "@/components/tool/tool-page-shell";
import { ReorderPagesTool } from "./_components/reorder-pages-tool";

export const metadata: Metadata = {
  title: "Reorder PDF Pages — UpdatePDF",
};

export default function ReorderPagesPage() {
  return (
    <ToolPageShell
      name="Reorder Pages"
      description="Shuffle the page order of any PDF — drag-and-drop style."
      icon={ArrowDownUp}
      gradient="linear-gradient(135deg, #2563EB 0%, #38BDF8 100%)"
      creditCost={1}
    >
      <ReorderPagesTool />
    </ToolPageShell>
  );
}
