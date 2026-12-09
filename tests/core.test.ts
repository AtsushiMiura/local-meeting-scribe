import { webcrypto } from "node:crypto";
if (!globalThis.crypto) {
  (globalThis as unknown as { crypto: unknown }).crypto = webcrypto;
}
import { describe, expect, it } from "vitest";
import { computeLogMelSpectrogram, N_MELS, SAMPLE_RATE } from "../src/audio/mel";
import { resampleTo16k, VadAudioChunker } from "../src/audio/chunker";
import { BoundedAsyncQueue } from "../src/audio/chunkQueue";
import {
  applyReplacementRules,
  exportGlossaryCsv,
  GLOSSARY_CATEGORIES,
  parseGlossaryCsv,
  SAMPLE_GLOSSARY,
  selectRelevantGlossaryEntries
} from "../src/glossary/glossary";
import { buildSafeFilename, formatMeetingMarkdown } from "../src/export/markdown";
import {
  mapCaptureModeToSansanType,
  SANSAN_CONTACT_TYPE_OPTIONS,
  registerSansanContact,
  roundToMinuteIso,
  validateSansanReportPayload
} from "../src/integrations/sansan";
import {
  decryptText,
  encryptText,
  generateNonExtractableAesKey
} from "../src/storage/cryptoStore";
import { findExpiredSessionIds } from "../src/storage/db";
import { ExclusiveModelManager } from "../src/ml/modelManager";
import { ASR_PRESETS, LLM_PRESETS } from "../src/ml/presets";
import { WorkerModelClient, type WorkerLike } from "../src/ml/workerClient";
import type { WorkerRequest, WorkerResponse } from "../src/ml/inference.worker";
import type { AsrEngineLike } from "../src/ml/asrEngine";
import { buildSummaryMessages, type SummarizerEngineLike } from "../src/ml/summarizerEngine";
import { DEFAULT_SETTINGS, type MeetingSession, type TranscriptChunk } from "../src/types";

describe("Audio Frontend (mel.ts, chunker.ts & chunkQueue.ts)", () => {
  it("computes normalized 128-bin log-Mel spectrogram for 1s sine wave", () => {
    const samples = new Float32Array(SAMPLE_RATE);
    for (let i = 0; i < samples.length; i++) {
      samples[i] = 0.25 * Math.sin((2 * Math.PI * 440 * i) / SAMPLE_RATE);
    }
    const mel = computeLogMelSpectrogram(samples);
    expect(mel.nMels).toBe(N_MELS);
    expect(mel.numFrames).toBeGreaterThan(90);
    expect(mel.data.length).toBe(N_MELS * mel.numFrames);
    for (let i = 0; i < 128; i++) {
      expect(Number.isFinite(mel.data[i])).toBe(true);
    }
  });

  it("resamples 48kHz audio to 16kHz mono accurately", () => {
    const src = new Float32Array(48000);
    src.fill(0.5);
    const out = resampleTo16k(src, 48000);
    expect(out.length).toBe(16000);
    expect(out[0]).toBeCloseTo(0.5, 4);
  });

  it("splits speech chunks on silence boundaries", () => {
    const chunker = new VadAudioChunker({
      minChunkSec: 2,
      targetChunkSec: 5,
      maxChunkSec: 10,
      silenceThreshold: 0.01,
      silenceDurationSec: 0.5
    });

    const speechFrame = new Float32Array(SAMPLE_RATE * 0.5).fill(0.1);
    const silenceFrame = new Float32Array(SAMPLE_RATE * 0.5).fill(0.0);

    for (let i = 0; i < 5; i++) {
      expect(chunker.push(speechFrame)).toBeNull();
    }
    const emitted = chunker.push(silenceFrame);
    expect(emitted).not.toBeNull();
    expect(emitted!.startSec).toBeCloseTo(0, 2);
    expect(emitted!.endSec).toBeCloseTo(3.0, 2);
  });

  it("drops oldest pending items under backpressure in BoundedAsyncQueue", async () => {
    const processed: number[] = [];
    const dropped: number[] = [];
    let releaseFirst!: () => void;

    const queue = new BoundedAsyncQueue<number>({
      maxPending: 2,
      onDrop: (item) => dropped.push(item),
      handler: async (item) => {
        if (item === 1) {
          await new Promise<void>((r) => {
            releaseFirst = r;
          });
        }
        processed.push(item);
      }
    });

    queue.enqueue(1);
    queue.enqueue(2);
    queue.enqueue(3);
    queue.enqueue(4);

    releaseFirst();
    await queue.waitUntilIdle();

    expect(dropped).toEqual([2]);
    expect(processed).toEqual([1, 3, 4]);
  });
});

