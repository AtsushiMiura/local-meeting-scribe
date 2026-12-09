import type { MeetingSession, TranscriptChunk } from "../types";

export function formatTimestamp(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const mm = String(Math.floor(s / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return `${mm}:${ss}`;
}

export function buildSafeFilename(session: MeetingSession): string {
  const d = new Date(session.createdAt);
  const stamp = [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, "0"),
    String(d.getDate()).padStart(2, "0"),
    "_",
    String(d.getHours()).padStart(2, "0"),
    String(d.getMinutes()).padStart(2, "0")
  ].join("");

  const cleanTitle = session.title
    .trim()
    .replace(/[\\/:*?"<>|]/g, "_")
    .replace(/\s+/g, "_")
    .slice(0, 48);

  return `${stamp}_${cleanTitle || "meeting"}.md`;
}

export function formatMeetingMarkdown(session: MeetingSession, chunks: TranscriptChunk[]): string {
  const dateStr = new Date(session.createdAt).toLocaleString("ja-JP", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  });

  const modeLabel: Record<string, string> = {
    mic: "対面マイク",
    hybrid: "ハイブリッド (マイク + システム音声)",
    system: "システム音声のみ"
  };

  const lines: string[] = [
    `# ${session.title || "会議メモ"}`,
    "",
    `- 日時: ${dateStr}`,
    `- 録音モード: ${modeLabel[session.captureMode] ?? session.captureMode}`,
    `- 言語 / モード: ${session.language} / ${session.transcriptMode}`,
    `- 録音時間: ${formatTimestamp(session.durationSec)}`,
    ""
  ];

  if (session.summaryMarkdown.trim()) {
    lines.push(session.summaryMarkdown.trim(), "");
  } else {
    lines.push("## 会議の要約", "（未生成）", "");
  }

  lines.push("## 文字起こし全文", "");
  if (chunks.length === 0) {
    lines.push("（文字起こしなし）");
  } else {
    for (const ch of chunks) {
      const text = (ch.correctedText || ch.rawText).trim();
      if (!text) continue;
      lines.push(`- **[${formatTimestamp(ch.startSec)} - ${formatTimestamp(ch.endSec)}]** ${text}`);
    }
  }
  lines.push("");

  return lines.join("\n");
}

export function downloadMarkdownFile(filename: string, content: string): void {
  const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Save Markdown directly into a user-selected local folder (e.g. OneDrive sync folder)
 * using the File System Access API — zero OAuth or Entra ID setup required.
 */
export async function saveMarkdownToDirectory(
  dirHandle: FileSystemDirectoryHandle,
  filename: string,
  content: string
): Promise<void> {
  const handleWithPerm = dirHandle as FileSystemDirectoryHandle & {
    queryPermission?: (desc: { mode: "readwrite" }) => Promise<PermissionState>;
    requestPermission?: (desc: { mode: "readwrite" }) => Promise<PermissionState>;
  };

  if (handleWithPerm.queryPermission) {
    let perm = await handleWithPerm.queryPermission({ mode: "readwrite" });
    if (perm !== "granted" && handleWithPerm.requestPermission) {
      perm = await handleWithPerm.requestPermission({ mode: "readwrite" });
    }
    if (perm !== "granted") {
      throw new Error("保存先フォルダへの書き込み権限が許可されませんでした。");
    }
  }

  const fileHandle = await dirHandle.getFileHandle(filename, { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(content);
  await writable.close();
}
