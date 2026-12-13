"use client";

import { useState, useEffect, useMemo, useRef } from "react";
import Link from "next/link";
import { createBrowserClient } from "@/lib/supabase/client";
import { TICKET_CHANGE_NETWORK_ERROR, TICKET_LIST_READ_ERROR, changeTicketStatusErrorMessage } from "@/lib/ticket-errors";
import type { MaintenanceTicket, TicketStatus } from "@/types";
import { TICKET_PRIORITIES, TICKET_STATUSES } from "@/types";
import { TicketPhoto } from "./TicketPhoto";

/** Filtro por defecto: lo que aún requiere trabajo (abiertos + en curso). */
type Filter = TicketStatus | "activos" | "todas";
const ACTIVE_STATUSES: TicketStatus[] = ["abierto", "en_curso"];
const FILTERS: { value: Filter; label: string }[] = [
  { value: "activos", label: "Abiertos y en curso" },
  { value: "todas", label: "Todas" },
  ...TICKET_STATUSES,
];

/**
 * Lista atada a (orgId, filtro): al cambiar de contexto no se enseñan los
 * partes anteriores ni sus acciones mientras llega la consulta nueva.
 */
const idsFor = (all: Set<string>, key: string) =>
  new Set([...all].filter((id) => id.startsWith(`${key}|`)));

type ListState =
  | { status: "loading" }
  | { status: "error"; key: string }
  | { status: "ok"; key: string; tickets: MaintenanceTicket[] };

const NO_SESSION_ON_CLIENT =
  "No se pudo cambiar el estado del parte: no hay sesión activa. Vuelve a iniciar sesión; si sigue igual, avisa al administrador.";

interface TicketListProps {
  orgId: string;
}

