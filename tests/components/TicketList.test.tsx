// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeSupabase } from "../harness/fake-supabase";

const state = vi.hoisted(() => ({ fake: null as unknown as FakeSupabase }));

vi.mock("@/lib/supabase/client", () => ({
  createBrowserClient: () => state.fake,
}));

import { TicketList } from "@/components/tickets/TicketList";
import { PHOTO_URL_TTL_SECONDS } from "@/lib/photos";

const ORG = "00000000-0000-0000-0000-00000000000a";
const TICKETS = [
  { id: "t1", org_id: ORG, title: "Grifo gotea", description: "Baño 101", priority: "normal", status: "abierto", created_at: "2026-01-01T10:00:00Z" },
  { id: "t2", org_id: ORG, title: "Luz fundida", priority: "baja", status: "en_curso", created_at: "2026-01-01T11:00:00Z" },
  { id: "t3", org_id: ORG, title: "Ascensor", priority: "critica", status: "cerrado", created_at: "2026-01-01T12:00:00Z" },
];

function setup(options: ConstructorParameters<typeof FakeSupabase>[0] = {}) {
  state.fake = new FakeSupabase({ tables: { maintenance_tickets: TICKETS }, ...options });
  render(<TicketList orgId={ORG} />);
  return state.fake;
}

afterEach(cleanup);

