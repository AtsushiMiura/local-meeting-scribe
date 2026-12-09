import * as React from "react";
import {
  BookOpen,
  Copy,
  Download,
  FileText,
  FolderOpen,
  History,
  KeyRound,
  Mic,
  Moon,
  Plus,
  Send,
  Settings2,
  ShieldCheck,
  Sparkles,
  Square,
  Sun,
  Trash2,
  Upload,
  ZapOff
} from "lucide-react";
import { MeetingAudioCapture } from "@/audio/capture";
import { RecordingTranscript } from "@/audio/recordingTranscript";
import { OneDriveTrial } from "@/components/OneDriveTrial";
import { SansanDialog } from "@/components/SansanDialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  buildSafeFilename,
  downloadMarkdownFile,
  formatMeetingMarkdown,
  formatTimestamp,
  saveMarkdownToDirectory
} from "@/export/markdown";
import {
  applyReplacementRules,
  exportGlossaryCsv,
  GLOSSARY_CATEGORIES,
  parseGlossaryCsv,
  SAMPLE_GLOSSARY,
  SAMPLE_REPLACEMENT_RULES
} from "@/glossary/glossary";
import { SANSAN_API_KEY_SECRET_NAME } from "@/integrations/sansan";
import {
  clearModelCaches,
  detectWebGpuCapabilities,
  getStorageUsageSummary,
  requestPersistentStorage
} from "@/ml/cache";
import { ASR_PRESETS, LLM_PRESETS } from "@/ml/presets";
import { WorkerModelClient } from "@/ml/workerClient";
import {
  deleteEncryptedSecret,
  hasEncryptedSecret,
  saveEncryptedSecret
} from "@/storage/cryptoStore";
import {
  clearAllHistory,
  deleteSession,
  getSessionChunks,
  listSessions,
  loadExportDirHandle,
  loadGlossary,
  loadReplacementRules,
  loadSettings,
  purgeExpiredSessions,
  saveRecordingChunk,
  saveExportDirHandle,
  saveGlossary,
  saveReplacementRules,
  saveSession,
  saveSettings
} from "@/storage/db";
import {
  DEFAULT_SETTINGS,
  type AppSettings,
  type AsrBackendType,
  type CaptureMode,
  type GlossaryEntry,
  type MeetingSession,
  type ReplacementRule,
  type SummaryTemplate,
  type TranscriptChunk
} from "@/types";

