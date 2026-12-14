"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { createBrowserClient } from "@/lib/supabase/client";
import { TICKET_CHANGE_NETWORK_ERROR, TICKET_READ_ERROR, changeTicketStatusErrorMessage } from "@/lib/ticket-errors";
import { UNKNOWN_AUTHOR, fetchTicketAuthorEmails, formatDateTime } from "@/lib/members";
import type { MaintenanceTicket, TicketStatus, TicketUpdate } from "@/types";
import { TICKET_PRIORITIES, TICKET_STATUSES } from "@/types";
import { TicketPhoto } from "./TicketPhoto";

const tokenFor = (orgId: string, ticketId: string) => `${orgId}|${ticketId}`;

interface TicketDetailProps {
  orgId: string;
  ticketId: string;
}

/** Mismas transiciones que la lista: solo se ofrecen las que el RPC acepta. */
const NEXT_ACTIONS: Record<TicketStatus, { to: TicketStatus; label: string }[]> = {
  abierto: [
    { to: "en_curso", label: "Poner en curso" },
    { to: "cerrado", label: "Cerrar parte" },
  ],
  en_curso: [{ to: "cerrado", label: "Cerrar parte" }],
  cerrado: [],
};

/**
 * Resultado de la lectura, atado al id pedido. Así no hace falta reiniciar
 * estado desde el efecto (y el parte anterior nunca se pinta durante la carga
 * del siguiente): si `ticketId` no coincide, la vista está «cargando».
 */
type ReadState =
  | { status: "loading" }
  | { status: "error"; orgId: string; ticketId: string }
  | {
      status: "ok";
      orgId: string;
      ticketId: string;
      ticket: MaintenanceTicket | null;
      updates: TicketUpdate[];
      authors: Map<string, string>;
    };

/**
 * Detalle de un parte: datos, foto a tamaño completo e historial de estados.
 * Con el cliente del usuario: un parte de otra organización no se lee (RLS) y
 * sale como «no encontrado».
 *
 * Tres fallos distintos que antes se mezclaban:
 * - lectura que falla por red o servidor → aviso y «Reintentar» (no «no encontrado»);
 * - cambio con excepción de red → aviso; el botón nunca se queda «Guardando»;
 * - cambio con `false` → otro dispositivo, sí recarga.
 */
