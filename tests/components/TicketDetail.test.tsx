// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeSupabase } from "../harness/fake-supabase";

const state = vi.hoisted(() => ({ fake: null as unknown as FakeSupabase }));

vi.mock("@/lib/supabase/client", () => ({
  createBrowserClient: () => state.fake,
}));

import { TicketDetail } from "@/components/tickets/TicketDetail";

const ORG = "00000000-0000-0000-0000-00000000000a";
const TICKET = {
  id: "t1", org_id: ORG, title: "Grifo gotea", description: "Baño 101", priority: "normal",
  status: "abierto", created_by: "user-a", created_at: "2026-01-01T10:00:00Z",
};

type RpcError = { message: string; code?: string };

function setup(
  error: RpcError | null,
  data: unknown = error ? null : true,
  extra: ConstructorParameters<typeof FakeSupabase>[0] = {},
) {
  state.fake = new FakeSupabase({
    user: { id: "user-mant" },
    tables: { maintenance_tickets: [TICKET], ticket_updates: [] },
    rpcResults: {
      change_ticket_status: { data, error },
      ticket_author_emails: { data: [], error: null },
    },
    ...extra,
  });
  render(<TicketDetail orgId={ORG} ticketId="t1" />);
  return state.fake;
}

afterEach(cleanup);

async function clickInProgress() {
  fireEvent.click(await screen.findByRole("button", { name: /poner en curso/i }));
  return screen.findByRole("alert");
}

describe("TicketDetail: errores de change_ticket_status", () => {
  it("un error sin código da el genérico y nunca el texto del servidor", async () => {
    setup({ message: "permission denied for table maintenance_tickets" });
    const alert = await clickInProgress();
    expect(alert.textContent).toMatch(/no se pudo cambiar el estado/i);
    expect(alert.textContent).not.toMatch(/permission|maintenance_tickets/);
  });

  it("42501 pide volver a iniciar sesión, sin el texto del servidor", async () => {
    setup({ code: "42501", message: "authentication required" });
    const alert = await clickInProgress();
    expect(alert.textContent).toMatch(/vuelve a iniciar sesión/i);
    expect(alert.textContent).not.toMatch(/authentication/);
    expect(alert.textContent).toMatch(/no tienes acceso a este parte o tu sesión caducó/i);
  });

  it("22023 dice que el cambio no está permitido, sin el texto del servidor", async () => {
    setup({ code: "22023", message: "invalid ticket status transition: abierto -> en_curso" });
    const alert = await clickInProgress();
    expect(alert.textContent).toMatch(/no está permitido/i);
    expect(alert.textContent).not.toMatch(/invalid|transition/);
  });

  it("si otro dispositivo ya lo cambió (false), avisa y recarga", async () => {
    const fake = setup(null, false);
    const alert = await clickInProgress();
    expect(alert.textContent).toMatch(/cambió de estado/i);
    await waitFor(() => expect(fake.callsTo("maintenance_tickets", "select")).toHaveLength(2));
  });
});

