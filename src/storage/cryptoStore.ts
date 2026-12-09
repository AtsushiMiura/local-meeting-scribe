/**
 * Local AES-GCM 256-bit secret storage for personal API keys (e.g., Sansan API Key).
 * - Generates a non-extractable CryptoKey (`extractable: false`) stored in IndexedDB.
 * - Stores encrypted ciphertext + IV in `chrome.storage.local` (falls back to IndexedDB outside extensions).
 * - Prevents plaintext API key exposure on disk while remaining ergonomic in Chrome Side Panel.
 */

const CRYPTO_DB_NAME = "local-scribe-keystore";
const CRYPTO_DB_VERSION = 1;
const KEY_STORE = "keys";
const FALLBACK_CIPHER_STORE = "ciphers";
const MASTER_KEY_ID = "aes-gcm-master-v1";

export interface EncryptedPayload {
  iv: string; // base64
  ciphertext: string; // base64
  alg: "AES-GCM-256";
  updatedAt: number;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export async function generateNonExtractableAesKey(): Promise<CryptoKey> {
  return crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    false, // non-extractable
    ["encrypt", "decrypt"]
  );
}

export async function encryptText(plaintext: string, key: CryptoKey): Promise<EncryptedPayload> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(plaintext);
  const cipherBuf = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, encoded);
  return {
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(cipherBuf)),
    alg: "AES-GCM-256",
    updatedAt: Date.now()
  };
}

export async function decryptText(payload: EncryptedPayload, key: CryptoKey): Promise<string> {
  const iv = base64ToBytes(payload.iv);
  const data = base64ToBytes(payload.ciphertext);
  const plainBuf = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: iv as BufferSource },
    key,
    data as BufferSource
  );
  return new TextDecoder().decode(plainBuf);
}

function openKeystoreDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(CRYPTO_DB_NAME, CRYPTO_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(KEY_STORE)) {
        db.createObjectStore(KEY_STORE);
      }
      if (!db.objectStoreNames.contains(FALLBACK_CIPHER_STORE)) {
        db.createObjectStore(FALLBACK_CIPHER_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function getOrCreateMasterKey(): Promise<CryptoKey> {
  const db = await openKeystoreDb();
  const existing = await new Promise<CryptoKey | undefined>((resolve, reject) => {
    const tx = db.transaction(KEY_STORE, "readonly");
    const req = tx.objectStore(KEY_STORE).get(MASTER_KEY_ID);
    req.onsuccess = () => resolve(req.result as CryptoKey | undefined);
    req.onerror = () => reject(req.error);
  });
  if (existing) return existing;

  const created = await generateNonExtractableAesKey();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(KEY_STORE, "readwrite");
    tx.objectStore(KEY_STORE).put(created, MASTER_KEY_ID);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  return created;
}

function storageKey(name: string): string {
  return `encrypted_secret_${name}`;
}

export async function saveEncryptedSecret(name: string, plaintext: string): Promise<void> {
  const key = await getOrCreateMasterKey();
  const payload = await encryptText(plaintext, key);
  const k = storageKey(name);

  if (typeof chrome !== "undefined" && chrome.storage?.local) {
    await chrome.storage.local.set({ [k]: payload });
    return;
  }
  const db = await openKeystoreDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(FALLBACK_CIPHER_STORE, "readwrite");
    tx.objectStore(FALLBACK_CIPHER_STORE).put(payload, k);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function loadEncryptedSecret(name: string): Promise<string | null> {
  const k = storageKey(name);
  let payload: EncryptedPayload | undefined;

  if (typeof chrome !== "undefined" && chrome.storage?.local) {
    const res = await chrome.storage.local.get(k);
    payload = res[k] as EncryptedPayload | undefined;
  } else {
    const db = await openKeystoreDb();
    payload = await new Promise<EncryptedPayload | undefined>((resolve, reject) => {
      const tx = db.transaction(FALLBACK_CIPHER_STORE, "readonly");
      const req = tx.objectStore(FALLBACK_CIPHER_STORE).get(k);
      req.onsuccess = () => resolve(req.result as EncryptedPayload | undefined);
      req.onerror = () => reject(req.error);
    });
  }

  if (!payload) return null;
  const key = await getOrCreateMasterKey();
  return decryptText(payload, key);
}

export async function deleteEncryptedSecret(name: string): Promise<void> {
  const k = storageKey(name);
  if (typeof chrome !== "undefined" && chrome.storage?.local) {
    await chrome.storage.local.remove(k);
    return;
  }
  const db = await openKeystoreDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(FALLBACK_CIPHER_STORE, "readwrite");
    tx.objectStore(FALLBACK_CIPHER_STORE).delete(k);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function hasEncryptedSecret(name: string): Promise<boolean> {
  const k = storageKey(name);
  if (typeof chrome !== "undefined" && chrome.storage?.local) {
    const res = await chrome.storage.local.get(k);
    return Boolean(res[k]);
  }
  const db = await openKeystoreDb();
  return new Promise<boolean>((resolve, reject) => {
    const tx = db.transaction(FALLBACK_CIPHER_STORE, "readonly");
    const req = tx.objectStore(FALLBACK_CIPHER_STORE).get(k);
    req.onsuccess = () => resolve(Boolean(req.result));
    req.onerror = () => reject(req.error);
  });
}
