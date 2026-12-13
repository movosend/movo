import { toPaymentMethod } from "./payment-method";
import { DisputeReason, DisputeStatus, OfferStatus, PaymentMethod, ShipmentStatus, TripStatus } from "@movo/shared";
import type { PickupMissedAttribution, ShipmentParties } from "@movo/shared";
import { Prisma, PrismaClient, Shipment as ShipmentRow, ShipmentEvent as ShipmentEventRow, ShipmentPhoto as ShipmentPhotoRow } from "../generated/prisma/client";
import {
  ACTIVE_SHIPMENT_STATUSES,
  FULFILLED_SHIPMENT_STATUSES,
  INITIAL_SHIPMENT_STATUS,
  InsufficientCreationPhotosError,
  MIN_CREATION_PHOTOS_TO_PUBLISH,
  POSITION_PERSISTABLE_SHIPMENT_STATUSES,
  TRACKABLE_SHIPMENT_STATUSES,
  TRIP_EXECUTABLE_SHIPMENT_STATUSES,
  transition,
} from "../domain/shipment-state-machine";
import { emitShipmentStatusChanged } from "../realtime/shipment-status-events";
import {
  DisputeAlreadyOpenError,
  DisputePhotoAlreadyUsedError,
  isUniqueViolation,
  NewDispute,
} from "./dispute-repository";
import { transition as offerTransition } from "../domain/offer-state-machine";
import { toArgentinaCalendarDate } from "../domain/pickup-window";
import { completeFinishedActiveTrips, expireEmptyActiveTrips } from "./trip-repository";
import {
  Shipment,
  ShipmentEvent,
  ShipmentPhoto,
  AvailableShipment,
  CreateShipmentInput,
  PackageType,
  PhotoStage,
  parseShipmentStatus,
} from "../models/shipment";

/**
 * MOVO-253: include acotado al último evento `-> rejected_by_receiver` (take 1 por
 * envío), para exponer el motivo del rechazo en `GET /shipments/:id` y `/mine` sin un
 * `GET /:id/events` por cada card del home.
 */
const LAST_REJECTION_INCLUDE = {
  events: {
    where: { toStatus: ShipmentStatus.REJECTED_BY_RECEIVER },
    orderBy: { createdAt: "desc" },
    take: 1,
    select: { reason: true },
  },
  // MOVO-275 (DD-038): quien transfirió la recepción conserva acceso de solo lectura.
  // A lo sumo una transferencia completada por envío (índice único parcial).
  receiverTransfers: {
    where: { status: "completed" },
    take: 1,
    select: { requestedBy: true, resolvedAt: true },
  },
} satisfies Prisma.ShipmentInclude;

type ShipmentRowWithLastRejection = ShipmentRow & {
  events: Array<{ reason: string | null }>;
  receiverTransfers: Array<{ requestedBy: string; resolvedAt: Date | null }>;
};

function mapShipmentWithLastRejection(row: ShipmentRowWithLastRejection): Shipment {
  const rejectionReason =
    row.status === ShipmentStatus.REJECTED_BY_RECEIVER ? (row.events[0]?.reason ?? null) : null;
  return {
    ...mapShipmentRow(row, rejectionReason),
    formerReceiverId: row.receiverTransfers[0]?.requestedBy ?? null,
    receiverTransferredAt: row.receiverTransfers[0]?.resolvedAt ?? null,
  };
}

function mapShipment(row: ShipmentRow): Shipment {
  return mapShipmentRow(row, null);
}

function mapShipmentRow(row: ShipmentRow, rejectionReason: string | null): Shipment {
  return {
    id: row.id,
    senderId: row.senderId,
    receiverId: row.receiverId,
    carrierId: row.carrierId,
    packageType: row.packageType,
    weightKg: row.weightKg.toNumber(),
    lengthCm: row.lengthCm.toNumber(),
    widthCm: row.widthCm.toNumber(),
    heightCm: row.heightCm.toNumber(),
    oversized: row.oversized,
    description: row.description,
    urgent: row.urgent,
    pickupAddress: row.pickupAddress,
    pickupLat: row.pickupLat.toNumber(),
    pickupLng: row.pickupLng.toNumber(),
    deliveryAddress: row.deliveryAddress,
    deliveryLat: row.deliveryLat.toNumber(),
    deliveryLng: row.deliveryLng.toNumber(),
    pickupDate: row.pickupDate,
    pickupTimeWindowStart: row.pickupTimeWindowStart,
    pickupTimeWindowEnd: row.pickupTimeWindowEnd,
    suggestedPriceArs: row.suggestedPriceArs ? row.suggestedPriceArs.toNumber() : null,
    calculationMethod: row.calculationMethod,
    highDemand: row.highDemand,
    agreedPriceArs: row.agreedPriceArs ? row.agreedPriceArs.toNumber() : null,
    paymentMethod: toPaymentMethod(row.paymentMethod),
    status: parseShipmentStatus(row.status, "status"),
    carrierWithdrawalPending: row.carrierWithdrawalPending,
    carrierWithdrawalPenaltyArs: row.carrierWithdrawalPenaltyArs?.toNumber() ?? null,
    lastStatusChangedAt: row.lastStatusChangedAt,
    deliveredAt: row.deliveredAt,
    receiverConfirmationDeadline: row.receiverConfirmationDeadline,
    receiverRedesignationDeadline: row.receiverRedesignationDeadline,
    transitAnomalyFlaggedAt: row.transitAnomalyFlaggedAt,
    transitAnomalyWarnedAt: row.transitAnomalyWarnedAt,
    fundingDeadlineExtendedUntil: row.fundingDeadlineExtendedUntil,
    fundingDeadlineExtensions: row.fundingDeadlineExtensions,
    cancellationPenaltyArs: row.cancellationPenaltyArs ? row.cancellationPenaltyArs.toNumber() : null,
    cancellationPenaltyStatus: row.cancellationPenaltyStatus,
    chatStartedAt: row.chatStartedAt,
    rejectionReason,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    estimatedDeliveryDate: row.estimatedDeliveryDate,
    estimatedDeliveryTimeWindowStart: row.estimatedDeliveryTimeWindowStart,
    estimatedDeliveryTimeWindowEnd: row.estimatedDeliveryTimeWindowEnd,
  };
}

function mapEvent(row: ShipmentEventRow): ShipmentEvent {
  return {
    id: row.id,
    shipmentId: row.shipmentId,
    fromStatus: row.fromStatus ? parseShipmentStatus(row.fromStatus, "from_status") : null,
    toStatus: parseShipmentStatus(row.toStatus, "to_status"),
    actorId: row.actorId,
    assignmentCarrierId: row.assignmentCarrierId,
    reason: row.reason,
    attribution: row.attribution,
    kind: row.kind,
    actorName: row.actorName,
    createdAt: row.createdAt,
  };
}

function isUniquePhotoConflict(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "P2002"
  );
}

function mapPhoto(row: ShipmentPhotoRow): ShipmentPhoto {
  return {
    id: row.id,
    shipmentId: row.shipmentId,
    stage: row.stage,
    s3Key: row.s3Key,
    createdAt: row.createdAt,
  };
}

const EARTH_RADIUS_KM = 6371;

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

/**
 * MOVO-142: bounding box en JS antes de la query -- descarta la mayoría de las filas
 * vía los índices `shipments_status_pickup_lat_lng_idx`/`..._delivery_lat_lng_idx`
 * (AC2), el Haversine de la query SQL solo afina sobre lo que sobrevive al rango.
 * `Math.max(cos, 1e-6)` es defensa en profundidad para latitudes cerca del polo (no
 * aplica en la práctica a Argentina) -- sin esto, `lngDelta` podría dividir por ~0.
 * Usado tal cual en el modo SIN destino (círculo alrededor de un solo punto); el modo
 * CON destino usa `corridorBoundingBox` (ver abajo).
 */
function boundingBox(lat: number, lng: number, radiusKm: number) {
  const clampedLat = Math.max(-90, Math.min(90, lat));
  const latDelta = radiusKm / 111.32;
  const lngDelta = radiusKm / (111.32 * Math.max(Math.cos(toRadians(clampedLat)), 1e-6));
  return { latMin: lat - latDelta, latMax: lat + latDelta, lngMin: lng - lngDelta, lngMax: lng + lngDelta };
}

/**
 * MOVO-142 (fix, corredor de MOVO-50 -- ver comentario de `haversineSegmentDistanceKm`):
 * bounding box que contiene TODO el corredor origen→destino ensanchado `radiusKm` para
 * cada lado, no un círculo alrededor de un único punto. Se arma con el rectángulo que
 * encierra ambos extremos y se lo ensancha -- más laxo que un rectángulo orientado al
 * segmento (deja pasar algunas filas de más que el Haversine de la query filtra
 * después), pero simple y correcto: nunca excluye un punto real del corredor. Mismo
 * `pickupBox`/`deliveryBox` para las dos columnas -- en este modo ambos extremos del
 * envío se miden contra el mismo corredor, no contra dos puntos distintos.
 */
function corridorBoundingBox(originLat: number, originLng: number, destinationLat: number, destinationLng: number, radiusKm: number) {
  const midLat = Math.max(-90, Math.min(90, (originLat + destinationLat) / 2));
  const latDelta = radiusKm / 111.32;
  const lngDelta = radiusKm / (111.32 * Math.max(Math.cos(toRadians(midLat)), 1e-6));
  return {
    latMin: Math.min(originLat, destinationLat) - latDelta,
    latMax: Math.max(originLat, destinationLat) + latDelta,
    lngMin: Math.min(originLng, destinationLng) - lngDelta,
    lngMax: Math.max(originLng, destinationLng) + lngDelta,
  };
}

/**
 * MOVO-142: primer `$queryRaw` con lógica de dominio del monorepo (hasta ahora solo
 * `SELECT 1` en healthchecks) -- Haversine entre un punto fijo (origen/destino del
 * transportista) y una columna de la fila (pickup_lat/lng o delivery_lat/lng). Misma
 * fórmula que `haversineKm()` de `shipments.service.ts` (EARTH_RADIUS_KM=6371),
 * reescrita en SQL porque Prisma no puede expresar trigonometría. Building block
 * parametrizado (tagged template de Prisma, nunca `$queryRawUnsafe`) -- el nombre de
 * columna SIEMPRE viaja como `Prisma.sql` interno (literal fijo de este archivo, nunca
 * interpolación de un valor externo), los valores del caller (`lat`/`lng`) sí van
 * parametrizados por el tag.
 */
function haversinePointToColumnKm(lat: number, lng: number, latCol: Prisma.Sql, lngCol: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(
    ${EARTH_RADIUS_KM} * 2 * asin(sqrt(
      power(sin(radians(${latCol} - ${lat}) / 2), 2) +
      cos(radians(${lat})) * cos(radians(${latCol})) *
      power(sin(radians(${lngCol} - ${lng}) / 2), 2)
    ))
  )`;
}

/** MOVO-142 (`maxDistanceKm`): misma fórmula que `haversinePointToColumnKm`, pero entre
 * dos PARES de columnas de la misma fila (pickup vs delivery del propio envío) en vez
 * de un punto fijo del caller contra una columna. */
function haversineColumnToColumnKm(lat1Col: Prisma.Sql, lng1Col: Prisma.Sql, lat2Col: Prisma.Sql, lng2Col: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(
    ${EARTH_RADIUS_KM} * 2 * asin(sqrt(
      power(sin(radians(${lat2Col} - ${lat1Col}) / 2), 2) +
      cos(radians(${lat1Col})) * cos(radians(${lat2Col})) *
      power(sin(radians(${lng2Col} - ${lng1Col}) / 2), 2)
    ))
  )`;
}

/**
 * MOVO-142 (fix, corredor -- ver docs/or-tools/vrptw-spike-report.md, MOVO-50):
 * distancia perpendicular de una columna (pickup_lat/lng o delivery_lat/lng) al
 * SEGMENTO origen→destino del trayecto del transportista, con clamp a los extremos
 * (`GREATEST`/`LEAST`) -- un punto "antes" del origen o "después" del destino mide
 * contra el extremo más cercano, no contra la recta infinita.
 *
 * Reemplaza al AND de dos círculos independientes (`pickup` cerca del origen Y
 * `delivery` cerca del destino) de la primera versión: ese diseño dejaba afuera un
 * envío con retiro/entrega en el MEDIO del trayecto (ej. Oncativo entre Córdoba y
 * Villa María, el caso de estudio del spike) aunque encajara perfecto en el viaje --
 * ni el retiro ni la entrega quedaban cerca de ninguno de los dos extremos. Esta
 * fórmula es la misma que ya existía en `docs/or-tools/vrptw_prototype.py
 * #point_to_segment_distance_km` (CA6 de la spike, "prefiltro geométrico de
 * corredor"), portada a SQL en vez de reinventar el concepto.
 *
 * Proyección equirrectangular centrada en el punto medio del segmento -- origen y
 * destino son constantes del request (no de la fila), así que `kx`/`ky`/`bx`/`by` se
 * precalculan en JS; solo la posición de la columna (`px`/`py`) es SQL real. `ky =
 * 110.574` (no el `111.32` que usa `boundingBox`/`corridorBoundingBox`): mismo valor
 * que el prototipo Python, la aproximación ecuatorial más precisa para un grado de
 * latitud -- se mantiene igual acá para no reinterpretar la fórmula original.
 */
