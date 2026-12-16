import { describe, expect, it } from "vitest";
import { buildCsp } from "@/lib/csp";

const NONCE = "abc123+/=";

describe("CSP de Relevo", () => {
  it("lleva el nonce en script-src y strict-dynamic, sin unsafe-inline para scripts", () => {
    const csp = buildCsp(NONCE, false, "https://x.supabase.co");
    expect(csp).toContain(`script-src 'self' 'nonce-${NONCE}' 'strict-dynamic'`);
    const scriptSrc = csp.split(";").find((p) => p.trim().startsWith("script-src"))!;
    expect(scriptSrc).not.toContain("'unsafe-inline'");
  });

  it("no permite eval en producción y sí en desarrollo (React)", () => {
    expect(buildCsp(NONCE, false, "")).not.toContain("unsafe-eval");
    expect(buildCsp(NONCE, true, "")).toContain("'unsafe-eval'");
  });

  it("permite las fotos firmadas y las llamadas a Supabase", () => {
    const csp = buildCsp(NONCE, false, "https://abc.supabase.co");
    expect(csp).toContain("img-src 'self' data: blob: https://*.supabase.co");
    expect(csp).toContain("connect-src 'self' https://*.supabase.co wss://*.supabase.co https://abc.supabase.co");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'self'");
  });

  it("no duplica la URL de Supabase si ya cae en el comodín", () => {
    const csp = buildCsp(NONCE, false, "https://abc.supabase.co/");
    expect((csp.match(/https:\/\/abc\.supabase\.co/g) ?? []).length).toBe(1);
  });

  it("cada nonce produce una política distinta", () => {
    expect(buildCsp("a", false)).not.toBe(buildCsp("b", false));
  });
});
