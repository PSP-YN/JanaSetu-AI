import { getLocalDocuments, clearLocalDocuments } from "@/lib/local-document-vault";

const DB_NAME = "janasetu-secure-workspace";
const DB_VERSION = 1;
const WORKSPACE_STORE = "workspace";
const DOCUMENT_STORE = "documents";
const ITERATIONS = 600_000;
const AAD = new TextEncoder().encode("JanaSetu local workspace v1");
const LEGACY_KEYS = [
  "janSetu.profile.v1", "janSetu.language.v1", "janSetu.applications.v1",
  "janSetu.documents.v1", "janSetu.tasks.v1", "janSetu.assessments.v1",
  "janasetu.pm-kisan.ready.v1"
];

type Envelope = { version: 1; kdf: "PBKDF2-SHA-256"; iterations: number; cipher: "AES-256-GCM"; salt: string; iv: string; ciphertext: string };
type SecureDocument = { id: string; iv: string; ciphertext: string };
let key: CryptoKey | null = null;
let salt: Uint8Array | null = null;
let snapshot: Record<string, unknown> | null = null;
let writeQueue: Promise<void> = Promise.resolve();

function b64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
function unb64(value: string): Uint8Array {
  const binary = atob(value);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}
function buffer(bytes: Uint8Array): ArrayBuffer {
  const out = new ArrayBuffer(bytes.length);
  new Uint8Array(out).set(bytes);
  return out;
}
async function derive(password: string, saltBytes: Uint8Array): Promise<CryptoKey> {
  if (password.length < 12) throw new Error("Use a workspace passphrase with at least 12 characters.");
  const material = await crypto.subtle.importKey("raw", buffer(new TextEncoder().encode(password)), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", salt: buffer(saltBytes), iterations: ITERATIONS, hash: "SHA-256" }, material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
async function encrypt(value: unknown, cryptoKey: CryptoKey, additionalData: Uint8Array = AAD) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = new TextEncoder().encode(JSON.stringify(value));
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: buffer(iv), additionalData: buffer(additionalData) }, cryptoKey, buffer(plain)));
  return { iv: b64(iv), ciphertext: b64(cipher) };
}
async function decrypt(ivText: string, cipherText: string, cryptoKey: CryptoKey, additionalData: Uint8Array = AAD) {
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: buffer(unb64(ivText)), additionalData: buffer(additionalData) }, cryptoKey, buffer(unb64(cipherText)));
  return JSON.parse(new TextDecoder().decode(plain));
}