function haversineSegmentDistanceKm(
  originLat: number,
  originLng: number,
  destinationLat: number,
  destinationLng: number,
  latCol: Prisma.Sql,
  lngCol: Prisma.Sql
): Prisma.Sql {
  const midLatRad = toRadians((originLat + destinationLat) / 2);
  const kx = 111.32 * Math.cos(midLatRad);
  const ky = 110.574;
  const bx = (destinationLng - originLng) * kx;
  const by = (destinationLat - originLat) * ky;
  const ab2 = bx * bx + by * by;

  const px = Prisma.sql`((${lngCol} - ${originLng}) * ${kx})`;
  const py = Prisma.sql`((${latCol} - ${originLat}) * ${ky})`;

  if (ab2 === 0) {
    // Origen y destino coinciden (trayecto degenerado) -- distancia punto a punto
    // contra el origen, mismo caso límite que contempla el prototipo Python.
    return Prisma.sql`sqrt(power(${px}, 2) + power(${py}, 2))`;
  }

  const t = Prisma.sql`GREATEST(0, LEAST(1, ((${px}) * ${bx} + (${py}) * ${by}) / ${ab2}))`;
  return Prisma.sql`sqrt(power((${px}) - ((${t}) * ${bx}), 2) + power((${py}) - ((${t}) * ${by}), 2))`;
}

/**
 * MOVO-142 (fix de diseño): el destino es OPCIONAL -- el transportista no tiene por
 * qué tener un viaje planificado para ver envíos cerca suyo (AC1 original). Sin
 * destino, el filtro/orden se resuelve solo contra el retiro (origen); con destino, se
 * suma el AND del lado de la entrega. `WHERE` compartido entre la query de datos y la
 * de conteo de `listAvailable` -- mismo espíritu que `offerStatusWhere()` en
 * `offer-repository.ts`, única fuente de verdad de un WHERE reusado dos veces, para
 * que nunca diverjan entre sí.
 */
function availableShipmentsWhereSql(params: {
  callerId: string;
  pickupBox: { latMin: number; latMax: number; lngMin: number; lngMax: number };
  deliveryBox: { latMin: number; latMax: number; lngMin: number; lngMax: number } | null;
  pickupDate: Date | null;
  excludePartyIds: string[];
}): Prisma.Sql {
  const deliveryBoxFilter = params.deliveryBox
    ? Prisma.sql`
      AND delivery_lat BETWEEN ${params.deliveryBox.latMin} AND ${params.deliveryBox.latMax}
      AND delivery_lng BETWEEN ${params.deliveryBox.lngMin} AND ${params.deliveryBox.lngMax}
    `
    : Prisma.empty;
  // Bug reportado en producción (matching envío↔viaje, MOVO-163): sin `pickupDate`
  // (modo genérico "cerca mío" de MOVO-142), no filtra por fecha -- con `pickupDate`
  // (modo viaje, `trips.service.ts#getTripMatches`), exige mismo día calendario
  // argentino que `trip.departureAt` (ver `toArgentinaCalendarDate`). `pickup_date` es
  // `@db.Date`, comparable por igualdad directa contra el `Date` ya anclado.
  const pickupDateFilter = params.pickupDate ? Prisma.sql`AND pickup_date = ${params.pickupDate}::date` : Prisma.empty;
  // MOVO-175 (DD-026): envíos donde el emisor o el receptor tienen un bloqueo con el
  // caller. Acá y no en un post-filtro, para que el conteo de paginación no diverja.
  const blockedPartiesFilter =
    params.excludePartyIds.length > 0
      ? Prisma.sql`
      AND sender_id <> ALL(${params.excludePartyIds}::uuid[])
      AND receiver_id <> ALL(${params.excludePartyIds}::uuid[])
    `
      : Prisma.empty;
  return Prisma.sql`
    status = 'published'
      AND (pickup_date + pickup_time_window_end) AT TIME ZONE 'America/Argentina/Buenos_Aires' > now()
      AND sender_id <> ${params.callerId}::uuid
      AND receiver_id <> ${params.callerId}::uuid
      AND pickup_lat BETWEEN ${params.pickupBox.latMin} AND ${params.pickupBox.latMax}
      AND pickup_lng BETWEEN ${params.pickupBox.lngMin} AND ${params.pickupBox.lngMax}
      ${deliveryBoxFilter}
      ${pickupDateFilter}
      ${blockedPartiesFilter}
  `;
}

/**
 * Fila cruda de `$queryRaw` -- a diferencia de `db.shipment.findMany()`, Prisma NO
 * aplica acá el mapeo `@map` (columnas en `snake_case` reales de Postgres) ni convierte
 * `numeric`/`decimal` a `Prisma.Decimal`: el driver `pg` los devuelve como `string` para
 * no perder precisión con floats. `timestamp`/`timestamptz`/`date` sí vuelven como
 * `Date` (parser default de `pg`).
 */
interface AvailableShipmentRow {
  id: string;
  package_type: PackageType;
  weight_kg: string;
  length_cm: string;
  width_cm: string;
  height_cm: string;
  oversized: boolean;
  description: string | null;
  urgent: boolean;
  pickup_address: string;
  pickup_lat: string;
  pickup_lng: string;
  delivery_address: string;
  delivery_lat: string;
  delivery_lng: string;
  pickup_date: Date;
  pickup_time_window_start: Date;
  pickup_time_window_end: Date;
  suggested_price_ars: string | null;
  calculation_method: string | null;
  status: string;
  payment_method: string;
  created_at: Date;
  pickup_distance_km: string;
  delivery_distance_km: string | null;
  distance_km: string;
}

function mapAvailableShipmentRow(row: AvailableShipmentRow): AvailableShipment {
  return {
    id: row.id,
    packageType: row.package_type,
    weightKg: Number(row.weight_kg),
    lengthCm: Number(row.length_cm),
    widthCm: Number(row.width_cm),
    heightCm: Number(row.height_cm),
    oversized: row.oversized,
    description: row.description,
    urgent: row.urgent,
    pickupAddress: row.pickup_address,
    pickupLat: Number(row.pickup_lat),
    pickupLng: Number(row.pickup_lng),
    deliveryAddress: row.delivery_address,
    deliveryLat: Number(row.delivery_lat),
    deliveryLng: Number(row.delivery_lng),
    pickupDate: row.pickup_date,
    pickupTimeWindowStart: row.pickup_time_window_start,
    pickupTimeWindowEnd: row.pickup_time_window_end,
    suggestedPriceArs: row.suggested_price_ars !== null ? Number(row.suggested_price_ars) : null,
    calculationMethod: row.calculation_method,
    status: parseShipmentStatus(row.status, "status"),
    paymentMethod: toPaymentMethod(row.payment_method),
    createdAt: row.created_at,
    pickupDistanceKm: Number(row.pickup_distance_km),
    deliveryDistanceKm: row.delivery_distance_km !== null ? Number(row.delivery_distance_km) : null,
    distanceKm: Number(row.distance_km),
  };
}

const WITHDRAWAL_PENALTY_SELECT = {
  id: true,
  shipmentId: true,
  carrierId: true,
  withdrawalPenaltyArs: true,
  carrierWithdrawnAt: true,
  status: true,
} as const;

function mapWithdrawalPenalty(row: {
  id: string;
  shipmentId: string;
  carrierId: string;
  withdrawalPenaltyArs: Prisma.Decimal | null;
  carrierWithdrawnAt: Date | null;
  status: string;
}): PendingWithdrawalPenalty {
  // Solo se llama sobre filas `pending`, que siempre se escriben con monto y fecha.
  return {
    offerId: row.id,
    shipmentId: row.shipmentId,
    carrierId: row.carrierId,
    penaltyArs: row.withdrawalPenaltyArs?.toNumber() ?? 0,
    withdrawnAt: row.carrierWithdrawnAt ?? new Date(0),
    origin: row.status === OfferStatus.SHIPMENT_CANCELLED ? "no_show" : "withdrawal",
  };
}

/** DD-055: `simulated` es la marca cruda de `payment_simulated`; el estado y el transportista salen de la misma fila. */
export interface PaymentSimulation {
  simulated: boolean;
  status: ShipmentStatus;
  carrierId: string | null;
}

export interface UpdateStatusOptions {
  /**
   * DD-055: solo para `-> assigned`. El envío se asignó con el pago simulado; la marca se escribe en el MISMO
   * UPDATE que el estado. Toda asignación fija la marca (sin esta opción queda en `false`), así que reasignar un
   * envío que vuelve a `published` nunca hereda la simulación de la asignación anterior.
   */
  paymentSimulated?: boolean;
  /** MOVO-253: se persiste junto con el paso a `rejected_by_receiver`. */
  receiverRedesignationDeadline?: Date;
  /**
   * MOVO-210: estado sobre el que el CALLER validó antes de pedir la transición. Sin esto el
   * compare-and-swap solo protege contra un cambio entre la lectura y el UPDATE de este método,
   * no contra un cambio entre la decisión del caller y esta lectura (ej. cancelar un envío que
   * un pago concurrente ya pasó a `assigned`, y `assigned -> cancelled` es una arista válida).
   * Si el estado actual no coincide lanza `ShipmentConcurrentModificationError`.
   */
  expectedFrom?: ShipmentStatus;
  /** MOVO-210: el envío tiene que seguir asignado a este transportista (condiciona el UPDATE). */
  expectedCarrierId?: string;
  /** MOVO-210: ...y al mismo precio acordado (condiciona el UPDATE). */
  expectedAgreedPriceArs?: number;
  /**
   * MOVO-307: penalidad de la cancelación (> 0), persistida junto con el paso a `cancelled`
   * con estado `pending`. Así el envío nunca queda cancelado sin registro de lo que se debe
   * cobrar, aunque el proceso se caiga antes de llamar a payments.
   */
  cancellationPenaltyArs?: number;
  /**
   * MOVO-310: la vuelta a `published` es porque el transportista asignado se bajó. Su oferta
   * `accepted` pasa a `carrier_withdrawn` (en vez de `assignment_lapsed`) y, si hay penalidad
   * (> 0), queda persistida en la oferta como `pending` en la misma transacción. Es obligatorio
   * para `assigned -> published`: esa arista solo existe por la baja del transportista.
   */
  carrierWithdrawal?: { penaltyArs: number };
  /**
   * MOVO-270 (DD-052): solo para la cancelación del barrido de retiro no realizado. `attribution`
   * queda en el evento (MOVO-337 decide con eso quién califica). Con `carrier` y penalidad (> 0),
   * la oferta aceptada guarda la penalidad `pending` en la misma transacción (mismo camino que la
   * baja de MOVO-310, la reintenta el barrido de liquidaciones).
   */
  pickupMiss?: { attribution: PickupMissedAttribution; carrierPenaltyArs?: number };
  /**
   * MOVO-334 (DD-054): la disputa (entidad) que abre esta transición, creada en la misma
   * transacción. Obligatoria para cualquier transición a `disputed`: así ningún envío queda en
   * disputa sin su expediente. Lanza `DisputeAlreadyOpenError` si ya había una abierta.
   */
  dispute?: NewDispute;
  /**
   * MOVO-337 (DD-056): la disputa `resolving` que cierra esta transición (`disputed -> completed|cancelled`),
   * pasada a `resolved` en la misma transacción. Obligatoria para salir de `disputed`: así el envío nunca
   * cambia de estado sin que la disputa quede resuelta, ni al revés.
   */
  resolveDispute?: { id: string };
  /**
   * MOVO-331 (DD-055): la transición la ejecuta un admin desde el panel. Queda en el evento
   * (inmutable), con el nombre del admin como snapshot. Sin esto el evento es `normal`.
   */
  adminActor?: { kind: "manual" | "forced"; name: string };
  /** MOVO-35 (DD-059): la cancelación la hace `sanction-effects` al suspender al emisor. Queda en el evento. */
  sanctionWithdrawal?: boolean;
}

/** MOVO-310: penalidad de una baja del transportista todavía sin registrar en su cuenta corriente. */
export interface PendingWithdrawalPenalty {
  offerId: string;
  shipmentId: string;
  carrierId: string;
  penaltyArs: number;
  withdrawnAt: Date;
  /** MOVO-270: `no_show` si la penalidad viene de un no-retiro atribuido (oferta `shipment_cancelled`), no de una baja. */
  origin: "withdrawal" | "no_show";
}

/** MOVO-310: cursor del barrido de penalidades de baja (orden por baja). */
export interface WithdrawalPenaltyCursor {
  withdrawnAt: Date;
  offerId: string;
}

/** MOVO-307: cursor del barrido de penalidades pendientes (orden por cancelación). */
export interface PenaltyCursor {
  cancelledAt: Date;
  id: string;
}

export interface RedesignateReceiverInput {
  id: string;
  receiverId: string;
  /** El emisor, actor del evento. */
  actorId: string;
  receiverConfirmationDeadline: Date;
}

/** Cursor keyset del barrido de liquidaciones: el último envío ya visto. */
export interface SettlementCursor {
  deliveredAt: Date;
  id: string;
}