export function TicketList({ orgId }: TicketListProps) {
  const supabase = useMemo(() => createBrowserClient(), []);
  const [list, setList] = useState<ListState>({ status: "loading" });
  const [filter, setFilter] = useState<Filter>("activos");
  const [tick, setTick] = useState(0);
  // Aviso atado a (orgId, filtro): la lista nueva no hereda el error anterior.
  const [error, setError] = useState<{ key: string; text: string } | null>(null);
  const listKey = `${orgId}|${filter}`;
  // Una RPC de la lista anterior no puede escribir avisos ni recargas en la nueva.
  const ctxRef = useRef(listKey);
  useEffect(() => { ctxRef.current = listKey; }, [listKey]);
  // Partes con un cambio de estado en curso: un doble toque no manda otra RPC
  // (la segunda devolvería false y saldría «cambió de estado en otro dispositivo»).
  // Por (contexto, ticket): una RPC pendiente de otra lista no bloquea esta.
  const inFlight = useRef(new Set<string>());
  // `changing` lleva la clave de contexto: un cambio de filtro no deja botones
  // deshabilitados en la lista nueva, aunque el mismo parte aparezca en ella.
  const [changing, setChanging] = useState<{ key: string; ids: ReadonlySet<string> }>({
    key: "",
    ids: new Set(),
  });

  useEffect(() => {
    let active = true;
    const key = `${orgId}|${filter}`;
    void (async () => {
      try {
        let query = supabase
          .from("maintenance_tickets")
          .select("*")
          .eq("org_id", orgId)
          .order("created_at", { ascending: false });
        if (filter === "activos") query = query.in("status", ACTIVE_STATUSES);
        else if (filter !== "todas") query = query.eq("status", filter);
        const { data, error: readErr } = await query;
        if (!active) return;
        if (readErr) {
          setList({ status: "error", key });
        } else {
          setList({ status: "ok", key, tickets: data ? (data as MaintenanceTicket[]) : [] });
        }
      } catch {
        if (!active) return;
        setList({ status: "error", key });
      }
    })();
    return () => { active = false; };
  }, [orgId, filter, tick, supabase]);

  async function updateStatus(ticketId: string, currentStatus: TicketStatus, newStatus: TicketStatus) {
    const token = `${orgId}|${filter}`;
    const flightId = `${token}|${ticketId}`;
    if (inFlight.current.has(flightId)) return;
    inFlight.current.add(flightId);
    setChanging({ key: token, ids: idsFor(inFlight.current, token) });
    try {
      await updateStatusOnce(ticketId, currentStatus, newStatus);
    } finally {
      inFlight.current.delete(flightId);
      // Solo se actualiza el estado visual de la lista que sigue vigente.
      if (ctxRef.current === token) {
        setChanging({ key: token, ids: idsFor(inFlight.current, token) });
      }
    }
  }

  async function updateStatusOnce(ticketId: string, currentStatus: TicketStatus, newStatus: TicketStatus) {
    const token = `${orgId}|${filter}`;
    setError(null);
    try {
      const { data: userData } = await supabase.auth.getUser();
      if (ctxRef.current !== token) return;
      if (!userData.user) {
        setError({ key: token, text: NO_SESSION_ON_CLIENT });
        return;
      }

      // Estado + traza en ticket_updates en una sola transacción (migración
      // 000005). Solo cambia si el parte sigue en el estado que se veía: una
      // lista desfasada no reabre un parte cerrado ni pisa quién/cuándo lo cerró.
      const { data: changed, error: rpcError } = await supabase.rpc("change_ticket_status", {
        p_ticket_id: ticketId,
        p_from: currentStatus,
        p_to: newStatus,
      });

      if (ctxRef.current !== token) return;
      if (rpcError) {
        setError({ key: token, text: changeTicketStatusErrorMessage(rpcError) });
      } else if (changed !== true) {
        setError({ key: token, text: "El parte cambió de estado en otro dispositivo. Se ha actualizado la lista." });
      }
    } catch {
      if (ctxRef.current !== token) return;
      // Excepción de red: la RPC no respondió y el resultado es incierto. Se
      // recarga la lista igualmente para enseñar el estado real.
      setError({ key: token, text: TICKET_CHANGE_NETWORK_ERROR });
    } finally {
      // Recarga solo si el contexto sigue siendo el de esta llamada.
      if (ctxRef.current === token) {
        setList({ status: "loading" });
        setTick((t) => t + 1);
      }
    }
  }

  function getPriorityColor(p: string) {
    return TICKET_PRIORITIES.find((tp) => tp.value === p)?.color || "gray";
  }

  function getStatusColor(s: string) {
    return TICKET_STATUSES.find((ts) => ts.value === s)?.color || "gray";
  }

  const current = list.status === "ok" && list.key === listKey ? list : null;
  const changingIds = changing.key === listKey ? changing.ids : null;
  const failed = list.status === "error" && list.key === listKey;

  return (
    <div className="space-y-4">
      <div role="group" aria-label="Filtrar por estado" className="flex flex-wrap gap-2">
        {FILTERS.map((s) => (
          <button
            key={s.value}
            onClick={() => setFilter(s.value)}
            className={`min-h-10 px-3 py-2 text-sm rounded-full border ${
              filter === s.value
                ? "bg-orange-600 text-white border-orange-600"
                : "bg-white text-gray-600 border-gray-300 hover:border-orange-300"
            }`}
          >
            {s.label}
          </button>
        ))}
      </div>

      {error && error.key === listKey && (
        <p role="alert" className="text-red-600 text-sm">{error.text}</p>
      )}

      {failed && (
        <div className="text-center py-8 space-y-3">
          <p role="alert" className="text-red-600 text-sm">{TICKET_LIST_READ_ERROR}</p>
          <button
            onClick={() => { setList({ status: "loading" }); setTick((t) => t + 1); }}
            className="min-h-11 px-4 py-2 bg-orange-600 text-white rounded-lg hover:bg-orange-700"
          >
            Reintentar
          </button>
        </div>
      )}

      {!failed && !current && <p className="text-gray-500 text-center py-8">Cargando partes...</p>}

      {current && current.tickets.length === 0 && (
        <p className="text-gray-500 text-center py-8">
          {filter === "activos"
            ? "No hay partes abiertos ni en curso."
            : `No hay partes${filter !== "todas" ? ` ${TICKET_STATUSES.find((s) => s.value === filter)?.label.toLowerCase()}s` : ""}.`}
        </p>
      )}

      {current && current.tickets.map((ticket) => (
        <article key={ticket.id} aria-label={ticket.title} className="border border-gray-200 rounded-lg p-4">
          <div className="flex items-start justify-between gap-3 mb-2">
            <div className="min-w-0">
              <h3 className="font-medium text-gray-900 wrap-anywhere">
                <Link href={`/tickets/${ticket.id}`} className="hover:text-orange-600 hover:underline">
                  {ticket.title}
                </Link>
              </h3>
              {ticket.room_number && (
                <p className="text-xs text-gray-500 mt-1">Habitación / zona: {ticket.room_number}</p>
              )}
              {ticket.description && (
                <p className="text-sm text-gray-500 mt-1 wrap-anywhere">{ticket.description}</p>
              )}
            </div>
            <span
              className={`text-xs px-2 py-1 rounded-full font-medium bg-${getStatusColor(ticket.status)}-100 text-${getStatusColor(ticket.status)}-700`}
            >
              {TICKET_STATUSES.find((s) => s.value === ticket.status)?.label}
            </span>
          </div>

          {ticket.photo_path && <TicketPhoto path={ticket.photo_path} />}

          <div className="flex items-center gap-2 text-xs text-gray-400 mb-3">
            <span className={`text-${getPriorityColor(ticket.priority)}-600 font-medium`}>
              {TICKET_PRIORITIES.find((p) => p.value === ticket.priority)?.label}
            </span>
            <span>·</span>
            <span>{new Date(ticket.created_at).toLocaleDateString("es-ES", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</span>
          </div>

          {ticket.status !== "cerrado" && (
            <div className="flex gap-2">
              {ticket.status === "abierto" && (
                <button
                  onClick={() => void updateStatus(ticket.id, ticket.status, "en_curso")}
                  disabled={changingIds?.has(`${listKey}|${ticket.id}`) ?? false}
                  className="min-h-11 px-3 py-1 text-xs bg-yellow-100 text-yellow-700 rounded hover:bg-yellow-200 disabled:opacity-50"
                >
                  En curso
                </button>
              )}
              {(ticket.status === "abierto" || ticket.status === "en_curso") && (
                <button
                  onClick={() => void updateStatus(ticket.id, ticket.status, "cerrado")}
                  disabled={changingIds?.has(`${listKey}|${ticket.id}`) ?? false}
                  className="min-h-11 px-3 py-1 text-xs bg-green-100 text-green-700 rounded hover:bg-green-200 disabled:opacity-50"
                >
                  Cerrar
                </button>
              )}
            </div>
          )}
        </article>
      ))}
    </div>
  );
}