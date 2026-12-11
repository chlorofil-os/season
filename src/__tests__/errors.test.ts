/**
 * Server errors in the user's words (src/errors.ts, LLD §7.5): the typed `BackendError` the
 * backend calls throw, `friendlyError`, and sign-in's message for each kind of failure.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { authConfig, currentUser, disconnectApp, firstWorkspaceId, signIn, signOut } from "../backend";
import { BackendError, friendlyError, kindOfStatus } from "../errors";
import { ERRORS } from "../strings";

function stubFetch(status: number, body: unknown = null) {
  vi.stubGlobal("window", { location: { origin: "https://season.example" } });
  vi.stubGlobal("fetch", async () => new Response(body === null ? null : JSON.stringify(body), { status }));
}

function stubOffline() {
  vi.stubGlobal("window", { location: { origin: "https://season.example" } });
  vi.stubGlobal("fetch", async () => {
    throw new TypeError("Failed to fetch");
  });
}

async function thrown(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("kindOfStatus", () => {
  it("names 401, 403, 404 and 410, and calls every other failure a server one", () => {
    expect(kindOfStatus(401)).toBe("unauthorized");
    expect(kindOfStatus(403)).toBe("forbidden");
    expect(kindOfStatus(404)).toBe("notFound");
    expect(kindOfStatus(410)).toBe("notFound");
    for (const status of [400, 409, 429, 500, 502, 503]) expect(kindOfStatus(status)).toBe("server");
  });
});

describe("friendlyError", () => {
  it("words a BackendError by its kind", () => {
    expect(friendlyError(new BackendError("offline", null, "GET /me: no answer"))).toBe(ERRORS.offline);
    expect(friendlyError(new BackendError("unauthorized", 401, "GET /workspaces 401"))).toBe(ERRORS.unauthorized);
    expect(friendlyError(new BackendError("forbidden", 403, "x"))).toBe(ERRORS.forbidden);
    expect(friendlyError(new BackendError("notFound", 404, "x"))).toBe(ERRORS.notFound);
    expect(friendlyError(new BackendError("server", 500, "GET /me 500"))).toBe(ERRORS.server);
  });

  it("never shows a raw message: any other value is the unknown line", () => {
    expect(friendlyError(new Error("GET /me 500"))).toBe(ERRORS.unknown);
    expect(friendlyError("boom")).toBe(ERRORS.unknown);
    expect(friendlyError(undefined)).toBe(ERRORS.unknown);
  });
});

describe("backend calls", () => {
  it("throw a typed error for a failed answer, keeping the technical message for the console", async () => {
    stubFetch(500);
    const error = await thrown(currentUser());
    expect(error).toBeInstanceOf(BackendError);
    expect(error).toMatchObject({ kind: "server", status: 500, message: "GET /me 500" });

    stubFetch(401);
    expect(await thrown(firstWorkspaceId())).toMatchObject({ kind: "unauthorized", status: 401 });
    stubFetch(403);
    expect(await thrown(disconnectApp("g1"))).toMatchObject({ kind: "forbidden", status: 403 });
    stubFetch(502);
    expect(await thrown(signOut())).toMatchObject({ kind: "server", message: "POST /auth/logout 502" });
  });

  it("throw `offline` when no answer comes back", async () => {
    stubOffline();
    expect(await thrown(authConfig())).toMatchObject({ kind: "offline", status: null });
    expect(await thrown(signOut())).toMatchObject({ kind: "offline", status: null });
  });

  it("call an account without a workspace `notFound`", async () => {
    stubFetch(200, { items: [] });
    expect(await thrown(firstWorkspaceId())).toMatchObject({ kind: "notFound" });
  });
});

describe("signIn", () => {
  it("resolves to null on success", async () => {
    stubFetch(200, { id: "u1", name: "Ada" });
    expect(await signIn("login", { email: "a@b.c", password: "pw" })).toBeNull();
  });

  it("shows the server's own words for a refused sign-in", async () => {
    stubFetch(401, { error: "Wrong email or password" });
    expect(await signIn("login", { email: "a@b.c", password: "pw" })).toBe("Wrong email or password");
    stubFetch(409, { error: "An account with this email exists" });
    expect(await signIn("signup", { email: "a@b.c", password: "pw", name: "Ada" })).toBe(
      "An account with this email exists",
    );
  });

  it("resolves to friendly copy, never a status, when the server fails or says nothing", async () => {
    stubFetch(500, { error: "Server error" });
    expect(await signIn("login", { email: "a@b.c", password: "pw" })).toBe(ERRORS.server);
    stubFetch(400);
    expect(await signIn("login", { email: "a@b.c", password: "pw" })).toBe(ERRORS.server);
    stubFetch(404, { error: "Not found" });
    expect(await signIn("login", { email: "a@b.c", password: "pw" })).toBe(ERRORS.notFound);
  });

  it("resolves (does not reject) with the offline line when the server cannot be reached", async () => {
    stubOffline();
    expect(await signIn("login", { email: "a@b.c", password: "pw" })).toBe(ERRORS.offline);
  });
});