async function encryptBytes(bytes: Uint8Array, cryptoKey: CryptoKey, additionalData: Uint8Array) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: buffer(iv), additionalData: buffer(additionalData) }, cryptoKey, buffer(bytes)));
  return { iv: b64(iv), ciphertext: b64(ciphertext) };
}
async function decryptBytes(ivText: string, cipherText: string, cryptoKey: CryptoKey, additionalData: Uint8Array) {
  const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv: buffer(unb64(ivText)), additionalData: buffer(additionalData) }, cryptoKey, buffer(unb64(cipherText)));
  return new Uint8Array(plaintext);
}
function packDocument(name: string, type: string, bytes: Uint8Array): Uint8Array {
  const metadata = new TextEncoder().encode(JSON.stringify({ name, type }));
  const output = new Uint8Array(4 + metadata.length + bytes.length);
  new DataView(output.buffer).setUint32(0, metadata.length, false);
  output.set(metadata, 4);
  output.set(bytes, 4 + metadata.length);
  return output;
}
function unpackDocument(payload: Uint8Array): { name: string; type: string; bytes: Uint8Array } {
  if (payload.length < 5) throw new Error("Encrypted document payload is damaged.");
  const metadataLength = new DataView(payload.buffer, payload.byteOffset, payload.byteLength).getUint32(0, false);
  if (metadataLength < 2 || metadataLength > 4096 || 4 + metadataLength > payload.length) throw new Error("Encrypted document metadata is invalid.");
  const metadata = JSON.parse(new TextDecoder().decode(payload.slice(4, 4 + metadataLength)));
  if (typeof metadata.name !== "string" || typeof metadata.type !== "string") throw new Error("Encrypted document metadata is invalid.");
  return { name: metadata.name, type: metadata.type, bytes: payload.slice(4 + metadataLength) };
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(WORKSPACE_STORE)) db.createObjectStore(WORKSPACE_STORE, { keyPath: "id" });
      if (!db.objectStoreNames.contains(DOCUMENT_STORE)) db.createObjectStore(DOCUMENT_STORE, { keyPath: "id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Secure workspace storage is unavailable."));
  });
}
function requestValue<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
}
async function putRecord(storeName: string, record: unknown): Promise<void> {
  const db = await openDb();
  try { await new Promise<void>((resolve, reject) => { const tx = db.transaction(storeName, "readwrite"); tx.objectStore(storeName).put(record); tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error); }); }
  finally { db.close(); }
}
async function getRecord<T>(storeName: string, id: string): Promise<T | undefined> {
  const db = await openDb();
  try { return await requestValue(db.transaction(storeName, "readonly").objectStore(storeName).get(id)) as T | undefined; }
  finally { db.close(); }
}
async function allRecords<T>(storeName: string): Promise<T[]> {
  const db = await openDb();
  try { return await requestValue(db.transaction(storeName, "readonly").objectStore(storeName).getAll()) as T[]; }
  finally { db.close(); }
}
function legacyValue(keyName: string, fallback: unknown) {
  try { const raw = localStorage.getItem(keyName); return raw === null ? fallback : JSON.parse(raw); }
  catch { return fallback; }
}
async function migrateLegacyDocuments(cryptoKey: CryptoKey) {
  const existing = await allRecords<SecureDocument>(DOCUMENT_STORE);
  const legacy = await getLocalDocuments();
  if (!legacy.length) return;
  const existingIds = new Set(existing.map((item) => item.id));
  const encrypted: SecureDocument[] = [];
  for (const item of legacy) {
    if (existingIds.has(item.id)) continue;
    const bytes = new Uint8Array(await item.blob.arrayBuffer());
    const result = await encryptBytes(packDocument(item.name, item.type, bytes), cryptoKey, new TextEncoder().encode("JanaSetu document:" + item.id));
    encrypted.push({ id: item.id, ...result });
  }
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(DOCUMENT_STORE, "readwrite");
      const store = tx.objectStore(DOCUMENT_STORE);
      encrypted.forEach((item) => store.put(item));
      tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error);
    });
    for (const item of legacy) {
      const stored = await getRecord<SecureDocument>(DOCUMENT_STORE, item.id);
      if (!stored) throw new Error("Document encryption verification failed. Original files were preserved.");
      const restored = unpackDocument(await decryptBytes(stored.iv, stored.ciphertext, cryptoKey, new TextEncoder().encode("JanaSetu document:" + item.id)));
      if (restored.name !== item.name || restored.type !== item.type || restored.bytes.byteLength !== item.blob.size) throw new Error("Document encryption verification failed. Original files were preserved.");
    }
    await clearLocalDocuments();
  } finally { db.close(); }
}