export interface ShipmentRepository {
  claimCarrierWithdrawal(id: string, carrierId: string, from: ShipmentStatus, penaltyArs: number): Promise<boolean>;
  /**
   * MOVO-331: deshace el claim de una baja que todavía no avanzó (falló la liberación del hold), para que el
   * envío vuelva a su estado original. Solo toca el claim de ese transportista.
   */
  releaseCarrierWithdrawalClaim(id: string, carrierId: string): Promise<void>;
  listPendingCarrierWithdrawals(limit: number, afterId?: string): Promise<Shipment[]>;
  create(input: CreateShipmentInput): Promise<Shipment>;
  /**
   * MOVO-37: cambia la modalidad de pago si el envío es de `senderId`, está en uno de `allowedStatuses` y no recibió
   * ninguna oferta (en ningún estado). Compare-and-swap en un solo UPDATE: `null` si alguna condición ya no se cumple.
   */
  updatePaymentMethod(
    id: string,
    senderId: string,
    paymentMethod: PaymentMethod,
    allowedStatuses: readonly ShipmentStatus[]
  ): Promise<Shipment | null>;
  /**
   * MOVO-325: guarda el nombre visible de cada usuario (el último conocido) para listar y buscar
   * envíos en el panel sin depender de svc-users. Nombres vacíos se ignoran; una fila por usuario.
   */
  recordDisplayNames(entries: Array<{ userId: string; name: string | null | undefined }>): Promise<void>;
  findById(id: string): Promise<Shipment | null>;
  /**
   * MOVO-346: `findById` más la fila cruda que pide el seguimiento (ciudades, `Decimal`), en una sola lectura.
   * El seguimiento de emisor y receptor se pide cada 15 s.
   */
  findByIdWithRow(id: string): Promise<{ shipment: Shipment; row: ShipmentRow } | null>;
  /** DD-055: pago simulado del envío, con lo que el decorador de payments necesita, en una sola lectura. `null` si no existe. */
  findPaymentSimulation(id: string): Promise<PaymentSimulation | null>;
  /**
   * MOVO-212: envíos `delivered` con transportista cuya liquidación todavía no se cerró
   * (nunca pasaron a `completed`), entregados hace más de `deliveredBefore` -- el margen
   * evita pisar la captura en línea que dispara el handshake. Los más viejos primero.
   * `after` es el cursor keyset `(deliveredAt, id)` para paginar: sin él, 20 envíos que nunca se
   * pueden capturar (sin hold, hold vencido, cuenta desvinculada) ocupaban siempre la primera página
   * y los demás no se reintentaban jamás.
   */
  listDeliveredAwaitingSettlement(
    deliveredBefore: Date,
    limit: number,
    after?: SettlementCursor
  ): Promise<Shipment[]>;
  /**
   * MOVO-307: envíos `cancelled` con la penalidad todavía `pending`, cancelados antes de
   * `cancelledBefore` (para no pisar la captura en línea). Orden estable por
   * `(lastStatusChangedAt, id)`, mismo molde que `listDeliveredAwaitingSettlement`.
   */
  listCancelledAwaitingPenalty(cancelledBefore: Date, limit: number, after?: PenaltyCursor): Promise<Shipment[]>;
  /**
   * MOVO-307: cierra la penalidad (`pending` -> `captured`/`debt`). Condicional sobre `pending`:
   * `false` si otro llamador (la captura en línea o el barrido) ya la cerró.
   */
  resolveCancellationPenalty(id: string, to: "captured" | "debt"): Promise<boolean>;
  /** MOVO-310: penalidad de baja `pending` de una oferta (`null` si no tiene o ya se registró). */
  findPendingWithdrawalPenalty(offerId: string): Promise<PendingWithdrawalPenalty | null>;
  /**
   * MOVO-310: bajas del transportista con la penalidad todavía `pending`, anteriores a
   * `withdrawnBefore` (para no pisar el registro en línea). Orden estable por `(withdrawnAt, offerId)`.
   */
  listPendingWithdrawalPenalties(
    withdrawnBefore: Date,
    limit: number,
    after?: WithdrawalPenaltyCursor
  ): Promise<PendingWithdrawalPenalty[]>;
  /** MOVO-310: `pending -> debt`. Condicional: `false` si otro llamador ya la cerró. */
  resolveWithdrawalPenalty(offerId: string): Promise<boolean>;
  /**
   * Única vía de escritura de `status` (AC2 de MOVO-104): valida la
   * transición con `shipment-state-machine.ts` (MOVO-105) antes de tocar la
   * fila, y dentro de la misma transacción registra el evento en
   * `shipment_events`. Ningún otro método de este repositorio toca `status`.
   * Compare-and-swap contra `status` (MOVO-118): lanza
   * `ShipmentConcurrentModificationError` si otra transición concurrente ya
   * ganó la carrera por el UPDATE.
   */
  updateStatus(
    id: string,
    to: ShipmentStatus,
    actorId: string | null,
    reason?: string,
    options?: UpdateStatusOptions
  ): Promise<Shipment>;
  /**
   * MOVO-253: el emisor elige otro receptor para un envío `rejected_by_receiver`.
   * En una sola transacción: `receiverId`, vuelta a `awaiting_receiver_confirmation`
   * con un `receiverConfirmationDeadline` nuevo y el evento con el emisor como actor.
   * Compare-and-swap contra `status` (mismo criterio que `updateStatus`): si el
   * barrido o una cancelación ganaron la carrera, lanza
   * `ShipmentConcurrentModificationError`.
   */
  redesignateReceiver(input: RedesignateReceiverInput): Promise<Shipment>;
  listEvents(shipmentId: string): Promise<ShipmentEvent[]>;
  findLatestEvent(shipmentId: string): Promise<ShipmentEvent | null>;
  addPhoto(shipmentId: string, stage: PhotoStage, s3Key: string): Promise<ShipmentPhoto>;
  listPhotos(shipmentId: string): Promise<ShipmentPhoto[]>;
  /**
   * MOVO-124: ¿este `s3Key` ya fue confirmado (tiene fila en `shipment_photos`)?
   * Fuente de verdad del sweep de fotos huérfanas -- el tracking de "pendiente" vive en
   * Redis (best-effort, puede perder la baja si `confirmPhoto` falla al hacer `ZREM`),
   * así que antes de borrar un objeto de S3 el sweep siempre revalida acá (AC3 de
   * MOVO-124: nunca confiar solo en que Redis diga "no confirmado").
   */
  existsPhotoByS3Key(s3Key: string): Promise<boolean>;
  /**
   * MOVO-196: fotos CONFIRMADAS (fila real en `shipment_photos`, nunca un presign
   * pendiente sin confirmar) de una etapa puntual de un envío -- fuente de la
   * precondición de evidencia mínima antes de handshake (AC1/AC2/AC7) y del tope
   * máximo por etapa (AC8).
   */
  countPhotosByStage(shipmentId: string, stage: PhotoStage): Promise<number>;
  /**
   * Envíos donde el usuario participa como sender o como receiver (AC9 de MOVO-80 —
   * todavía no hay rol de "carrier" asignado en este sprint). Paginado, más reciente
   * primero. `statuses` (MOVO-253, opcional) acota a esos estados -- lo usa
   * "Requiere tu atención" del mobile para que envíos terminales más nuevos no dejen
   * afuera una tarea pendiente. `filters.withPendingOffers` (MOVO-184) restringe a los
   * envíos donde el usuario es EMISOR y hay al menos una oferta con status efectivo
   * `pending` (no vencida por lectura, mismo criterio que `offerStatusWhere`).
   */
  listByUser(
    userId: string,
    page: number,
    limit: number,
    statuses?: readonly ShipmentStatus[],
    filters?: { withPendingOffers?: boolean }
  ): Promise<{ items: Shipment[]; total: number }>;
  /**
   * MOVO-142: envíos `published` cerca del origen del caller (AC1 original -- no hace
   * falta tener un viaje planificado). `destinationLat`/`destinationLng` son
   * OPCIONALES: si se mandan los dos, se suma el AND del lado de la entrega (pickup
   * dentro de `radiusKm` del origen Y delivery dentro de `radiusKm` del destino,
   * pensado para "qué encaja en mi trayecto"); si no, el filtro/orden es solo contra
   * el retiro. Excluye los envíos propios del caller (sender o receiver).
   * `maxDistanceKm` (opcional) tapea la distancia propia pickup→delivery del envío,
   * sin relación con el trayecto del caller. Orden por `distanceKm` (pickup, más
   * delivery si hay destino) ascendente. Paginado con el mismo contrato que
   * `listByUser`.
   * `pickupDate` (opcional, bug fix sobre MOVO-163): exige que `pickup_date` coincida
   * exactamente con la fecha dada (día calendario argentino, ver
   * `toArgentinaCalendarDate` en `domain/pickup-window.ts`) -- lo usa
   * `trips.service.ts#getTripMatches` para no ofrecer envíos con una ventana de
   * retiro que no tiene relación con el día del viaje. El modo genérico "cerca mío"
   * de MOVO-142 no lo manda, y sigue sin filtrar por fecha.
   */
  listAvailable(params: {
    originLat: number;
    originLng: number;
    destinationLat?: number;
    destinationLng?: number;
    radiusKm: number;
    maxDistanceKm?: number;
    pickupDate?: Date;
    excludeUserId: string;
    /** MOVO-175: usuarios con un bloqueo con el caller -- se excluyen sus envíos como emisor o receptor. */
    excludePartyIds?: string[];
    page: number;
    limit: number;
  }): Promise<{ items: AvailableShipment[]; total: number }>;
  /**
   * MOVO-138 (ADR-021): envíos `published` con retiro a `radiusKm` o menos del punto
   * dado -- la mitad "demanda" del `demandContext` de `POST /quote`. Sin excluir al
   * emisor: el volumen propio también es demanda de la zona.
   */
  countPublishedNearPickup(params: { lat: number; lng: number; radiusKm: number }): Promise<number>;
  /**
   * MOVO-130 AC3: Envíos en awaiting_receiver_confirmation cuya deadline ya venció.
   * Lote acotado ordenado por deadline ascendente.
   */
  findExpiredAwaitingConfirmation(deadline: Date, limit: number): Promise<Shipment[]>;
  /**
   * MOVO-253 AC3: envíos `rejected_by_receiver` con el plazo para elegir otro receptor
   * vencido o nulo -- nulo son los rechazos anteriores a MOVO-253, que se cierran en
   * la primera corrida del barrido. Lote acotado, los nulos primero.
   */
  findExpiredRejected(now: Date, limit: number): Promise<Shipment[]>;
  /**
   * Candidatos a expirar del barrido de envíos `published` sin retirar (corrección
   * directa sobre un bug reportado: `GET /shipments/available` seguía devolviendo
   * envíos cuya ventana de retiro ya había pasado, sin ticket propio). A diferencia de
   * `findExpiredAwaitingConfirmation` (que compara contra una columna `@db.Timestamptz`
   * real con un simple `lte`), acá no hay ningún instante real que Prisma pueda
   * comparar: `pickupDate`/`pickupTimeWindowEnd` son `@db.Date`/`@db.Time` ancladas
   * (reloj de pared argentino, ver `domain/pickup-window.ts`), así que esta query trae
   * los `published` más próximos a vencer (orden ascendente por fecha/hora de retiro)
   * y el filtro real de "¿ya venció?" lo hace el caller con `isPickupWindowExpired()`
   * en JS -- mismo criterio que el resto del dominio (`reputation.ts`/`rating-window.ts`)
   * de mantener la lógica de negocio en funciones puras, no replicada en SQL. Como un
   * envío vencido siempre tiene fecha de retiro más antigua que uno vigente, ordenar
   * ascendente garantiza que los vencidos queden siempre al frente del batch.
   *
   * Solo trae los de fecha de retiro hasta hoy (los demás no pueden haber vencido). Un
   * `published` vencido que se conserva por tener ofertas vigentes (D6) sigue al frente en
   * cada corrida, así que el caller pagina con `afterId` (cursor sobre el orden de arriba +
   * `id`) en vez de quedarse siempre con los mismos `limit` primeros.
   */
  findPotentiallyExpiredPublished(limit: number, afterId?: string): Promise<Shipment[]>;
  /**
   * MOVO-258 (D1): envíos con transportista asignado (`assignment_pending`/
   * `assigned_unfunded`/`assigned`), los de ventana de retiro más vieja primero -- mismo
   * criterio que `findPotentiallyExpiredPublished`: el filtro fino por instante real
   * (con el margen de gracia) se hace en JS con `isPickupMissed`.
   */
  findPotentiallyPickupMissed(limit: number): Promise<Shipment[]>;
  /**
   * MOVO-258 (D4): envíos `in_transit` todavía sin marcar para revisión, el que lleva más
   * tiempo en tránsito primero. El umbral de anomalía depende de la entrega estimada de
   * cada uno, así que lo evalúa el caller (`isTransitAnomalous`).
   *
   * Prefiltra en SQL con una cota inferior conservadora del umbral (nunca descarta uno
   * anómalo): con entrega estimada, el umbral es siempre posterior al inicio de ese día;
   * sin ella, es `fallbackHours` desde que pasó a `in_transit`. Sin esto, los que todavía no
   * son anómalos ocupaban el frente del lote y dejaban sin evaluar a los más nuevos.
   */
  findInTransitUnflagged(limit: number, options?: { now?: Date; fallbackHours?: number }): Promise<Shipment[]>;
  /**
   * MOVO-210: envíos en un estado dado, en orden estable por `id`, paginados con cursor
   * (`afterId`). Para los barridos de la saga (`assignment_pending`/`assigned_unfunded`),
   * cuyos plazos dependen de la ventana de retiro y se evalúan en el service.
   */
  findByStatus(status: ShipmentStatus, limit: number, afterId?: string): Promise<Shipment[]>;
  /**
   * MOVO-258 (D4): marca un envío `in_transit` para revisión. Compare-and-swap: solo
   * escribe si sigue `in_transit` y sin marcar -- devuelve `false` si otra réplica ya lo
   * marcó o el envío se entregó mientras tanto (el caller no notifica en ese caso).
   */
  flagTransitAnomaly(id: string, now?: Date): Promise<boolean>;
  /**
   * MOVO-346 (DD-057): extiende el plazo de pago de un `assignment_pending` hasta `until`. Condicional sobre la
   * cantidad de extensiones leída: si otro intento extendió en el medio, devuelve `false` y no pisa nada.
   */
  extendFundingDeadline(id: string, until: Date, expectedExtensions: number): Promise<boolean>;
  /**
   * MOVO-278 (DD-045): envíos `in_transit` marcados en o antes de `flaggedBefore` a los
   * que todavía no se les mandó el aviso previo a la disputa, el marcado hace más tiempo primero.
   */
  findFlaggedInTransitUnwarned(limit: number, flaggedBefore: Date): Promise<Shipment[]>;
  /**
   * MOVO-278 (DD-045): registra (una sola vez) que se avisó al transportista.
   * Compare-and-swap: devuelve `false` si el envío ya no está `in_transit` o ya se avisó.
   */
  markTransitAnomalyWarned(id: string, now?: Date): Promise<boolean>;
  /**
   * MOVO-278 (DD-045): envíos `in_transit` marcados en o antes de `flaggedBefore` Y avisados
   * en o antes de `warnedBefore` (candidatos a pasar a `disputed`), el marcado hace más tiempo
   * primero. Exigir el aviso previo garantiza que el transportista tuvo el plazo prometido, aun
   * para los marcados antes del deploy o si el barrido estuvo caído más que el plazo de disputa.
   */
  findFlaggedInTransitBefore(limit: number, flaggedBefore: Date, warnedBefore: Date): Promise<Shipment[]>;
  /**
   * MOVO-278 (DD-045, requisito de DD-036): ¿el usuario tiene algún envío en
   * `disputed` como transportista? Sea la disputa automática o una iniciada por un usuario.
   * MOVO-270 (DD-052): la de un no-retiro con llegada registrada (`pickup_no_show`) no lo
   * bloquea: es el que fue a la puerta. MOVO-334: se lee de la entidad `disputes` (`open`), ya
   * no del estado del envío y del `fromStatus` de su evento.
   */
  hasOpenDisputeAsCarrier(carrierId: string): Promise<boolean>;
  /** MOVO-335: id de la disputa que bloquea al transportista (mismo criterio que `hasOpenDisputeAsCarrier`), la más
   * vieja si hay varias; `null` si no hay ninguna. La app lo usa para linkear el requisito al expediente. */
  findOpenDisputeIdAsCarrier(carrierId: string): Promise<string | null>;
  /**
   * MOVO-365: de `ids`, los envíos `completed` que cerró la resolución de una disputa sin haberse entregado (un
   * `disputed -> completed` y ningún paso por `delivered`, que es por donde entra siempre el handshake de entrega). No
   * alcanza con `deliveredAt`: la resolución lo completa (MOVO-337). Una sola query para la página.
   */
  findClosedByDisputeIds(ids: readonly string[]): Promise<Set<string>>;
  /**
   * MOVO-270 (AC8): oferta aceptada del envío y el viaje al que quedó asociada, para atribuir un
   * retiro no realizado. `trip: null` si la oferta no tiene viaje; `null` si no hay oferta aceptada.
   */
  findAcceptedOfferTrip(
    shipmentId: string
  ): Promise<{ offerId: string; trip: { id: string; status: TripStatus; startedAt: Date | null } | null } | null>;
  /**
   * MOVO-134: soporte del endpoint interno de baja de cuenta de `svc-users` -- ¿el
   * usuario (como sender, receiver o carrier) tiene algún envío en un estado no
   * terminal? Separa `disputed` del resto (`awaiting_receiver_confirmation`,
   * `published`, `assignment_pending`, `assigned`, `in_transit`) porque el mensaje de
   * error del lado de `svc-users` es distinto (una disputa no la resuelve el usuario
   * cancelando, necesita a un admin).
   */
  /** MOVO-275 (DD-038): marca durable de que la entrega empezó (primer QR de entrega). */
  markDeliveryHandshakeStarted(id: string): Promise<void>;
  hasDeliveryHandshakeStarted(id: string): Promise<boolean>;
  hasActiveShipmentsForUser(userId: string): Promise<{ hasActiveDispute: boolean; hasActiveShipments: boolean }>;
  /**
   * MOVO-147 AC3/AC6: envíos completados (`delivered`) de un usuario como emisor y
   * como transportista -- lo que hoy `svc-users` devuelve hardcodeado en
   * `{ asSender: 0, asCarrier: 0 }` (`placeholderTransactionCounts()`). Dos `COUNT()`
   * independientes en vez de un `groupBy`: `senderId`/`carrierId` son columnas
   * distintas de la misma fila, no un único campo agrupable, así que un `groupBy` no
   * aplica acá -- lo que sí exige AC6 (resolverlo con un agregado, nunca trayendo los
   * envíos del usuario a memoria para contarlos en JS) se cumple igual con las dos
   * queries de `COUNT`.
   */
  countCompletedTransactions(userId: string): Promise<{ asSender: number; asCarrier: number }>;
  /**
   * MOVO-188: variante batch de `countCompletedTransactions` (solo el lado `asCarrier`)
   * -- un único `groupBy` sobre TODOS los `carrierId` dados, para el desempate por
   * cantidad de envíos entregados de `competitiveRank` (`offers.service.ts`). Evita un
   * `countCompletedTransactions` por competidor (N+1), mismo criterio que el resto de
   * MOVO-188. `carrierId` sin entrada en el resultado del `groupBy` (cero entregados)
   * no aparece en el Map -- el caller trata "ausente" como 0.
   */
  countDeliveredAsCarrierByIds(carrierIds: string[]): Promise<Map<string, number>>;
  /**
   * MOVO-170: subconjunto de `usageStats` que `countCompletedTransactions` no cubre
   * (cancelados, peso promedio) -- separado en vez de extender ese método para no
   * tocar un contrato ya usado por `getReputationSummary`/tests existentes.
   * `avgPackageWeightKg` es sobre TODOS los envíos del usuario en ese rol, no solo los
   * entregados -- "peso promedio de lo que mueve", no hay ningún AC que pida acotarlo.
   */
  getUsageStatsByRole(userId: string): Promise<{
    asSender: { cancelled: number; avgPackageWeightKg: number | null };
    asCarrier: { cancelled: number; avgPackageWeightKg: number | null };
  }>;
  /**
   * MOVO-170: historial de envíos compartido entre `viewerId` y `otherId`, sin
   * importar en qué rol haya participado cada uno (emisor/receptor/transportista) --
   * un único `count()`/lectura con OR cubriendo las 3 combinaciones posibles entre dos
   * personas. `allDelivered` necesita saber si TODAS las filas son `delivered`, no un
   * conteo, así que trae `status`/`createdAt` en vez de combinar varios `aggregate()`.
   */
  getSharedHistory(
    viewerId: string,
    otherId: string,
  ): Promise<{ sharedShipmentCount: number; lastSharedAt: Date | null; allDelivered: boolean }>;
  /**
   * MOVO-174: ids de las personas distintas que son contraparte ENTREGADA de `userId` y de
   * `otherId` a la vez ("ya envió con N personas con las que vos también enviaste"). Solo los
   * consume `movo-svc-users` por la red interna, que los filtra por estado de cuenta (este
   * servicio no sabe qué cuentas se dieron de baja) y devuelve al cliente únicamente el conteo:
   * nombrar a un tercero es una decisión de privacidad que se tomó en contra (ver
   * `MutualConnections` en `@movo/shared`). Cuentan solo envíos `delivered`/`completed` en
   * cualquier rol, y el resultado excluye a los dos usuarios (un envío directo entre ambos no
   * es una conexión mutua).
   */
  findMutualCounterpartyIds(userId: string, otherId: string): Promise<string[]>;
  /**
   * MOVO-288: las partes de un envío para la regla de conflicto de interés de `svc-admin`.
   * Además del emisor, transportista y receptor actuales, devuelve los receptores anteriores:
   * quien pidió una transferencia completada (DD-038) y quien rechazó antes de que el emisor
   * eligiera a otra persona (DD-027, sale del evento `-> rejected_by_receiver`). `null` si no existe.
   */
  findParties(id: string): Promise<ShipmentParties | null>;
  /**
   * MOVO-192: envíos activos (`ACTIVE_SHIPMENT_STATUSES`) donde `userId` participa en
   * el rol de columna dado (`senderId`/`carrierId`/`receiverId` -- no los nombres de
   * endpoint `sending`/`transporting`/`receiving`, resueltos por el caller). Sin
   * paginación (fuera de alcance del ticket, AC de MOVO-192). Orden por `pickupDate`
   * ascendente y, dentro del mismo día, por `pickupTimeWindowStart` ascendente (AC7).
   *
   * MOVO-235 (AC1): `tripId` opcional acota además a los envíos cuya `Offer`
   * `accepted` tiene `tripId` = ese viaje -- el vínculo Shipment->Trip no es una
   * columna propia, vive a través de la oferta ganadora (`Offer.tripId`,
   * `Shipment.offers` ya declarado en el schema). Sin `tripId`, comportamiento
   * idéntico al de MOVO-192/206 (AC2 de MOVO-235: no rompe ningún consumidor
   * existente que llame sin el parámetro).
   *
   * MOVO-277: con `tripId`, el filtro de estado pasa a `TRIP_EXECUTABLE_SHIPMENT_STATUSES`
   * (`assigned`/`in_transit`) -- lo que el viaje puede ejecutar, misma regla que
   * `TripRepository.start()`. Sin `tripId` no cambia.
   *
   * Se queda acá (spread condicional sobre este método genérico por rol) y no pasa a
   * un `TripRepository.listShipments()` propio (review de MOVO-235) porque la
   * composición de paradas necesita el resto del filtro que ya vive acá
   * (`ACTIVE_SHIPMENT_STATUSES`, `mapShipment`, orden por `pickupDate`) -- moverlo
   * habría significado o bien duplicar ese filtro en `trip-repository.ts`, o bien que
   * `TripRepository` importe de `ShipmentRepository` (dirección de dependencia que hoy
   * no existe en ningún otro lado del servicio). Si en el futuro aparece un segundo
   * caller que necesite "envíos de un viaje" sin pasar por un rol, vale la pena
   * revisar esta decisión.
   */
  listActiveShipments(
    role: "senderId" | "carrierId" | "receiverId",
    userId: string,
    tripId?: string,
  ): Promise<Shipment[]>;
  /**
   * MOVO-222: candidatos a calificar todavía pendientes de `userId` — `delivered`/
   * `completed` donde participa en CUALQUIER rol (`senderId`/`receiverId`/
   * `carrierId`), a diferencia de `listByUser` (`/mine`), que nunca incluyó
   * `carrierId` (gap desde MOVO-80 — "no hay asignación automática este sprint" en
   * ese momento). Es justamente el rol que este método necesita cubrir para el caso
   * "transportista con 2 contrapartes" del DoD del ticket. `deliveredSince` acota en
   * SQL a la ventana de 72hs de `rating-window.ts` MÁS `MAX_DISPUTE_FREEZE_HOURS` de
   * margen (evita traer a memoria envíos entregados hace meses que ya no pueden
   * calificarse, sin descartar de entrada uno cuya ventana real todavía esté abierta
   * por un freeze de disputa) — el filtro exacto (freeze real, ya calificado) lo hace
   * el caller en JS (`computePendingRatingFor`/`isRatingWindowOpen`), mismo criterio
   * que el resto del dominio de no replicar esa lógica en SQL. Este prefiltro es
   * deliberadamente más laxo que la ventana real: nunca debe excluir a mano un
   * candidato que el chequeo fino todavía consideraría vigente (bug corregido en
   * review — antes usaba `RATING_WINDOW_HOURS` a secas acá).
   */
  findPendingRatingCandidates(userId: string, deliveredSince: Date): Promise<Shipment[]>;
  /**
   * MOVO-251: resuelve el contexto necesario para autorizar y rutear tracking de un envío:
   * el Shipment, la oferta ganadora y el viaje (Trip) asociado.
   */
  findTrackingContext(shipmentId: string): Promise<ShipmentTrackingContext | null>;
}