describe("Terminology Glossary, Prompt Templates & Model Presets", () => {
  it("applies deterministic replacement rules", () => {
    const text = "本日のヘモグロビンエーワンシーは7.2で、エントラアイディー連携も確認しました。";
    const out = applyReplacementRules(text, [
      { id: "1", pattern: "ヘモグロビンエーワンシー", replacement: "HbA1c" },
      { id: "2", pattern: "エントラアイディー", replacement: "Entra ID" }
    ]);
    expect(out).toBe("本日のHbA1cは7.2で、Entra ID連携も確認しました。");
  });

  it("selects relevant terminology glossary entries across medical and business domains", () => {
    const largeGlossary = [
      ...SAMPLE_GLOSSARY,
      ...Array.from({ length: 40 }, (_, i) => ({
        id: `filler-${i}`,
        term: `無関係用語${i}`,
        aliases: [`ムカンケイ${i}`]
      }))
    ];
    const transcript = "糖尿病外来でSGLT2阻害薬の継続とエントラIDのSSO設計を確認しました。";
    const selected = selectRelevantGlossaryEntries(transcript, largeGlossary, 5);
    const terms = selected.map((s) => s.term);
    expect(terms).toContain("SGLT2阻害薬");
    expect(terms).toContain("Entra ID");
    expect(GLOSSARY_CATEGORIES).toContain("社内用語");
  });

  it("round-trips CSV export and import cleanly", () => {
    const csv = exportGlossaryCsv(SAMPLE_GLOSSARY);
    const parsed = parseGlossaryCsv(csv);
    expect(parsed.length).toBe(SAMPLE_GLOSSARY.length);
    expect(parsed[0].term).toBe("HbA1c");
  });

  it("supports both standard and Sansan sales summary templates with conservative rules", () => {
    const std = buildSummaryMessages("エントラIDとポックの進捗", SAMPLE_GLOSSARY, "定例", "standard");
    expect(std[0].content).toContain("聞き間違い");
    expect(std[0].content).toContain("カタカナ化しない");
    expect(std[0].content).toContain("創作しない");
    expect(std[0].content).toContain("## 会議の要約");

    const sales = buildSummaryMessages(
      "導入予算とネクストアクションの確認",
      SAMPLE_GLOSSARY,
      "〇〇社 商談",
      "sansan-sales"
    );
    expect(sales[0].content).toContain("【商談サマリ】");
    expect(sales[0].content).toContain("【顧客の課題・ニーズ】");
    expect(sales[0].content).toContain("【ネクストアクション】");
    expect(sales[0].content).toContain("カタカナ化しない");
  });

  it("exposes swappable ASR and LLM presets including Apache 2.0 fallback", () => {
    expect(ASR_PRESETS.some((p) => p.backend === "cohere-onnx")).toBe(true);
    expect(ASR_PRESETS.some((p) => p.backend === "transformers-asr")).toBe(true);
    expect(LLM_PRESETS.some((p) => p.modelId.includes("LFM3"))).toBe(true);
    expect(LLM_PRESETS.some((p) => p.license.includes("Apache 2.0"))).toBe(true);
  });
});

