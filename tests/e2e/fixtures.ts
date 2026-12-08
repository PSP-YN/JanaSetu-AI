import { test as base, expect, type Page, type Locator } from "@playwright/test";

const TEST_WORKSPACE_PASSWORD = "synthetic-test-workspace-passphrase-2026";

export async function installWorkspaceAutoUnlock(page: Page, password = TEST_WORKSPACE_PASSWORD) {
  let handling = false;
  let handlerRegistered = false;
  const handle = async (overlay: Locator) => {
    if (handling) return;
    handling = true;
    try {
      const form = overlay.locator("form");
      await overlay.locator("#janasetu-workspace-passphrase").fill(password);
      const confirm = overlay.locator("#janasetu-workspace-passphrase-confirm");
      if (await confirm.count()) await confirm.fill(password);
      await form.evaluate((element) => (element as HTMLFormElement).requestSubmit());
      await page.waitForFunction(() => document.documentElement.dataset.workspaceUnlocked === "true", undefined, { timeout: 15000 });
    } finally { handling = false; }
  };
  const registerHandler = async () => {
    if (handlerRegistered) return;
    handlerRegistered = true;
    await page.addLocatorHandler(page.locator("#janasetu-workspace-vault-overlay"), handle, { times: 30 });
  };
  const unlockIfRequired = async (required: boolean) => {
    if (!required) return;
    const overlay = page.locator("#janasetu-workspace-vault-overlay");
    await overlay.waitFor({ state: "visible", timeout: 8000 });
    await handle(overlay);
    await page.waitForFunction(() => document.documentElement.dataset.workspaceUnlocked === "true", undefined, { timeout: 15000 });
  };
  const originalGoto = page.goto.bind(page);
  page.goto = async (...args: Parameters<Page["goto"]>) => {
    const response = await originalGoto(...args);
    const target = String(args[0] || "");
    const pathname = new URL(target, "http://localhost").pathname;
    await unlockIfRequired(pathname === "/app" || pathname === "/app/pm-kisan");
    await registerHandler();
    return response;
  };
  const originalReload = page.reload.bind(page);
  page.reload = async (...args: Parameters<Page["reload"]>) => {
    const response = await originalReload(...args);
    const pathname = new URL(page.url()).pathname;
    await unlockIfRequired(pathname === "/app" || pathname === "/app/pm-kisan");
    await registerHandler();
    return response;
  };
}

export const test = base.extend({
  page: async ({ page }, use) => {
    await installWorkspaceAutoUnlock(page);
    await use(page);
  }
});

export { expect };