export function TicketDetail({ orgId, ticketId }: TicketDetailProps) {
  const supabase = useMemo(() => createBrowserClient(), []);
  const [read, setRead] = useState<ReadState>({ status: "loading" });
  // «Guardando» es por contexto: una RPC antigua que termina no habilita los
  // botones de otro parte cuya RPC sigue pendiente.
  const [savingKey, setSavingKey] = useState<string | null>(null);
  // Aviso atado al parte que lo produjo: otro parte no hereda el error anterior.
  const [error, setError] = useState<{ key: string; text: string } | null>(null);
  const [tick, setTick] = useState(0);
  // Guarda síncrona por contexto: un doble toque del mismo parte se frena, pero
  // una RPC pendiente de otro parte no bloquea el actual (A→B→A no duplica A).
  const inFlight = useRef(new Set<string>());
  // Contexto vigente: una respuesta de una RPC del parte anterior no puede
  // escribir avisos ni recargas sobre el parte nuevo.
  const ctxRef = useRef(`${orgId}|${ticketId}`);
  useEffect(() => { ctxRef.current = `${orgId}|${ticketId}`; }, [orgId, ticketId]);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const [{ data: t, error: tError }, { data: u, error: uError }] = await Promise.all([
          supabase
            .from("maintenance_tickets")
            .select("*")
            .eq("id", ticketId)
            .eq("org_id", orgId)
            .maybeSingle(),
          supabase
            .from("ticket_updates")
            .select("*")
            .eq("ticket_id", ticketId)
            .order("created_at", { ascending: true }),
        ]);
        if (!active) return;

        if (tError || uError) {
          setRead({ status: "error", orgId, ticketId });
          return;
        }

        const found = (t as MaintenanceTicket | null) ?? null;
        const list = found && u ? (u as TicketUpdate[]) : [];
        const dir = found
          ? await fetchTicketAuthorEmails(supabase, orgId, [found.created_by, ...list.map((i) => i.created_by)])
          : new Map<string, string>();
        if (!active) return;

        setRead({ status: "ok", orgId, ticketId, ticket: found, updates: list, authors: dir });
        // Fin de la recarga pedida tras cambiar el estado: aquí se rehabilita.
        setSavingKey((k) => (k === tokenFor(orgId, ticketId) ? null : k));
      } catch {
        if (!active) return;
        setRead({ status: "error", orgId, ticketId });
        setSavingKey((k) => (k === tokenFor(orgId, ticketId) ? null : k));
      }
    })();
    return () => { active = false; };
  }, [orgId, ticketId, supabase, tick]);

  async function changeStatus(from: TicketStatus, to: TicketStatus) {
    const token = `${orgId}|${ticketId}`;
    if (inFlight.current.has(token)) return;
    inFlight.current.add(token);
    setError(null);
    setSavingKey(token);
    let reload = false;
    try {
      const { data: changed, error: rpcError } = await supabase.rpc("change_ticket_status", {
        p_ticket_id: ticketId,
        p_from: from,
        p_to: to,
      });

      if (ctxRef.current !== token) return;
      if (rpcError) {
        setError({ key: token, text: changeTicketStatusErrorMessage(rpcError) });
        return;
      }
      if (changed !== true) {
        setError({ key: token, text: "El parte cambió de estado en otro dispositivo. Se ha recargado." });
      }
      reload = true;
      setTick((n) => n + 1);
    } catch {
      if (ctxRef.current !== token) return;
      // Sin respuesta no se sabe si el cambio se aplicó: se avisa, pero no se
      // recarga a ciegas para no enseñar un estado que quizá no es el real.
      setError({ key: token, text: TICKET_CHANGE_NETWORK_ERROR });
    } finally {
      inFlight.current.delete(token);
      // Con recarga en marcha, los botones siguen bloqueados hasta que la
      // lectura nueva llega: evita reenviar la transición con el estado viejo.
      // Con otro contexto vigente, este guardado ya no pertenece a nada visible.
      if (!reload) setSavingKey((k) => (k === token ? null : k));
    }
  }

  if (read.status === "error" && read.orgId === orgId && read.ticketId === ticketId) {
    return (
      <div className="space-y-4 text-center py-8">
        <p role="alert" className="text-red-600 text-sm">{TICKET_READ_ERROR}</p>
        <div className="flex justify-center gap-2">
          <button
            onClick={() => { setRead({ status: "loading" }); setTick((n) => n + 1); }}
            className="px-4 py-2 bg-orange-600 text-white rounded-lg hover:bg-orange-700"
          >
            Reintentar
          </button>
          <Link href="/dashboard" className="px-4 py-2 text-orange-600 hover:underline">Volver al panel</Link>
        </div>
      </div>
    );
  }

  // `loading` o dato de otro id: nunca se enseñan los botones del parte anterior.
  if (read.status !== "ok" || read.orgId !== orgId || read.ticketId !== ticketId) {
    return <p className="text-gray-500">Cargando parte...</p>;
  }

  const current = read.ticket;

  if (!current) {
    return (
      <div className="space-y-4 text-center py-8">
        <p className="text-gray-700">Parte no encontrado.</p>
        <Link href="/dashboard" className="text-orange-600 hover:underline">Volver al panel</Link>
      </div>
    );
  }

  const { updates, authors } = read;
  const priority = TICKET_PRIORITIES.find((p) => p.value === current.priority);
  const status = TICKET_STATUSES.find((s) => s.value === current.status);

  return (
    <div className="space-y-6">
      <div>
        <Link href="/dashboard" className="text-sm text-orange-600 hover:underline">← Volver al panel</Link>
        <h1 className="text-2xl font-bold text-gray-900 mt-2 wrap-anywhere">{current.title}</h1>
        <p className="text-gray-500 mt-1 text-sm">
          {current.room_number && <span>Habitación / zona: {current.room_number} · </span>}
          <span className={`text-${priority?.color ?? "gray"}-600 font-medium`}>{priority?.label ?? current.priority}</span>
          {" · "}
          <span>{status?.label ?? current.status}</span>
        </p>
        <p className="text-gray-500 text-xs mt-1">
          Creado por {authors.get(current.created_by) ?? UNKNOWN_AUTHOR} el{" "}
          <time dateTime={current.created_at}>{formatDateTime(current.created_at)}</time>
        </p>
      </div>

      {current.description && (
        <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-4">
          <h2 className="text-sm font-medium text-gray-700 mb-1">Descripción</h2>
          <p className="text-gray-700 whitespace-pre-wrap wrap-anywhere">{current.description}</p>
        </div>
      )}

      <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-4">
        <h2 className="text-sm font-medium text-gray-700 mb-2">Foto</h2>
        {current.photo_path ? (
          <TicketPhoto path={current.photo_path} />
        ) : (
          <p className="text-sm text-gray-400">Este parte no tiene foto.</p>
        )}
      </div>

      <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-4">
        <h2 className="text-sm font-medium text-gray-700 mb-2">Historial</h2>
        <ol className="space-y-2">
          <li className="text-sm text-gray-600">
            <span className="font-medium">Abierto</span>{" "}
            <span className="text-xs text-gray-400">
              · {formatDateTime(current.created_at)} · {authors.get(current.created_by) ?? UNKNOWN_AUTHOR}
            </span>
          </li>
          {updates.map((u) => (
            <li key={u.id} className="text-sm text-gray-600">
              <span className="font-medium">
                {TICKET_STATUSES.find((s) => s.value === u.status_to)?.label ?? u.status_to}
              </span>{" "}
              <span className="text-xs text-gray-400">
                · {formatDateTime(u.created_at)} · {authors.get(u.created_by) ?? UNKNOWN_AUTHOR}
              </span>
              {u.comment && <p className="text-xs text-gray-500 mt-0.5 wrap-anywhere">{u.comment}</p>}
            </li>
          ))}
        </ol>
      </div>

      {error && error.key === `${orgId}|${ticketId}` && (
        <p role="alert" className="text-red-600 text-sm">{error.text}</p>
      )}

      {NEXT_ACTIONS[current.status].length > 0 && (
        <div className="flex gap-2">
          {NEXT_ACTIONS[current.status].map((action) => (
            <button
              key={action.to}
              onClick={() => void changeStatus(current.status, action.to)}
              disabled={savingKey === `${orgId}|${ticketId}`}
              className="min-h-11 px-4 py-2 bg-orange-600 text-white rounded-lg hover:bg-orange-700 disabled:opacity-50"
            >
              {action.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
