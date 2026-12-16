import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * Contrato del proxy con CSP: el nonce se genera por petición, viaja en la
 * request (para que Next lo aplique a sus scripts) y en TODAS las respuestas,
 * incluidas redirecciones y respuestas que refrescan cookies de Supabase.
 */
const state = vi.hoisted(() => ({
  user: { id: "user-1" } as { id: string } | null,
  refreshCookies: false,
  setAll: null as null | ((list: unknown[]) => void),
}));

vi.mock("@supabase/ssr", () => ({
  createServerClient: (
    _url: string,
    _key: string,
    opts: { cookies: { setAll: (list: unknown[]) => void } },
  ) => {
    state.setAll = opts.cookies.setAll;
    return {
      auth: {
        getUser: async () => {
          if (state.refreshCookies) {
            opts.cookies.setAll([{ name: "sb-access-token", value: "t", options: { path: "/" } }]);
          }
          return { data: { user: state.user }, error: null };
        },
      },
    };
  },
}));

import { proxy } from "@/proxy";

function req(path: string) {
  return new NextRequest(`https://relevo.test${path}`);
}

function nonceOf(csp: string | null): string | null {
  return csp?.match(/'nonce-([^']+)'/)?.[1] ?? null;
}

beforeEach(() => {
  state.user = { id: "user-1" };
  state.refreshCookies = false;
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://abc.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
});

afterEach(() => vi.unstubAllEnvs());

describe("proxy · CSP con nonce", () => {
  it("una ruta pública devuelve CSP con nonce y lo deja también en la request", async () => {
    const request = req("/login");
    const res = await proxy(request);
    const csp = res.headers.get("content-security-policy");
    const nonce = nonceOf(csp);
    expect(nonce).toBeTruthy();
    expect(request.headers.get("x-nonce")).toBe(nonce);
    expect(request.headers.get("content-security-policy")).toBe(csp);
    expect(res.status).toBe(200);
  });

  it("dos peticiones llevan nonces distintos (no se reutiliza)", async () => {
    const a = await proxy(req("/login"));
    const b = await proxy(req("/login"));
    expect(nonceOf(a.headers.get("content-security-policy"))).not.toBe(
      nonceOf(b.headers.get("content-security-policy")),
    );
  });

  it("una redirección por falta de sesión conserva la CSP", async () => {
    state.user = null;
    const res = await proxy(req("/dashboard"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("/login");
    expect(nonceOf(res.headers.get("content-security-policy"))).toBeTruthy();
  });

  it("una redirección por configuración ausente también lleva CSP", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    const res = await proxy(req("/dashboard"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("/login?error=config");
    expect(nonceOf(res.headers.get("content-security-policy"))).toBeTruthy();
  });

  it("el refresco de cookies de Supabase no pierde la CSP", async () => {
    state.refreshCookies = true;
    const res = await proxy(req("/dashboard"));
    expect(res.headers.get("set-cookie")).toContain("sb-access-token=t");
    expect(nonceOf(res.headers.get("content-security-policy"))).toBeTruthy();
    expect(res.status).toBe(200);
  });

  it("la política aplicada es la estricta (sin unsafe-inline en scripts)", async () => {
    const res = await proxy(req("/login"));
    const csp = res.headers.get("content-security-policy") ?? "";
    const script = csp.split(";").find((p) => p.trim().startsWith("script-src"))!;
    expect(script).toContain("'strict-dynamic'");
    expect(script).not.toContain("'unsafe-inline'");
  });
});
