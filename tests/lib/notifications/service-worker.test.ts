// @vitest-environment node
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const origin = "https://plandiff.example";
const path = "/calendar?view=day&date=2026-12-03&event=app%3Aevent";

function initializeWorker() {
  type ClickEvent = {
    notification: { close: () => void; data: { url: string } };
    waitUntil: (pending: Promise<unknown>) => void;
  };
  const handlers = new Map<string, (event: ClickEvent) => void>();
  const showNotification = vi.fn();
  const matchAll = vi.fn().mockResolvedValue([]);
  const openWindow = vi.fn();
  runInNewContext(readFileSync("public/sw.js", "utf8"), {
    URL,
    self: {
      location: { origin },
      addEventListener: (
        name: string,
        handler: (event: ClickEvent) => void,
      ) => {
        handlers.set(name, handler);
      },
      registration: { showNotification },
      clients: { matchAll, openWindow },
    },
  });
  function click(url: string) {
    return new Promise<void>((resolve, reject) => {
      handlers.get("notificationclick")!({
        notification: { close: vi.fn(), data: { url } },
        waitUntil: (pending) => {
          void pending.then(() => resolve(), reject);
        },
      });
    });
  }
  return { click, matchAll, openWindow };
}

describe("S5: notification click", () => {
  it("navigates an existing calendar tab to the exact event URL", async () => {
    const worker = initializeWorker();
    const focus = vi.fn();
    const navigate = vi.fn().mockResolvedValue({ focus });
    worker.matchAll.mockResolvedValue([
      { url: `${origin}/calendar?view=day`, navigate },
    ]);
    await worker.click(path);
    expect(navigate).toHaveBeenCalledWith(origin + path);
    expect(focus).toHaveBeenCalledOnce();
    expect(worker.openWindow).not.toHaveBeenCalled();
  });

  it("uses the default destination for a URL outside PlanDiff", async () => {
    const worker = initializeWorker();
    await worker.click("https://another.example/calendar");
    expect(worker.openWindow).toHaveBeenCalledWith(`${origin}/track`);
  });
});
