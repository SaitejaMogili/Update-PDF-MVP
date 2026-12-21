"use client";

import { useCallback, useRef, useState } from "react";
import {
  FileText, Upload, Loader2, Download, CheckCircle, ArrowDownUp,
  ChevronUp, ChevronDown, RotateCcw, GripVertical,
} from "lucide-react";
import { Button } from "@/components/ui/button";

type Phase = "idle" | "loading" | "ready" | "uploading" | "processing" | "done" | "error";

function fmt(b: number) {
  if (b < 1024) return `${b} B`;
  if (b < 1_048_576) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / 1_048_576).toFixed(1)} MB`;
}

export function ReorderPagesTool() {
  const [phase, setPhase] = useState<Phase>("idle");
  const [file, setFile] = useState<File | null>(null);
  // Original page count and the current order (1-indexed page numbers)
  const [order, setOrder] = useState<number[]>([]);
  const [downloadUrl, setDownloadUrl] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const pickFile = useCallback(async (f: File) => {
    if (f.type !== "application/pdf") return;
    setFile(f); setPhase("loading"); setDownloadUrl(null); setErrorMsg(null);

    try {
      // pdf-lib works in the browser — load and count pages
      const { PDFDocument } = await import("pdf-lib");
      const ab = await f.arrayBuffer();
      const doc = await PDFDocument.load(ab);
      const count = doc.getPageCount();
      setOrder(Array.from({ length: count }, (_, i) => i + 1));
      setPhase("ready");
    } catch {
      setErrorMsg("Could not read the PDF — is it valid?");
      setPhase("error");
    }
  }, []);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault(); setIsDragging(false);
    const f = e.dataTransfer.files[0]; if (f) void pickFile(f);
  }, [pickFile]);

  const reset = () => {
    setPhase("idle"); setFile(null); setOrder([]); setDownloadUrl(null); setErrorMsg(null);
  };

  const move = (idx: number, dir: -1 | 1) => {
    setOrder((prev) => {
      const next = idx + dir;
      if (next < 0 || next >= prev.length) return prev;
      const copy = [...prev];
      [copy[idx], copy[next]] = [copy[next], copy[idx]];
      return copy;
    });
  };

  const resetOrder = () => setOrder((prev) => [...prev].sort((a, b) => a - b));

  const reverseOrder = () => setOrder((prev) => [...prev].reverse());

  // HTML5 native drag-and-drop
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const onDragStart = (idx: number) => () => setDragIdx(idx);
  const onDragOver = (idx: number) => (e: React.DragEvent) => {
    e.preventDefault();
    if (dragIdx === null || dragIdx === idx) return;
    setOrder((prev) => {
      const copy = [...prev];
      const [moved] = copy.splice(dragIdx, 1);
      copy.splice(idx, 0, moved);
      return copy;
    });
    setDragIdx(idx);
  };
  const onDragEnd = () => setDragIdx(null);

  const handleSubmit = async () => {
    if (!file || order.length === 0) return;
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
      const res = await fetch("/api/tools/reorder-pages", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fileId, order }),
      });
      if (!res.ok) throw new Error((await res.json()).error ?? "Failed");
      const { jobId } = await res.json();

      let n = 0;
      while (n < 30) {
        await new Promise((r) => setTimeout(r, 1500));
        const poll = await (await fetch(`/api/jobs/${jobId}`)).json();
        if (poll.status === "done" && poll.downloadUrl) { setDownloadUrl(poll.downloadUrl); setPhase("done"); return; }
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
        <h2 className="mb-6 text-lg font-bold text-slate-900">Pages reordered!</h2>
        <div className="flex items-center justify-center gap-3">
          <a href={downloadUrl} download>
            <Button className="gap-2 bg-blue-600 hover:bg-blue-700 text-white">
              <Download className="h-4 w-4" /> Download
            </Button>
          </a>
          <Button variant="outline" onClick={reset}>Do another</Button>
        </div>
      </div>
    );
  }

  if (phase === "uploading" || phase === "processing" || phase === "loading") {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center shadow-sm">
        <Loader2 className="mx-auto mb-4 h-10 w-10 animate-spin text-blue-600" />
        <p className="font-semibold text-slate-900">
          {phase === "loading" ? "Reading PDF…" : phase === "uploading" ? "Uploading…" : "Reordering pages…"}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {!file && phase === "idle" && (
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

      {file && phase === "ready" && (
        <div className="rounded-2xl border border-slate-200 bg-white shadow-sm">
          <div className="flex items-center gap-3 border-b border-slate-100 px-5 py-4">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-blue-50 text-blue-600">
              <FileText className="h-5 w-5" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-slate-800">{file.name}</p>
              <p className="font-mono text-[11px] text-slate-400">{fmt(file.size)} · {order.length} page{order.length !== 1 ? "s" : ""}</p>
            </div>
            <button onClick={reset} className="text-xs text-slate-400 hover:text-slate-600">Change</button>
          </div>

          <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3">
            <p className="text-xs text-slate-500">Drag a page, or use arrows to move it.</p>
            <div className="flex items-center gap-2">
              <button onClick={resetOrder} className="flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-slate-500 hover:bg-slate-50 hover:text-slate-700">
                <RotateCcw className="h-3 w-3" /> Reset
              </button>
              <button onClick={reverseOrder} className="flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-slate-500 hover:bg-slate-50 hover:text-slate-700">
                <ArrowDownUp className="h-3 w-3" /> Reverse
              </button>
            </div>
          </div>

          <div className="grid max-h-[420px] grid-cols-2 gap-2 overflow-y-auto p-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
            {order.map((pageNum, idx) => (
              <div
                key={`${pageNum}-${idx}`}
                draggable
                onDragStart={onDragStart(idx)}
                onDragOver={onDragOver(idx)}
                onDragEnd={onDragEnd}
                className={`group relative flex aspect-[3/4] cursor-grab flex-col items-center justify-center rounded-lg border bg-white p-2 shadow-sm transition-all active:cursor-grabbing ${
                  dragIdx === idx ? "border-blue-400 ring-2 ring-blue-100" : "border-slate-200 hover:border-blue-300"
                }`}
              >
                <GripVertical className="absolute left-1 top-1 h-3 w-3 text-slate-300 opacity-0 group-hover:opacity-100" />
                <span className="text-2xl font-bold text-slate-300">{pageNum}</span>
                <span className="mt-1 text-[10px] font-medium text-slate-500">Position {idx + 1}</span>
                <div className="absolute bottom-1 right-1 flex flex-col gap-0.5 opacity-0 group-hover:opacity-100">
                  <button
                    onClick={() => move(idx, -1)} disabled={idx === 0}
                    className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-30 disabled:cursor-not-allowed"
                  ><ChevronUp className="h-3 w-3" /></button>
                  <button
                    onClick={() => move(idx, 1)} disabled={idx === order.length - 1}
                    className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-30 disabled:cursor-not-allowed"
                  ><ChevronDown className="h-3 w-3" /></button>
                </div>
              </div>
            ))}
          </div>

          <div className="flex items-center justify-between border-t border-slate-100 px-5 py-4">
            <p className="text-xs text-slate-400">1 credit will be used</p>
            <Button onClick={handleSubmit} className="gap-2 bg-blue-600 hover:bg-blue-700 text-white">
              <ArrowDownUp className="h-4 w-4" /> Apply new order
            </Button>
          </div>
        </div>
      )}

      {phase === "error" && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-5 py-4">
          <p className="text-sm font-semibold text-red-700">Something went wrong</p>
          <p className="mt-0.5 text-sm text-red-600">{errorMsg}</p>
          <button onClick={reset} className="mt-3 text-xs font-medium text-red-700 underline">
            Try again
          </button>
        </div>
      )}

      <input ref={inputRef} type="file" accept="application/pdf" className="hidden"
        onChange={(e) => { const f = e.target.files?.[0]; if (f) void pickFile(f); }} />
    </div>
  );
}
