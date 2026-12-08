import { test, expect } from "./fixtures";

test("partial contact and postal edits survive reload without clearing the saved profile", async ({ page }) => {
  await page.goto("/app");
  await page.getByRole("button", { name: "My profile" }).click();
  const initialCiphertext = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => { const r = indexedDB.open("janasetu-secure-workspace", 1); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
    const value = await new Promise<any>((resolve, reject) => { const r = db.transaction("workspace", "readonly").objectStore("workspace").get("primary"); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); }); db.close(); return value?.ciphertext;
  });

  await page.locator(".form-grid").first().locator(".field").nth(0).locator("input").fill("Synthetic Profile Preservation");
  await page.getByLabel("Mobile number").fill("987");
  await page.getByLabel("Email address").fill("citizen@");
  await page.getByLabel("PIN code").fill("57001");
  await expect.poll(() => page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => { const r = indexedDB.open("janasetu-secure-workspace", 1); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
    const value = await new Promise<any>((resolve, reject) => { const r = db.transaction("workspace", "readonly").objectStore("workspace").get("primary"); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); }); db.close(); return value?.ciphertext;
  })).not.toBe(initialCiphertext);
  await page.reload();

  await page.getByRole("button", { name: "My profile" }).click();
  await expect(page.locator(".form-grid").first().locator(".field").nth(0).locator("input")).toHaveValue("Synthetic Profile Preservation");
  await expect(page.getByLabel("Mobile number")).toHaveValue("987");
  await expect(page.getByLabel("Email address")).toHaveValue("citizen@");
  await expect(page.getByLabel("PIN code")).toHaveValue("57001");
});

test("Kannada profile contact section and plaintext export warning are localized", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("janSetu.language.v1", JSON.stringify("kn")));
  await page.goto("/app");
  await page.getByRole("button", { name: "ನನ್ನ ಪ್ರೊಫೈಲ್" }).click();

  await expect(page.getByText("ಅರ್ಜಿ ಸಂಪರ್ಕ ಮತ್ತು ವಿಳಾಸ")).toBeVisible();
  await expect(page.getByLabel("ಮೊಬೈಲ್ ಸಂಖ್ಯೆ")).toBeVisible();
  await expect(page.getByLabel("ಅಂಚೆ ಪಿನ್ ಕೋಡ್")).toBeVisible();

  let warning = "";
  page.on("dialog", async (dialog) => { warning = dialog.message(); await dialog.dismiss(); });
  await page.getByRole("button", { name: "ಫಾರ್ಮ್ ಸಹಾಯಕಕ್ಕಾಗಿ ರಫ್ತುಮಾಡಿ" }).click();
  await expect.poll(() => warning).toContain("ಎನ್‌ಕ್ರಿಪ್ಟ್ ಆಗಿಲ್ಲ");
});