describe("Sansan Open API v6.0 & AES-GCM Secret Encryption", () => {
  it("encrypts and decrypts API keys with non-extractable AES-GCM 256-bit key", async () => {
    const key = await generateNonExtractableAesKey();
    expect(key.extractable).toBe(false);
    const secret = "sansan_test_api_key_1234567890ab";
    const encrypted = await encryptText(secret, key);
    expect(encrypted.ciphertext).not.toContain(secret);
    expect(encrypted.alg).toBe("AES-GCM-256");
    const decrypted = await decryptText(encrypted, key);
    expect(decrypted).toBe(secret);
  });

  it("formats Sansan timestamps with :00 seconds and validates required payload fields", () => {
    const ts = new Date("2026-12-09T06:34:47Z").getTime(); // 15:34:47 JST
    expect(roundToMinuteIso(ts, 540)).toBe("2026-12-09T15:34:00+09:00");
    expect(mapCaptureModeToSansanType("hybrid")).toBe("OnlineMeeting");
    expect(mapCaptureModeToSansanType("mic")).toBe("OnlineMeeting");
    expect(SANSAN_CONTACT_TYPE_OPTIONS.map((o) => o.value)).toEqual(["OnlineMeeting", "Meeting"]);

    expect(
      validateSansanReportPayload({
        startTime: "2026-12-09T15:34:47+09:00",
        endTime: "2026-12-09T16:00:00+09:00",
        type: "OnlineMeeting",
        externalAttendees: [{ companyName: "株式会社テスト" }]
      })
    ).toContain("秒は 00 固定");

    expect(
      validateSansanReportPayload({
        startTime: "2026-12-09T15:34:00+09:00",
        endTime: "2026-12-09T16:00:00+09:00",
        type: "OnlineMeeting",
        externalAttendees: [{ email: "only@example.com" }]
      })
    ).toContain("いずれか1つ以上が必須");
  });

  it("posts sanitized report payload to Sansan /v6.0/reports with X-Sansan-Api-Key", async () => {
    let capturedUrl = "";
    let capturedHeaders: Record<string, string> = {};
    let capturedBody = "";

    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      capturedUrl = String(input);
      capturedHeaders = (init?.headers as Record<string, string>) ?? {};
      capturedBody = String(init?.body ?? "");
      return new Response(
        JSON.stringify({
          id: "REPORT_12345",
          registeredTime: "2026-12-09T16:01:00+09:00",
          startTime: "2026-12-09T15:00:00+09:00",
          endTime: "2026-12-09T16:00:00+09:00"
        }),
        { status: 201, headers: { "Content-Type": "application/json" } }
      );
    }) as typeof fetch;

    const res = await registerSansanContact(
      "my-secret-key",
      {
        startTime: "2026-12-09T15:00:00+09:00",
        endTime: "2026-12-09T16:00:00+09:00",
        type: "OnlineMeeting",
        title: "導入ヒアリング",
        memo: "【商談サマリ】順調",
        externalAttendees: [{ companyName: "株式会社サンプル", lastName: "山田" }]
      },
      mockFetch
    );

    expect(capturedUrl).toBe("https://api.sansan.com/v6.0/reports");
    expect(capturedHeaders["X-Sansan-Api-Key"]).toBe("my-secret-key");
    expect(JSON.parse(capturedBody).type).toBe("OnlineMeeting");
    expect(res.id).toBe("REPORT_12345");
  });
});

