// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const path = vi.hoisted(() => ({ current: "/dashboard" }));

vi.mock("next/navigation", () => ({ usePathname: () => path.current }));

import { AppShell } from "@/components/AppShell";

afterEach(cleanup);

describe("AppShell: cabecera según la ruta", () => {
  it("en el login no pinta la cabecera: la pantalla de acceso ocupa todo el móvil", () => {
    path.current = "/login";
    render(<AppShell><p>formulario</p></AppShell>);
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(screen.queryByRole("link", { name: /^inicio$/i })).toBeNull();
    expect(screen.getByText("formulario")).toBeTruthy();
  });

  it("en el canje del enlace mágico tampoco (misma pantalla de entrada)", () => {
    path.current = "/auth/callback";
    render(<AppShell><p>canjeando</p></AppShell>);
    expect(screen.queryByRole("navigation")).toBeNull();
  });

  it("en el panel sí pinta cabecera y navegación con destinos", () => {
    path.current = "/dashboard";
    render(<AppShell><p>panel</p></AppShell>);
    const nav = screen.getByRole("navigation");
    expect(nav.textContent).toMatch(/inicio/i);
    expect(nav.textContent).toMatch(/relevos/i);
    expect(nav.textContent).toMatch(/avería/i);
    expect(screen.getByRole("link", { name: /blindbeds relevo/i })).toBeTruthy();
  });
});
