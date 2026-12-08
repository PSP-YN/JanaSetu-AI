import { test, expect, installWorkspaceAutoUnlock } from "./fixtures";

const syntheticProfile = {
  fullName: "Encrypted Synthetic Citizen", age: 34, gender: "woman", state: "Karnataka", district: "Mysuru",
  residenceType: "urban", annualIncome: 150000, occupation: "Farmer", hasCultivableLand: true,
  pmKisanExcluded: "no", ownsPuccaHouse: false, previousHousingBenefit: "no", householdHasLpg: false,
  poorHouseholdDeclaration: true, isStudent: false, top20Percentile: null, regularUndergraduate: null,
  otherScholarship: null, diplomaOrDistance: null, mobileNumber: "9876543210", emailAddress: "synthetic@example.test"
};

test("first-use migration encrypts legacy profile and removes plaintext browser keys", async ({ page }) => {
  await page.addInitScript((profile) => {
    localStorage.setItem("janSetu.profile.v1", JSON.stringify(profile));
    localStorage.setItem("janSetu.language.v1", JSON.stringify("kn"));
    localStorage.setItem("janSetu.tasks.v1", JSON.stringify([{ id: "synthetic-task", title: "Synthetic reminder" }]));
  }, syntheticProfile);
  await page.goto("/app");
  await page.locator(".side-nav .nav-item").nth(2).click();
  await expect(page.locator(".form-grid").first().locator(".field").first().locator("input")).toHaveValue("Encrypted Synthetic Citizen");
  const result = await page.evaluate(async () => {
    const legacy = ["janSetu.profile.v1", "janSetu.language.v1", "janSetu.tasks.v1"].map((key) => localStorage.getItem(key));
    const db = await new Promise<IDBDatabase>((resolve, reject) => { const request = indexedDB.open("janasetu-secure-workspace", 1); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
    const envelope = await new Promise<any>((resolve, reject) => { const request = db.transaction("workspace", "readonly").objectStore("workspace").get("primary"); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
    db.close();
    return { legacy, envelope };
  });
  expect(result.legacy).toEqual([null, null, null]);
  expect(result.envelope.cipher).toBe("AES-256-GCM");
  expect(result.envelope.iterations).toBe(600000);
  expect(JSON.stringify(result.envelope)).not.toContain("Encrypted Synthetic Citizen");
  expect(JSON.stringify(result.envelope)).not.toContain("synthetic-test-workspace-passphrase-2026");
});

test("workspace locks on reload and rejects an incorrect passphrase", async ({ browser }) => {
  const context = await browser.newContext({ baseURL: "http://127.0.0.1:3003" });
  const page = await context.newPage();
  await installWorkspaceAutoUnlock(page, "correct-workspace-passphrase-2026");
  try {
    await page.goto("/app");
    await expect(page.getByRole("button", { name: "Lock" })).toBeVisible();
    await page.removeLocatorHandler(page.locator("#janasetu-workspace-vault-overlay"));
    await expect.poll(() => page.evaluate(async () => { const db=await new Promise<IDBDatabase>((resolve,reject)=>{const r=indexedDB.open("janasetu-secure-workspace",1);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});const v=await new Promise<any>((resolve,reject)=>{const r=db.transaction("workspace","readonly").objectStore("workspace").get("primary");r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});db.close();return Boolean(v?.ciphertext); })).toBe(true);
    const before = await page.evaluate(async () => { const db=await new Promise<IDBDatabase>((resolve,reject)=>{const r=indexedDB.open("janasetu-secure-workspace",1);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});const v=await new Promise<any>((resolve,reject)=>{const r=db.transaction("workspace","readonly").objectStore("workspace").get("primary");r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});db.close();return {exists:!!v,iv:v?.iv,salt:v?.salt}; });
    const reload = page.waitForEvent("load");
    await page.getByRole("button", { name: "Lock" }).click();
    await reload;
    const overlay = page.locator("#janasetu-workspace-vault-overlay");
    await overlay.waitFor({ state: "visible" });
    await overlay.locator("#janasetu-workspace-passphrase").fill("incorrect-workspace-passphrase-2026");
    await overlay.locator("form").evaluate((element) => (element as HTMLFormElement).requestSubmit());
    await expect(page.locator(".app-shell")).toHaveCount(0);
    await expect(page.getByText(/Incorrect workspace passphrase|integrity check failed/)).toBeVisible();
  } finally { await context.close(); }
});

test("uploaded document bytes are encrypted separately in IndexedDB", async ({ page }) => {
  await page.goto("/app");
  await page.getByRole("button", { name: "Documents" }).click();
  const fileContent = "%PDF-1.4\nSYNTHETIC_PRIVATE_DOCUMENT_MARKER\n%%EOF";
  await page.locator('.upload-button input[type="file"]').setInputFiles({ name: "synthetic-proof.pdf", mimeType: "application/pdf", buffer: Buffer.from(fileContent) });
  await expect(page.getByText("synthetic-proof.pdf")).toBeVisible();
  const records = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => { const request = indexedDB.open("janasetu-secure-workspace", 1); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
    const docs = await new Promise<any[]>((resolve, reject) => { const request = db.transaction("documents", "readonly").objectStore("documents").getAll(); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
    db.close(); return docs;
  });
  expect(records).toHaveLength(1);
  expect(records[0].ciphertext).toBeTruthy();
  expect(JSON.stringify(records[0])).not.toContain("SYNTHETIC_PRIVATE_DOCUMENT_MARKER");
  expect(JSON.stringify(records[0])).not.toContain("synthetic-proof.pdf");
  expect(records[0].iv).toBeTruthy();
  await page.getByRole("button", { name: "Remove document reference" }).click();
  await expect(page.getByText("synthetic-proof.pdf")).toHaveCount(0);
  const remaining = await page.evaluate(async () => { const db=await new Promise<IDBDatabase>((resolve,reject)=>{const r=indexedDB.open("janasetu-secure-workspace",1);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});const rows=await new Promise<any[]>((resolve,reject)=>{const r=db.transaction("documents","readonly").objectStore("documents").getAll();r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});db.close();return rows.length; });
  expect(remaining).toBe(0);
});


test("legacy plaintext document records migrate to encrypted storage before the old store is cleared", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("janasetu-local-documents", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("files", { keyPath: "id" });
      request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("files", "readwrite");
      tx.objectStore("files").put({ id: "LEGACY-SYNTHETIC-1", name: "legacy-private-proof.pdf", type: "application/pdf", blob: new Blob(["%PDF-1.4\nLEGACY_PRIVATE_MARKER\n%%EOF"], { type: "application/pdf" }) });
      tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error);
    });
    db.close();
    localStorage.setItem("janSetu.profile.v1", JSON.stringify({ fullName: "Legacy Synthetic Citizen", state: "Karnataka" }));
    localStorage.setItem("janSetu.documents.v1", JSON.stringify([{ id: "LEGACY-SYNTHETIC-1", name: "legacy-private-proof.pdf", type: "application/pdf", size: 43, addedAt: "2026-11-25T00:00:00.000Z", status: "Added — manual verification pending" }]));
  });
  await page.goto("/app");
  await page.getByRole("button", { name: "Documents" }).click();
  await expect(page.getByText("legacy-private-proof.pdf")).toBeVisible();
  const state = await page.evaluate(async () => {
    const secure = await new Promise<IDBDatabase>((resolve, reject) => { const r=indexedDB.open("janasetu-secure-workspace",1); r.onsuccess=()=>resolve(r.result); r.onerror=()=>reject(r.error); });
    const encrypted = await new Promise<any[]>((resolve,reject)=>{const r=secure.transaction("documents","readonly").objectStore("documents").getAll();r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});
    secure.close();
    const legacy = await new Promise<IDBDatabase>((resolve,reject)=>{const r=indexedDB.open("janasetu-local-documents",1);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});
    const oldRecords = await new Promise<any[]>((resolve,reject)=>{const r=legacy.transaction("files","readonly").objectStore("files").getAll();r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});
    legacy.close(); return { encrypted, oldCount: oldRecords.length };
  });
  expect(state.encrypted).toHaveLength(1);
  expect(JSON.stringify(state.encrypted[0])).not.toContain("legacy-private-proof.pdf");
  expect(JSON.stringify(state.encrypted[0])).not.toContain("LEGACY_PRIVATE_MARKER");
  expect(state.oldCount).toBe(0);
});

test("PM-KISAN preparation checklist persists inside the encrypted workspace", async ({ page }) => {
  await page.goto("/app/pm-kisan");
  await page.getByRole("button", { name: "Mark as ready" }).first().click();
  await expect(page.getByText("1 of 5 ready")).toBeVisible();
  await page.reload();
  await expect(page.getByText("1 of 5 ready")).toBeVisible();
  const encrypted = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => { const r=indexedDB.open("janasetu-secure-workspace",1);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error); });
    const v = await new Promise<any>((resolve,reject)=>{const r=db.transaction("workspace","readonly").objectStore("workspace").get("primary");r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)}); db.close();
    return JSON.stringify(v);
  });
  expect(encrypted).not.toContain('"land"');
  expect(await page.evaluate(() => localStorage.getItem("janasetu.pm-kisan.ready.v1"))).toBeNull();
});
