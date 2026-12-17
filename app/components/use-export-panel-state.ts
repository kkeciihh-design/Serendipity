"use client";

import { useCallback, useEffect, useState } from "react";
import { appendExportFile, exportChangeReason, type ExportPlanState } from "@/lib/export-client-state";
import type { ExportFileSummary } from "@/lib/export-snapshot";
import { businessFetch } from "@/lib/business-fetch";
import { readJson } from "./use-export-request";

export type ExportPanelData = {
  plan: (ExportPlanState & { requestRevision: number; dates: string[] }) | null;
  files: ExportFileSummary[];
};

type ExportRequestKind = "read" | "generate" | "file";
type ExportRequestRunner = (
  kind: ExportRequestKind,
  timeoutMs: number,
  action: (controller: AbortController) => Promise<void>,
) => Promise<void>;
type ExportRequestError = { kind: ExportRequestKind; message: string } | null;
type ExportPanelStateOptions<Panel extends ExportPanelData> = {
  endpoint: string;
  kind?: "text" | "long-image" | "pdf";
  run: ExportRequestRunner;
  cancel: () => void;
  error: ExportRequestError;
  keepSelectedFile?: boolean;
  afterRead?: (
    panel: Panel,
    signal: AbortSignal,
  ) => Promise<ExportFileSummary | null | undefined>;
};

export function useExportPanelState<Panel extends ExportPanelData>({
  endpoint,
  kind,
  run,
  cancel,
  error,
  keepSelectedFile = false,
  afterRead,
}: ExportPanelStateOptions<Panel>) {
  const [data, setData] = useState<Panel | null>(null);
  const [file, setFile] = useState<ExportFileSummary | null>(null);
  const [stopped, setStopped] = useState(false);
  const [generatedMessage, setGeneratedMessage] = useState("");

  const read = useCallback(async () => {
    setStopped(false);
    await run("read", 15_000, async (controller) => {
      const suffix = kind ? `?kind=${encodeURIComponent(kind)}` : "";
      const response = await businessFetch(`${endpoint}${suffix}`, {
        cache: "no-store",
        signal: controller.signal,
      });
      const panel = await readJson<Panel>(
        response,
        "没能载入导出记录，请点「刷新」再试。",
      );
      if (controller.signal.aborted) return;
      setGeneratedMessage("");
      setData(panel);
      const selectedAfterRead = await afterRead?.(panel, controller.signal);
      if (controller.signal.aborted) return;
      const selection = selectedAfterRead === undefined
        ? panel.files[0] ?? null
        : selectedAfterRead;
      setFile((current) => keepSelectedFile && current ? current : selection);
    });
  }, [afterRead, endpoint, keepSelectedFile, kind, run]);

  useEffect(() => {
    void read();
    return () => cancel();
  }, [cancel, read]);

  const appendGeneratedFile = useCallback((nextFile: ExportFileSummary, nextPlan?: Panel["plan"]) => {
    setFile(nextFile);
    setData((current) => current
      ? {
          ...current,
          plan: nextPlan === undefined ? current.plan : nextPlan,
          files: appendExportFile(current.files, nextFile),
        }
      : current);
  }, []);

  const plan = data?.plan ?? null;
  const outdated = file && data ? exportChangeReason(file, plan) : null;
  const loading = !data && !error;

  return {
    data,
    setData,
    file,
    setFile,
    plan,
    outdated,
    loading,
    read,
    stopped,
    setStopped,
    generatedMessage,
    setGeneratedMessage,
    appendGeneratedFile,
  };
}