export interface ShipmentTrackingContext {
  shipment: Shipment;
  trip: {
    id: string;
    status: TripStatus;
    carrierId: string;
  } | null;
  activeShipmentIds?: string[];
  /** MOVO-270 (AC2): envíos del viaje con custodia (`POSITION_PERSISTABLE_SHIPMENT_STATUSES`),
   * ordenados por id. Una posición se guarda solo si hay alguno, asociada al primero (o al
   * reportado, si es uno de ellos). Ausente: se decide solo con el estado del envío reportado. */
  persistableShipmentIds?: string[];
  /** MOVO-359: envíos del viaje que todavía esperan su retiro (`assigned`), ordenados por
   * id. Si hay más de uno no se sabe en qué orden pasa el vehículo por los retiros. Ausente: se asume uno solo. */
  pendingPickupShipmentIds?: string[];
}

export class ShipmentNotFoundError extends Error {
  constructor(public readonly id: string) {
    super(`No existe un envío con id '${id}'`);
    this.name = "ShipmentNotFoundError";
  }
}

/**
 * MOVO-118: otra transición concurrente sobre el mismo envío ganó la carrera
 * por el UPDATE entre la lectura de `status` de este caller y su propio
 * write. Mismo patrón de compare-and-swap que `OfferConcurrentModificationError`
 * en `offer-repository.ts` (MOVO-102) — no hace falta `SELECT...FOR UPDATE`
 * ni `$queryRaw`, el `updateMany` condicionado por `status` ya usa el mismo
 * mecanismo de locking de Postgres (EvalPlanQual bajo READ COMMITTED).
 */
export class ShipmentConcurrentModificationError extends Error {
  constructor(public readonly id: string) {
    super(`El envío '${id}' fue modificado por otra transición concurrente`);
    this.name = "ShipmentConcurrentModificationError";
  }
}

