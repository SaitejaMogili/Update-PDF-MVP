import type { Metadata } from "next";
import { FilePlus } from "lucide-react";
import { ToolPageShell } from "@/components/tool/tool-page-shell";
import { AddBlankPageTool } from "./_components/add-blank-page-tool";

export const metadata: Metadata = {
  title: "Add Blank Page to PDF — UpdatePDF",
};

export default function AddBlankPagePage() {
  return (
    <ToolPageShell
      name="Add Blank Page"
      description="Insert a blank page at any position — first, last, or in between."
      icon={FilePlus}
      gradient="linear-gradient(135deg, #2563EB 0%, #38BDF8 100%)"
      creditCost={1}
    >
      <AddBlankPageTool />
    </ToolPageShell>
  );
}
