import type { AppSettings, GlossaryEntry, MeetingSession, ReplacementRule, TranscriptChunk } from "../types";
import { DEFAULT_SETTINGS } from "../types";

const DB_NAME = "local-meeting-scribe-db";
const DB_VERSION = 1;

const STORE_SESSIONS = "sessions";
const STORE_CHUNKS = "chunks";
const STORE_KV = "kv";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_SESSIONS)) {
        const s = db.createObjectStore(STORE_SESSIONS, { keyPath: "id" });
        s.createIndex("updatedAt", "updatedAt", { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_CHUNKS)) {
        const c = db.createObjectStore(STORE_CHUNKS, { keyPath: "id" });
        c.createIndex("sessionId", "sessionId", { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_KV)) {
        db.createObjectStore(STORE_KV, { keyPath: "key" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveSession(session: MeetingSession): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE_SESSIONS, "readwrite");
  await txPromise(tx.objectStore(STORE_SESSIONS).put(session));
}

export async function getSession(id: string): Promise<MeetingSession | undefined> {
  const db = await openDb();
  const tx = db.transaction(STORE_SESSIONS, "readonly");
  return txPromise(tx.objectStore(STORE_SESSIONS).get(id));
}

export async function listSessions(): Promise<MeetingSession[]> {
  const db = await openDb();
  const tx = db.transaction(STORE_SESSIONS, "readonly");
  const all = await txPromise<MeetingSession[]>(tx.objectStore(STORE_SESSIONS).getAll());
  return all.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function deleteSession(id: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction([STORE_SESSIONS, STORE_CHUNKS], "readwrite");
  tx.objectStore(STORE_SESSIONS).delete(id);
  const idx = tx.objectStore(STORE_CHUNKS).index("sessionId");
  const chunks = await txPromise<TranscriptChunk[]>(idx.getAll(id));
  for (const ch of chunks) {
    tx.objectStore(STORE_CHUNKS).delete(ch.id);
  }
}

export async function clearAllHistory(): Promise<void> {
  const db = await openDb();
  const tx = db.transaction([STORE_SESSIONS, STORE_CHUNKS], "readwrite");
  await Promise.all([
    txPromise(tx.objectStore(STORE_SESSIONS).clear()),
    txPromise(tx.objectStore(STORE_CHUNKS).clear())
  ]);
}

export function findExpiredSessionIds(
  sessions: MeetingSession[],
  retentionDays: number,
  nowMs = Date.now()
): string[] {
  if (retentionDays <= 0) return [];
  const cutoff = nowMs - retentionDays * 24 * 60 * 60 * 1000;
  return sessions.filter((s) => s.updatedAt < cutoff).map((s) => s.id);
}

export async function purgeExpiredSessions(retentionDays: number): Promise<number> {
  if (retentionDays <= 0) return 0;
  const sessions = await listSessions();
  const expiredIds = findExpiredSessionIds(sessions, retentionDays);
  for (const id of expiredIds) {
    await deleteSession(id);
  }
  return expiredIds.length;
}

/** Publish the new duration and its transcript together, after IndexedDB commits both. */
export async function saveRecordingChunk(chunk: TranscriptChunk, session: MeetingSession): Promise<void> {
  const db = await openDb();
  const tx = db.transaction([STORE_CHUNKS, STORE_SESSIONS], "readwrite");
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("会議履歴の保存が中断されました"));
    tx.objectStore(STORE_CHUNKS).put(chunk);
    tx.objectStore(STORE_SESSIONS).put(session);
  });
}

export async function getSessionChunks(sessionId: string): Promise<TranscriptChunk[]> {
  const db = await openDb();
  const tx = db.transaction(STORE_CHUNKS, "readonly");
  const idx = tx.objectStore(STORE_CHUNKS).index("sessionId");
  const chunks = await txPromise<TranscriptChunk[]>(idx.getAll(sessionId));
  return chunks.sort((a, b) => a.index - b.index);
}

export async function putKv<T>(key: string, value: T): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE_KV, "readwrite");
  await txPromise(tx.objectStore(STORE_KV).put({ key, value }));
}

export async function getKv<T>(key: string): Promise<T | undefined> {
  const db = await openDb();
  const tx = db.transaction(STORE_KV, "readonly");
  const row = await txPromise<{ key: string; value: T } | undefined>(tx.objectStore(STORE_KV).get(key));
  return row?.value;
}

export async function loadSettings(): Promise<AppSettings> {
  const saved = await getKv<Partial<AppSettings>>("settings");
  return { ...DEFAULT_SETTINGS, ...(saved ?? {}) };
}

export async function saveSettings(settings: AppSettings): Promise<void> {
  await putKv("settings", settings);
}

export async function loadGlossary(fallback: GlossaryEntry[]): Promise<GlossaryEntry[]> {
  const saved = await getKv<GlossaryEntry[]>("glossary");
  return saved ?? fallback;
}

export async function saveGlossary(entries: GlossaryEntry[]): Promise<void> {
  await putKv("glossary", entries);
}

export async function loadReplacementRules(fallback: ReplacementRule[]): Promise<ReplacementRule[]> {
  const saved = await getKv<ReplacementRule[]>("replacementRules");
  return saved ?? fallback;
}

export async function saveReplacementRules(rules: ReplacementRule[]): Promise<void> {
  await putKv("replacementRules", rules);
}

export async function saveExportDirHandle(handle: FileSystemDirectoryHandle | null): Promise<void> {
  await putKv("exportDirHandle", handle);
}

export async function loadExportDirHandle(): Promise<FileSystemDirectoryHandle | null> {
  return (await getKv<FileSystemDirectoryHandle | null>("exportDirHandle")) ?? null;
}