export function createShipmentRepository(db: PrismaClient): ShipmentRepository {
  /** MOVO-174: ids de las contrapartes (en cualquier rol) de los envíos ENTREGADOS de `userId`. */
  async function fulfilledCounterpartyIds(userId: string): Promise<Set<string>> {
    const rows = await db.shipment.findMany({
      where: {
        status: { in: [...FULFILLED_SHIPMENT_STATUSES] },
        OR: [{ senderId: userId }, { receiverId: userId }, { carrierId: userId }],
      },
      select: { senderId: true, receiverId: true, carrierId: true },
    });
    const ids = new Set<string>();
    for (const row of rows) {
      for (const id of [row.senderId, row.receiverId, row.carrierId]) {
        if (id && id !== userId) {
          ids.add(id);
        }
      }
    }
    return ids;
  }

  return {
    async claimCarrierWithdrawal(id, carrierId, from, penaltyArs) {
      const { count } = await db.shipment.updateMany({
        where: { id, carrierId, status: from, carrierWithdrawalPending: false },
        data: { carrierWithdrawalPending: true, carrierWithdrawalPenaltyArs: new Prisma.Decimal(penaltyArs) },
      });
      return count === 1;
    },

    async releaseCarrierWithdrawalClaim(id, carrierId) {
      await db.shipment.updateMany({
        where: { id, carrierId, carrierWithdrawalPending: true },
        data: { carrierWithdrawalPending: false, carrierWithdrawalPenaltyArs: null },
      });
    },

    async listPendingCarrierWithdrawals(limit, afterId) {
      const rows = await db.shipment.findMany({
        where: { carrierWithdrawalPending: true, ...(afterId && { id: { gt: afterId } }) },
        orderBy: { id: "asc" },
        take: limit,
      });
      return rows.map(mapShipment);
    },

    async updatePaymentMethod(id, senderId, paymentMethod, allowedStatuses) {
      // MOVO-37: lock exclusivo antes de mirar las ofertas (statement aparte, snapshot nuevo): el insert de una
      // oferta (`offer-repository#create`) toma el lock compartido, así que no puede colarse una oferta sin que este
      // cambio la vea ni al revés.
      const count = await db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM shipments.shipments WHERE id = ${id}::uuid FOR UPDATE`;
        const { count: updated } = await tx.shipment.updateMany({
          where: { id, senderId, status: { in: [...allowedStatuses] }, offers: { none: {} } },
          data: { paymentMethod },
        });
        return updated;
      });
      return count === 0 ? null : this.findById(id);
    },

    async create(input: CreateShipmentInput): Promise<Shipment> {
      const row = await db.$transaction(async (tx) => {
        const created = await tx.shipment.create({
          data: {
            senderId: input.senderId,
            receiverId: input.receiverId,
            packageType: input.packageType,
            weightKg: input.weightKg,
            lengthCm: input.lengthCm,
            widthCm: input.widthCm,
            heightCm: input.heightCm,
            oversized: input.oversized ?? false,
            description: input.description,
            urgent: input.urgent ?? false,
            pickupAddress: input.pickupAddress,
            pickupLat: input.pickupLat,
            pickupLng: input.pickupLng,
            pickupCity: input.pickupCity ?? null,
            deliveryAddress: input.deliveryAddress,
            deliveryLat: input.deliveryLat,
            deliveryLng: input.deliveryLng,
            deliveryCity: input.deliveryCity ?? null,
            pickupDate: input.pickupDate,
            pickupTimeWindowStart: input.pickupTimeWindowStart,
            pickupTimeWindowEnd: input.pickupTimeWindowEnd,
            suggestedPriceArs: input.suggestedPriceArs,
            calculationMethod: input.calculationMethod,
            highDemand: input.highDemand,
            distanceKm: input.distanceKm ?? null,
            ...(input.quoteBreakdown ? { quoteBreakdown: input.quoteBreakdown as unknown as Prisma.InputJsonValue } : {}),
            demandPublishedShipments: input.demandPublishedShipments ?? null,
            demandAvailableCarriers: input.demandAvailableCarriers ?? null,
            paymentMethod: input.paymentMethod ?? PaymentMethod.CARD,
            receiverConfirmationDeadline: input.receiverConfirmationDeadline ?? null,
            status: INITIAL_SHIPMENT_STATUS,
            lastStatusChangedAt: new Date(),
          },
        });

        await tx.shipmentEvent.create({
          data: {
            shipmentId: created.id,
            fromStatus: null,
            toStatus: INITIAL_SHIPMENT_STATUS,
            actorId: input.senderId,
            reason: null,
          },
        });

        return created;
      });

      return mapShipment(row);
    },

    async recordDisplayNames(entries) {
      const unique = new Map<string, string>();
      for (const { userId, name } of entries) {
        const trimmed = name?.trim();
        if (trimmed) unique.set(userId, trimmed);
      }
      await Promise.all(
        [...unique].map(([userId, name]) =>
          db.userDisplayName.upsert({
            where: { userId },
            create: { userId, name },
            update: { name },
          }),
        ),
      );
    },

    async findPaymentSimulation(id: string): Promise<PaymentSimulation | null> {
      const row = await db.shipment.findUnique({
        where: { id },
        select: { paymentSimulated: true, status: true, carrierId: true },
      });
      if (!row) return null;
      return {
        simulated: row.paymentSimulated,
        status: parseShipmentStatus(row.status, "status"),
        carrierId: row.carrierId,
      };
    },

    async findById(id: string): Promise<Shipment | null> {
      const row = await db.shipment.findUnique({ where: { id }, include: LAST_REJECTION_INCLUDE });
      return row ? mapShipmentWithLastRejection(row) : null;
    },

    async findByIdWithRow(id: string): Promise<{ shipment: Shipment; row: ShipmentRow } | null> {
      const row = await db.shipment.findUnique({ where: { id }, include: LAST_REJECTION_INCLUDE });
      return row ? { shipment: mapShipmentWithLastRejection(row), row } : null;
    },

    async listDeliveredAwaitingSettlement(
      deliveredBefore: Date,
      limit: number,
      after?: SettlementCursor
    ): Promise<Shipment[]> {
      const rows = await db.shipment.findMany({
        where: {
          status: ShipmentStatus.DELIVERED,
          carrierId: { not: null },
          deliveredAt: { lt: deliveredBefore },
          ...(after
            ? {
                OR: [
                  { deliveredAt: { gt: after.deliveredAt } },
                  { deliveredAt: after.deliveredAt, id: { gt: after.id } },
                ],
              }
            : {}),
        },
        orderBy: [{ deliveredAt: "asc" }, { id: "asc" }],
        take: limit,
      });
      return rows.map(mapShipment);
    },

    async listCancelledAwaitingPenalty(cancelledBefore, limit, after) {
      const rows = await db.shipment.findMany({
        where: {
          status: ShipmentStatus.CANCELLED,
          cancellationPenaltyStatus: "pending",
          lastStatusChangedAt: { lt: cancelledBefore },
          ...(after
            ? {
                OR: [
                  { lastStatusChangedAt: { gt: after.cancelledAt } },
                  { lastStatusChangedAt: after.cancelledAt, id: { gt: after.id } },
                ],
              }
            : {}),
        },
        orderBy: [{ lastStatusChangedAt: "asc" }, { id: "asc" }],
        take: limit,
      });
      return rows.map(mapShipment);
    },

    async resolveCancellationPenalty(id, to) {
      const { count } = await db.shipment.updateMany({
        where: { id, cancellationPenaltyStatus: "pending" },
        data: { cancellationPenaltyStatus: to },
      });
      return count === 1;
    },

    async findPendingWithdrawalPenalty(offerId) {
      const row = await db.offer.findFirst({
        where: { id: offerId, withdrawalPenaltyStatus: "pending" },
        select: WITHDRAWAL_PENALTY_SELECT,
      });
      return row ? mapWithdrawalPenalty(row) : null;
    },

    async listPendingWithdrawalPenalties(withdrawnBefore, limit, after) {
      const rows = await db.offer.findMany({
        where: {
          withdrawalPenaltyStatus: "pending",
          carrierWithdrawnAt: { lt: withdrawnBefore },
          ...(after
            ? {
                OR: [
                  { carrierWithdrawnAt: { gt: after.withdrawnAt } },
                  { carrierWithdrawnAt: after.withdrawnAt, id: { gt: after.offerId } },
                ],
              }
            : {}),
        },
        orderBy: [{ carrierWithdrawnAt: "asc" }, { id: "asc" }],
        take: limit,
        select: WITHDRAWAL_PENALTY_SELECT,
      });
      return rows.map(mapWithdrawalPenalty);
    },

    async resolveWithdrawalPenalty(offerId) {
      const { count } = await db.offer.updateMany({
        where: { id: offerId, withdrawalPenaltyStatus: "pending" },
        data: { withdrawalPenaltyStatus: "debt" },
      });
      return count === 1;
    },

    async updateStatus(
      id: string,
      to: ShipmentStatus,
      actorId: string | null,
      reason?: string,
      options: UpdateStatusOptions = {}
    ): Promise<Shipment> {
      // Esta lectura ya NO es la fuente de verdad de la carrera (MOVO-118) —
      // solo sirve para validar la transición y la precondición de fotos
      // antes de pagar el costo de abrir una transacción. La corrección real
      // viene del `updateMany` condicionado por `status` de abajo.
      const current = await db.shipment.findUnique({ where: { id } });
      if (!current) {
        throw new ShipmentNotFoundError(id);
      }

      const from = parseShipmentStatus(current.status, "status");
      if (current.carrierWithdrawalPending && !(to === ShipmentStatus.PUBLISHED && options.carrierWithdrawal)) {
        throw new ShipmentConcurrentModificationError(id);
      }
      if (options.carrierWithdrawal && !current.carrierWithdrawalPending) {
        throw new ShipmentConcurrentModificationError(id);
      }
      // Antes de validar la arista: si el caller decidió sobre otro estado, es una carrera
      // (409 de modificación concurrente), no una transición inválida.
      if (options.expectedFrom !== undefined && options.expectedFrom !== from) {
        throw new ShipmentConcurrentModificationError(id);
      }
      // Lanza InvalidShipmentTransitionError si la transición no es válida —
      // ningún UPDATE se ejecuta si esto tira.
      transition(from, to);
      // MOVO-310: `assigned -> published` es solo la baja del transportista; sin la opción, la
      // oferta terminaría como `assignment_lapsed` y el hold quedaría sin liberar.
      if (from === ShipmentStatus.ASSIGNED && to === ShipmentStatus.PUBLISHED && !options.carrierWithdrawal) {
        throw new Error("assigned -> published requiere UpdateStatusOptions.carrierWithdrawal (MOVO-310)");
      }
      if (to === ShipmentStatus.DISPUTED && !options.dispute) {
        throw new Error("-> disputed requiere UpdateStatusOptions.dispute (MOVO-334)");
      }
      if (from === ShipmentStatus.DISPUTED && !options.resolveDispute) {
        throw new Error("disputed -> * requiere UpdateStatusOptions.resolveDispute (MOVO-337)");
      }

      // AC6 de MOVO-81: precondición de negocio sobre una transición que ya es
      // estructuralmente válida — publicar exige evidencia mínima del paquete. Vive acá
      // (la única vía de escritura de `status`, AC2 de MOVO-104) para que cualquier
      // caller futuro (MOVO-16, receptor confirma) quede cubierto sin tener que
      // reimplementar el chequeo.
      if (to === ShipmentStatus.PUBLISHED) {
        const creationPhotoCount = await db.shipmentPhoto.count({
          where: { shipmentId: id, stage: PhotoStage.creation },
        });
        if (creationPhotoCount < MIN_CREATION_PHOTOS_TO_PUBLISH) {
          throw new InsufficientCreationPhotosError(id, creationPhotoCount);
        }
      }

      const now = new Date();
      // MOVO-337: un envío que sale de `in_transit` por la resolución de una disputa a favor del transportista pasa a
      // `completed` sin haber tenido el handshake de entrega: la resolución es su momento de entrega (ancla de la
      // ventana de calificación).
      const deliveredAt =
        to === ShipmentStatus.DELIVERED || (to === ShipmentStatus.COMPLETED && options.resolveDispute && !current.deliveredAt)
          ? now
          : current.deliveredAt;
      const receiverRedesignationDeadline =
        options.receiverRedesignationDeadline ?? current.receiverRedesignationDeadline;

      // MOVO-258 (D3): al volver a `published` desde una asignación fallida (MOVO-210), se
      // restaura la ventana que pidió el emisor -- `acceptOffer` la había pisado con la
      // acordada con el transportista que perdió la asignación. Sin originales (envíos
      // anteriores a la columna, o nunca aceptados) no se toca nada.
      const restoredWindow =
        to === ShipmentStatus.PUBLISHED && current.originalPickupDate !== null
          ? {
              pickupDate: current.originalPickupDate,
              pickupTimeWindowStart: current.originalPickupTimeWindowStart ?? current.pickupTimeWindowStart,
              pickupTimeWindowEnd: current.originalPickupTimeWindowEnd ?? current.pickupTimeWindowEnd,
              originalPickupDate: null,
              originalPickupTimeWindowStart: null,
              originalPickupTimeWindowEnd: null,
            }
          : {};

      // MOVO-210: la asignación no prosperó (el emisor no pagó a tiempo, o se perdió el hold)
      // y el envío vuelve a la cola: se desasigna al transportista y se cierra la oferta
      // aceptada en la misma transacción. Sin esto el envío quedaba `published` con un
      // `carrierId` y un precio acordado de una asignación que ya no existe.
      // MOVO-310: lo mismo cuando el transportista se baja, también desde `assigned`.
      const revertsAssignment =
        to === ShipmentStatus.PUBLISHED &&
        (from === ShipmentStatus.ASSIGNMENT_PENDING ||
          from === ShipmentStatus.ASSIGNED_UNFUNDED ||
          from === ShipmentStatus.ASSIGNED);
      const clearedAssignment = revertsAssignment
        ? {
            carrierId: null,
            agreedPriceArs: null,
            estimatedDeliveryDate: null,
            estimatedDeliveryTimeWindowStart: null,
            estimatedDeliveryTimeWindowEnd: null,
          }
        : {};

      // MOVO-307: la penalidad se persiste junto con la cancelación y también va en la fila
      // reconstruida al final, así `updateStatus` devuelve lo mismo que quedó en la DB.
      const cancellationPenalty =
        to === ShipmentStatus.CANCELLED && options.cancellationPenaltyArs !== undefined
          ? {
              cancellationPenaltyArs: new Prisma.Decimal(options.cancellationPenaltyArs),
              cancellationPenaltyStatus: "pending" as const,
            }
          : {};

      // Viajes que quedaron sin paquetes y se cerraron en esta misma transacción: se informan con el evento.
      let expiredTripIds: string[] = [];
      let completedTripIds: string[] = [];
      const row = await db.$transaction(async (tx) => {
        // MOVO-118: compare-and-swap, mismo patrón que
        // `offer-repository.ts#acceptOffer` (MOVO-102/AC9). El WHERE
        // condiciona por `status: from` (el valor leído más arriba) — bajo
        // READ COMMITTED, el UPDATE toma el lock de fila y, si otra
        // transición concurrente ya commiteó un cambio de status distinto,
        // EvalPlanQual hace que este WHERE deje de matchear y `count` da 0.
        const updated = await tx.shipment.updateMany({
          where: {
            id,
            status: from,
            carrierWithdrawalPending: options.carrierWithdrawal ? true : false,
            ...(options.expectedCarrierId !== undefined && { carrierId: options.expectedCarrierId }),
            ...(options.expectedAgreedPriceArs !== undefined && { agreedPriceArs: options.expectedAgreedPriceArs }),
          },
          data: {
            status: to,
            carrierWithdrawalPending: false,
            carrierWithdrawalPenaltyArs: null,
            lastStatusChangedAt: now,
            deliveredAt,
            receiverRedesignationDeadline,
            ...restoredWindow,
            ...clearedAssignment,
            ...cancellationPenalty,
            ...(to === ShipmentStatus.ASSIGNED && { paymentSimulated: options.paymentSimulated === true }),
          },
        });

        if (updated.count === 0) {
          throw new ShipmentConcurrentModificationError(id);
        }

        await tx.shipmentEvent.create({
          data: {
            shipmentId: id,
            fromStatus: from,
            toStatus: to,
            actorId,
            assignmentCarrierId: revertsAssignment ? current.carrierId : null,
            reason: reason ?? null,
            attribution: options.pickupMiss?.attribution ?? null,
            ...(options.adminActor && { kind: options.adminActor.kind, actorName: options.adminActor.name }),
            ...(options.sanctionWithdrawal && { sanctionWithdrawal: true }),
          },
        });

        // El envío suelta su viaje cuando se cancela o cuando el transportista se baja: se anotan
        // los viajes de la oferta aceptada antes de cerrarla, para expirar al final los que se
        // queden `active` sin paquetes (ver `expireEmptyActiveTrips`).
        // Una disputa o un cierre desde el panel no sueltan el viaje, pero pueden terminar su
        // último paquete: esos viajes se completan al final (ver `completeFinishedActiveTrips`).
        const finishesTrip = to === ShipmentStatus.DISPUTED || to === ShipmentStatus.COMPLETED;
        const acceptedTripIds =
          to === ShipmentStatus.CANCELLED || revertsAssignment || finishesTrip
            ? (
                await tx.offer.findMany({
                  where: { shipmentId: id, status: OfferStatus.ACCEPTED },
                  select: { tripId: true },
                })
              )
                .map((offer) => offer.tripId)
                .filter((tripId): tripId is string => tripId !== null)
            : [];
        const releasedTripIds = finishesTrip ? [] : acceptedTripIds;

        // MOVO-334: el expediente nace con la transición. El índice único parcial
        // (`disputes_shipment_open_key`) es la red de seguridad de "una abierta por envío".
        if (options.dispute) {
          const dispute = options.dispute;
          await tx.dispute.create({
            data: {
              ...(dispute.id !== undefined && { id: dispute.id }),
              shipmentId: id,
              openedBy: dispute.openedBy,
              openedByRole: dispute.openedByRole,
              reason: dispute.reason,
              description: dispute.description,
              photos: { create: (dispute.photoKeys ?? []).map((s3Key) => ({ s3Key })) },
            },
          });
        }

        // MOVO-337: la disputa pasa de `resolving` a `resolved` junto con el envío. Compare-and-swap: si otra
        // resolución ya la cerró (o nunca llegó a `resolving`) la transición se descarta entera.
        if (options.resolveDispute) {
          const closed = await tx.dispute.updateMany({
            where: { id: options.resolveDispute.id, shipmentId: id, status: DisputeStatus.RESOLVING },
            data: { status: DisputeStatus.RESOLVED, resolvedAt: now },
          });
          if (closed.count === 0) {
            throw new ShipmentConcurrentModificationError(id);
          }
        }

        // MOVO-210: la asignación no prosperó. La oferta ganadora no fue rechazada por el emisor,
        // fue aceptada y no llegó a cerrarse: pasa a `assignment_lapsed`. Las demás ofertas NO
        // se tocan acá porque nunca se cerraron (solo se cierran al confirmar el hold, abajo):
        // siguen `pending`, así que el envío vuelve a `published` con sus ofertas vivas.
        // MOVO-310: si fue el transportista quien se bajó, la oferta pasa a `carrier_withdrawn` con
        // su penalidad `pending` (si hay): queda registrada antes de llamar a payments, así no se
        // pierde aunque el proceso se caiga. Desde `assigned` las demás ya estaban `superseded`.
        if (revertsAssignment) {
          const withdrawal = options.carrierWithdrawal;
          const offerTo = withdrawal ? OfferStatus.CARRIER_WITHDRAWN : OfferStatus.ASSIGNMENT_LAPSED;
          offerTransition(OfferStatus.ACCEPTED, offerTo);
          // MOVO-270: la evidencia GPS del retiro es de la asignación que se cae; la siguiente parte de cero.
          await tx.pickupEvidence.deleteMany({ where: { shipmentId: id } });
          await tx.offer.updateMany({
            where: { shipmentId: id, status: OfferStatus.ACCEPTED },
            data: {
              status: offerTo,
              ...(withdrawal && {
                carrierWithdrawnAt: now,
                ...(withdrawal.penaltyArs > 0 && {
                  withdrawalPenaltyArs: new Prisma.Decimal(withdrawal.penaltyArs),
                  withdrawalPenaltyStatus: "pending" as const,
                }),
              }),
            },
          });
        }

        // MOVO-210 (AC4): recién cuando el hold se confirma (`-> assigned`) es seguro cerrar las
        // demás ofertas, en la misma transacción que la transición. Una `pending` ya vencida por
        // fecha se deja: sigue siendo `expired` por lectura.
        if (
          to === ShipmentStatus.ASSIGNED &&
          (from === ShipmentStatus.ASSIGNMENT_PENDING || from === ShipmentStatus.ASSIGNED_UNFUNDED)
        ) {
          offerTransition(OfferStatus.PENDING, OfferStatus.SUPERSEDED);
          await tx.offer.updateMany({
            where: {
              shipmentId: id,
              status: OfferStatus.PENDING,
              OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
            },
            data: { status: OfferStatus.SUPERSEDED, respondedAt: now },
          });
        }

        // MOVO-258 (D7): cancelar un envío cierra sus ofertas en la misma transacción,
        // para que ningún camino de cancelación (emisor, barridos) las deje "vivas" en
        // "Mis ofertas". Una `pending` ya vencida por fecha no se toca: sigue siendo
        // `expired` por lectura, no corresponde reetiquetarla como cancelación.
        if (to === ShipmentStatus.CANCELLED) {
          const noShowPenaltyArs = options.pickupMiss?.carrierPenaltyArs ?? 0;
          if (options.pickupMiss?.attribution === "carrier" && noShowPenaltyArs > 0) {
            await tx.offer.updateMany({
              where: { shipmentId: id, status: OfferStatus.ACCEPTED },
              data: {
                carrierWithdrawnAt: now,
                withdrawalPenaltyArs: new Prisma.Decimal(noShowPenaltyArs),
                withdrawalPenaltyStatus: "pending",
              },
            });
          }
          // Valida contra el grafo canónico de la oferta, mismo criterio que
          // `offer-repository.ts` con el de envíos (no se enruta por su repositorio
          // para mantenerse dentro de esta transacción).
          offerTransition(OfferStatus.PENDING, OfferStatus.SHIPMENT_CANCELLED);
          offerTransition(OfferStatus.ACCEPTED, OfferStatus.SHIPMENT_CANCELLED);
          await tx.offer.updateMany({
            where: {
              shipmentId: id,
              OR: [
                { status: OfferStatus.ACCEPTED },
                { status: OfferStatus.PENDING, OR: [{ expiresAt: null }, { expiresAt: { gte: now } }] },
              ],
            },
            data: { status: OfferStatus.SHIPMENT_CANCELLED },
          });
        }

        // Feedback de TestFlight (build 17): sin esto el viaje seguía "en curso" con 0 paquetes
        // hasta la próxima corrida del barrido (`trip-expiry-sweep.ts`, que queda como red).
        if (releasedTripIds.length > 0) {
          expiredTripIds = await expireEmptyActiveTrips(tx, releasedTripIds);
        }
        if (finishesTrip && acceptedTripIds.length > 0) {
          completedTripIds = await completeFinishedActiveTrips(tx, acceptedTripIds);
        }

        // `updateMany` no devuelve la fila actualizada (a diferencia de
        // `update`) — se reconstruye a mano en vez de pagar un SELECT extra,
        // mismo criterio que `accepted` en offer-repository.ts#acceptOffer.
        return {
          ...current,
          status: to,
          carrierWithdrawalPending: false,
          carrierWithdrawalPenaltyArs: null,
          lastStatusChangedAt: now,
          deliveredAt,
          receiverRedesignationDeadline,
          ...restoredWindow,
          ...clearedAssignment,
          ...cancellationPenalty,
          updatedAt: now,
        };
      }).catch((error: unknown) => {
        // MOVO-334: el único `P2002` posible acá viene de la disputa que se crea con la transición.
        if (options.dispute && isUniqueViolation(error, "s3_key")) throw new DisputePhotoAlreadyUsedError();
        if (options.dispute && isUniqueViolation(error)) throw new DisputeAlreadyOpenError(id);
        throw error;
      });

      // MOVO-201/AC4: recién después de que la transacción confirmó -- un rollback
      // (ej. ShipmentConcurrentModificationError) no debe cerrar ningún socket.
      emitShipmentStatusChanged({
        shipmentId: id,
        to,
        ...(expiredTripIds.length > 0 ? { expiredTripIds } : {}),
        ...(completedTripIds.length > 0 ? { completedTripIds } : {}),
      });

      return mapShipmentRow(row, to === ShipmentStatus.REJECTED_BY_RECEIVER ? (reason ?? null) : null);
    },

    async redesignateReceiver(input: RedesignateReceiverInput): Promise<Shipment> {
      const from = ShipmentStatus.REJECTED_BY_RECEIVER;
      const to = ShipmentStatus.AWAITING_RECEIVER_CONFIRMATION;
      // Defensa en profundidad, mismo criterio que `handshake-repository.ts`: el grafo
      // canónico sigue siendo la fuente de verdad aunque la transición esté fija acá.
      transition(from, to);

      const now = new Date();
      const row = await db.$transaction(async (tx) => {
        const updated = await tx.shipment.updateMany({
          where: { id: input.id, status: from },
          data: {
            receiverId: input.receiverId,
            status: to,
            lastStatusChangedAt: now,
            receiverConfirmationDeadline: input.receiverConfirmationDeadline,
            receiverRedesignationDeadline: null,
          },
        });

        if (updated.count === 0) {
          throw new ShipmentConcurrentModificationError(input.id);
        }

        await tx.shipmentEvent.create({
          data: { shipmentId: input.id, fromStatus: from, toStatus: to, actorId: input.actorId, reason: null },
        });

        return tx.shipment.findUniqueOrThrow({ where: { id: input.id } });
      });

      // MOVO-201/AC4: todo escritor de `status` fuera de `updateStatus` tiene que emitir
      // el evento (el handshake se lo había salteado, ver CLAUDE.md de MOVO-201).
      emitShipmentStatusChanged({ shipmentId: input.id, to });

      return mapShipment(row);
    },

    async listEvents(shipmentId: string): Promise<ShipmentEvent[]> {
      const rows = await db.shipmentEvent.findMany({
        where: { shipmentId },
        orderBy: { createdAt: "asc" },
      });
      return rows.map(mapEvent);
    },

    async findLatestEvent(shipmentId: string): Promise<ShipmentEvent | null> {
      const row = await db.shipmentEvent.findFirst({
        where: { shipmentId },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      });
      return row ? mapEvent(row) : null;
    },

    async addPhoto(shipmentId: string, stage: PhotoStage, s3Key: string): Promise<ShipmentPhoto> {
      try {
        const row = await db.shipmentPhoto.create({
          data: { shipmentId, stage, s3Key },
        });
        return mapPhoto(row);
      } catch (error) {
        // Fix de review (PR #76, tmvergara): confirmar el mismo `s3Key` dos veces
        // (reintento del cliente) violaba antes solo la lógica de negocio -- ahora
        // choca con `shipment_photos_shipment_id_s3_key_key`. En vez de propagar el
        // conflicto, se trata como idempotente: devuelve la fila ya registrada, así el
        // conteo de AC6 nunca cuenta la misma foto dos veces.
        if (isUniquePhotoConflict(error)) {
          const existing = await db.shipmentPhoto.findFirst({ where: { shipmentId, s3Key } });
          if (existing) {
            return mapPhoto(existing);
          }
        }
        throw error;
      }
    },

    async listPhotos(shipmentId: string): Promise<ShipmentPhoto[]> {
      const rows = await db.shipmentPhoto.findMany({
        where: { shipmentId },
        orderBy: { createdAt: "asc" },
      });
      return rows.map(mapPhoto);
    },

    async existsPhotoByS3Key(s3Key: string): Promise<boolean> {
      // MOVO-334: las fotos de una disputa comparten el tracking de pendientes con las del envío.
      const [photo, disputePhoto] = await Promise.all([
        db.shipmentPhoto.findFirst({ where: { s3Key }, select: { id: true } }),
        db.disputePhoto.findFirst({ where: { s3Key }, select: { id: true } }),
      ]);
      return photo !== null || disputePhoto !== null;
    },

    async countPhotosByStage(shipmentId: string, stage: PhotoStage): Promise<number> {
      return db.shipmentPhoto.count({ where: { shipmentId, stage } });
    },

    async listByUser(
      userId: string,
      page: number,
      limit: number,
      statuses?: readonly ShipmentStatus[],
      filters?: { withPendingOffers?: boolean }
    ): Promise<{ items: Shipment[]; total: number }> {
      const where: Prisma.ShipmentWhereInput = {
        ...(filters?.withPendingOffers
          ? {
              senderId: userId,
              offers: {
                some: {
                  status: OfferStatus.PENDING,
                  OR: [{ expiresAt: null }, { expiresAt: { gte: new Date() } }],
                },
              },
            }
          : {
              OR: [
                { senderId: userId },
                { receiverId: userId },
                // MOVO-275: el envío sigue en la lista de quien le pasó la recepción a
                // otra persona (badge "Transferido", detalle en solo lectura).
                { receiverTransfers: { some: { requestedBy: userId, status: "completed" } } },
              ],
            }),
        ...(statuses && statuses.length > 0 ? { status: { in: [...statuses] } } : {}),
      };
      const [rows, total] = await Promise.all([
        db.shipment.findMany({
          where,
          include: LAST_REJECTION_INCLUDE,
          orderBy: { createdAt: "desc" },
          skip: (page - 1) * limit,
          take: limit,
        }),
        db.shipment.count({ where }),
      ]);
      return { items: rows.map(mapShipmentWithLastRejection), total };
    },

    async countPublishedNearPickup(params: { lat: number; lng: number; radiusKm: number }): Promise<number> {
      // Mismo patrón que `listAvailable`: el bounding box acota por el índice
      // `shipments_status_pickup_lat_lng_idx` y el Haversine afina el círculo.
      const box = boundingBox(params.lat, params.lng, params.radiusKm);
      const distance = haversinePointToColumnKm(params.lat, params.lng, Prisma.sql`pickup_lat`, Prisma.sql`pickup_lng`);
      const rows = await db.$queryRaw<{ count: bigint }[]>`
        SELECT COUNT(*)::bigint AS count
        FROM shipments.shipments
        WHERE status = 'published'
          AND pickup_lat BETWEEN ${box.latMin} AND ${box.latMax}
          AND pickup_lng BETWEEN ${box.lngMin} AND ${box.lngMax}
          AND ${distance} <= ${params.radiusKm}
      `;
      return Number(rows[0]?.count ?? 0);
    },

    async listAvailable(params: {
      originLat: number;
      originLng: number;
      destinationLat?: number;
      destinationLng?: number;
      radiusKm: number;
      maxDistanceKm?: number;
      pickupDate?: Date;
      excludeUserId: string;
      excludePartyIds?: string[];
      page: number;
      limit: number;
    }): Promise<{ items: AvailableShipment[]; total: number }> {
      const hasDestination = params.destinationLat !== undefined && params.destinationLng !== undefined;

      // MOVO-142 (fix, corredor de MOVO-50): sin destino, círculo alrededor del origen
      // (AC1 original, "cerca mío"). Con destino, el MISMO rectángulo-corredor para
      // pickup_lat/lng y delivery_lat/lng -- los dos extremos del envío se miden contra
      // el trayecto completo, no cada uno contra un punto distinto (ver
      // `corridorBoundingBox`/`haversineSegmentDistanceKm`).
      const pickupBox = hasDestination
        ? corridorBoundingBox(params.originLat, params.originLng, params.destinationLat!, params.destinationLng!, params.radiusKm)
        : boundingBox(params.originLat, params.originLng, params.radiusKm);
      const deliveryBox = hasDestination ? pickupBox : null;
      const where = availableShipmentsWhereSql({
        callerId: params.excludeUserId,
        pickupBox,
        deliveryBox,
        pickupDate: params.pickupDate ?? null,
        excludePartyIds: params.excludePartyIds ?? [],
      });

      // Sin destino: Haversine punto-a-punto contra el origen (círculo). Con destino:
      // distancia perpendicular al segmento origen→destino (corredor) -- ver el
      // comentario de `haversineSegmentDistanceKm` sobre por qué esto reemplazó al AND
      // de dos círculos independientes.
      const pickupDistance = hasDestination
        ? haversineSegmentDistanceKm(params.originLat, params.originLng, params.destinationLat!, params.destinationLng!, Prisma.sql`pickup_lat`, Prisma.sql`pickup_lng`)
        : haversinePointToColumnKm(params.originLat, params.originLng, Prisma.sql`pickup_lat`, Prisma.sql`pickup_lng`);
      // Sin destino, `delivery_distance_km` es NULL -- no hay nada contra qué medir la
      // entrega (AC1 original: el caller no tiene un viaje planificado, solo quiere ver
      // envíos cerca de donde está). `NULL::float8` explícito para que el tipo de
      // columna sea consistente entre las dos ramas del `UNION` implícito de Postgres
      // al resolver el tipo de la expresión.
      const deliveryDistance = hasDestination
        ? haversineSegmentDistanceKm(params.originLat, params.originLng, params.destinationLat!, params.destinationLng!, Prisma.sql`delivery_lat`, Prisma.sql`delivery_lng`)
        : Prisma.sql`NULL::float8`;
      const shipmentDistance = haversineColumnToColumnKm(Prisma.sql`pickup_lat`, Prisma.sql`pickup_lng`, Prisma.sql`delivery_lat`, Prisma.sql`delivery_lng`);

      // AC (refinamiento): tope opcional sobre la distancia PROPIA del envío
      // (pickup→delivery), sin relación con el trayecto del caller -- sin default, si
      // no se manda no filtra por esto.
      const maxDistanceFilter =
        params.maxDistanceKm !== undefined ? Prisma.sql`AND shipment_distance_km <= ${params.maxDistanceKm}` : Prisma.empty;
      // El AND del lado de la entrega solo aplica si el caller mandó destino.
      const deliveryDistanceFilter = hasDestination ? Prisma.sql`AND delivery_distance_km <= ${params.radiusKm}` : Prisma.empty;

      const skip = (params.page - 1) * params.limit;

      // Dos queries separadas (no `COUNT(*) OVER()`) para que `total` sea siempre
      // exacto incluso con una página vacía (un OFFSET más allá del último resultado
      // no debe perder el conteo real) -- mismo contrato que `listByUser`.
      const [rows, countRows] = await Promise.all([
        db.$queryRaw<AvailableShipmentRow[]>`
          WITH candidates AS (
            SELECT
              id, package_type, weight_kg, length_cm, width_cm, height_cm, oversized, description,
              urgent, pickup_address, pickup_lat, pickup_lng, delivery_address,
              delivery_lat, delivery_lng, pickup_date, pickup_time_window_start,
              pickup_time_window_end, suggested_price_ars, calculation_method, status,
              payment_method::text AS payment_method, created_at,
              ${pickupDistance} AS pickup_distance_km,
              ${deliveryDistance} AS delivery_distance_km,
              ${shipmentDistance} AS shipment_distance_km
            FROM shipments.shipments
            WHERE ${where}
          )
          SELECT *, (pickup_distance_km + COALESCE(delivery_distance_km, 0)) AS distance_km
          FROM candidates
          WHERE pickup_distance_km <= ${params.radiusKm}
            ${deliveryDistanceFilter}
            ${maxDistanceFilter}
          ORDER BY distance_km ASC
          LIMIT ${params.limit} OFFSET ${skip}
        `,
        db.$queryRaw<{ count: bigint }[]>`
          WITH candidates AS (
            SELECT
              ${pickupDistance} AS pickup_distance_km,
              ${deliveryDistance} AS delivery_distance_km,
              ${shipmentDistance} AS shipment_distance_km
            FROM shipments.shipments
            WHERE ${where}
          )
          SELECT COUNT(*)::bigint AS count
          FROM candidates
          WHERE pickup_distance_km <= ${params.radiusKm}
            ${deliveryDistanceFilter}
            ${maxDistanceFilter}
        `,
      ]);

      return { items: rows.map(mapAvailableShipmentRow), total: Number(countRows[0]?.count ?? 0) };
    },

    async findExpiredAwaitingConfirmation(deadline: Date, limit: number): Promise<Shipment[]> {
      const rows = await db.shipment.findMany({
        where: {
          status: ShipmentStatus.AWAITING_RECEIVER_CONFIRMATION,
          receiverConfirmationDeadline: {
            lte: deadline,
          },
        },
        take: limit,
        orderBy: { receiverConfirmationDeadline: "asc" },
      });
      return rows.map(mapShipment);
    },

    async findExpiredRejected(now: Date, limit: number): Promise<Shipment[]> {
      const rows = await db.shipment.findMany({
        where: {
          status: ShipmentStatus.REJECTED_BY_RECEIVER,
          OR: [{ receiverRedesignationDeadline: null }, { receiverRedesignationDeadline: { lte: now } }],
        },
        take: limit,
        orderBy: { receiverRedesignationDeadline: { sort: "asc", nulls: "first" } },
      });
      return rows.map(mapShipment);
    },

    async findPotentiallyExpiredPublished(limit: number, afterId?: string): Promise<Shipment[]> {
      const rows = await db.shipment.findMany({
        where: {
          status: ShipmentStatus.PUBLISHED,
          // Un envío con retiro posterior a hoy (Argentina) no puede haber vencido.
          pickupDate: { lte: toArgentinaCalendarDate(new Date()) },
        },
        take: limit,
        orderBy: [{ pickupDate: "asc" }, { pickupTimeWindowEnd: "asc" }, { id: "asc" }],
        ...(afterId ? { cursor: { id: afterId }, skip: 1 } : {}),
      });
      return rows.map(mapShipment);
    },

    async findPotentiallyPickupMissed(limit: number): Promise<Shipment[]> {
      const rows = await db.shipment.findMany({
        where: {
          status: {
            in: [ShipmentStatus.ASSIGNMENT_PENDING, ShipmentStatus.ASSIGNED_UNFUNDED, ShipmentStatus.ASSIGNED],
          },
        },
        take: limit,
        orderBy: [{ pickupDate: "asc" }, { pickupTimeWindowEnd: "asc" }],
      });
      return rows.map(mapShipment);
    },

    async findInTransitUnflagged(
      limit: number,
      options: { now?: Date; fallbackHours?: number } = {}
    ): Promise<Shipment[]> {
      const now = options.now ?? new Date();
      // Sin `fallbackHours` no se puede acotar el caso "sin entrega estimada": no se prefiltra.
      const withoutEstimateCutoff =
        options.fallbackHours === undefined
          ? undefined
          : new Date(now.getTime() - options.fallbackHours * 60 * 60 * 1000);
      const rows = await db.shipment.findMany({
        where: {
          status: ShipmentStatus.IN_TRANSIT,
          transitAnomalyFlaggedAt: null,
          ...(withoutEstimateCutoff && {
            OR: [
              // El umbral es siempre >= la entrega estimada (cierre de la franja, >= 00:00 AR
              // de ese día): si ese día todavía no empezó, no puede ser anómalo.
              { estimatedDeliveryDate: { lte: toArgentinaCalendarDate(now) } },
              {
                estimatedDeliveryDate: null,
                OR: [
                  { lastStatusChangedAt: { lte: withoutEstimateCutoff } },
                  // Sin `lastStatusChangedAt` el service usa `updatedAt` como inicio del tránsito.
                  { lastStatusChangedAt: null, updatedAt: { lte: withoutEstimateCutoff } },
                ],
              },
            ],
          }),
        },
        take: limit,
        orderBy: { lastStatusChangedAt: "asc" },
      });
      return rows.map(mapShipment);
    },

    async findByStatus(status: ShipmentStatus, limit: number, afterId?: string): Promise<Shipment[]> {
      const rows = await db.shipment.findMany({
        where: { status, ...(afterId ? { id: { gt: afterId } } : {}) },
        orderBy: { id: "asc" },
        take: limit,
      });
      return rows.map(mapShipment);
    },

    async extendFundingDeadline(id: string, until: Date, expectedExtensions: number): Promise<boolean> {
      const result = await db.shipment.updateMany({
        where: { id, status: ShipmentStatus.ASSIGNMENT_PENDING, fundingDeadlineExtensions: expectedExtensions },
        data: { fundingDeadlineExtendedUntil: until, fundingDeadlineExtensions: expectedExtensions + 1 },
      });
      return result.count > 0;
    },

    async flagTransitAnomaly(id: string, now: Date = new Date()): Promise<boolean> {
      const result = await db.shipment.updateMany({
        where: { id, status: ShipmentStatus.IN_TRANSIT, transitAnomalyFlaggedAt: null },
        data: { transitAnomalyFlaggedAt: now },
      });
      return result.count > 0;
    },

    async findFlaggedInTransitUnwarned(limit: number, flaggedBefore: Date): Promise<Shipment[]> {
      const rows = await db.shipment.findMany({
        where: {
          status: ShipmentStatus.IN_TRANSIT,
          transitAnomalyFlaggedAt: { lte: flaggedBefore },
          transitAnomalyWarnedAt: null,
        },
        take: limit,
        orderBy: { transitAnomalyFlaggedAt: "asc" },
      });
      return rows.map(mapShipment);
    },

    async markTransitAnomalyWarned(id: string, now: Date = new Date()): Promise<boolean> {
      const result = await db.shipment.updateMany({
        where: { id, status: ShipmentStatus.IN_TRANSIT, transitAnomalyWarnedAt: null },
        data: { transitAnomalyWarnedAt: now },
      });
      return result.count > 0;
    },

    async findFlaggedInTransitBefore(limit: number, flaggedBefore: Date, warnedBefore: Date): Promise<Shipment[]> {
      const rows = await db.shipment.findMany({
        where: {
          status: ShipmentStatus.IN_TRANSIT,
          transitAnomalyFlaggedAt: { lte: flaggedBefore },
          transitAnomalyWarnedAt: { lte: warnedBefore },
        },
        take: limit,
        orderBy: { transitAnomalyFlaggedAt: "asc" },
      });
      return rows.map(mapShipment);
    },

    async hasOpenDisputeAsCarrier(carrierId: string): Promise<boolean> {
      return (await this.findOpenDisputeIdAsCarrier(carrierId)) !== null;
    },

    async findClosedByDisputeIds(ids: readonly string[]): Promise<Set<string>> {
      if (ids.length === 0) return new Set();
      const rows = await db.shipment.findMany({
        where: {
          id: { in: [...ids] },
          status: ShipmentStatus.COMPLETED,
          events: { some: { fromStatus: ShipmentStatus.DISPUTED, toStatus: ShipmentStatus.COMPLETED } },
          NOT: { events: { some: { toStatus: ShipmentStatus.DELIVERED } } },
        },
        select: { id: true },
      });
      return new Set(rows.map((row) => row.id));
    },

    async findOpenDisputeIdAsCarrier(carrierId: string): Promise<string | null> {
      // MOVO-334: lee de la entidad. Cualquier disputa abierta del transportista lo bloquea, sea
      // de sistema o de una parte, salvo el no-retiro: no tuvo la custodia (DD-052).
      const dispute = await db.dispute.findFirst({
        where: {
          // `resolving` (MOVO-337): la plata todavía no se movió, así que sigue bloqueado hasta `resolved` (AC9).
          status: { in: [DisputeStatus.OPEN, DisputeStatus.RESOLVING] },
          reason: { not: DisputeReason.PICKUP_NO_SHOW },
          shipment: { carrierId },
        },
        orderBy: { openedAt: "asc" },
        select: { id: true },
      });
      return dispute?.id ?? null;
    },

    async findAcceptedOfferTrip(shipmentId: string) {
      const offer = await db.offer.findFirst({
        where: { shipmentId, status: OfferStatus.ACCEPTED },
        select: { id: true, trip: { select: { id: true, status: true, startedAt: true } } },
      });
      if (!offer) return null;
      return {
        offerId: offer.id,
        trip: offer.trip ? { id: offer.trip.id, status: offer.trip.status as TripStatus, startedAt: offer.trip.startedAt } : null,
      };
    },

    /** MOVO-275: marca (una sola vez) que la entrega empezó. Idempotente. */
    async markDeliveryHandshakeStarted(id: string): Promise<void> {
      await db.shipment.updateMany({
        where: { id, deliveryHandshakeStartedAt: null },
        data: { deliveryHandshakeStartedAt: new Date() },
      });
    },

    async hasDeliveryHandshakeStarted(id: string): Promise<boolean> {
      const row = await db.shipment.findUnique({ where: { id }, select: { deliveryHandshakeStartedAt: true } });
      return row?.deliveryHandshakeStartedAt != null;
    },

    async hasActiveShipmentsForUser(userId: string): Promise<{ hasActiveDispute: boolean; hasActiveShipments: boolean }> {
      const rows = await db.shipment.findMany({
        where: {
          OR: [{ senderId: userId }, { receiverId: userId }, { carrierId: userId }],
          status: {
            // MOVO-208: `completed` es tan "no activo" como `delivered` (es su
            // consecuencia posterior, nunca un estado alternativo) -- sin esto, un
            // envío `completed` bloquearía la baja de cuenta para siempre en cuanto
            // MOVO-212 empiece a moverlos ahí. `assigned_unfunded` sigue contando
            // como activo por default (no está en esta lista): tiene transportista
            // comprometido aunque el hold todavía no exista.
            notIn: [ShipmentStatus.DELIVERED, ShipmentStatus.COMPLETED, ShipmentStatus.CANCELLED],
          },
        },
        select: { status: true, senderId: true },
      });
      // MOVO-253: un `rejected_by_receiver` ya no es terminal, pero solo cuenta como
      // activo para el emisor (todavía puede elegir otro receptor o cancelar). Mientras
      // dura el rechazo `receiverId` sigue siendo quien rechazó, y eso no debe
      // bloquearle la baja. No se mira el plazo: si venció, el barrido lo cierra en
      // a lo sumo un intervalo.
      const active = rows.filter(
        (r) => r.status !== ShipmentStatus.REJECTED_BY_RECEIVER || r.senderId === userId
      );
      return {
        hasActiveDispute: active.some((r) => r.status === ShipmentStatus.DISPUTED),
        hasActiveShipments: active.some((r) => r.status !== ShipmentStatus.DISPUTED),
      };
    },

    async countCompletedTransactions(userId: string): Promise<{ asSender: number; asCarrier: number }> {
      // MOVO-208: `completed` cuenta igual que `delivered` -- es su consecuencia
      // posterior (entregado Y pagado), no un resultado distinto de "transacción
      // completada" a los efectos de reputación.
      const [asSender, asCarrier] = await Promise.all([
        db.shipment.count({ where: { senderId: userId, status: { in: [...FULFILLED_SHIPMENT_STATUSES] } } }),
        db.shipment.count({ where: { carrierId: userId, status: { in: [...FULFILLED_SHIPMENT_STATUSES] } } }),
      ]);
      return { asSender, asCarrier };
    },

    async countDeliveredAsCarrierByIds(carrierIds: string[]): Promise<Map<string, number>> {
      const map = new Map<string, number>();
      if (carrierIds.length === 0) {
        return map;
      }
      // MOVO-208: mismo criterio que countCompletedTransactions -- completed no debe
      // dejar de contar para el desempate de ranking (MOVO-188) solo porque el pago ya
      // se liberó.
      const rows = await db.shipment.groupBy({
        by: ["carrierId"],
        where: { carrierId: { in: carrierIds }, status: { in: [...FULFILLED_SHIPMENT_STATUSES] } },
        _count: { _all: true },
      });
      for (const row of rows) {
        if (row.carrierId) {
          map.set(row.carrierId, row._count._all);
        }
      }
      return map;
    },

    async getUsageStatsByRole(userId: string) {
      const [cancelledAsSender, cancelledAsCarrier, avgAsSender, avgAsCarrier] = await Promise.all([
        db.shipment.count({ where: { senderId: userId, status: ShipmentStatus.CANCELLED } }),
        db.shipment.count({ where: { carrierId: userId, status: ShipmentStatus.CANCELLED } }),
        db.shipment.aggregate({ where: { senderId: userId }, _avg: { weightKg: true } }),
        db.shipment.aggregate({ where: { carrierId: userId }, _avg: { weightKg: true } }),
      ]);
      return {
        asSender: {
          cancelled: cancelledAsSender,
          avgPackageWeightKg: avgAsSender._avg.weightKg ? avgAsSender._avg.weightKg.toNumber() : null,
        },
        asCarrier: {
          cancelled: cancelledAsCarrier,
          avgPackageWeightKg: avgAsCarrier._avg.weightKg ? avgAsCarrier._avg.weightKg.toNumber() : null,
        },
      };
    },

    async getSharedHistory(viewerId: string, otherId: string) {
      const rows = await db.shipment.findMany({
        where: {
          OR: [
            { senderId: viewerId, OR: [{ receiverId: otherId }, { carrierId: otherId }] },
            { receiverId: viewerId, OR: [{ senderId: otherId }, { carrierId: otherId }] },
            { carrierId: viewerId, OR: [{ senderId: otherId }, { receiverId: otherId }] },
          ],
        },
        select: { status: true, createdAt: true },
      });
      if (rows.length === 0) {
        return { sharedShipmentCount: 0, lastSharedAt: null, allDelivered: false };
      }
      return {
        sharedShipmentCount: rows.length,
        lastSharedAt: rows.reduce((max, r) => (r.createdAt > max ? r.createdAt : max), rows[0].createdAt),
        // MOVO-208: un envío `completed` sí llegó a destino -- `allDelivered` no debe
        // volverse `false` solo porque el pago de ESE envío ya se liberó. `===`, no
        // `FULFILLED_SHIPMENT_STATUSES.includes(r.status)`: `r.status` acá es el tipo
        // de enum generado por Prisma (string literal), no el enum de `@movo/shared`.
        allDelivered: rows.every(
          (r) => r.status === ShipmentStatus.DELIVERED || r.status === ShipmentStatus.COMPLETED,
        ),
      };
    },

    async findMutualCounterpartyIds(userId: string, otherId: string): Promise<string[]> {
      const [mine, theirs] = await Promise.all([
        fulfilledCounterpartyIds(userId),
        fulfilledCounterpartyIds(otherId),
      ]);
      return [...mine].filter((id) => id !== userId && id !== otherId && theirs.has(id));
    },

    async findParties(id: string): Promise<ShipmentParties | null> {
      const row = await db.shipment.findUnique({
        where: { id },
        select: {
          senderId: true,
          carrierId: true,
          receiverId: true,
          receiverTransfers: { where: { status: "completed" }, select: { requestedBy: true } },
          events: {
            where: { toStatus: ShipmentStatus.REJECTED_BY_RECEIVER, actorId: { not: null } },
            select: { actorId: true },
          },
        },
      });
      if (!row) return null;

      const former = new Set<string>();
      for (const transfer of row.receiverTransfers) former.add(transfer.requestedBy);
      for (const event of row.events) if (event.actorId) former.add(event.actorId);
      former.delete(row.receiverId);

      return {
        shipmentId: id,
        senderId: row.senderId,
        carrierId: row.carrierId,
        receiverId: row.receiverId,
        formerReceiverIds: [...former],
      };
    },

    async listActiveShipments(
      role: "senderId" | "carrierId" | "receiverId",
      userId: string,
      tripId?: string,
    ): Promise<Shipment[]> {
      // MOVO-235 (review): bug latente, no disparable todavía -- `offers.some` matchea
      // CUALQUIER oferta accepted con ese tripId, incluida una vieja de un envío que se
      // re-ofertó bajo OTRO viaje después. Hoy es imposible llegar a ese estado (una vez
      // `accepted`, `offer-state-machine.ts` no modela ninguna transición de salida), así
      // que un envío nunca tiene más de una oferta `accepted` en su historia real. Deja de
      // ser cierto apenas exista el revert de hold fallido (MOVO-210, "Offer.tripId" no
      // se reevalúa hoy en ningún lado) -- ese ticket va a necesitar decidir qué pasa con
      // la oferta `accepted` vieja (¿transicionarla a otro estado? ¿acá filtrar también
      // por `shipment.tripId` si esa migración llega a existir?), no alcanza con este
      // comentario.
      // MOVO-277: acotado a un viaje, solo cuentan los paquetes que ese viaje puede
      // ejecutar (`TRIP_EXECUTABLE_SHIPMENT_STATUSES`) -- la misma regla que `start()` y
      // `executablePackagesCount`. Sin `tripId` (Home) sigue el set "activo" completo.
      const statuses = tripId ? TRIP_EXECUTABLE_SHIPMENT_STATUSES : ACTIVE_SHIPMENT_STATUSES;
      const rows = await db.shipment.findMany({
        where: {
          [role]: userId,
          status: { in: [...statuses] },
          ...(tripId ? { offers: { some: { tripId, status: OfferStatus.ACCEPTED } } } : {}),
        },
        orderBy: [{ pickupDate: "asc" }, { pickupTimeWindowStart: "asc" }],
      });
      return rows.map(mapShipment);
    },

    async findPendingRatingCandidates(userId: string, deliveredSince: Date): Promise<Shipment[]> {
      const rows = await db.shipment.findMany({
        where: {
          OR: [{ senderId: userId }, { receiverId: userId }, { carrierId: userId }],
          status: { in: [...FULFILLED_SHIPMENT_STATUSES] },
          deliveredAt: { gte: deliveredSince },
        },
        orderBy: { deliveredAt: "desc" },
      });
      return rows.map(mapShipment);
    },

    async findTrackingContext(shipmentId: string): Promise<ShipmentTrackingContext | null> {
      const row = await db.shipment.findUnique({
        where: { id: shipmentId },
        include: {
          offers: {
            where: { status: OfferStatus.ACCEPTED },
            include: { trip: true },
            take: 1,
          },
        },
      });
      if (!row) return null;

      const shipment = mapShipment(row);
      const acceptedOffer = row.offers[0];
      if (!acceptedOffer || !acceptedOffer.trip) {
        return {
          shipment,
          trip: null,
          activeShipmentIds: [shipment.id],
          persistableShipmentIds: POSITION_PERSISTABLE_SHIPMENT_STATUSES.includes(shipment.status) ? [shipment.id] : [],
        };
      }

      const trip = acceptedOffer.trip;
      const activeRows = await db.shipment.findMany({
        where: {
          status: { in: [...TRACKABLE_SHIPMENT_STATUSES] },
          offers: { some: { tripId: trip.id, status: OfferStatus.ACCEPTED } },
        },
        select: { id: true, status: true },
        orderBy: { id: "asc" },
      });

      return {
        shipment,
        trip: {
          id: trip.id,
          status: trip.status as TripStatus,
          carrierId: trip.carrierId,
        },
        activeShipmentIds: activeRows.map((r) => r.id),
        persistableShipmentIds: activeRows
          .filter((r) => POSITION_PERSISTABLE_SHIPMENT_STATUSES.includes(r.status as ShipmentStatus))
          .map((r) => r.id),
        pendingPickupShipmentIds: activeRows
          .filter((r) => PENDING_PICKUP_STATUSES.includes(r.status as ShipmentStatus))
          .map((r) => r.id),
      };
    },
  };
}

// `assigned_unfunded` no es trackeable (no entra en `activeRows`), así que no cuenta como retiro pendiente.
const PENDING_PICKUP_STATUSES: ShipmentStatus[] = [ShipmentStatus.ASSIGNED];