export function App() {
  const [darkMode, setDarkMode] = React.useState<boolean>(() => {
    const saved = localStorage.getItem("local-scribe-theme");
    if (saved) return saved === "dark";
    return window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? true;
  });

  const [activeTab, setActiveTab] = React.useState("transcript");
  const [gpuBadge, setGpuBadge] = React.useState<{ text: string; warn: boolean }>({
    text: "WebGPU 確認中...",
    warn: false
  });
  const [statusText, setStatusText] = React.useState("待機中（モデル未ロード）");
  const [progressPct, setProgressPct] = React.useState<number | null>(null);
  const [storageInfo, setStorageInfo] = React.useState("容量を確認中...");

  const [settings, setSettings] = React.useState<AppSettings>(DEFAULT_SETTINGS);
  const [glossary, setGlossary] = React.useState<GlossaryEntry[]>([]);
  const [rules, setRules] = React.useState<ReplacementRule[]>([]);
  const [sessions, setSessions] = React.useState<MeetingSession[]>([]);
  const [exportDirHandle, setExportDirHandle] = React.useState<FileSystemDirectoryHandle | null>(
    null
  );

  const [currentSession, setCurrentSession] = React.useState<MeetingSession | null>(null);
  const [currentChunks, setCurrentChunks] = React.useState<TranscriptChunk[]>([]);
  const [meetingTitle, setMeetingTitle] = React.useState("");
  const [summaryText, setSummaryText] = React.useState("");

  const [isRecording, setIsRecording] = React.useState(false);
  const [busyRecord, setBusyRecord] = React.useState(false);
  const [historyBusy, setHistoryBusy] = React.useState(true);
  const [busySummarize, setBusySummarize] = React.useState(false);
  const [elapsedSec, setElapsedSec] = React.useState(0);
  const [levelPct, setLevelPct] = React.useState(0);

  // Glossary & Rule form states
  const [glTerm, setGlTerm] = React.useState("");
  const [glCategory, setGlCategory] = React.useState<string>(GLOSSARY_CATEGORIES[0]);
  const [glReading, setGlReading] = React.useState("");
  const [glAliases, setGlAliases] = React.useState("");
  const [rulePattern, setRulePattern] = React.useState("");
  const [ruleReplacement, setRuleReplacement] = React.useState("");

  // Sansan encrypted API key & Dialog states
  const [sansanKeySaved, setSansanKeySaved] = React.useState(false);
  const [sansanKeyInput, setSansanKeyInput] = React.useState("");
  const [sansanDialogOpen, setSansanDialogOpen] = React.useState(false);

  // Refs for async audio & worker callbacks
  const settingsRef = React.useRef(settings);
  const rulesRef = React.useRef(rules);
  const glossaryRef = React.useRef(glossary);
  const sessionRef = React.useRef(currentSession);
  const chunksRef = React.useRef(currentChunks);
  const isRecordingRef = React.useRef(isRecording);
  const recordStartMsRef = React.useRef(0);
  const timerRef = React.useRef<number | null>(null);
  const transcriptRef = React.useRef<RecordingTranscript | null>(null);
  const captureRef = React.useRef<MeetingAudioCapture | null>(null);
  const transcriptEndRef = React.useRef<HTMLDivElement | null>(null);
  const csvInputRef = React.useRef<HTMLInputElement | null>(null);

  React.useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);
  React.useEffect(() => {
    rulesRef.current = rules;
  }, [rules]);
  React.useEffect(() => {
    glossaryRef.current = glossary;
  }, [glossary]);
  React.useEffect(() => {
    sessionRef.current = currentSession;
  }, [currentSession]);
  React.useEffect(() => {
    chunksRef.current = currentChunks;
  }, [currentChunks]);

  React.useEffect(() => {
    document.documentElement.classList.toggle("dark", darkMode);
    localStorage.setItem("local-scribe-theme", darkMode ? "dark" : "light");
  }, [darkMode]);

  React.useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [currentChunks.length]);

  const modelClientRef = React.useRef<WorkerModelClient | null>(null);
  if (!modelClientRef.current) {
    modelClientRef.current = new WorkerModelClient({
      onStateChange: (_state, detail, percent) => {
        if (detail) setStatusText(detail);
        if (percent !== undefined && percent > 0 && percent < 100) {
          setProgressPct(percent);
        } else {
          setProgressPct(null);
        }
      }
    });
  }

  const refreshStorage = React.useCallback(async () => {
    const info = await getStorageUsageSummary();
    setStorageInfo(info.formatted);
  }, []);

  const refreshHistory = React.useCallback(async () => {
    const list = await listSessions();
    setSessions(list);
    return list;
  }, []);

  React.useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        await requestPersistentStorage();
        const gpu = await detectWebGpuCapabilities();
        if (mounted) {
          setGpuBadge(
            gpu.available
              ? { text: gpu.shaderF16 ? "WebGPU fp16" : "WebGPU", warn: false }
              : { text: "WASM のみ", warn: true }
          );
        }

        const loadedSettings = await loadSettings();
        const loadedGlossary = await loadGlossary(SAMPLE_GLOSSARY);
        const loadedRules = await loadReplacementRules(SAMPLE_REPLACEMENT_RULES);
        const dirHandle = await loadExportDirHandle();
        const hasKey = await hasEncryptedSecret(SANSAN_API_KEY_SECRET_NAME).catch(() => false);
        const purged = await purgeExpiredSessions(loadedSettings.historyRetentionDays);
        const list = await listSessions();

        if (!mounted) return;
        setSettings(loadedSettings);
        setGlossary(loadedGlossary);
        setRules(loadedRules);
        setExportDirHandle(dirHandle);
        setSansanKeySaved(hasKey);
        setSessions(list);

        if (purged > 0) {
          setStatusText(`期限切れの会議履歴を ${purged} 件自動削除しました`);
        }

        if (list.length > 0) {
          const latest = list[0];
          const chs = await getSessionChunks(latest.id);
          if (!mounted) return;
          setCurrentSession(latest);
          setCurrentChunks(chs);
          setMeetingTitle(latest.title);
          setSummaryText(latest.summaryMarkdown || "");
        }
        await refreshStorage();
      } catch (err) {
        if (mounted) setStatusText(`初期化エラー: ${String(err)}`);
      } finally {
        if (mounted) setHistoryBusy(false);
      }
    })();
    return () => {
      mounted = false;
    };
  }, [refreshStorage]);

  async function runSummarization(overrideTemplate?: SummaryTemplate) {
    const sess = sessionRef.current;
    const chs = chunksRef.current;
    if (!sess || chs.length === 0 || !modelClientRef.current) return;

    const effectiveSettings: AppSettings = overrideTemplate
      ? { ...settingsRef.current, summaryTemplate: overrideTemplate }
      : settingsRef.current;

    const fullTranscript = chs
      .map((c) => `[${formatTimestamp(c.startSec)}] ${c.correctedText || c.rawText}`)
      .join("\n");

    setBusySummarize(true);
    setActiveTab("summary");
    setSummaryText("");

    try {
      const summary = await modelClientRef.current.summarizeExclusive({
        transcript: fullTranscript,
        glossary: glossaryRef.current,
        settings: effectiveSettings,
        meetingTitle: meetingTitle.trim() || sess.title,
        onToken: (tok) => setSummaryText((prev) => prev + tok)
      });

      const updated: MeetingSession = {
        ...sess,
        title: meetingTitle.trim() || sess.title,
        summaryMarkdown: summary,
        status: "summarized",
        updatedAt: Date.now()
      };
      sessionRef.current = updated;
      setCurrentSession(updated);
      setSummaryText(summary);
      await saveSession(updated);
      await refreshHistory();
      await refreshStorage();
    } catch (err) {
      setSummaryText(`要約エラー:\n${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusySummarize(false);
    }
  }

  async function startRecording() {
    const client = modelClientRef.current;
    if (!client || captureRef.current || historyBusy || busySummarize) return;
    const options = settingsRef.current;
    const capture = new MeetingAudioCapture(options.chunkTargetSec);
    captureRef.current = capture;
    setBusyRecord(true);
    let savedId: string | undefined;
    try {
      // Ask for display capture in the click handler, before model or storage awaits.
      await capture.start(options.captureMode, {
        onLevel: (rms) => setLevelPct(Math.min(100, Math.round(rms * 420))),
        onChunk: (ev) => {
          if (captureRef.current === capture) transcriptRef.current?.queue.enqueue(ev);
        },
        onTrackWarning: setStatusText,
        onSystemStreamEnded: () => {
          if (captureRef.current !== capture) return;
          if (isRecordingRef.current) void stopRecording();
          else emergencyKillAll();
        }
      }, async () => {
        await client.ensureAsrReady(options);
        await saveSettings(options);
      });
      if (captureRef.current !== capture) return;
      const now = Date.now();
      const session: MeetingSession = {
        id: `sess-${crypto.randomUUID()}`,
        title: meetingTitle.trim() || `会議_${new Date(now).toLocaleDateString("ja-JP")}`,
        createdAt: now,
        updatedAt: now,
        captureMode: options.captureMode,
        language: options.language,
        transcriptMode: options.transcriptMode,
        summaryMarkdown: "",
        status: "recording",
        durationSec: 0
      };
      await saveSession(session);
      savedId = session.id;
      if (captureRef.current !== capture) return;
      const transcript = new RecordingTranscript(session, {
        transcribe: (samples) => client.transcribeChunk(samples, options),
        correct: (text) => applyReplacementRules(text, rulesRef.current),
        save: saveRecordingChunk,
        onUpdate: (updated, chunks) => {
          sessionRef.current = updated;
          chunksRef.current = chunks;
          setCurrentSession(updated);
          setCurrentChunks(chunks);
        },
        onError: (err) => setStatusText(`文字起こしエラー: ${String(err)}`),
        onDrop: () => setStatusText("推論が遅延したため古い未処理チャンクをスキップしました")
      });
      transcriptRef.current = transcript;
      sessionRef.current = session;
      chunksRef.current = [];
      setCurrentSession(session);
      setCurrentChunks([]);
      setSummaryText("");
      recordStartMsRef.current = now;
      setElapsedSec(0);
      isRecordingRef.current = true;
      setIsRecording(true);
      timerRef.current = window.setInterval(() => {
        setElapsedSec((Date.now() - now) / 1000);
      }, 500);
    } catch (err) {
      if (captureRef.current === capture) {
        capture.stop();
        client.forceKill("録音開始を中止しました");
        captureRef.current = null;
        setLevelPct(0);
        setBusyRecord(false);
        setStatusText(`録音開始失敗: ${String(err)}`);
      }
    } finally {
      if (captureRef.current === capture) setBusyRecord(false);
      else if (savedId) await deleteSession(savedId);
    }
  }

  async function stopRecording(discardPending = false) {
    const capture = captureRef.current;
    const transcript = transcriptRef.current;
    if (!isRecordingRef.current || !capture || !transcript) return;
    isRecordingRef.current = false;
    setIsRecording(false);
    setBusyRecord(true);
    if (timerRef.current !== null) clearInterval(timerRef.current);
    timerRef.current = null;
    const stoppedAt = Date.now();
    const tail = capture.stop();
    setLevelPct(0);
    try {
      if (tail && !discardPending) transcript.queue.enqueue(tail);
      setStatusText("録音を終了しています…");
      await transcript.queue.waitUntilIdle();
      const updated: MeetingSession = {
        ...transcript.session,
        status: "transcribed",
        durationSec: Math.max(transcript.session.durationSec, (stoppedAt - recordStartMsRef.current) / 1000),
        updatedAt: Date.now()
      };
      sessionRef.current = updated;
      setCurrentSession(updated);
      await saveSession(updated);
      await refreshHistory();
      modelClientRef.current?.forceKill("録音終了・ASR メモリ解放済");
      if (!transcript.isCancelled && transcript.chunks.length > 0 && settingsRef.current.autoSummarizeOnStop) {
        await runSummarization();
      }
    } catch (error) {
      modelClientRef.current?.forceKill("録音の終了処理を中断しました");
      setStatusText(`録音終了エラー: ${String(error)}`);
    } finally {
      transcriptRef.current = null;
      captureRef.current = null;
      setBusyRecord(false);
    }
  }

  function emergencyKillAll() {
    const transcript = transcriptRef.current;
    transcript?.cancel();
    modelClientRef.current?.forceKill("緊急停止・GPU/WASM メモリを強制解放しました");
    if (transcript) {
      // An existing stop operation keeps the lock until its pending writes finish.
      if (isRecordingRef.current) void stopRecording(true);
    } else {
      captureRef.current?.stop();
      captureRef.current = null;
      setBusyRecord(false);
      setLevelPct(0);
    }
  }

  async function exportMarkdown(toDirectory: boolean) {
    if (!currentSession) return;
    const md = formatMeetingMarkdown(currentSession, currentChunks);
    const filename = buildSafeFilename(currentSession);
    if (toDirectory && exportDirHandle) {
      try {
        await saveMarkdownToDirectory(exportDirHandle, filename, md);
        setStatusText(`保存完了: ${exportDirHandle.name}/${filename}`);
        return;
      } catch (err) {
        alert(
          `フォルダ保存に失敗したため通常ダウンロードへ切替えます:\n${
            err instanceof Error ? err.message : String(err)
          }`
        );
      }
    }
    downloadMarkdownFile(filename, md);
    setStatusText(`ダウンロード完了: ${filename}`);
  }

  async function handleSaveSettings() {
    const prev = await loadSettings();
    const prevKey = `${prev.asrBackend}|${prev.asrModelBaseUrl}|${prev.llmModelId}|${prev.llmDtype}`;
    const nextKey = `${settings.asrBackend}|${settings.asrModelBaseUrl}|${settings.llmModelId}|${settings.llmDtype}`;
    await saveSettings(settings);
    if (prevKey !== nextKey && !captureRef.current) {
      modelClientRef.current?.forceKill("モデル設定を変更しました（次回実行時に新モデルをロード）");
    } else {
      setStatusText("設定を保存しました");
    }
  }

  const sessionBusy = busyRecord || isRecording || busySummarize || historyBusy;

  async function editHistory(operation: () => Promise<void>) {
    if (sessionBusy || captureRef.current) return;
    setHistoryBusy(true);
    try {
      await operation();
    } catch (error) {
      setStatusText(`履歴操作エラー: ${String(error)}`);
    } finally {
      setHistoryBusy(false);
    }
  }

  const matchedAsrPreset =
    ASR_PRESETS.find(
      (p) => p.backend === settings.asrBackend && p.modelRef === settings.asrModelBaseUrl
    )?.id ?? "custom";

  const matchedLlmPreset =
    LLM_PRESETS.find(
      (p) => p.modelId === settings.llmModelId && p.dtype === settings.llmDtype
    )?.id ?? "custom";

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-background text-foreground">
      {/* Compact Sticky Header */}
      <header className="shrink-0 border-b bg-card/80 px-3 py-2.5 backdrop-blur">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <span
              className={`h-2.5 w-2.5 shrink-0 rounded-full transition-colors ${
                isRecording
                  ? "animate-pulse bg-destructive shadow-[0_0_0_3px_oklch(0.637_0.237_25.331/0.25)]"
                  : "bg-primary"
              }`}
            />
            <h1 className="truncate text-sm font-semibold tracking-tight">Local Scribe</h1>
            <Badge variant={gpuBadge.warn ? "destructive" : "accent"}>{gpuBadge.text}</Badge>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Button
              variant="ghost"
              size="icon"
              onClick={() => setDarkMode((d) => !d)}
              title="ライト / ダーク切替"
            >
              {darkMode ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={emergencyKillAll}
              title="推論ワーカーを即時終了してGPU/WASMメモリを強制解放します"
            >
              <ZapOff className="h-3 w-3" />
              強制解放
            </Button>
          </div>
        </div>

        <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px]">
          <span className="truncate text-muted-foreground">{statusText}</span>
          <span className="shrink-0 font-mono text-xs font-semibold tabular-nums text-primary">
            {formatTimestamp(elapsedSec)}
          </span>
        </div>

        {progressPct !== null && (
          <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-secondary">
            <div
              className="h-full bg-primary transition-all duration-150"
              style={{ width: `${progressPct}%` }}
            />
          </div>
        )}
      </header>

      {/* Compact Control Dock */}
      <section className="shrink-0 space-y-2 border-b bg-card/40 px-3 py-2.5">
        <Input
          value={meetingTitle}
          onChange={(e) => setMeetingTitle(e.target.value)}
          placeholder="会議・商談タイトル（例: 〇〇社 導入ヒアリング）"
        />

        <div className="grid grid-cols-2 gap-1.5">
          <Select
            aria-label="録音モード"
            value={settings.captureMode}
            onChange={(e) =>
              setSettings((s) => ({ ...s, captureMode: e.target.value as CaptureMode }))
            }
          >
            <option value="hybrid">ハイブリッド (マイク＋画面音)</option>
            <option value="mic">対面マイクのみ</option>
            <option value="system">システム音声のみ</option>
          </Select>

          <Select
            aria-label="言語"
            value={settings.language}
            onChange={(e) => setSettings((s) => ({ ...s, language: e.target.value }))}
          >
            <option value="ja">日本語固定 (ja)</option>
            <option value="en">英語固定 (en)</option>
            <option value="auto">自動検出</option>
          </Select>
        </div>

        <div className="grid grid-cols-3 gap-1.5">
          <Button
            variant={isRecording ? "destructive" : "default"}
            onClick={() => (isRecording ? stopRecording() : startRecording())}
            disabled={busyRecord || busySummarize || historyBusy}
          >
            {isRecording ? <Square className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
            {isRecording ? "録音停止" : "録音開始"}
          </Button>
          <Button
            variant="secondary"
            onClick={() => runSummarization()}
            disabled={currentChunks.length === 0 || sessionBusy}
          >
            <Sparkles className="h-3.5 w-3.5 text-primary" />
            AI で要約
          </Button>
          <Button
            variant="outline"
            onClick={() => exportMarkdown(Boolean(exportDirHandle))}
            disabled={currentChunks.length === 0 || busyRecord || busySummarize}
          >
            <Download className="h-3.5 w-3.5" />
            MD 保存
          </Button>
        </div>

        {/* Input Level Meter */}
        <div className="flex items-center gap-2">
          <span className="shrink-0 text-[10px] text-muted-foreground">入力</span>
          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-secondary">
            <div
              className="h-full bg-primary transition-[width] duration-75"
              style={{ width: `${levelPct}%` }}
            />
          </div>
        </div>

        {settings.captureMode !== "mic" && (
          <p className="rounded-md border border-primary/20 bg-accent/60 px-2 py-1 text-[10px] leading-snug text-accent-foreground">
            画面共有ダイアログで「画面全体」を選び「システムオーディオも共有」を ON にしてください。
          </p>
        )}
      </section>

      {/* Main Tabbed Workspace (Independently Scrollable) */}
      <Tabs
        value={activeTab}
        onValueChange={(v) => {
          setActiveTab(v);
          if (v === "settings") refreshStorage().catch(() => {});
        }}
        className="flex min-h-0 flex-1 flex-col px-3 pt-2"
      >
        <TabsList className="shrink-0">
          <TabsTrigger value="transcript" className="gap-1">
            <FileText className="h-3 w-3" />
            文字起こし
          </TabsTrigger>
          <TabsTrigger value="summary" className="gap-1">
            <Sparkles className="h-3 w-3" />
            要約
          </TabsTrigger>
          <TabsTrigger value="glossary" className="gap-1">
            <BookOpen className="h-3 w-3" />
            用語辞書
          </TabsTrigger>
          <TabsTrigger value="settings" className="gap-1">
            <Settings2 className="h-3 w-3" />
            設定
          </TabsTrigger>
        </TabsList>

        {/* Transcript Tab */}
        <TabsContent value="transcript" className="min-h-0 flex-1 overflow-y-auto pb-3">
          {currentChunks.length === 0 ? (
            <div className="flex h-40 items-center justify-center rounded-lg border border-dashed p-4 text-center text-xs text-muted-foreground">
              録音を開始するとリアルタイム文字起こしが追記されます（IndexedDB に自動保存）。
            </div>
          ) : (
            <div className="space-y-2">
              {currentChunks.map((ch) => (
                <Card key={ch.id} className="border-border/80">
                  <CardContent className="p-2.5">
                    <div className="mb-1 font-mono text-[10px] text-primary">
                      {formatTimestamp(ch.startSec)} - {formatTimestamp(ch.endSec)}
                    </div>
                    <p className="whitespace-pre-wrap text-xs leading-relaxed">
                      {ch.correctedText || ch.rawText}
                    </p>
                  </CardContent>
                </Card>
              ))}
              <div ref={transcriptEndRef} />
            </div>
          )}
        </TabsContent>

        {/* Summary & Sansan Tab */}
        <TabsContent value="summary" className="min-h-0 flex-1 overflow-y-auto pb-3">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <Select
                aria-label="要約テンプレート"
                value={settings.summaryTemplate}
                onChange={async (e) => {
                  const tpl = e.target.value as SummaryTemplate;
                  const next = { ...settings, summaryTemplate: tpl };
                  setSettings(next);
                  await saveSettings(next);
                }}
                className="h-7 flex-1 text-[11px]"
              >
                <option value="standard">雛形: 標準議事録</option>
                <option value="sansan-sales">雛形: Sansan 商談コンタクト用</option>
              </Select>
              <Button
                size="sm"
                onClick={() => setSansanDialogOpen(true)}
                disabled={!currentSession?.summaryMarkdown || busyRecord || busySummarize}
              >
                <Send className="h-3 w-3" />
                Sansan へ送信
              </Button>
            </div>

            <div className="flex items-center gap-1.5">
              <Button
                variant="outline"
                size="sm"
                onClick={async () => {
                  await navigator.clipboard.writeText(summaryText);
                  setStatusText("要約をクリップボードへコピーしました");
                }}
                disabled={!summaryText.trim()}
              >
                <Copy className="h-3 w-3" />
                コピー
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => exportMarkdown(true)}
                disabled={!currentSession || busyRecord || busySummarize}
              >
                <FolderOpen className="h-3 w-3" />
                フォルダ保存
              </Button>
            </div>

            <Card>
              <CardContent className="p-3">
                <pre className="min-h-[200px] whitespace-pre-wrap font-sans text-xs leading-relaxed text-card-foreground">
                  {summaryText ||
                    "録音停止後に「AI で要約」を押すと、選択した雛形と用語辞書を参照して補正・要約します。"}
                </pre>
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        {/* Glossary Tab */}
        <TabsContent value="glossary" className="min-h-0 flex-1 overflow-y-auto pb-3">
          <div className="space-y-3">
            <Card>
              <CardHeader>
                <CardTitle>用語辞書（医療・Biz・社内用語・製品名）</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2">
                <div className="grid grid-cols-2 gap-1.5">
                  <Input
                    value={glTerm}
                    onChange={(e) => setGlTerm(e.target.value)}
                    placeholder="正表記 (例: HbA1c)"
                  />
                  <Select value={glCategory} onChange={(e) => setGlCategory(e.target.value)}>
                    {GLOSSARY_CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </Select>
                </div>
                <div className="flex gap-1.5">
                  <Input
                    value={glReading}
                    onChange={(e) => setGlReading(e.target.value)}
                    placeholder="読み (任意)"
                  />
                  <Input
                    value={glAliases}
                    onChange={(e) => setGlAliases(e.target.value)}
                    placeholder="誤変換例 (| 区切り)"
                  />
                  <Button
                    size="sm"
                    onClick={async () => {
                      const term = glTerm.trim();
                      if (!term) return;
                      const aliases = glAliases
                        .split("|")
                        .map((s) => s.trim())
                        .filter(Boolean);
                      const next = [
                        {
                          id: `gl-${Date.now()}`,
                          term,
                          category: glCategory,
                          reading: glReading.trim() || undefined,
                          aliases
                        },
                        ...glossary
                      ];
                      setGlossary(next);
                      await saveGlossary(next);
                      setGlTerm("");
                      setGlReading("");
                      setGlAliases("");
                    }}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    追加
                  </Button>
                </div>

                <div className="flex gap-1.5">
                  <input
                    ref={csvInputRef}
                    type="file"
                    accept=".csv,.txt"
                    hidden
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      const imported = parseGlossaryCsv(await file.text());
                      const next = [...imported, ...glossary];
                      setGlossary(next);
                      await saveGlossary(next);
                      setStatusText(`用語辞書を ${imported.length} 件インポートしました`);
                      e.target.value = "";
                    }}
                  />
                  <Button variant="outline" size="sm" onClick={() => csvInputRef.current?.click()}>
                    <Upload className="h-3 w-3" />
                    CSV 取込
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      downloadMarkdownFile("terminology-glossary.csv", exportGlossaryCsv(glossary))
                    }
                  >
                    <Download className="h-3 w-3" />
                    CSV 書出
                  </Button>
                </div>

                <ul className="space-y-1.5 pt-1">
                  {glossary.map((entry) => (
                    <li
                      key={entry.id}
                      className="flex items-center justify-between gap-2 rounded-md border bg-background px-2.5 py-1.5"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-xs font-medium">{entry.term}</span>
                          {entry.category && <Badge variant="accent">{entry.category}</Badge>}
                        </div>
                        <div className="truncate text-[10px] text-muted-foreground">
                          {[entry.reading, entry.aliases.join(" / ")].filter(Boolean).join(" · ")}
                        </div>
                      </div>
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={async () => {
                          const next = glossary.filter((g) => g.id !== entry.id);
                          setGlossary(next);
                          await saveGlossary(next);
                        }}
                      >
                        <Trash2 className="h-3.5 w-3.5 text-muted-foreground" />
                      </Button>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>即時置換ルール（ASR 直後）</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2">
                <div className="flex gap-1.5">
                  <Input
                    value={rulePattern}
                    onChange={(e) => setRulePattern(e.target.value)}
                    placeholder="誤認識語"
                  />
                  <Input
                    value={ruleReplacement}
                    onChange={(e) => setRuleReplacement(e.target.value)}
                    placeholder="置換後"
                  />
                  <Button
                    size="sm"
                    onClick={async () => {
                      if (!rulePattern.trim() || !ruleReplacement.trim()) return;
                      const next = [
                        {
                          id: `rule-${Date.now()}`,
                          pattern: rulePattern.trim(),
                          replacement: ruleReplacement.trim()
                        },
                        ...rules
                      ];
                      setRules(next);
                      await saveReplacementRules(next);
                      setRulePattern("");
                      setRuleReplacement("");
                    }}
                  >
                    追加
                  </Button>
                </div>
                <ul className="space-y-1">
                  {rules.map((rule) => (
                    <li
                      key={rule.id}
                      className="flex items-center justify-between rounded-md border bg-background px-2.5 py-1 text-xs"
                    >
                      <span className="truncate">
                        {rule.pattern} → <strong className="text-primary">{rule.replacement}</strong>
                      </span>
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={async () => {
                          const next = rules.filter((r) => r.id !== rule.id);
                          setRules(next);
                          await saveReplacementRules(next);
                        }}
                      >
                        <Trash2 className="h-3.5 w-3.5 text-muted-foreground" />
                      </Button>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        {/* Settings & History Tab */}
        <TabsContent value="settings" className="min-h-0 flex-1 overflow-y-auto pb-3">
          <div className="space-y-3">
            <OneDriveTrial />
            {/* Sansan API Key (AES-GCM Encrypted) */}
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center justify-between">
                  <span className="flex items-center gap-1.5">
                    <KeyRound className="h-3.5 w-3.5 text-primary" />
                    Sansan API 連携（AES-GCM 暗号化保管）
                  </span>
                  <Badge variant={sansanKeySaved ? "accent" : "secondary"}>
                    {sansanKeySaved ? "設定済" : "未設定"}
                  </Badge>
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-2">
                <p className="text-[11px] text-muted-foreground">
                  各自の Sansan 個人 API Key を入力してください。Web Crypto (AES-GCM 256-bit) で暗号化してローカル保存します。
                </p>
                <div className="flex gap-1.5">
                  <Input
                    type="password"
                    value={sansanKeyInput}
                    onChange={(e) => setSansanKeyInput(e.target.value)}
                    placeholder={sansanKeySaved ? "新しい API Key で上書き..." : "32桁の API Key を入力"}
                  />
                  <Button
                    size="sm"
                    onClick={async () => {
                      if (!sansanKeyInput.trim()) return;
                      await saveEncryptedSecret(SANSAN_API_KEY_SECRET_NAME, sansanKeyInput.trim());
                      setSansanKeyInput("");
                      setSansanKeySaved(true);
                      setStatusText("Sansan API Key を暗号化して保存しました");
                    }}
                  >
                    <ShieldCheck className="h-3.5 w-3.5" />
                    保存
                  </Button>
                  {sansanKeySaved && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={async () => {
                        await deleteEncryptedSecret(SANSAN_API_KEY_SECRET_NAME);
                        setSansanKeySaved(false);
                        setStatusText("Sansan API Key を削除しました");
                      }}
                    >
                      削除
                    </Button>
                  )}
                </div>
              </CardContent>
            </Card>

            {/* Storage & Kill Controls */}
            <Card>
              <CardHeader>
                <CardTitle>ストレージ・暴走対策</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2">
                <p className="text-[11px] text-muted-foreground">{storageInfo}</p>
                <div className="flex gap-1.5">
                  <Button
                    variant="destructive"
                    size="sm"
                    onClick={async () => {
                      emergencyKillAll();
                      await clearModelCaches();
                      await refreshStorage();
                      setStatusText("モデルキャッシュをすべて削除しました");
                    }}
                  >
                    モデルキャッシュ削除
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={sessionBusy}
                    onClick={() => editHistory(async () => {
                      if (!confirm("保存されている会議の文字起こし・要約履歴をすべて削除しますか？"))
                        return;
                      await clearAllHistory();
                      setCurrentSession(null);
                      setCurrentChunks([]);
                      setSummaryText("");
                      await refreshHistory();
                      await refreshStorage();
                      setStatusText("録音履歴を全削除しました");
                    })}
                  >
                    履歴を全削除
                  </Button>
                </div>
              </CardContent>
            </Card>

            {/* Local Save Folder */}
            <Card>
              <CardHeader>
                <CardTitle>保存先フォルダ（OneDrive 同期フォルダ等）</CardTitle>
              </CardHeader>
              <CardContent className="flex items-center justify-between gap-2">
                <span className="truncate text-[11px] text-muted-foreground">
                  {exportDirHandle
                    ? `選択済: ${exportDirHandle.name}`
                    : "未選択（標準ダウンロード使用）"}
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={async () => {
                    const picker = (
                      window as unknown as {
                        showDirectoryPicker?: () => Promise<FileSystemDirectoryHandle>;
                      }
                    ).showDirectoryPicker;
                    if (!picker) {
                      alert("このブラウザはフォルダ選択 API に対応していません。");
                      return;
                    }
                    try {
                      const handle = await picker();
                      setExportDirHandle(handle);
                      await saveExportDirHandle(handle);
                    } catch {
                      // cancelled
                    }
                  }}
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  選択
                </Button>
              </CardContent>
            </Card>

            {/* Swappable Model Presets */}
            <Card>
              <CardHeader>
                <CardTitle>モデル差し替え・自動削除設定</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2">
                <div className="space-y-1">
                  <label className="text-[10px] text-muted-foreground">ASR モデルプリセット</label>
                  <Select
                    value={matchedAsrPreset}
                    onChange={(e) => {
                      const p = ASR_PRESETS.find((x) => x.id === e.target.value);
                      if (!p) return;
                      setSettings((s) => ({ ...s, asrBackend: p.backend, asrModelBaseUrl: p.modelRef }));
                    }}
                  >
                    {ASR_PRESETS.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label} [{p.license} / {p.approxSize}]
                      </option>
                    ))}
                    <option value="custom">カスタム設定</option>
                  </Select>
                </div>

                <div className="space-y-1">
                  <label className="text-[10px] text-muted-foreground">ASR バックエンド</label>
                  <Select
                    value={settings.asrBackend}
                    onChange={(e) =>
                      setSettings((s) => ({ ...s, asrBackend: e.target.value as AsrBackendType }))
                    }
                  >
                    <option value="cohere-onnx">Cohere ONNX 直接推論 (cohere-onnx)</option>
                    <option value="transformers-asr">Transformers.js 汎用 ASR</option>
                  </Select>
                </div>

                <div className="space-y-1">
                  <label className="text-[10px] text-muted-foreground">ASR モデル URL / HF ID</label>
                  <Input
                    value={settings.asrModelBaseUrl}
                    onChange={(e) => setSettings((s) => ({ ...s, asrModelBaseUrl: e.target.value }))}
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-[10px] text-muted-foreground">要約 LLM プリセット</label>
                  <Select
                    value={matchedLlmPreset}
                    onChange={(e) => {
                      const p = LLM_PRESETS.find((x) => x.id === e.target.value);
                      if (!p) return;
                      setSettings((s) => ({ ...s, llmModelId: p.modelId, llmDtype: p.dtype }));
                    }}
                  >
                    {LLM_PRESETS.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label} [{p.license} / {p.approxSize}]
                      </option>
                    ))}
                    <option value="custom">カスタム設定</option>
                  </Select>
                </div>

                <div className="grid grid-cols-3 gap-1.5">
                  <div className="col-span-2 space-y-1">
                    <label className="text-[10px] text-muted-foreground">LLM モデル ID</label>
                    <Input
                      value={settings.llmModelId}
                      onChange={(e) => setSettings((s) => ({ ...s, llmModelId: e.target.value }))}
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] text-muted-foreground">dtype</label>
                    <Select
                      value={settings.llmDtype}
                      onChange={(e) =>
                        setSettings((s) => ({
                          ...s,
                          llmDtype: e.target.value as AppSettings["llmDtype"]
                        }))
                      }
                    >
                      <option value="q4f16">q4f16</option>
                      <option value="q4">q4</option>
                      <option value="fp16">fp16</option>
                    </Select>
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="text-[10px] text-muted-foreground">
                    IndexedDB 履歴の自動削除（日数 / 0で無効）
                  </label>
                  <Input
                    type="number"
                    min={0}
                    value={settings.historyRetentionDays}
                    onChange={(e) =>
                      setSettings((s) => ({
                        ...s,
                        historyRetentionDays: Math.max(0, Number.parseInt(e.target.value, 10) || 0)
                      }))
                    }
                  />
                </div>

                <div className="flex items-center justify-between pt-1">
                  <span className="text-xs">録音停止時に自動で AI 要約を実行</span>
                  <Switch
                    checked={settings.autoSummarizeOnStop}
                    onCheckedChange={(checked) =>
                      setSettings((s) => ({ ...s, autoSummarizeOnStop: checked }))
                    }
                  />
                </div>

                <Button size="sm" className="w-full" onClick={handleSaveSettings}>
                  設定を保存
                </Button>
              </CardContent>
            </Card>

            {/* Meeting History */}
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-1.5">
                  <History className="h-3.5 w-3.5 text-primary" />
                  過去の会議履歴（IndexedDB）
                </CardTitle>
              </CardHeader>
              <CardContent>
                {sessions.length === 0 ? (
                  <p className="text-[11px] text-muted-foreground">保存された履歴はまだありません。</p>
                ) : (
                  <ul className="space-y-1.5">
                    {sessions.map((s) => (
                      <li
                        key={s.id}
                        className="flex items-center justify-between gap-2 rounded-md border bg-background px-2.5 py-1.5"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-xs font-medium">{s.title || "無題の会議"}</div>
                          <div className="truncate text-[10px] text-muted-foreground">
                            {new Date(s.createdAt).toLocaleString("ja-JP")} ·{" "}
                            {formatTimestamp(s.durationSec)}
                          </div>
                        </div>
                        <div className="flex shrink-0 gap-1">
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={sessionBusy}
                            onClick={() => editHistory(async () => {
                              const chs = await getSessionChunks(s.id);
                              setCurrentSession(s);
                              setCurrentChunks(chs);
                              setMeetingTitle(s.title);
                              setSummaryText(s.summaryMarkdown || "");
                              setActiveTab("transcript");
                            })}
                          >
                            開く
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            disabled={sessionBusy}
                            onClick={() => editHistory(async () => {
                              await deleteSession(s.id);
                              if (currentSession?.id === s.id) {
                                setCurrentSession(null);
                                setCurrentChunks([]);
                                setSummaryText("");
                              }
                              await refreshHistory();
                              await refreshStorage();
                            })}
                          >
                            <Trash2 className="h-3.5 w-3.5 text-muted-foreground" />
                          </Button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>
          </div>
        </TabsContent>
      </Tabs>

      {/* Sansan Contact Send Preview Dialog */}
      <SansanDialog
        open={sansanDialogOpen}
        onOpenChange={setSansanDialogOpen}
        session={currentSession}
        summaryText={currentSession?.summaryMarkdown ?? ""}
        onRegistered={(id) => {
          setStatusText(`Sansan コンタクトを登録しました (ID: ${id.slice(0, 8)}...)`);
        }}
        onOpenSettings={() => setActiveTab("settings")}
      />
    </div>
  );
}
