export const MODEL_CACHE_NAME = "local-scribe-models-v1";

export interface WebGpuCapabilities {
  available: boolean;
  shaderF16: boolean;
  adapterName?: string;
}

export async function detectWebGpuCapabilities(): Promise<WebGpuCapabilities> {
  const nav = globalThis.navigator as Navigator & {
    gpu?: {
      requestAdapter: () => Promise<{
        features?: Set<string>;
        info?: { description?: string; vendor?: string };
      } | null>;
    };
  };

  if (!nav?.gpu) {
    return { available: false, shaderF16: false };
  }
  try {
    const adapter = await nav.gpu.requestAdapter();
    if (!adapter) {
      return { available: false, shaderF16: false };
    }
    const shaderF16 = Boolean(adapter.features?.has("shader-f16"));
    const adapterName = adapter.info?.description || adapter.info?.vendor || "WebGPU Adapter";
    return { available: true, shaderF16, adapterName };
  } catch {
    return { available: false, shaderF16: false };
  }
}

export interface StorageUsageSummary {
  usageBytes: number;
  quotaBytes: number;
  persisted: boolean;
  formatted: string;
}

export async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (navigator.storage?.persist) {
      return await navigator.storage.persist();
    }
  } catch {
    // Ignore unsupported environments
  }
  return false;
}

export async function getStorageUsageSummary(): Promise<StorageUsageSummary> {
  let usageBytes = 0;
  let quotaBytes = 0;
  let persisted = false;

  try {
    if (navigator.storage?.estimate) {
      const est = await navigator.storage.estimate();
      usageBytes = est.usage ?? 0;
      quotaBytes = est.quota ?? 0;
    }
    if (navigator.storage?.persisted) {
      persisted = await navigator.storage.persisted();
    }
  } catch {
    // Ignore
  }

  const mb = (usageBytes / (1024 * 1024)).toFixed(1);
  const gbQuota = quotaBytes > 0 ? (quotaBytes / (1024 * 1024 * 1024)).toFixed(1) : "?";
  return {
    usageBytes,
    quotaBytes,
    persisted,
    formatted: `${mb} MB 使用中（上限目安 ${gbQuota} GB / 永続化: ${persisted ? "有効" : "通常"}）`
  };
}

export interface DownloadProgress {
  file: string;
  loaded: number;
  total: number;
  percent: number;
}

export async function fetchCachedBinary(
  url: string,
  label: string,
  onProgress?: (p: DownloadProgress) => void
): Promise<Uint8Array> {
  const hasCache = typeof caches !== "undefined";
  const cache = hasCache ? await caches.open(MODEL_CACHE_NAME) : null;

  if (cache) {
    const cached = await cache.match(url);
    if (cached) {
      const buf = new Uint8Array(await cached.arrayBuffer());
      onProgress?.({ file: label, loaded: buf.byteLength, total: buf.byteLength, percent: 100 });
      return buf;
    }
  }

  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`モデル取得失敗 (${res.status}): ${url}`);
  }

  const total = Number(res.headers.get("content-length") ?? 0);
  if (!res.body) {
    const buf = new Uint8Array(await res.arrayBuffer());
    if (cache) {
      await cache.put(url, new Response(buf, { headers: { "Content-Type": "application/octet-stream" } }));
    }
    onProgress?.({ file: label, loaded: buf.byteLength, total: buf.byteLength, percent: 100 });
    return buf;
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      loaded += value.byteLength;
      const percent = total > 0 ? Math.min(100, Math.round((loaded / total) * 100)) : 0;
      onProgress?.({ file: label, loaded, total, percent });
    }
  }

  const merged = new Uint8Array(loaded);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }

  if (cache) {
    try {
      await cache.put(url, new Response(merged, { headers: { "Content-Type": "application/octet-stream" } }));
    } catch (err) {
      console.warn("Cache API put failed (continuing without cache):", err);
    }
  }

  onProgress?.({ file: label, loaded, total: total || loaded, percent: 100 });
  return merged;
}

export async function clearModelCaches(): Promise<void> {
  if (typeof caches === "undefined") return;
  const keys = await caches.keys();
  for (const key of keys) {
    if (key === MODEL_CACHE_NAME || key.includes("transformers")) {
      await caches.delete(key);
    }
  }
}