describe("TicketDetail: robustez de red y lectura", () => {
  it("una caída de red al cambiar el estado avisa y vuelve a habilitar los botones", async () => {
    setup(null, true, { rpcThrows: ["change_ticket_status"] });
    const button = await screen.findByRole("button", { name: /poner en curso/i });
    fireEvent.click(button);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/conexión|red/i);
    expect(alert.textContent).not.toMatch(/Failed to fetch/);
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /poner en curso/i }).hasAttribute("disabled")).toBe(false);
    });
  });

  it("un doble toque en el mismo act manda una sola RPC", async () => {
    setup(null, true);
    const button = await screen.findByRole("button", { name: /poner en curso/i });
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(state.fake.rpcCalls.length).toBeGreaterThan(0));
    expect(state.fake.rpcCalls.filter((c) => c.fn === "change_ticket_status")).toHaveLength(1);
  });

  it("si la lectura falla avisa y ofrece reintentar, no dice «no encontrado»", async () => {
    setup(null, true, { selectErrors: { maintenance_tickets: { message: "connection reset" } } });
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/no se pudo cargar/i);
    expect(screen.queryByText(/parte no encontrado/i)).toBeNull();
    expect(screen.getByRole("button", { name: /reintentar/i })).toBeTruthy();
  });

  it("al reintentar tras una lectura fallida, el parte aparece y el aviso desaparece", async () => {
    const fake = setup(null, true, { selectErrors: { maintenance_tickets: { message: "connection reset" } } });
    expect(await screen.findByRole("alert")).toBeTruthy();
    // La lectura se arregla y se reintenta de verdad: debe verse el parte.
    fake.options.selectErrors = {};
    fireEvent.click(screen.getByRole("button", { name: /reintentar/i }));
    expect(await screen.findByText("Grifo gotea")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(fake.callsTo("maintenance_tickets", "select").length).toBeGreaterThanOrEqual(2);
  });

  it("si el historial no se puede leer no se presenta como vacío: aviso y reintentar", async () => {
    setup(null, true, { selectErrors: { ticket_updates: { message: "connection reset" } } });
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/no se pudo cargar/i);
    expect(screen.queryByText("Historial")).toBeNull();
    expect(screen.getByRole("button", { name: /reintentar/i })).toBeTruthy();
  });

  it("tras aplicar el cambio, el botón sigue bloqueado hasta que llega la lectura nueva", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const fake = setup(null, true);
    // La primera lectura (montaje) pasa; las siguientes quedan retenidas.
    fake.options.selectGate = { table: "maintenance_tickets", after: 1, promise: gate };
    const button = await screen.findByRole("button", { name: /poner en curso/i });

    fireEvent.click(button);
    await waitFor(() => expect(fake.rpcCalls.filter((c) => c.fn === "change_ticket_status")).toHaveLength(1));
    // RPC terminada y lectura del refresco aún pendiente: no se puede repetir.
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByRole("button", { name: /poner en curso/i }).hasAttribute("disabled")).toBe(true);

    release();
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /poner en curso/i }).hasAttribute("disabled")).toBe(false);
    });
  });

  it("una RPC pendiente de otro parte no bloquea el parte nuevo", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    state.fake = new FakeSupabase({
      user: { id: "user-mant" },
      tables: { maintenance_tickets: [TICKET], ticket_updates: [] },
      rpcResults: { ticket_author_emails: { data: [], error: null } },
      rpcGate: { fn: "change_ticket_status", promise: gate },
    });
    const { rerender } = render(<TicketDetail orgId={ORG} ticketId="t1" />);
    fireEvent.click(await screen.findByRole("button", { name: /poner en curso/i }));

    const other = { ...TICKET, id: "t2", title: "Luz fundida" };
    state.fake.options.tables = { maintenance_tickets: [other], ticket_updates: [] };
    rerender(<TicketDetail orgId={ORG} ticketId="t2" />);
    fireEvent.click(await screen.findByRole("button", { name: /poner en curso/i }));

    await waitFor(() => expect(state.fake.rpcCalls.filter((c) => c.fn === "change_ticket_status")).toHaveLength(2));
    const calls = state.fake.rpcCalls.filter((c) => c.fn === "change_ticket_status");
    expect(calls.map((c) => c.args)).toEqual([
      { p_ticket_id: "t1", p_from: "abierto", p_to: "en_curso" },
      { p_ticket_id: "t2", p_from: "abierto", p_to: "en_curso" },
    ]);

    // Volver a A mientras ambas siguen pendientes no puede duplicar la RPC de A.
    state.fake.options.tables = { maintenance_tickets: [TICKET], ticket_updates: [] };
    rerender(<TicketDetail orgId={ORG} ticketId="t1" />);
    fireEvent.click(await screen.findByRole("button", { name: /poner en curso/i }));
    await act(async () => { await Promise.resolve(); });
    expect(state.fake.rpcCalls.filter((c) => c.fn === "change_ticket_status")).toHaveLength(2);

    release();
    await act(async () => { await Promise.resolve(); });
  });

  it("la RPC antigua que termina no habilita los botones del parte con RPC pendiente", async () => {
    let releaseA!: () => void;
    let releaseB!: () => void;
    const gateA = new Promise<void>((r) => { releaseA = r; });
    const gateB = new Promise<void>((r) => { releaseB = r; });
    state.fake = new FakeSupabase({
      user: { id: "user-mant" },
      tables: { maintenance_tickets: [TICKET], ticket_updates: [] },
      rpcResults: { ticket_author_emails: { data: [], error: null } },
      rpcGateQueue: { fn: "change_ticket_status", promises: [gateA, gateB] },
    });
    const { rerender } = render(<TicketDetail orgId={ORG} ticketId="t1" />);
    fireEvent.click(await screen.findByRole("button", { name: /poner en curso/i }));

    const other = { ...TICKET, id: "t2", title: "Luz fundida" };
    state.fake.options.tables = { maintenance_tickets: [other], ticket_updates: [] };
    rerender(<TicketDetail orgId={ORG} ticketId="t2" />);
    fireEvent.click(await screen.findByRole("button", { name: /poner en curso/i }));
    await waitFor(() => expect(state.fake.rpcCalls.filter((c) => c.fn === "change_ticket_status")).toHaveLength(2));

    // Termina la RPC del parte A: los botones de B (su RPC sigue pendiente) NO se habilitan.
    releaseA();
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByRole("button", { name: /poner en curso/i }).hasAttribute("disabled")).toBe(true);

    releaseB();
    await act(async () => { await Promise.resolve(); });
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /poner en curso/i }).hasAttribute("disabled")).toBe(false);
    });
  });

  it("un aviso del parte anterior no se queda al abrir otro parte", async () => {
    state.fake = new FakeSupabase({
      user: { id: "user-mant" },
      tables: { maintenance_tickets: [TICKET], ticket_updates: [] },
      rpcResults: {
        change_ticket_status: { data: null, error: { message: "permission denied for table maintenance_tickets" } },
        ticket_author_emails: { data: [], error: null },
      },
    });
    const { rerender } = render(<TicketDetail orgId={ORG} ticketId="t1" />);
    fireEvent.click(await screen.findByRole("button", { name: /poner en curso/i }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/no se pudo cambiar el estado/i);

    const other = { ...TICKET, id: "t2", title: "Luz fundida" };
    state.fake.options.tables = { maintenance_tickets: [other], ticket_updates: [] };
    rerender(<TicketDetail orgId={ORG} ticketId="t2" />);
    await screen.findByText("Luz fundida");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("una RPC tardía del parte anterior no pinta su aviso en el parte nuevo", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    state.fake = new FakeSupabase({
      user: { id: "user-mant" },
      tables: { maintenance_tickets: [TICKET], ticket_updates: [] },
      rpcResults: {
        change_ticket_status: { data: false, error: null },
        ticket_author_emails: { data: [], error: null },
      },
      rpcGate: { fn: "change_ticket_status", promise: gate },
    });
    const { rerender } = render(<TicketDetail orgId={ORG} ticketId="t1" />);
    fireEvent.click(await screen.findByRole("button", { name: /poner en curso/i }));

    // Con la RPC en vuelo, la app cambia a otro parte.
    const other = { ...TICKET, id: "t2", title: "Luz fundida" };
    state.fake.options.tables = { maintenance_tickets: [other], ticket_updates: [] };
    rerender(<TicketDetail orgId={ORG} ticketId="t2" />);
    await screen.findByText("Luz fundida");

    release();
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Luz fundida")).toBeTruthy();
  });

  it("al cambiar de organización no se enseña el parte anterior durante la carga", async () => {
    state.fake = new FakeSupabase({
      user: { id: "user-mant" },
      tables: { maintenance_tickets: [TICKET], ticket_updates: [] },
      rpcResults: { ticket_author_emails: { data: [], error: null } },
    });
    const { rerender } = render(<TicketDetail orgId={ORG} ticketId="t1" />);
    await screen.findByText("Grifo gotea");
    state.fake.options.tables = { maintenance_tickets: [], ticket_updates: [] };
    rerender(<TicketDetail orgId="00000000-0000-0000-0000-00000000000b" ticketId="t1" />);
    expect(screen.queryByText("Grifo gotea")).toBeNull();
    expect(await screen.findByText(/parte no encontrado/i)).toBeTruthy();
  });
});
