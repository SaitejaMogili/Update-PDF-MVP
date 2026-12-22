"use client";

import { useCallback, useRef, useState } from "react";
import { FileText, Upload, Loader2, Download, CheckCircle, Image as ImageIcon } from "lucide-react";
import { Button } from "@/components/ui/button";

type Phase = "idle" | "uploading" | "processing" | "done" | "error";

function fmt(b: number) {
  if (b < 1024) return `${b} B`;
  if (b < 1_048_576) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / 1_048_576).toFixed(1)} MB`;
}

export function PdfToPngTool() {
  const [phase, setPhase] = useState<Phase>("idle");
  const [file, setFile] = useState<File | null>(null);
  const [downloadUrl, setDownloadUrl] = useState<string | null>(null);
  const [isZip, setIsZip] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const pickFile = useCallback((f: File) => {
    if (f.type !== "application/pdf") return;
    setFile(f); setPhase("idle"); setDownloadUrl(null); setErrorMsg(null);
  }, []);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault(); setIsDragging(false);
    const f = e.dataTransfer.files[0]; if (f) pickFile(f);
  }, [pickFile]);

  const reset = () => { setPhase("idle"); setFile(null); setDownloadUrl(null); setErrorMsg(null); };

  const handleSubmit = async () => {
    if (!file) return;
    setPhase("uploading"); setErrorMsg(null);
    try {
      const u = await fetch("/api/upload", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename: file.name, contentType: "application/pdf", sizeBytes: file.size }),
      });
      if (!u.ok) throw new Error((await u.json()).error ?? "Upload failed");
      const { fileId, uploadUrl } = await u.json();
      const put = await fetch(uploadUrl, { method: "PUT", headers: { "Content-Type": "application/pdf" }, body: file });
      if (!put.ok) throw new Error("Failed to upload file");

      setPhase("processing");
      const res = await fetch("/api/tools/pdf-to-png", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fileId }),
      });
      if (!res.ok) throw new Error((await res.json()).error ?? "Failed");
      const { jobId } = await res.json();

      let n = 0;
      while (n < 60) {  // image conversions can take longer
        await new Promise((r) => setTimeout(r, 1500));
        const poll = await (await fetch(`/api/jobs/${jobId}`)).json();
        if (poll.status === "done" && poll.downloadUrl) {
          setDownloadUrl(poll.downloadUrl);
          setIsZip(String(poll.filename ?? ".zip").toLowerCase().endsWith(".zip"));
          setPhase("done");
          return;
        }
        if (poll.status === "failed") throw new Error(poll.error ?? "Server-side failure");
        n++;
      }
      throw new Error("Timed out");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Something went wrong"); setPhase("error");
    }
  };

  if (phase === "done" && downloadUrl) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center shadow-sm">
        <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-emerald-50">
          <CheckCircle className="h-7 w-7 text-emerald-600" />
        </div>
        <h2 className="mb-1 text-lg font-bold text-slate-900">PNG images ready!</h2>
        <p className="mb-6 text-sm text-slate-500">{isZip ? "One PNG per page, packaged in a ZIP." : "Your page has been converted to a PNG."}</p>
        <div className="flex items-center justify-center gap-3">
          <a href={downloadUrl} download>
            <Button className="gap-2 bg-blue-600 hover:bg-blue-700 text-white">
              <Download className="h-4 w-4" /> {isZip ? "Download ZIP" : "Download PNG"}
            </Button>
          </a>
          <Button variant="outline" onClick={reset}>Convert another</Button>
        </div>
      </div>
    );
  }

  if (phase === "processing" || phase === "uploading") {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center shadow-sm">
        <Loader2 className="mx-auto mb-4 h-10 w-10 animate-spin text-blue-600" />
        <p className="font-semibold text-slate-900">{phase === "uploading" ? "Uploading…" : "Rendering PNG images…"}</p>
        <p className="mt-1 text-sm text-slate-500">This can take 30–60 seconds for large PDFs.</p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {!file && (
        <div
          onClick={() => inputRef.current?.click()}
          onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleDrop}
          className={`cursor-pointer rounded-2xl border-2 border-dashed p-12 text-center transition-all ${
            isDragging ? "border-blue-500 bg-blue-50" : "border-slate-200 bg-white hover:border-blue-400 hover:bg-slate-50"
          }`}
        >
          <div
            className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-2xl text-white shadow-sm"
            style={{ background: "linear-gradient(135deg, #2563EB 0%, #38BDF8 100%)" }}
          >
            <Upload className="h-7 w-7" />
          </div>
          <p className="mb-1 text-base font-semibold text-slate-900">Drop your PDF here</p>
          <p className="text-sm text-slate-500">or click to browse</p>
        </div>
      )}

      {file && phase === "idle" && (
        <div className="rounded-2xl border border-slate-200 bg-white shadow-sm">
          <div className="flex items-center gap-3 border-b border-slate-100 px-5 py-4">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-blue-50 text-blue-600">
              <FileText className="h-5 w-5" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-slate-800">{file.name}</p>
              <p className="font-mono text-[11px] text-slate-400">{fmt(file.size)}</p>
            </div>
            <button onClick={reset} className="text-xs text-slate-400 hover:text-slate-600">Change</button>
          </div>
          <div className="flex items-center justify-between px-5 py-4">
            <p className="text-xs text-slate-400">1 credit will be used</p>
            <Button onClick={handleSubmit} className="gap-2 bg-blue-600 hover:bg-blue-700 text-white">
              <ImageIcon className="h-4 w-4" /> Convert to PNG
            </Button>
          </div>
        </div>
      )}

      {phase === "error" && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-5 py-4">
          <p className="text-sm font-semibold text-red-700">Something went wrong</p>
          <p className="mt-0.5 text-sm text-red-600">{errorMsg}</p>
          <button onClick={() => { setPhase("idle"); setErrorMsg(null); }} className="mt-3 text-xs font-medium text-red-700 underline">
            Try again
          </button>
        </div>
      )}

      <input ref={inputRef} type="file" accept="application/pdf" className="hidden"
        onChange={(e) => { const f = e.target.files?.[0]; if (f) pickFile(f); }} />
    </div>
  );
}