describe("TicketList", () => {
  it("por defecto muestra los partes abiertos Y en curso de la organización (no los cerrados)", async () => {
    const fake = setup();
    await screen.findByText("Grifo gotea");
    expect(screen.getByText("Luz fundida")).toBeTruthy();
    expect(screen.queryByText("Ascensor")).toBeNull();
    const [query] = fake.callsTo("maintenance_tickets", "select");
    expect(query.filters).toEqual(expect.arrayContaining([["org_id", ORG], ["status", { in: ["abierto", "en_curso"] }]]));
  });

  it("el filtro «Abierto» sigue mostrando solo los abiertos", async () => {
    setup();
    await screen.findByText("Luz fundida");
    fireEvent.click(within(screen.getByRole("group", { name: /filtrar por estado/i })).getByRole("button", { name: /^abierto$/i }));
    await waitFor(() => expect(screen.queryByText("Luz fundida")).toBeNull());
    expect(screen.getByText("Grifo gotea")).toBeTruthy();
  });

  it("el filtro «Todas» quita el filtro de estado y muestra todos", async () => {
    setup();
    await screen.findByText("Grifo gotea");
    fireEvent.click(screen.getByRole("button", { name: /^todas$/i }));
    await screen.findByText("Ascensor");
    expect(screen.getByText("Luz fundida")).toBeTruthy();
  });

  it("muestra el estado vacío con el nombre del filtro", async () => {
    setup({ tables: { maintenance_tickets: [] } });
    await screen.findByText(/no hay partes abiertos ni en curso/i);
  });

  // El cambio de estado y su traza en ticket_updates los hace la función
  // change_ticket_status en una sola transacción (ver tests/db/rls.test.ts).
  it("«En curso» cambia el estado con change_ticket_status desde el estado que se veía", async () => {
    const fake = setup({ user: { id: "user-mant" } });
    const card = within(await screen.findByRole("article", { name: "Grifo gotea" }));
    fireEvent.click(card.getByRole("button", { name: /^en curso$/i }));
    await waitFor(() => expect(fake.rpcCalls).toHaveLength(1));
    expect(fake.rpcCalls[0]).toEqual({
      fn: "change_ticket_status",
      args: { p_ticket_id: "t1", p_from: "abierto", p_to: "en_curso" },
    });
  });

  it("no hace escrituras sueltas (update + insert no atómicos) desde el cliente", async () => {
    const fake = setup({ user: { id: "user-mant" } });
    const card = within(await screen.findByRole("article", { name: "Grifo gotea" }));
    fireEvent.click(card.getByRole("button", { name: /^cerrar$/i }));
    await waitFor(() => expect(fake.rpcCalls).toHaveLength(1));
    expect(fake.callsTo("maintenance_tickets", "update")).toHaveLength(0);
    expect(fake.callsTo("ticket_updates", "insert")).toHaveLength(0);
  });

  it("«Cerrar» pide el cierre desde el estado actual del parte", async () => {
    const fake = setup({ user: { id: "user-mant" } });
    await screen.findByText("Grifo gotea");
    fireEvent.click(screen.getByRole("button", { name: /^todas$/i }));
    const card = within(await screen.findByRole("article", { name: "Luz fundida" }));
    fireEvent.click(card.getByRole("button", { name: /^cerrar$/i }));
    await waitFor(() => expect(fake.rpcCalls).toHaveLength(1));
    expect(fake.rpcCalls[0].args).toEqual({ p_ticket_id: "t2", p_from: "en_curso", p_to: "cerrado" });
  });

  it("sin sesión no cambia estados y avisa de volver a iniciar sesión", async () => {
    const fake = setup({ user: null });
    const card = within(await screen.findByRole("article", { name: "Grifo gotea" }));
    fireEvent.click(card.getByRole("button", { name: /^cerrar$/i }));
    await waitFor(() => expect(fake.auth.getUser).toHaveBeenCalled());
    expect((await screen.findByRole("alert")).textContent).toMatch(/vuelve a iniciar sesión/i);
    expect(fake.rpcCalls).toHaveLength(0);
  });

  // Un doble toque mandaba dos RPC: la segunda devuelve false (el parte ya no
  // está en el estado de partida) y salía «cambió de estado en otro
  // dispositivo», que es falso: fue el mismo usuario.
  it("un doble toque en «Cerrar» envía una sola RPC y no da el aviso de «otro dispositivo»", async () => {
    const fake = setup({ user: { id: "user-mant" } });
    const card = within(await screen.findByRole("article", { name: "Grifo gotea" }));
    const button = card.getByRole("button", { name: /^cerrar$/i });
    // Los dos clics en el mismo act: sin re-render entre ellos el botón aún no
    // está desactivado, así que la que frena el segundo es la guarda del componente.
    act(() => {
      button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await waitFor(() => expect(fake.callsTo("maintenance_tickets", "select")).toHaveLength(2));
    await screen.findByRole("group", { name: /filtrar por estado/i });
    expect(fake.rpcCalls.filter((c) => c.fn === "change_ticket_status")).toHaveLength(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("mientras cambia el estado, los botones de ese parte están desactivados y los de otro no", async () => {
    setup({ user: { id: "user-mant" } });
    const first = within(await screen.findByRole("article", { name: "Grifo gotea" }));
    const other = within(screen.getByRole("article", { name: "Luz fundida" }));
    fireEvent.click(first.getByRole("button", { name: /^en curso$/i }));
    expect(first.getByRole("button", { name: /^en curso$/i }).hasAttribute("disabled")).toBe(true);
    expect(first.getByRole("button", { name: /^cerrar$/i }).hasAttribute("disabled")).toBe(true);
    expect(other.getByRole("button", { name: /^cerrar$/i }).hasAttribute("disabled")).toBe(false);
    await screen.findByRole("group", { name: /filtrar por estado/i });
  });

  it("si otro usuario ya cambió el parte (la función devuelve false), avisa y recarga", async () => {
    const fake = setup({ user: { id: "user-mant" }, rpcResults: { change_ticket_status: { data: false, error: null } } });
    const card = within(await screen.findByRole("article", { name: "Grifo gotea" }));
    fireEvent.click(card.getByRole("button", { name: /^en curso$/i }));
    await screen.findByRole("alert");
    expect(screen.getByRole("alert").textContent).toMatch(/cambió de estado/i);
    expect(fake.callsTo("maintenance_tickets", "select")).toHaveLength(2);
  });

  it("si la base de datos rechaza el cambio, muestra un error propio sin el texto del servidor", async () => {
    setup({
      user: { id: "user-mant" },
      rpcResults: { change_ticket_status: { data: null, error: { message: "permission denied for table maintenance_tickets" } } },
    });
    const card = within(await screen.findByRole("article", { name: "Grifo gotea" }));
    fireEvent.click(card.getByRole("button", { name: /^cerrar$/i }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/no se pudo cambiar el estado/i);
    expect(alert.textContent).not.toMatch(/permission|maintenance_tickets/);
  });

  it("sin sesión válida (42501) pide volver a iniciar sesión, sin el texto del servidor", async () => {
    setup({
      user: { id: "user-mant" },
      rpcResults: { change_ticket_status: { data: null, error: { code: "42501", message: "authentication required" } } },
    });
    const card = within(await screen.findByRole("article", { name: "Grifo gotea" }));
    fireEvent.click(card.getByRole("button", { name: /^en curso$/i }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/vuelve a iniciar sesión/i);
    expect(alert.textContent).not.toMatch(/authentication/);
    expect(alert.textContent).toMatch(/no tienes acceso a este parte o tu sesión caducó/i);
  });

  it("una transición rechazada (22023) da un mensaje propio, sin el texto del servidor", async () => {
    setup({
      user: { id: "user-mant" },
      rpcResults: { change_ticket_status: { data: null, error: { code: "22023", message: "invalid ticket status transition: abierto -> en_curso" } } },
    });
    const card = within(await screen.findByRole("article", { name: "Grifo gotea" }));
    fireEvent.click(card.getByRole("button", { name: /^en curso$/i }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/no está permitido/i);
    expect(alert.textContent).not.toMatch(/invalid|transition/);
  });

  it("si el cambio se aplica, no muestra ningún aviso", async () => {
    const fake = setup({ user: { id: "user-mant" } });
    const card = within(await screen.findByRole("article", { name: "Grifo gotea" }));
    fireEvent.click(card.getByRole("button", { name: /^en curso$/i }));
    await waitFor(() => expect(fake.callsTo("maintenance_tickets", "select")).toHaveLength(2));
    await screen.findByRole("group", { name: /filtrar por estado/i });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("los partes cerrados no ofrecen acciones", async () => {
    setup();
    await screen.findByText("Grifo gotea");
    fireEvent.click(within(screen.getByRole("group", { name: /filtrar por estado/i })).getByRole("button", { name: /^cerrado$/i }));
    const card = within(await screen.findByRole("article", { name: "Ascensor" }));
    expect(card.queryByRole("button")).toBeNull();
  });

  it("un parte con foto la muestra con una URL firmada de caducidad corta del bucket privado", async () => {
    const withPhoto = [{ ...TICKETS[0], photo_path: `${ORG}/foto-1.jpg` }];
    const fake = setup({ tables: { maintenance_tickets: withPhoto } });
    const card = within(await screen.findByRole("article", { name: "Grifo gotea" }));
    const img = (await card.findByRole("img", { name: /foto del parte/i })) as HTMLImageElement;
    expect(img.src).toContain(`https://storage.test/ticket-photos/${ORG}/foto-1.jpg`);
    expect(fake.signedUrls).toEqual([{ bucket: "ticket-photos", path: `${ORG}/foto-1.jpg`, expiresIn: PHOTO_URL_TTL_SECONDS }]);
    expect(PHOTO_URL_TTL_SECONDS).toBeGreaterThan(0);
    expect(PHOTO_URL_TTL_SECONDS).toBeLessThanOrEqual(600);
  });

  it("un parte sin foto no pide URL firmada ni pinta imagen", async () => {
    const fake = setup();
    const card = within(await screen.findByRole("article", { name: "Grifo gotea" }));
    expect(card.queryByRole("img")).toBeNull();
    expect(fake.signedUrls).toHaveLength(0);
  });

  it("si Storage niega la URL (otra org, objeto borrado) lo dice y no rompe la lista", async () => {
    const withPhoto = [{ ...TICKETS[0], photo_path: `${ORG}/foto-1.jpg` }];
    setup({ tables: { maintenance_tickets: withPhoto }, signedUrlError: { message: "Object not found" } });
    const card = within(await screen.findByRole("article", { name: "Grifo gotea" }));
    await card.findByText(/foto no disponible/i);
    expect(card.queryByRole("img")).toBeNull();
  });
});

describe("TicketList: robustez de red y lectura", () => {
  it("si la lectura falla avisa y ofrece reintentar, no dice «no hay partes»", async () => {
    setup({ selectErrors: { maintenance_tickets: { message: "connection reset" } } });
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/no se pudieron cargar/i);
    expect(screen.queryByText(/no hay partes/i)).toBeNull();
    expect(screen.getByRole("button", { name: /reintentar/i })).toBeTruthy();
  });

  it("una caída de red al cambiar el estado avisa y vuelve a habilitar el botón", async () => {
    setup({ user: { id: "user-mant" }, rpcThrows: ["change_ticket_status"] });
    const card = within(await screen.findByRole("article", { name: "Grifo gotea" }));
    fireEvent.click(card.getByRole("button", { name: /^en curso$/i }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/conexión|red/i);
    expect(alert.textContent).not.toMatch(/Failed to fetch/);
    // La lista se recarga tras el fallo: el botón se comprueba en el artículo nuevo.
    const reloaded = within(await screen.findByRole("article", { name: "Grifo gotea" }));
    await waitFor(() => {
      expect(reloaded.getByRole("button", { name: /^en curso$/i }).hasAttribute("disabled")).toBe(false);
    });
  });

  it("una RPC en vuelo no bloquea el mismo parte en otro filtro", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const fake = setup({ user: { id: "user-mant" } });
    fake.options.rpcGate = { fn: "change_ticket_status", promise: gate };

    const card = within(await screen.findByRole("article", { name: "Grifo gotea" }));
    fireEvent.click(card.getByRole("button", { name: /^en curso$/i }));
    // La primera RPC llega a salir antes de cambiar de contexto.
    await waitFor(() => expect(fake.rpcCalls).toHaveLength(1));

    fireEvent.click(screen.getByRole("button", { name: /^todas$/i }));
    // «Ascensor» solo existe en «todas»: asegura que el artículo es el de la lista nueva.
    await screen.findByText("Ascensor");
    const reloaded = within(screen.getByRole("article", { name: "Grifo gotea" }));
    fireEvent.click(reloaded.getByRole("button", { name: /^cerrar$/i }));

    await waitFor(() => expect(fake.rpcCalls).toHaveLength(2));
    expect(fake.rpcCalls[1].args).toEqual({ p_ticket_id: "t1", p_from: "abierto", p_to: "cerrado" });

    release();
    await act(async () => { await Promise.resolve(); });
  });

  it("la RPC antigua que termina no habilita el botón de la RPC vigente", async () => {
    let releaseA!: () => void;
    let releaseB!: () => void;
    const gateA = new Promise<void>((r) => { releaseA = r; });
    const gateB = new Promise<void>((r) => { releaseB = r; });
    const fake = setup({ user: { id: "user-mant" } });
    fake.options.rpcGateQueue = { fn: "change_ticket_status", promises: [gateA, gateB] };

    const card = within(await screen.findByRole("article", { name: "Grifo gotea" }));
    fireEvent.click(card.getByRole("button", { name: /^en curso$/i }));
    await waitFor(() => expect(fake.rpcCalls).toHaveLength(1));

    fireEvent.click(screen.getByRole("button", { name: /^todas$/i }));
    await screen.findByText("Ascensor");
    const reloaded = within(screen.getByRole("article", { name: "Grifo gotea" }));
    fireEvent.click(reloaded.getByRole("button", { name: /^cerrar$/i }));
    await waitFor(() => expect(fake.rpcCalls).toHaveLength(2));

    // Termina la RPC del filtro A: el botón del contexto vigente sigue deshabilitado.
    releaseA();
    await act(async () => { await Promise.resolve(); });
    expect(reloaded.getByRole("button", { name: /^cerrar$/i }).hasAttribute("disabled")).toBe(true);

    releaseB();
    await act(async () => { await Promise.resolve(); });
    await screen.findByText("Ascensor");
    const again = within(screen.getByRole("article", { name: "Grifo gotea" }));
    await waitFor(() => {
      expect(again.getByRole("button", { name: /^cerrar$/i }).hasAttribute("disabled")).toBe(false);
    });
  });

  it("un aviso del filtro anterior no se queda en la lista nueva", async () => {
    setup({
      user: { id: "user-mant" },
      rpcResults: { change_ticket_status: { data: null, error: { message: "permission denied" } } },
    });
    const card = within(await screen.findByRole("article", { name: "Grifo gotea" }));
    fireEvent.click(card.getByRole("button", { name: /^cerrar$/i }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/no se pudo cambiar el estado/i);

    fireEvent.click(screen.getByRole("button", { name: /^todas$/i }));
    await screen.findByText("Ascensor");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("un cambio en vuelo no deja botones bloqueados en el filtro nuevo", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const fake = setup({ user: { id: "user-mant" } });
    fake.options.rpcGate = { fn: "change_ticket_status", promise: gate };

    const card = within(await screen.findByRole("article", { name: "Grifo gotea" }));
    fireEvent.click(card.getByRole("button", { name: /^en curso$/i }));
    await waitFor(() => expect(fake.rpcCalls).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: /^todas$/i }));
    await screen.findByText("Ascensor");
    const reloaded = within(screen.getByRole("article", { name: "Grifo gotea" }));
    expect(reloaded.getByRole("button", { name: /^cerrar$/i }).hasAttribute("disabled")).toBe(false);

    release();
    await act(async () => { await Promise.resolve(); });
    expect(reloaded.getByRole("button", { name: /^cerrar$/i }).hasAttribute("disabled")).toBe(false);
  });

  it("una RPC tardía no pinta su aviso tras cambiar de filtro", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const fake = setup({
      user: { id: "user-mant" },
      rpcResults: { change_ticket_status: { data: null, error: { message: "permission denied" } } },
    });
    fake.options.rpcGate = { fn: "change_ticket_status", promise: gate };

    const card = within(await screen.findByRole("article", { name: "Grifo gotea" }));
    fireEvent.click(card.getByRole("button", { name: /^en curso$/i }));
    fireEvent.click(screen.getByRole("button", { name: /^todas$/i }));
    await screen.findByText("Ascensor");

    release();
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Ascensor")).toBeTruthy();
  });

  it("una sesión diferida no pinta su aviso tras cambiar de filtro", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const fake = setup({ user: null });
    fake.options.authGate = gate;

    const card = within(await screen.findByRole("article", { name: "Grifo gotea" }));
    fireEvent.click(card.getByRole("button", { name: /^cerrar$/i }));
    fireEvent.click(screen.getByRole("button", { name: /^todas$/i }));
    await screen.findByText("Ascensor");

    release();
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(fake.rpcCalls).toHaveLength(0);
  });

  it("al cambiar de filtro no se enseñan los partes anteriores mientras carga", async () => {
    state.fake = new FakeSupabase({ tables: { maintenance_tickets: TICKETS } });
    render(<TicketList orgId={ORG} />);
    await screen.findByText("Grifo gotea");
    fireEvent.click(screen.getByRole("button", { name: /^todas$/i }));
    expect(screen.queryByText("Grifo gotea")).toBeNull();
    expect(await screen.findByText("Ascensor")).toBeTruthy();
  });

  it("tras una caída de red la lista se recarga para no quedarse desfasada", async () => {
    const fake = setup({ user: { id: "user-mant" }, rpcThrows: ["change_ticket_status"] });
    const card = within(await screen.findByRole("article", { name: "Grifo gotea" }));
    fireEvent.click(card.getByRole("button", { name: /^en curso$/i }));
    await screen.findByRole("alert");
    await waitFor(() => expect(fake.callsTo("maintenance_tickets", "select").length).toBeGreaterThanOrEqual(2));
  });
});