export function requestWorkspacePassphrase(existing: boolean): Promise<string | null> {
  return new Promise((resolve) => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const overlay = document.createElement("div");
    overlay.className = "workspace-vault-overlay";
    overlay.id = "janasetu-workspace-vault-overlay";
    const dialog = document.createElement("section");
    dialog.className = "workspace-vault-dialog";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-labelledby", "workspace-vault-title");
    const eyebrow = document.createElement("div"); eyebrow.className = "eyebrow"; eyebrow.textContent = "JANASETU · ENCRYPTED LOCAL WORKSPACE";
    const heading = document.createElement("h2"); heading.id = "workspace-vault-title"; heading.textContent = existing ? "Unlock your workspace" : "Create your workspace passphrase";
    const description = document.createElement("p"); description.id = "workspace-vault-description"; dialog.setAttribute("aria-describedby", description.id); description.textContent = existing
      ? "Your profile, drafts and local documents are encrypted on this device. Enter your passphrase to unlock them."
      : "Choose a passphrase to encrypt your profile, drafts, reminders and local documents. JanaSetu never stores or receives it.";
    const form = document.createElement("form"); form.id = "janasetu-workspace-passphrase-form"; form.dataset.mode = existing ? "unlock" : "create"; form.noValidate = true;
    const passwordLabel = document.createElement("label"); passwordLabel.htmlFor = "janasetu-workspace-passphrase"; passwordLabel.textContent = "Workspace passphrase";
    const passwordInput = document.createElement("input"); passwordInput.id = "janasetu-workspace-passphrase"; passwordInput.name = "password"; passwordInput.type = "password"; passwordInput.autocomplete = existing ? "current-password" : "new-password"; passwordInput.autocapitalize = "off"; passwordInput.spellcheck = false; passwordInput.required = true; passwordInput.minLength = 12; passwordInput.placeholder = "At least 12 characters";
    const confirmLabel = document.createElement("label"); confirmLabel.htmlFor = "janasetu-workspace-passphrase-confirm"; confirmLabel.textContent = "Confirm passphrase";
    const confirmInput = document.createElement("input"); confirmInput.id = "janasetu-workspace-passphrase-confirm"; confirmInput.name = "confirm"; confirmInput.type = "password"; confirmInput.autocomplete = "new-password"; confirmInput.required = true; confirmInput.minLength = 12; confirmInput.placeholder = "Re-enter your passphrase";
    const error = document.createElement("p"); error.className = "workspace-vault-error"; error.setAttribute("role", "alert"); error.hidden = true;
    const actions = document.createElement("div"); actions.className = "workspace-vault-actions";
    const cancel = document.createElement("button"); cancel.type = "button"; cancel.className = "button button-outline"; cancel.textContent = "Cancel";
    const submit = document.createElement("button"); submit.type = "submit"; submit.className = "button button-primary"; submit.textContent = existing ? "Unlock workspace" : "Create encrypted workspace";
    form.append(passwordLabel, passwordInput);
    if (!existing) form.append(confirmLabel, confirmInput);
    form.append(error, actions); actions.append(cancel, submit);
    dialog.append(eyebrow, heading, description, form); overlay.append(dialog);
    let completed = false;
    const finish = (value: string | null) => {
      if (completed) return;
      completed = true;
      document.removeEventListener("keydown", onKeyDown);
      overlay.remove();
      previousFocus?.focus();
      resolve(value);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") { finish(null); return; }
      if (event.key === "Tab") {
        const focusable = Array.from(dialog.querySelectorAll<HTMLElement>('input:not([disabled]), button:not([disabled])'));
        const first = focusable[0], last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    };
    cancel.addEventListener("click", () => finish(null));
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (passwordInput.value.length < 12) { error.textContent = "Use at least 12 characters. A longer, unique passphrase is recommended."; error.hidden = false; passwordInput.focus(); return; }
      if (!existing && passwordInput.value !== confirmInput.value) { error.textContent = "The passphrases do not match."; error.hidden = false; confirmInput.focus(); return; }
      finish(passwordInput.value);
    });
    document.addEventListener("keydown", onKeyDown);
    document.body.append(overlay);
    window.requestAnimationFrame(() => passwordInput.focus());
  });
}