describe("WorkerModelClient & Exclusive Lifecycle", () => {
  it("terminates ASR worker before spawning LLM worker and terminates LLM worker after summary", async () => {
    let createdCount = 0;
    let terminatedCount = 0;

    const factory = (): WorkerLike => {
      createdCount++;
      const w: WorkerLike = {
        onmessage: null,
        onerror: null,
        postMessage(req: WorkerRequest) {
          setTimeout(() => {
            const resp: WorkerResponse =
              req.type === "transcribe"
                ? { type: "result", id: req.id, value: "発話テキスト" }
                : req.type === "summarize"
                  ? { type: "result", id: req.id, value: "## 要約\n- OK" }
                  : { type: "result", id: req.id };
            w.onmessage?.({ data: resp } as MessageEvent<WorkerResponse>);
          }, 0);
        },
        terminate() {
          terminatedCount++;
        }
      };
      return w;
    };

    const client = new WorkerModelClient({}, factory);
    await client.ensureAsrReady(DEFAULT_SETTINGS);
    expect(client.activeMode).toBe("asr");
    expect(createdCount).toBe(1);
    expect(terminatedCount).toBe(0);

    const text = await client.transcribeChunk(new Float32Array(1600), DEFAULT_SETTINGS);
    expect(text).toBe("発話テキスト");

    const summary = await client.summarizeExclusive({
      transcript: text,
      glossary: SAMPLE_GLOSSARY,
      settings: DEFAULT_SETTINGS
    });
    expect(summary).toContain("OK");
    expect(createdCount).toBe(2);
    expect(terminatedCount).toBe(2);
    expect(client.activeMode).toBe("none");
  });

  it("forceKill immediately terminates worker and rejects in-flight calls", async () => {
    let terminated = false;
    const factory = (): WorkerLike => ({
      onmessage: null,
      onerror: null,
      postMessage() {},
      terminate() {
        terminated = true;
      }
    });

    const client = new WorkerModelClient({}, factory);
    const pending = client.ensureAsrReady(DEFAULT_SETTINGS);
    client.forceKill("テスト強制終了");

    await expect(pending).rejects.toThrow("テスト強制終了");
    expect(terminated).toBe(true);
    expect(client.activeMode).toBe("none");
  });

  it("enforces non-overlapping lifecycle in ExclusiveModelManager", async () => {
    let asrLoaded = false;
    let llmLoaded = false;

    const fakeAsr: AsrEngineLike = {
      get isLoaded() {
        return asrLoaded;
      },
      activeProvider: "mock",
      async load() {
        expect(llmLoaded).toBe(false);
        asrLoaded = true;
      },
      async transcribe() {
        return "ok";
      },
      async dispose() {
        asrLoaded = false;
      }
    };
    const fakeLlm: SummarizerEngineLike = {
      get isLoaded() {
        return llmLoaded;
      },
      async load() {
        expect(asrLoaded).toBe(false);
        llmLoaded = true;
      },
      async summarize() {
        return "summary";
      },
      async dispose() {
        llmLoaded = false;
      }
    };

    const mgr = new ExclusiveModelManager({}, fakeAsr, fakeLlm);
    await mgr.ensureAsrReady(DEFAULT_SETTINGS);
    await mgr.summarizeExclusive({
      transcript: "ok",
      glossary: [],
      settings: DEFAULT_SETTINGS
    });
    expect(mgr.asrLoaded).toBe(false);
    expect(mgr.llmLoaded).toBe(false);
  });
});

describe("Storage TTL & Markdown Export", () => {
  it("identifies expired sessions by retentionDays TTL", () => {
    const now = new Date("2026-12-09T12:00:00Z").getTime();
    const dayMs = 24 * 60 * 60 * 1000;
    const base: Omit<MeetingSession, "id" | "updatedAt"> = {
      title: "test",
      createdAt: now,
      captureMode: "mic",
      language: "ja",
      transcriptMode: "clean",
      summaryMarkdown: "",
      status: "transcribed",
      durationSec: 10
    };
    const expired = findExpiredSessionIds(
      [
        { ...base, id: "old", updatedAt: now - 10 * dayMs },
        { ...base, id: "fresh", updatedAt: now - 2 * dayMs }
      ],
      7,
      now
    );
    expect(expired).toEqual(["old"]);
  });

  it("formats meeting metadata, summary, and timestamped chunks", () => {
    const session: MeetingSession = {
      id: "s1",
      title: "内科/カンファレンス",
      createdAt: new Date("2026-12-09T10:00:00+09:00").getTime(),
      updatedAt: new Date("2026-12-09T10:30:00+09:00").getTime(),
      captureMode: "hybrid",
      language: "ja",
      transcriptMode: "clean",
      summaryMarkdown: "## 会議の要約\n- HbA1c を確認",
      status: "summarized",
      durationSec: 125
    };
    const chunks: TranscriptChunk[] = [
      {
        id: "c1",
        sessionId: "s1",
        index: 0,
        startSec: 0,
        endSec: 12,
        rawText: "ヘモグロビンエーワンシーを確認",
        correctedText: "HbA1cを確認",
        createdAt: Date.now()
      }
    ];

    expect(buildSafeFilename(session)).toMatch(/^20261209_.*内科_カンファレンス\.md$/);
    const md = formatMeetingMarkdown(session, chunks);
    expect(md).toContain("ハイブリッド (マイク + システム音声)");
    expect(md).toContain("**[00:00 - 00:12]** HbA1cを確認");
  });
});
