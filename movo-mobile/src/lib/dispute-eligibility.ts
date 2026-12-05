import {
  DISPUTE_WINDOW_DAYS,
  DisputeStatus,
  type DisputeDetail,
  type DisputePartyRole,
} from "@movo/shared/dist/types/dispute";
import { ShipmentStatus } from "@movo/shared/dist/types/shipment";
import type { ShipmentEvent, ShipmentSummary } from "../api/shipments-client";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Fin de la ventana para reclamar un envío entregado (`deliveredAt` + `DISPUTE_WINDOW_DAYS`), o `null` sin entrega. */
export function disputeWindowEnd(deliveredAt: string | null): Date | null {
  if (!deliveredAt) return null;
  const delivered = new Date(deliveredAt).getTime();
  return Number.isNaN(delivered) ? null : new Date(delivered + DISPUTE_WINDOW_DAYS * DAY_MS);
}

export type DisputeEntry =
  /** Hay una disputa sin resolver: "Ver disputa" abre su expediente. */
  | { kind: "view"; disputeId: string }
  /** Se puede abrir una. `deadline`: hasta cuándo (`null` en camino, donde no hay plazo). */
  | { kind: "open"; deadline: Date | null }
  | { kind: "none" };

/**
 * MOVO-335: qué muestra el detalle del envío para reclamar. Mismo criterio que el backend (MOVO-334): en camino, o
 * entregado/completado hasta `DISPUTE_WINDOW_DAYS` días después de `deliveredAt` (incluye `completed`: el handshake de
 * entrega captura y completa el envío en el momento, DD-054). Nunca en `assigned` (ese caso lo abre solo el barrido).
 *
 * Un envío que ya tuvo una disputa resuelta no ofrece abrir otra: la resolución de Movo es el cierre del caso, y sin
 * esto un no-retiro resuelto a favor del transportista (que queda `completed` con `deliveredAt` en la resolución)
 * mostraría "Tengo un problema" durante una semana.
 */
export function disputeEntry(
  shipment: Pick<ShipmentSummary, "status" | "deliveredAt" | "dispute" | "resolvedDisputes">,
  now: Date = new Date(),
): DisputeEntry {
  if (shipment.dispute) return { kind: "view", disputeId: shipment.dispute.id };
  if (shipment.status === ShipmentStatus.IN_TRANSIT) return { kind: "open", deadline: null };
  if (shipment.status !== ShipmentStatus.DELIVERED && shipment.status !== ShipmentStatus.COMPLETED) {
    return { kind: "none" };
  }
  if ((shipment.resolvedDisputes?.length ?? 0) > 0) return { kind: "none" };
  const deadline = disputeWindowEnd(shipment.deliveredAt);
  if (!deadline || deadline.getTime() <= now.getTime()) return { kind: "none" };
  return { kind: "open", deadline };
}

export type StatementAction = "statement" | "amendment";

/**
 * MOVO-335: qué puede cargar quien mira el expediente, o `null`. Mismo criterio que el backend (`disputes.service.ts`):
 * solo con la disputa `open`; quien la abrió amplía (`amendment`), el resto cuenta su versión (`statement`); una vez cada
 * uno. En una disputa de sistema (`openedBy: null`) las tres partes cargan un descargo y nadie amplía.
 */
export function statementAction(
  dispute: Pick<DisputeDetail, "status" | "openedBy" | "statements">,
  viewerId: string | null | undefined,
): StatementAction | null {
  if (!viewerId || dispute.status !== DisputeStatus.OPEN) return null;
  const kind: StatementAction = dispute.openedBy === viewerId ? "amendment" : "statement";
  const used = dispute.statements.some((statement) => statement.authorId === viewerId && statement.kind === kind);
  return used ? null : kind;
}

/** Rol de quien mira en el envío, para los textos del expediente. `null` si no es parte vigente. */
export function viewerDisputeRole(
  shipment: Pick<ShipmentSummary, "senderId" | "receiverId" | "carrierId">,
  viewerId: string | null | undefined,
): DisputePartyRole | null {
  if (!viewerId) return null;
  if (shipment.senderId === viewerId) return "sender";
  if (shipment.carrierId === viewerId) return "carrier";
  if (shipment.receiverId === viewerId) return "receiver";
  return null;
}

/**
 * MOVO-365: el envío llegó a `completed` por la resolución de una disputa sin haberse entregado (un no-retiro o una
 * demora resueltos a favor del transportista): "Cerrado por disputa", no "Completado". En la lista lo calcula el backend
 * (`closedByDispute` de `GET /shipments/mine`); en el detalle sale de la línea de tiempo: el handshake de entrega
 * siempre pasa por `delivered`.
 */
export function isClosedByDispute(
  status: ShipmentStatus,
  events: readonly Pick<ShipmentEvent, "fromStatus" | "toStatus">[] | undefined,
): boolean {
  if (status !== ShipmentStatus.COMPLETED || !events || events.length === 0) return false;
  const resolved = events.some(
    (event) => event.fromStatus === ShipmentStatus.DISPUTED && event.toStatus === ShipmentStatus.COMPLETED,
  );
  return resolved && !events.some((event) => event.toStatus === ShipmentStatus.DELIVERED);
}