export async function hasLocalWorkspaceVault(): Promise<boolean> {
  return Boolean(await getRecord<Envelope & { id: string }>(WORKSPACE_STORE, "primary"));
}
export async function unlockLocalWorkspace(password: string) {
  lockLocalWorkspace();
  const record = await getRecord<Envelope & { id: string }>(WORKSPACE_STORE, "primary");
  let cryptoKey: CryptoKey;
  let data: Record<string, unknown>;
  if (record) {
    if (record.version !== 1 || record.kdf !== "PBKDF2-SHA-256" || record.cipher !== "AES-256-GCM" || record.iterations !== ITERATIONS) throw new Error("Unsupported or damaged local workspace vault.");
    const saltBytes = unb64(record.salt);
    if (saltBytes.length !== 16) throw new Error("Invalid local workspace vault.");
    cryptoKey = await derive(password, saltBytes);
    try { data = await decrypt(record.iv, record.ciphertext, cryptoKey) as Record<string, unknown>; }
    catch { throw new Error("Incorrect workspace passphrase or encrypted data integrity check failed."); }
    salt = saltBytes;
  } else {
    salt = crypto.getRandomValues(new Uint8Array(16));
    cryptoKey = await derive(password, salt);
    data = {
      profile: legacyValue("janSetu.profile.v1", null),
      language: legacyValue("janSetu.language.v1", "en"),
      applications: legacyValue("janSetu.applications.v1", []),
      documents: legacyValue("janSetu.documents.v1", []),
      tasks: legacyValue("janSetu.tasks.v1", []),
      assessments: legacyValue("janSetu.assessments.v1", []),
      pmKisanReady: legacyValue("janasetu.pm-kisan.ready.v1", [])
    };
    const encrypted = await encrypt(data, cryptoKey);
    const envelope: Envelope & { id: string } = { id: "primary", version: 1, kdf: "PBKDF2-SHA-256", iterations: ITERATIONS, cipher: "AES-256-GCM", salt: b64(salt), ...encrypted };
    await putRecord(WORKSPACE_STORE, envelope);
    const verify = await getRecord<Envelope & { id: string }>(WORKSPACE_STORE, "primary");
    if (!verify) throw new Error("Could not verify encrypted workspace migration. Original data was preserved.");
    try { data = await decrypt(verify.iv, verify.ciphertext, cryptoKey) as Record<string, unknown>; }
    catch { throw new Error("Encrypted workspace verification failed. Original data was preserved."); }
    await migrateLegacyDocuments(cryptoKey);
    LEGACY_KEYS.forEach((item) => localStorage.removeItem(item));
  }
  key = cryptoKey;
  snapshot = data;
  document.documentElement.dataset.workspaceUnlocked = "true";
  // Remove any stale plaintext copies only after an authenticated encrypted copy exists.
  LEGACY_KEYS.forEach((item) => localStorage.removeItem(item));
  await migrateLegacyDocuments(cryptoKey);
  return structuredClone(data);
}
export function getUnlockedWorkspace() {
  if (!key || !snapshot) throw new Error("Unlock the local workspace to continue.");
  return structuredClone(snapshot);
}
export function isLocalWorkspaceUnlocked() { return Boolean(key && snapshot); }
export function lockLocalWorkspace() { key = null; salt = null; snapshot = null; if (typeof document !== "undefined") document.documentElement.dataset.workspaceUnlocked = "false"; }
export function saveLocalWorkspace(data: Record<string, unknown>): Promise<void> {
  if (!key || !salt) return Promise.reject(new Error("Workspace is locked. Unlock it before saving."));
  const cryptoKey = key;
  const currentSalt = salt;
  const cloned = structuredClone(data);
  snapshot = cloned;
  writeQueue = writeQueue.catch(() => undefined).then(async () => {
    const encrypted = await encrypt(cloned, cryptoKey);
    const envelope: Envelope & { id: string } = { id: "primary", version: 1, kdf: "PBKDF2-SHA-256", iterations: ITERATIONS, cipher: "AES-256-GCM", salt: b64(currentSalt!), ...encrypted };
    await putRecord(WORKSPACE_STORE, envelope);
  });
  return writeQueue;
}
export async function saveWorkspaceDocument(id: string, file: Blob, name: string, type: string) {
  if (!key) throw new Error("Unlock the local workspace before adding documents.");
  const cryptoKey = key;
  const bytes = new Uint8Array(await file.arrayBuffer());
  const encrypted = await encryptBytes(packDocument(name, type, bytes), cryptoKey, new TextEncoder().encode("JanaSetu document:" + id));
  await putRecord(DOCUMENT_STORE, { id, ...encrypted } satisfies SecureDocument);
  const stored = await getRecord<SecureDocument>(DOCUMENT_STORE, id);
  if (!stored) throw new Error("Encrypted document could not be verified.");
  const verified = unpackDocument(await decryptBytes(stored.iv, stored.ciphertext, cryptoKey, new TextEncoder().encode("JanaSetu document:" + id)));
  if (verified.name !== name || verified.type !== type || verified.bytes.byteLength !== file.size) throw new Error("Encrypted document metadata verification failed.");
}
export async function getWorkspaceDocuments(): Promise<Array<{id:string;name:string;type:string;blob:Blob}>> {
  if (!key) throw new Error("Unlock the local workspace before reading documents.");
  const records = await allRecords<SecureDocument>(DOCUMENT_STORE);
  const output = [];
  for (const item of records) {
    const document = unpackDocument(await decryptBytes(item.iv, item.ciphertext, key, new TextEncoder().encode("JanaSetu document:" + item.id)));
    output.push({ id: item.id, name: document.name, type: document.type, blob: new Blob([buffer(document.bytes)], { type: document.type }) });
  }
  return output;
}
export async function deleteWorkspaceDocument(id: string) {
  if (!key) throw new Error("Unlock the local workspace before deleting documents.");
  const db = await openDb();
  try { await new Promise<void>((resolve, reject) => { const tx = db.transaction(DOCUMENT_STORE, "readwrite"); tx.objectStore(DOCUMENT_STORE).delete(id); tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); }); }
  finally { db.close(); }
}
export async function replaceWorkspaceDocuments(items: Array<{id:string;name:string;type:string;data:string}>) {
  if (!key) throw new Error("Unlock the local workspace before restoring documents.");
  const cryptoKey = key;
  const encrypted: SecureDocument[] = [];
  for (const item of items) {
    const binary = atob(item.data), bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const result = await encryptBytes(packDocument(item.name, item.type, bytes), cryptoKey, new TextEncoder().encode("JanaSetu document:" + item.id));
    encrypted.push({ id: item.id, ...result });
  }
  for (const item of encrypted) {
    unpackDocument(await decryptBytes(item.iv, item.ciphertext, cryptoKey, new TextEncoder().encode("JanaSetu document:" + item.id)));
  }
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(DOCUMENT_STORE, "readwrite");
      const store = tx.objectStore(DOCUMENT_STORE);
      store.clear(); encrypted.forEach((item) => store.put(item));
      tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}
