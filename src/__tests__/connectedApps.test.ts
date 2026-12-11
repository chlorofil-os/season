/** Connected apps (LLD §7.4, BACKEND.md §4.8): the server calls behind the Me card's list. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { disconnectApp, listConnectedApps } from "../backend";
import { appSource, getConnectedApps, setConnectedApps } from "../connectedApps";

const APP = {
  id: "g1",
  clientId: "https://claude.ai/oauth/claude-code-client-metadata",
  clientName: "Claude Code",
  scope: "season",
  createdAt: "2026-12-03T09:00:00.000Z",
  lastUsedAt: null,
};

function stubFetch(status: number, body: unknown = null) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  vi.stubGlobal("window", { location: { origin: "https://season.example" } });
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return new Response(body === null ? null : JSON.stringify(body), { status });
  });
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
  setConnectedApps(null);
});

describe("connected apps", () => {
  it("lists the grants with the session cookie", async () => {
    const calls = stubFetch(200, { items: [APP] });
    expect(await listConnectedApps()).toEqual([APP]);
    expect(calls[0]!.url).toBe("https://season.example/me/oauth-grants");
    expect(calls[0]!.init?.credentials).toBe("include");
  });

  it("is null when the server has no OAuth (404), and throws on any other failure", async () => {
    stubFetch(404, { error: "not_found" });
    expect(await listConnectedApps()).toBeNull();
    stubFetch(500);
    await expect(listConnectedApps()).rejects.toThrow("500");
  });

  it("disconnects with DELETE; one already gone counts as done; a failure rejects", async () => {
    const calls = stubFetch(204);
    await disconnectApp("g/1");
    expect(calls[0]).toMatchObject({ url: "https://season.example/me/oauth-grants/g%2F1", init: { method: "DELETE", credentials: "include" } });
    stubFetch(404);
    await expect(disconnectApp("g1")).resolves.toBeUndefined();
    stubFetch(401);
    await expect(disconnectApp("g1")).rejects.toThrow("401");
  });

  it("names an app's source by its metadata URL's host, and none for an opaque client ID", () => {
    expect(appSource(APP)).toBe("claude.ai");
    expect(appSource({ clientId: "3f1c2a90-opaque" })).toBeNull();
  });

  it("has no client until the backend boot sets one", () => {
    expect(getConnectedApps()).toBeNull();
    const client = { list: async () => [], disconnect: async () => {} };
    setConnectedApps(client);
    expect(getConnectedApps()).toBe(client);
  });
});
