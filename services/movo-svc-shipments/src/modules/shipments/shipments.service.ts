import { randomUUID } from "node:crypto";
import {
  ActiveShipmentStatus,
  ApiError,
  CarrierDebtDiscount,
  CancellationQuoteResponse,
  DisputeReason,
  CarrierRoute,
  HoldDetailResponse,
  LIVE_HOLD_STATUSES,
  OfferStatus,
  PaymentMethod,
  PublicProfile,
  ShipmentQuoteRequest,
  ShipmentQuoteResponse,
  ShipmentStatus,
  TripStatus,
  UserRole,
  cashPenaltyCompensationArs,
  computeOfferGrossPrice,
  computeNetFromGross,
  getCommissionConfig,
  renderNotificationTrigger,
  notificationTriggerCategory,
  toArgentinaCalendarDateString,
} from "@movo/shared";
import { FastifyBaseLogger } from "fastify";
import { ShipmentConcurrentModificationError, ShipmentRepository } from "../../repositories/shipment-repository";
import { OfferRepository } from "../../repositories/offer-repository";
import { PickupEvidenceRepository } from "../../repositories/pickup-evidence-repository";
import { TripRepository } from "../../repositories/trip-repository";
import { Trip } from "../../models/trip";
import { RatingRepository } from "../../repositories/rating-repository";
import { UsersClient } from "../../adapters/users-client";
import { PaymentsClient } from "../../adapters/payments-client";
import { DEBT_DISCOUNT_TIMEOUT_MS, debtDiscount, previewDebtDiscounts } from "../../utils/debt-discount";
import { NotificationsClient } from "../../adapters/notifications-client";
import { PricingClient } from "../../adapters/pricing-client";
import { PricingLogisticsClient } from "../../adapters/pricing-logistics-client";
import type { CarrierRoutePolylineStore } from "./carrier-route-polyline-store";
import { releaseHoldBeforeCancel } from "../funding/funding.service";
import type { AdminStatusActor } from "../../domain/admin-status-actor";
import { isLatestFundingLapseForCarrier } from "../../domain/funding";
import { AvailableShipment, PackageType, Shipment, ShipmentEvent } from "../../models/shipment";
import { RatingRole } from "../../models/rating";
import {
  deadlineCappedByPickupWindow,
  isPickupWindowExpired,
  offerExpiresAtInstant,
  pickupWindowEndInstant,
  pickupWindowInstant,
} from "../../domain/pickup-window";
import { haversineKm, roadDistanceEstimateKm } from "../../domain/geo";
import { isPickupMissed, isTransitAnomalous, isTransitAnomalyDeadlinePassed } from "../../domain/expiration";
import { quoteShipment } from "./shipment-quote";
import { quoteCarrierWithdrawal, quoteShipmentCancellation } from "../../domain/cancellation-penalty";
import { attributePickupMiss, PickupMissAttribution } from "../../domain/pickup-attribution";
import { canTransition } from "../../domain/shipment-state-machine";
import { QuoteStore, quoteFingerprint } from "./quote-store";
import {
  aggregateCarrierStops,
  buildDegradedRoute,
  buildEmptyRoute,
  mapOptimizedRoute,
} from "../../domain/carrier-route";
import {
  ActiveShipmentRole,
  getInitials,
  isActiveShipmentPickupWindowExpired,
  isShipmentPickupToday,
  resolveActiveShipmentCounterpartyId,
} from "../../domain/active-shipment";
import { computePendingRatingFor } from "../../domain/pending-rating";
import {
  RATING_WINDOW_HOURS,
  MAX_DISPUTE_FREEZE_HOURS,
  computeRatingWindowDeadline,
} from "../../domain/rating-window";
import { Offer } from "../../models/offer";
import {
  assertIsNotShipmentParty,
  assertIsReceiver,
  assertIsSender,
  assertIsSenderOrAdmin,
  assertShipmentAccess,
  hasShipmentAccess,
} from "./assert-shipment-access";
import { assertTripAccess } from "../trips/trip-access";
import { assertNotBlocked, safeBlockRelatedUserIds } from "../../utils/block-relations";
import { sendCustodyPush } from "../../utils/dispatch-push";
import { assertCarrierCanOperate, assertVerifiedCarrier } from "../../utils/carrier-gate";
import { assertCarrierWithinCashDebtLimit, assertSenderCanPayCash, requireCashDebtLimit } from "../../utils/cash-payment-gate";
import { shortAddress } from "../../utils/short-address";

type ShipmentsServiceLogger =
  | FastifyBaseLogger
  | { info?: (obj: unknown, msg?: string) => void; warn: (obj: unknown, msg?: string) => void; error?: (obj: unknown, msg?: string) => void };

interface NewOfferPushParams {
  senderId: string;
  carrierName: string | null;
  deliveryShort: string;
  shipmentId: string;
  offerId: string;
}

/** AC9 de MOVO-143: push al emisor cuando recibe una oferta nueva, mismo patrón
 * try/catch + `logger?.warn` que `dispatchOfferPush` en `offers.service.ts` (MOVO-144)
 * -- no se extrae a un helper compartido porque el payload difiere (acá el
 * destinatario es el emisor, no el transportista). */
async function dispatchNewOfferPush(
  notificationsClient: NotificationsClient | undefined,
  logger: ShipmentsServiceLogger | undefined,
  params: NewOfferPushParams
): Promise<void> {
  if (!notificationsClient) {
    return;
  }
  try {
    const { title, body } = renderNotificationTrigger("offerCreated", {
      carrierName: params.carrierName,
      deliveryShort: params.deliveryShort,
    });
    await notificationsClient.sendPush({
      userId: params.senderId,
      title,
      body,
      category: notificationTriggerCategory("offerCreated"),
      data: { type: "offer_created", shipmentId: params.shipmentId, offerId: params.offerId },
    });
  } catch (err) {
    logger?.warn(
      { err, event: "notification_dispatch_failed", shipmentId: params.shipmentId, offerId: params.offerId },
      "No se pudo enviar la push de oferta nueva"
    );
  }
}

export type ListShipmentOffersSort = "price" | "rating" | "createdAt";

export interface ListShipmentOffersQuery {
  sort?: ListShipmentOffersSort;
  includeResolved?: boolean;
}

export interface CreateShipmentServiceInput {
  senderId: string;
  receiverId: string;
  packageType: PackageType;
  weightKg: number;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
  /** MOVO-317: "Más de 300 cm" en algún lado; las medidas llevan el tope (300). */
  oversized?: boolean;
  description?: string;
  pickupAddress: string;
  pickupLat: number;
  pickupLng: number;
  deliveryAddress: string;
  deliveryLat: number;
  deliveryLng: number;
  /** "YYYY-MM-DD" */
  pickupDate: string;
  /** "HH:MM" o "HH:MM:SS" */
  pickupTimeWindowStart: string;
  pickupTimeWindowEnd: string;
  /** MOVO-255: cotización congelada de `POST /shipments/quote`. Sin esto se cotiza al crear. */
  quoteId?: string;
  /** MOVO-37: por defecto `card`. Con `cash`, el emisor no puede tener deuda en su cuenta corriente. */
  paymentMethod?: PaymentMethod;
}

/** MOVO-257: ítem de `GET /shipments/mine` -- `pendingOffersCount` es la cantidad de
 * ofertas vigentes, solo para el emisor de un envío `published` (el receptor no ve
 * ofertas); `null` en cualquier otro caso. */
/** MOVO-365: `closedByDispute`, `completed` por la resolución de una disputa sin haberse entregado (la lista dice
 * "Cerrado por disputa" en vez de "Completado"). */
export type MineShipment = Shipment & { pendingOffersCount: number | null; closedByDispute: boolean };

export interface ListMineResult {
  items: MineShipment[];
  page: number;
  limit: number;
  total: number;
}

export interface ListAvailableShipmentsQuery {
  originLat: number;
  originLng: number;
  /** Opcionales -- sin destino, el filtro/orden es solo contra la cercanía del
   * retiro al origen (AC1 original: el caller no tiene por qué tener un viaje
   * planificado). Ambos o ninguno: mandar uno solo es un 400. */
  destinationLat?: number;
  destinationLng?: number;
  radiusKm: number;
  maxDistanceKm?: number;
  page: number;
  limit: number;
}

export interface CreateOfferForShipmentInput {
  shipmentId: string;
  carrierId: string;
  callerRoles: UserRole[];
  /** NETO que el transportista quiere cobrar (AC6) -- el servidor calcula el bruto. */
  priceNetArs: number;
  /** "YYYY-MM-DD" -- MOVO-177: ya no exige coincidencia exacta con `shipment.pickupDate`
   * (AC5 original), acepta hasta `OFFER_DATE_MAX_FORWARD_OFFSET_DAYS` días después. */
  offeredDate: string;
  /** MOVO-177: franja horaria alternativa de retiro ("HH:MM"), solo cuando el
   * transportista propone un día/horario distinto al pedido -- both o ninguno. */
  offeredPickupTimeWindowStart?: string;
  offeredPickupTimeWindowEnd?: string;
  message?: string;
  /** MOVO-162: viaje declarado (activo, del propio `carrierId`) del que esta oferta
   * forma parte -- opcional, la mayoría de las ofertas no vienen de un viaje
   * declarado (MOVO-142, descubrimiento libre). */
  tripId?: string;
  /** MOVO-180: entrega estimada (día + franja) -- opcional (el mobile todavía no la
   * recolecta), los tres both-or-neither, `estimatedDeliveryTimeWindowEnd` >
   * `estimatedDeliveryTimeWindowStart`, y `estimatedDeliveryDate` >= `offeredDate` (no
   * tiene sentido entregar antes de retirar). "YYYY-MM-DD". */
  estimatedDeliveryDate?: string;
  /** "HH:MM" o "HH:MM:SS". */
  estimatedDeliveryTimeWindowStart?: string;
  estimatedDeliveryTimeWindowEnd?: string;
}

export interface CreateOfferForShipmentResult extends Offer {
  priceNetArs: number;
  commissionAmountArs: number;
}

/**
 * MOVO-180 (adelantado): agregado de las ofertas vigentes de un envío, para que un
 * transportista que todavía no ofertó sepa contra quién compite -- SIN exponer
 * identidad de los competidores (nombre/id/rating), a diferencia de
 * `listShipmentOffers` (`GET /shipments/:id/offers`, restringido al emisor/admin,
 * `assertIsSenderOrAdmin`). `null` si el envío no tiene ninguna oferta pending
 * vigente.
 */
export interface ShipmentOffersSummary {
  count: number;
  /** NETO más bajo entre las ofertas vigentes (lo que el otro transportista pidió
   * cobrar) -- se deriva del `priceOffered` (bruto, lo único que persiste `Offer`)
   * con la misma tasa de comisión que `computeOfferGrossPrice`, nunca un valor
   * guardado aparte. */
  minPriceNetArs: number;
}

export type ShipmentDetailResult = Shipment & {
  offersSummary?: ShipmentOffersSummary | null;
  /** MOVO-211 AC6: el caller es el transportista cuya asignación se cayó por falta de pago. */
  viewerIsFormerCarrier?: boolean;
  /** MOVO-311: solo para el transportista asignado, mientras el cobro no se capturó. */
  debtDiscount?: CarrierDebtDiscount | null;
  /**
   * MOVO-285: lo que recibe el transportista, EXACTO: bruto − comisión de Movo − comisión real de MP (la que MP
   * informó al crear el hold) − su descuento por deuda, todo del hold. `null`/ausente mientras no hay hold con fee:
   * la app muestra el estimado "aprox.". Tras la captura el monto sale de la liquidación (`/shipments/:id/settlement`).
   */
  carrierReceivedArs?: number | null;
};

/** MOVO-311: estados con transportista asignado en los que el cobro todavía no se capturó. */
const DEBT_DISCOUNT_STATUSES: readonly ShipmentStatus[] = [
  ShipmentStatus.ASSIGNMENT_PENDING,
  ShipmentStatus.ASSIGNED_UNFUNDED,
  ShipmentStatus.ASSIGNED,
  ShipmentStatus.IN_TRANSIT,
  ShipmentStatus.DELIVERED,
];

/**
 * MOVO-311: estados en los que todavía se puede crear un hold. Sin hold vivo, solo en estos el descuento tiene
 * sentido como vista previa: en `assigned`+ sin hold no se va a crear otro (DD-037), el saldo actual no se aplica.
 */
/** MOVO-37: estados en los que el envío todavía no tiene transportista y puede cambiar la modalidad de pago. */
const PAYMENT_METHOD_EDITABLE_STATUSES: readonly ShipmentStatus[] = [
  ShipmentStatus.AWAITING_RECEIVER_CONFIRMATION,
  ShipmentStatus.REJECTED_BY_RECEIVER,
  ShipmentStatus.PUBLISHED,
];

const DEBT_PREVIEW_STATUSES: readonly ShipmentStatus[] = [ShipmentStatus.ASSIGNMENT_PENDING, ShipmentStatus.ASSIGNED_UNFUNDED];

/**
 * Tope de TODA la resolución del descuento (hold + vista previa). Es solo para mostrar: con payments lento el
 * detalle del envío no puede colgarse esperando (el hold tiene un timeout de 20 s y la vista previa otro de 5 s).
 */
/**
 * MOVO-285: lo que recibe el transportista según el hold, o `null` si MP todavía no informó su comisión. Es la misma
 * cuenta que la liquidación (`bruto − comisión − fee de MP − deuda propia`, con el bruto sin el recargo del emisor),
 * con la comisión de Movo y la deuda que reservó el hold, no con las de la configuración del cliente.
 */
function carrierReceivedFromHold(hold: HoldDetailResponse): number | null {
  if (hold.carrierMpFeeArs === null || hold.carrierMpFeeArs === undefined) return null;
  const received = hold.baseAmountArs - hold.commissionArs - hold.carrierMpFeeArs - hold.debtOffsetArs;
  return Math.max(0, Math.round(received * 100) / 100);
}

/**
 * MOVO-311: cuánto de su deuda se le descuenta al transportista asignado en este envío. Con un hold vivo es
 * lo que reservó ese hold; antes del pago, la vista previa sobre el precio acordado. Solo para mostrar: si
 * payments no responde (o tarda más de `DEBT_DISCOUNT_TIMEOUT_MS`), `null`.
 */
async function resolveCarrierPaymentDisplay(
  paymentsClient: PaymentsClient,
  shipment: Shipment
): Promise<{ debtDiscount: CarrierDebtDiscount | null; carrierReceivedArs: number | null }> {
  const none = { debtDiscount: null, carrierReceivedArs: null };
  const { carrierId, agreedPriceArs } = shipment;
  // MOVO-37: en efectivo el transportista cobra en mano: no hay hold ni descuento de deuda que mostrar.
  if (!carrierId || agreedPriceArs === null || shipment.paymentMethod === PaymentMethod.CASH) return none;

  // MOVO-285: el fee real de MP sale del mismo hold que el descuento por deuda (una sola consulta).
  const resolve = async (): Promise<{ amountArs: number; carrierReceivedArs: number | null }> => {
    const hold = await paymentsClient.findHoldByShipment(shipment.id);
    if (hold && LIVE_HOLD_STATUSES.includes(hold.status)) {
      return { amountArs: hold.debtOffsetArs, carrierReceivedArs: carrierReceivedFromHold(hold) };
    }
    if (!DEBT_PREVIEW_STATUSES.includes(shipment.status)) return { amountArs: 0, carrierReceivedArs: null };
    const preview = await paymentsClient.previewCarrierDebt(carrierId, [agreedPriceArs]);
    return { amountArs: preview?.debtOffsetsArs[0] ?? 0, carrierReceivedArs: null };
  };

  let timer: NodeJS.Timeout | undefined;
  try {
    const { amountArs, carrierReceivedArs } = await Promise.race([
      resolve(),
      new Promise<{ amountArs: number; carrierReceivedArs: number | null }>((_, reject) => {
        timer = setTimeout(() => reject(new Error("debt discount timeout")), DEBT_DISCOUNT_TIMEOUT_MS);
      }),
    ]);
    return { debtDiscount: debtDiscount(amountArs), carrierReceivedArs };
  } catch {
    return none;
  } finally {
    clearTimeout(timer);
  }
}

export interface ListAvailableResult {
  items: Array<AvailableShipment & { hasMyOffer: boolean; debtDiscount: CarrierDebtDiscount | null }>;
  page: number;
  limit: number;
  total: number;
}

/**
 * MOVO-192: resultado interno de `listActiveShipments` -- fechas/horas siguen siendo
 * `Date` acá (mismo criterio que `Shipment`), la ruta las formatea a string con
 * `toActiveShipmentDto` (mismo fix de timezone que `toShipmentDto`, ver su comentario
 * en `shipments.routes.ts`). `status` se acota a `ActiveShipmentStatus` (no todo
 * `ShipmentStatus`) porque `repository.listActiveShipments` ya filtra por
 * `ACTIVE_SHIPMENT_STATUSES` -- el cast en el mapeo documenta esa garantía, no la
 * reimplementa.
 */
export interface ActiveShipmentResult {
  id: string;
  status: ActiveShipmentStatus;
  pickupDate: Date;
  pickupTimeWindowStart: Date;
  pickupTimeWindowEnd: Date;
  pickupAddress: string;
  deliveryAddress: string;
  agreedPriceArs: number | null;
  counterparty: { name: string; initials: string };
  isToday: boolean;
  pickupWindowExpired: boolean;
  tripId: string | null;
  /** El viaje del transportista ya está en curso (`active`): en `assigned`, ya salió a retirar. */
  tripStarted: boolean;
  /** MOVO-278 (DD-045): marca de `in_transit` demorado (MOVO-258 D4), `null` si no la tiene. */
  transitAnomalyFlaggedAt: Date | null;
  /** MOVO-37: modalidad de pago. */
  paymentMethod: PaymentMethod;
}

const ACTIVE_SHIPMENT_ROLE_TO_COLUMN: Record<ActiveShipmentRole, "senderId" | "carrierId" | "receiverId"> = {
  sending: "senderId",
  transporting: "carrierId",
  receiving: "receiverId",
};

/**
 * MOVO-222: resultado interno de `listPendingRatings` -- `deliveredAt` sigue siendo
 * `Date` acá (mismo criterio que `Shipment`/`ActiveShipmentResult`), la ruta lo
 * formatea a string. `status` se acota a los dos valores "fulfilled" porque
 * `repository.findPendingRatingCandidates` ya filtró por
 * `FULFILLED_SHIPMENT_STATUSES` -- el cast en el mapeo documenta esa garantía, no la
 * reimplementa.
 */
export interface PendingRatingResult {
  id: string;
  status: ShipmentStatus.DELIVERED | ShipmentStatus.COMPLETED;
  deliveredAt: Date;
  ratingDeadline: Date;
  senderId: string;
  receiverId: string;
  carrierId: string;
  pendingRatingFor: RatingRole[];
}

// Fallback cuando `usersClient.findPublicProfile` de la contraparte falla o devuelve
// null -- no debería pasar en la práctica (la contraparte es siempre alguien que ya
// participó de una asignación real), pero un fallo de red no puede tirar abajo la
// lista completa de envíos activos del caller (mismo criterio best-effort que
// `resolveSnapshotProfile`/`dispatchReceiverDecisionPush` más arriba en este archivo).
const UNKNOWN_COUNTERPARTY_NAME = "Usuario de Movo";

// MOVO-126: retiro y entrega a menos de 100m se tratan como la misma ubicación —
// umbral chico a propósito (mismo criterio que el rechazo duro de
// SHIPMENT_RECEIVER_IS_SENDER, un caso que nunca tiene sentido de negocio), no
// pensado para descartar casos legítimos como "de mi depto a la portería del mismo
// edificio".
const MIN_PICKUP_DELIVERY_DISTANCE_KM = 0.1;

/** Tope de páginas por corrida de un barrido que pagina candidatos (volumen del PF: 20 x 100). */
const MAX_SWEEP_PAGES = 20;

function assertPickupDeliveryApart(
  input: Pick<ShipmentQuoteRequest, "pickupLat" | "pickupLng" | "deliveryLat" | "deliveryLng">
) {
  const distanceKm = haversineKm(input.pickupLat, input.pickupLng, input.deliveryLat, input.deliveryLng);
  if (distanceKm < MIN_PICKUP_DELIVERY_DISTANCE_KM) {
    throw new ApiError(
      422,
      "SHIPMENT_PICKUP_DELIVERY_TOO_CLOSE",
      "El retiro y la entrega tienen que estar en ubicaciones distintas."
    );
  }
}

function priceQuoteInput(input: ShipmentQuoteRequest) {
  return {
    weightKg: input.weightKg,
    lengthCm: input.lengthCm,
    widthCm: input.widthCm,
    heightCm: input.heightCm,
    packageType: input.packageType,
    originLat: input.pickupLat,
    originLng: input.pickupLng,
    destinationLat: input.deliveryLat,
    destinationLng: input.deliveryLng,
  };
}

/** "HH:MM" -> "HH:MM:00"; "HH:MM:SS" queda igual.
 * Exportada: `offers.service.ts#updateOffer` (MOVO-181) revalida la franja horaria
 * propuesta con el mismo criterio que `createOfferForShipment`, sin duplicarlo. */
export function normalizeTime(time: string): string {
  return time.length === 5 ? `${time}:00` : time;
}

/** Fecha+hora real (para comparar contra "ahora" y validar la franja).
 * Exportada: mismo motivo que `normalizeTime`. */
export function combineDateAndTime(dateStr: string, timeStr: string): Date {
  return new Date(`${dateStr}T${normalizeTime(timeStr)}.000Z`);
}

// La app opera solo en Argentina (mismo criterio que el regex de teléfono/país
// hardcodeado en address) — sin DST, por lo que el offset es constante.
const ARGENTINA_UTC_OFFSET_HOURS = 3;

/**
 * `combineDateAndTime` ancla el valor de calendario/reloj de pared (hora local
 * argentina) como si fuera UTC -- correcto para persistir (ver `toEpochTime`/nota de
 * MOVO-80 en CLAUDE.md), pero incorrecto para comparar contra un instante real como
 * `new Date()`. Sin este ajuste, "está en el pasado" queda desfasado exactamente el
 * offset de Argentina (UTC-3): un horario todavía futuro en hora local argentina
 * podía rechazarse como pasado. Convierte el valor anclado al instante UTC real que
 * representa esa hora de pared en Argentina.
 */
function toRealInstant(anchoredDate: Date): Date {
  return new Date(anchoredDate.getTime() + ARGENTINA_UTC_OFFSET_HOURS * 60 * 60 * 1000);
}

/** Hora sobre la fecha epoch 1970-01-01 — mismo formato que ya usan las columnas
 * `@db.Time` del repositorio (ver shipment-repository.integration.test.ts). */
function toEpochTime(timeStr: string): Date {
  return new Date(`1970-01-01T${normalizeTime(timeStr)}.000Z`);
}

/** Ancla un `"YYYY-MM-DD"` a medianoche UTC — mismo valor de calendario que
 * persisten las columnas `@db.Date` (pickupDate/offeredDate/estimatedDeliveryDate).
 * Un solo lugar para este anclaje: el historial de MOVO-80 mostró que repetirlo
 * inline en cada call site deja el próximo fix de zona horaria escondido en varios
 * literales casi idénticos.
 * Exportada: mismo motivo que `normalizeTime`/`combineDateAndTime` (MOVO-181). */
export function anchorDateUtc(dateStr: string): Date {
  return new Date(`${dateStr}T00:00:00.000Z`);
}

/** MOVO-142 (AC6): mensaje del gate de lectura cuando falta el rol, ver `utils/carrier-gate.ts`. */
const CARRIER_READ_ROLE_MESSAGE = "Necesitás ser transportista para ver este contenido.";

/**
 * AC3 de MOVO-187: resuelve el perfil público de una de las partes de una oferta
 * (transportista o emisor) para snapshotear nombre/verificación al momento de
 * ofertar -- un fallo de `usersClient` no bloquea la creación de la oferta, mismo
 * patrón try/catch+log que `createShipment` ya usa para el nombre del emisor en el
 * copy del push (más arriba en este archivo). `role` es solo para el log, nunca
 * afecta el resultado.
 */
async function resolveSnapshotProfile(
  usersClient: UsersClient,
  userId: string,
  role: "transportista" | "emisor",
  logger?: ShipmentsServiceLogger
) {
  try {
    return await usersClient.findPublicProfile(userId, userId);
  } catch (err) {
    logger?.warn(
      { err, event: "offer_snapshot_profile_lookup_failed", userId, role },
      `No se pudo resolver el perfil del ${role} para el snapshot de la oferta`
    );
    return null;
  }
}

/**
 * MOVO-325: guarda los nombres visibles para el listado del panel. Best-effort, igual que los
 * snapshots de arriba: un fallo de la base no revierte la creación que ya se confirmó.
 */
async function recordDisplayNamesSafely(
  repository: Pick<ShipmentRepository, "recordDisplayNames">,
  logger: ShipmentsServiceLogger | undefined,
  entries: Array<{ userId: string; name: string | null | undefined }>
): Promise<void> {
  try {
    await repository.recordDisplayNames(entries);
  } catch (err) {
    logger?.warn({ err, event: "display_names_record_failed" }, "No se pudieron guardar los nombres para el listado del panel");
  }
}

/**
 * Mismo criterio que `resolveSnapshotProfile`, pero para el rating LOCAL
 * (`getCarrierReputationScore`/`getSenderReputationScore`, MOVO-147/187) -- un fallo
 * de `ratingsService.getReputationSummary` (ej. error de DB) tampoco debe bloquear la
 * creación de la oferta, igual que un fallo de `usersClient`. Sin este wrapper, un
 * rechazo acá tiraba abajo el `Promise.all` completo (incluidos los dos snapshots de
 * perfil ya resueltos), contradiciendo el comentario de `createOfferForShipment` y el
 * AC3 de MOVO-187 (señalado en review de PR #150).
 */
async function resolveSnapshotRating(
  getScore: ((userId: string) => Promise<number | null>) | undefined,
  userId: string,
  role: "transportista" | "emisor",
  logger?: ShipmentsServiceLogger
): Promise<number | null> {
  if (!getScore) return null;
  try {
    return await getScore(userId);
  } catch (err) {
    logger?.warn(
      { err, event: "offer_snapshot_rating_lookup_failed", userId, role },
      `No se pudo resolver la reputación del ${role} para el snapshot de la oferta`
    );
    return null;
  }
}

/**
 * MOVO-180 (adelantado): agregado sin identidad para la apertura de descubrimiento de
 * un transportista (`getShipmentDetail`). Reusa `offerRepository.listByShipment` en vez
 * de un método de repositorio nuevo -- un envío tiene pocas ofertas activas, no
 * amerita otra query dedicada solo para el conteo/mínimo. Excluye la oferta propia del
 * `callerId` (fix de review, PR #136): sin esto, un transportista con oferta pendiente
 * que reabre el detalle se cuenta a sí mismo como competencia.
 */
async function computeOffersSummaryForCarrier(
  offerRepository: OfferRepository,
  shipmentId: string,
  callerId: string
): Promise<ShipmentOffersSummary | null> {
  const offers = await offerRepository.listByShipment(shipmentId);
  const pending = offers.filter((offer) => offer.status === OfferStatus.PENDING && offer.carrierId !== callerId);
  if (pending.length === 0) return null;

  const rate = getCommissionConfig().movoCommissionRate;
  const minGrossArs = Math.min(...pending.map((offer) => offer.priceOffered));
  const minPriceNetArs = computeNetFromGross(minGrossArs, rate);
  return { count: pending.length, minPriceNetArs };
}

/**
 * AC4 de MOVO-144: `price` asc por defecto (más barata primero), `rating` desc
 * (mejor reputación primero) y `createdAt` asc (ofertas más viejas primero,
 * consistente con el orden de `createdAt` que ya usa `listByShipment`). Los
 * ratings nulos (transportista sin reseñas todavía) quedan siempre al final,
 * sin importar la dirección del sort — un `null` no es "el peor rating", es
 * la ausencia de uno.
 */
function sortOffers(offers: Offer[], sort: ListShipmentOffersSort): Offer[] {
  const sorted = [...offers];
  switch (sort) {
    case "rating":
      sorted.sort((a, b) => {
        if (a.carrierRatingAtOffer === null) return b.carrierRatingAtOffer === null ? 0 : 1;
        if (b.carrierRatingAtOffer === null) return -1;
        return b.carrierRatingAtOffer - a.carrierRatingAtOffer;
      });
      return sorted;
    case "createdAt":
      sorted.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
      return sorted;
    case "price":
    default:
      sorted.sort((a, b) => a.priceOffered - b.priceOffered);
      return sorted;
  }
}

interface ReceiverDecisionPushParams {
  shipment: Shipment;
  callerId: string;
  /** Trigger centralizado (@movo/shared) -- resuelve título/cuerpo/categoría. */
  triggerKey: "shipmentAccepted" | "shipmentRejected";
  /** `data.type` de wire histórico, consumido por `resolveNotificationRoute` del
   * mobile (deep-link de la push) -- deliberadamente distinto del `triggerKey`
   * (no se renombra un valor de wire ya en producción solo por prolijidad interna). */
  type: "shipment_accepted" | "shipment_rejected";
}

async function dispatchReceiverDecisionPush(
  notificationsClient: NotificationsClient,
  usersClient: UsersClient,
  logger: FastifyBaseLogger | { info?: (obj: unknown, msg?: string) => void; warn: (obj: unknown, msg?: string) => void; error: (obj: unknown, msg?: string) => void } | undefined,
  params: ReceiverDecisionPushParams
): Promise<void> {
  try {
    const receiverProfile = await usersClient.findPublicProfile(params.callerId, params.callerId);
    const receiverName = receiverProfile?.fullName ?? "El receptor";
    const { title, body } = renderNotificationTrigger(params.triggerKey, { receiverName });
    await notificationsClient.sendPush({
      userId: params.shipment.senderId,
      title,
      body,
      category: notificationTriggerCategory(params.triggerKey),
      data: { shipmentId: params.shipment.id, type: params.type },
    });
  } catch (err) {
    logger?.warn(
      { err, event: "notification_dispatch_failed", shipmentId: params.shipment.id },
      "No se pudo enviar la push de decisión del receptor"
    );
  }
}

/**
 * Push "tenés un envío nuevo para confirmar" al receptor (AC1 de MOVO-108). Nunca
 * lanza. Compartida por `createShipment` y, desde MOVO-253, por la elección de otro
 * receptor tras un rechazo -- para el receptor nuevo es el mismo aviso.
 */
async function dispatchShipmentCreatedPush(
  notificationsClient: NotificationsClient,
  usersClient: UsersClient,
  logger: ShipmentsServiceLogger | undefined,
  shipment: Shipment
): Promise<void> {
  let senderName = "Un usuario";
  try {
    const senderProfile = await usersClient.findPublicProfile(shipment.senderId, shipment.senderId);
    if (senderProfile?.fullName) {
      senderName = senderProfile.fullName;
    }
  } catch (err) {
    logger?.warn(
      { err, event: "sender_profile_lookup_for_push_failed", senderId: shipment.senderId },
      "No se pudo obtener el perfil del emisor para el copy del push; usando fallback"
    );
  }

  try {
    const { title, body } = renderNotificationTrigger("shipmentCreated", { senderName });
    await notificationsClient.sendPush({
      userId: shipment.receiverId,
      title,
      body,
      category: notificationTriggerCategory("shipmentCreated"),
      data: { type: "shipment", shipmentId: shipment.id },
    });
  } catch (err) {
    logger?.warn(
      { err, event: "notification_dispatch_failed", shipmentId: shipment.id },
      "No se pudo notificar al receptor sobre el envío nuevo"
    );
  }
}

/** MOVO-253 AC3: el barrido canceló un rechazo sin nuevo receptor elegido a tiempo. */
async function dispatchRedesignationExpiredPush(
  notificationsClient: NotificationsClient,
  logger: ShipmentsServiceLogger | undefined,
  shipment: Shipment
): Promise<void> {
  try {
    const { title, body } = renderNotificationTrigger("shipmentCancelledRedesignationExpired", undefined);
    await notificationsClient.sendPush({
      userId: shipment.senderId,
      title,
      body,
      category: notificationTriggerCategory("shipmentCancelledRedesignationExpired"),
      data: { shipmentId: shipment.id, type: "shipment_cancelled" },
    });
  } catch (err) {
    logger?.warn(
      { err, event: "notification_dispatch_failed", shipmentId: shipment.id },
      "No se pudo enviar la push de cancelación por plazo de re-designación vencido al emisor"
    );
  }
}

async function dispatchReceiverTimeoutPush(
  notificationsClient: NotificationsClient,
  usersClient: UsersClient,
  logger: FastifyBaseLogger | { info?: (obj: unknown, msg?: string) => void; warn: (obj: unknown, msg?: string) => void; error: (obj: unknown, msg?: string) => void } | undefined,
  shipment: Shipment
): Promise<void> {
  try {
    // El segundo argumento de findPublicProfile es el callerId (quien realiza la consulta).
    // En este contexto el barrido actúa en nombre del emisor (senderId), que es quien
    // recibe la notificación y tiene relación directa con el envío — mismo criterio que
    // dispatchReceiverDecisionPush, donde el callerId es el receptor que tomó la decisión.
    const receiverProfile = await usersClient.findPublicProfile(shipment.receiverId, shipment.senderId);
    const receiverName = receiverProfile?.fullName ?? "El receptor";
    const { title, body } = renderNotificationTrigger("shipmentCancelledConfirmationTimeout", { receiverName });
    await notificationsClient.sendPush({
      userId: shipment.senderId,
      title,
      body,
      category: notificationTriggerCategory("shipmentCancelledConfirmationTimeout"),
      data: { shipmentId: shipment.id, type: "shipment_cancelled" },
    });
  } catch (err) {
    logger?.warn(
      { err, event: "notification_dispatch_failed", shipmentId: shipment.id },
      "No se pudo enviar la push de cancelación por timeout al emisor"
    );
  }
}

/**
 * MOVO-179 (comentario de Linear, decisión de equipo): el prefiltro geométrico de
 * `findDeclaredTripsMatchingShipment` puede dar falsos positivos (un envío que "en línea
 * recta" cae en el corredor pero que la ruta real -- calles, sentido -- no lo hace
 * viable) -- exactamente lo que `GET /trips/:id/matches` sí resuelve desde MOVO-219
 * consultando `pricing-logistics`. Se reusa esa misma evaluación acá, pero SOLO sobre
 * los candidatos que ya sobrevivieron el prefiltro geométrico (nunca sobre todos los
 * viajes `active` del sistema) -- evita gastar la cuota de Google Routes en algo que
 * de entrada ni siquiera pasaba el corredor.
 *
 * A diferencia de `getTripMatches` (política No-Fallback: un fallo del servicio de
 * ruteo se propaga como 502/503 al caller HTTP), acá un fallo se trata como "no se
 * pudo confirmar, no se notifica" -- este disparador es best-effort en segundo plano
 * (AC2), no una respuesta que el usuario está esperando en pantalla, así que no tiene
 * sentido que una caída de `pricing-logistics` se propague a ningún lado.
 */
async function evaluateTripMatchFeasibility(
  pricingLogisticsClient: PricingLogisticsClient,
  trip: Trip,
  shipment: Shipment,
  logger: ShipmentsServiceLogger | undefined
): Promise<boolean> {
  try {
    const result = await pricingLogisticsClient.evaluateCandidates({
      trip: {
        id: trip.id,
        originLat: trip.originLat,
        originLng: trip.originLng,
        destinationLat: trip.destinationLat,
        destinationLng: trip.destinationLng,
        departureAt: trip.departureAt.toISOString(),
      },
      candidates: [
        {
          id: shipment.id,
          pickupLat: shipment.pickupLat,
          pickupLng: shipment.pickupLng,
          dropoffLat: shipment.deliveryLat,
          dropoffLng: shipment.deliveryLng,
          pickupWindowStart: pickupWindowInstant(shipment.pickupDate, shipment.pickupTimeWindowStart).toISOString(),
          pickupWindowEnd: pickupWindowInstant(shipment.pickupDate, shipment.pickupTimeWindowEnd).toISOString(),
        },
      ],
    });
    return result.evaluations[0]?.feasible === true;
  } catch (err) {
    logger?.warn(
      { err, event: "trip_match_routing_evaluation_failed", shipmentId: shipment.id, tripId: trip.id },
      "No se pudo evaluar el desvío real del viaje contra pricing-logistics -- se descarta el match sin notificar"
    );
    return false;
  }
}

/**
 * MOVO-179 (AC1-AC5): quinto disparador de `notifications-client.ts` -- al publicarse
 * un envío (`acceptShipment`), avisa a los transportistas con un viaje `active`
 * declarado cuyo corredor contiene tanto el retiro como la entrega del envío (matching
 * inverso de MOVO-161/50, `tripRepository.findDeclaredTripsMatchingShipment`), y cuya
 * ruta real confirma que el desvío es viable (`evaluateTripMatchFeasibility`, sobre
 * `pricing-logistics`). AC4: de-duplica por `carrierId`, no por `tripId` -- si el mismo
 * transportista matchea con más de un viaje viable, se notifica una sola vez,
 * referenciando el viaje con `departureAt` más próximo (decisión propia, el AC no fija
 * el criterio de desempate). Best-effort por notificación, mismo patrón
 * try/catch+`logger?.warn` que el resto de los disparadores de este archivo -- un
 * fallo de un transportista no frena el resto ni la transición ya commiteada.
 */
async function dispatchTripMatchPushes(
  tripRepository: TripRepository | undefined,
  pricingLogisticsClient: PricingLogisticsClient | undefined,
  notificationsClient: NotificationsClient | undefined,
  usersClient: UsersClient,
  logger: ShipmentsServiceLogger | undefined,
  radiusKm: number,
  shipment: Shipment
): Promise<void> {
  if (!tripRepository || !pricingLogisticsClient || !notificationsClient) {
    return;
  }

  try {
    // MOVO-175 (DD-026): no avisar a transportistas con un bloqueo con el emisor o
    // el receptor -- no podrían ofertar igual. Falla abierto, como el resto del push.
    const [senderBlocks, receiverBlocks] = await Promise.all([
      safeBlockRelatedUserIds(usersClient, shipment.senderId, logger),
      safeBlockRelatedUserIds(usersClient, shipment.receiverId, logger),
    ]);
    const geometricCandidates = await tripRepository.findDeclaredTripsMatchingShipment({
      pickupLat: shipment.pickupLat,
      pickupLng: shipment.pickupLng,
      deliveryLat: shipment.deliveryLat,
      deliveryLng: shipment.deliveryLng,
      excludeCarrierIds: [...new Set([shipment.senderId, shipment.receiverId, ...senderBlocks, ...receiverBlocks])],
      radiusKm,
      // MOVO-314: solo viajes que salen dentro de la ventana de retiro del envío.
      ...(shipment.pickupDate && shipment.pickupTimeWindowStart && shipment.pickupTimeWindowEnd
        ? {
            pickupWindow: {
              start: pickupWindowInstant(shipment.pickupDate, shipment.pickupTimeWindowStart),
              end: pickupWindowEndInstant(shipment.pickupDate, shipment.pickupTimeWindowEnd),
            },
          }
        : {}),
    });

    if (geometricCandidates.length === 0) {
      return;
    }

    const feasibility = await Promise.all(
      geometricCandidates.map(async (trip) => ({
        trip,
        feasible: await evaluateTripMatchFeasibility(pricingLogisticsClient, trip, shipment, logger),
      }))
    );
    const feasibleTrips = feasibility.filter((c) => c.feasible).map((c) => c.trip);

    if (feasibleTrips.length === 0) {
      return;
    }

    const sortedByDeparture = [...feasibleTrips].sort(
      (a, b) => a.departureAt.getTime() - b.departureAt.getTime()
    );
    const tripByCarrierId = new Map<string, (typeof sortedByDeparture)[number]>();
    for (const trip of sortedByDeparture) {
      if (!tripByCarrierId.has(trip.carrierId)) {
        tripByCarrierId.set(trip.carrierId, trip);
      }
    }

    await Promise.all(
      [...tripByCarrierId.values()].map(async (trip) => {
        try {
          const { title, body } = renderNotificationTrigger("tripMatch", {
            originShort: shortAddress(trip.originAddress),
            destinationShort: shortAddress(trip.destinationAddress),
          });
          await notificationsClient.sendPush({
            userId: trip.carrierId,
            title,
            body,
            category: notificationTriggerCategory("tripMatch"),
            data: { type: "trip_match", tripId: trip.id, shipmentId: shipment.id },
          });
        } catch (err) {
          logger?.warn(
            { err, event: "notification_dispatch_failed", shipmentId: shipment.id, tripId: trip.id },
            "No se pudo enviar la push de envío compatible con viaje"
          );
        }
      })
    );
  } catch (err) {
    logger?.warn(
      { err, event: "trip_match_dispatch_failed", shipmentId: shipment.id },
      "No se pudo evaluar/despachar las pushes de envío compatible con viaje"
    );
  }
}

/** Aviso al emisor cuando el barrido cancela su envío `published` por vencimiento de
 * la ventana de retiro — mismo patrón que `dispatchReceiverTimeoutPush` (best-effort,
 * nunca revienta el barrido), `type: "shipment_cancelled"` porque el resultado de
 * negocio es el mismo (el envío terminó cancelado), sin importar el motivo. */
async function dispatchPickupExpiredPush(
  notificationsClient: NotificationsClient,
  logger: FastifyBaseLogger | { info?: (obj: unknown, msg?: string) => void; warn: (obj: unknown, msg?: string) => void; error: (obj: unknown, msg?: string) => void } | undefined,
  shipment: Shipment
): Promise<void> {
  try {
    const { title, body } = renderNotificationTrigger("shipmentCancelledPickupExpired", undefined);
    await notificationsClient.sendPush({
      userId: shipment.senderId,
      title,
      body,
      category: notificationTriggerCategory("shipmentCancelledPickupExpired"),
      data: { shipmentId: shipment.id, type: "shipment_cancelled" },
    });
  } catch (err) {
    logger?.warn(
      { err, event: "notification_dispatch_failed", shipmentId: shipment.id },
      "No se pudo enviar la push de cancelación por vencimiento de retiro al emisor"
    );
  }
}

type SweepLogger =
  | FastifyBaseLogger
  | { info?: (obj: unknown, msg?: string) => void; warn: (obj: unknown, msg?: string) => void; error: (obj: unknown, msg?: string) => void }
  | undefined;

/** MOVO-258 (D1): retiro no realizado -- avisa a emisor, receptor y transportista, cada uno
 * con su propio copy. Un fallo de una push nunca frena a las otras. */
async function dispatchPickupMissedPushes(
  notificationsClient: NotificationsClient,
  logger: SweepLogger,
  shipment: Shipment
): Promise<void> {
  const targets: Array<{
    userId: string | null;
    trigger:
      | "shipmentCancelledPickupMissedSender"
      | "shipmentCancelledPickupMissedReceiver"
      | "shipmentCancelledPickupMissedCarrier";
  }> = [
    { userId: shipment.senderId, trigger: "shipmentCancelledPickupMissedSender" },
    { userId: shipment.receiverId, trigger: "shipmentCancelledPickupMissedReceiver" },
    { userId: shipment.carrierId, trigger: "shipmentCancelledPickupMissedCarrier" },
  ];
  await Promise.all(
    targets.map(async ({ userId, trigger }) => {
      if (!userId) return;
      try {
        const { title, body } = renderNotificationTrigger(trigger, undefined);
        await notificationsClient.sendPush({
          userId,
          title,
          body,
          category: notificationTriggerCategory(trigger),
          data: { shipmentId: shipment.id, type: "shipment_cancelled" },
        });
      } catch (err) {
        logger?.warn(
          { err, event: "notification_dispatch_failed", shipmentId: shipment.id, userId },
          "No se pudo enviar la push de retiro no realizado"
        );
      }
    })
  );
}

/** MOVO-270 (DD-052): retiro no realizado atribuido al transportista. El emisor recibe el aviso
 * de que no se presentó (con invitación a calificar si `rateCarrier`), el receptor el neutro de
 * siempre y el transportista uno propio (la penalidad le llega aparte, desde `registerWithdrawalPenalty`). */
async function dispatchPickupNoShowPushes(
  notificationsClient: NotificationsClient,
  logger: SweepLogger,
  shipment: Shipment,
  rateCarrier: boolean
): Promise<void> {
  const sends: Array<{ userId: string | null; title: string; body: string; category: ReturnType<typeof notificationTriggerCategory>; data: Record<string, unknown> }> = [
    {
      userId: shipment.senderId,
      ...renderNotificationTrigger("pickupNoShowSender", { rateCarrier }),
      category: notificationTriggerCategory("pickupNoShowSender"),
      data: { shipmentId: shipment.id, type: "shipment_cancelled", ...(rateCarrier ? { rateCarrier: true } : {}) },
    },
    {
      userId: shipment.receiverId,
      ...renderNotificationTrigger("shipmentCancelledPickupMissedReceiver", undefined),
      category: notificationTriggerCategory("shipmentCancelledPickupMissedReceiver"),
      data: { shipmentId: shipment.id, type: "shipment_cancelled" },
    },
    {
      userId: shipment.carrierId,
      ...renderNotificationTrigger("pickupNoShowCarrier", undefined),
      category: notificationTriggerCategory("pickupNoShowCarrier"),
      data: { shipmentId: shipment.id, type: "shipment_cancelled" },
    },
  ];
  await Promise.all(
    sends.map(async ({ userId, ...push }) => {
      if (!userId) return;
      try {
        await notificationsClient.sendPush({ userId, ...push });
      } catch (err) {
        logger?.warn(
          { err, event: "notification_dispatch_failed", shipmentId: shipment.id, userId },
          "No se pudo enviar la push de no-retiro atribuido al transportista"
        );
      }
    })
  );
}

/** MOVO-270 (DD-052): el transportista llegó al retiro y no hubo handshake -- el envío pasó a
 * disputa. Avisa a las tres partes, cada una con su copy. Un fallo de una push no frena a las otras. */
async function dispatchPickupDisputePushes(
  notificationsClient: NotificationsClient,
  logger: SweepLogger,
  shipment: Shipment,
  disputeId: string
): Promise<void> {
  const targets: Array<{
    userId: string | null;
    trigger: "pickupDisputeOpenedSender" | "pickupDisputeOpenedReceiver" | "pickupDisputeOpenedCarrier";
  }> = [
    { userId: shipment.senderId, trigger: "pickupDisputeOpenedSender" },
    { userId: shipment.receiverId, trigger: "pickupDisputeOpenedReceiver" },
    { userId: shipment.carrierId, trigger: "pickupDisputeOpenedCarrier" },
  ];
  await Promise.all(
    targets.map(async ({ userId, trigger }) => {
      if (!userId) return;
      try {
        const { title, body } = renderNotificationTrigger(trigger, undefined);
        await notificationsClient.sendPush({
          userId,
          title,
          body,
          category: notificationTriggerCategory(trigger),
          // MOVO-335: mismo `type` que la apertura por una parte, con el id para abrir el expediente.
          data: { type: "dispute_opened", disputeId, shipmentId: shipment.id },
        });
      } catch (err) {
        logger?.warn(
          { err, event: "notification_dispatch_failed", shipmentId: shipment.id, userId },
          "No se pudo enviar la push de disputa por retiro no realizado"
        );
      }
    })
  );
}

/** MOVO-108 (AC7) / MOVO-210: el envío se canceló -- avisa a cada transportista cuya oferta
 * quedó sin efecto (las `pending` vigentes y, antes de confirmarse el hold, el asignado). Un
 * fallo de una push nunca frena a las otras. MOVO-281: viaja como `offer_voided` con el
 * `offerId` para que el mobile abra el detalle de la oferta -- el del envío ya `cancelled` le
 * responde 403 a un transportista que no es parte de él. */
async function dispatchOfferVoidedPushes(
  notificationsClient: NotificationsClient,
  logger: SweepLogger,
  shipmentId: string,
  voidedOffers: Array<{ carrierId: string; offerId: string }>
): Promise<void> {
  await Promise.all(
    voidedOffers.map(async ({ carrierId, offerId }) => {
      try {
        const { title, body } = renderNotificationTrigger("offerVoidedByShipmentCancellation", undefined);
        await notificationsClient.sendPush({
          userId: carrierId,
          title,
          body,
          category: notificationTriggerCategory("offerVoidedByShipmentCancellation"),
          data: { type: "offer_voided", shipmentId, offerId },
        });
      } catch (err) {
        logger?.warn(
          { err, event: "notification_dispatch_failed", shipmentId, carrierId },
          "No se pudo notificar al transportista sobre la cancelación del envío"
        );
      }
    })
  );
}

/** MOVO-210: estados en los que la asignación todavía espera el pago. Pueden tener un hold vivo
 * (el emisor pagó y MP no resolvió) y, como las demás ofertas recién se cierran al confirmarse
 * el hold, también ofertas `pending` vigentes. */
const AWAITING_FUNDING_STATUSES: readonly ShipmentStatus[] = [
  ShipmentStatus.ASSIGNMENT_PENDING,
  ShipmentStatus.ASSIGNED_UNFUNDED,
];

/** MOVO-310: estados desde los que el transportista asignado se puede bajar del envío. */
const CARRIER_WITHDRAWABLE_STATUSES: readonly ShipmentStatus[] = [...AWAITING_FUNDING_STATUSES, ShipmentStatus.ASSIGNED];

/** MOVO-258 (D6): día de retiro sin oferta aceptada pero con ofertas vigentes -- avisa al
 * emisor UNA vez por envío (la clave de dedupe vive más que cualquier ventana de retiro). Si la
 * push falla se libera la clave: sin eso, un `notifications` caído dejaba al emisor sin aviso
 * durante los 7 días del TTL. */
async function dispatchOffersNeedReviewPush(
  notificationsClient: NotificationsClient,
  logger: SweepLogger,
  shipment: Shipment,
  pendingCount: number,
  claimOnce: ShipmentsServiceOptions["claimNotificationOnce"],
  releaseClaim: ShipmentsServiceOptions["releaseNotificationClaim"]
): Promise<void> {
  const claimKey = `offers-need-review:${shipment.id}`;
  let claimed = false;
  try {
    if (!claimOnce || !(await claimOnce(claimKey, 7 * 24 * 60 * 60))) {
      return;
    }
    claimed = true;
    const { title, body } = renderNotificationTrigger("offersNeedReview", { pendingCount });
    await notificationsClient.sendPush({
      userId: shipment.senderId,
      title,
      body,
      category: notificationTriggerCategory("offersNeedReview"),
      data: { shipmentId: shipment.id, type: "shipment" },
    });
  } catch (err) {
    logger?.warn(
      { err, event: "notification_dispatch_failed", shipmentId: shipment.id },
      "No se pudo avisar al emisor que tiene ofertas para revisar"
    );
    if (claimed && releaseClaim) {
      try {
        await releaseClaim(claimKey);
      } catch (releaseErr) {
        logger?.warn(
          { err: releaseErr, event: "notification_claim_release_failed", shipmentId: shipment.id },
          "No se pudo liberar la clave de dedupe del aviso de ofertas para revisar"
        );
      }
    }
  }
}

/** MOVO-258 (D4): le pregunta al transportista si tuvo un inconveniente con la entrega. */
async function dispatchTransitAnomalyPush(
  notificationsClient: NotificationsClient,
  logger: SweepLogger,
  shipment: Shipment
): Promise<void> {
  if (!shipment.carrierId) return;
  try {
    const { title, body } = renderNotificationTrigger("transitAnomalyCheck", undefined);
    await notificationsClient.sendPush({
      userId: shipment.carrierId,
      title,
      body,
      category: notificationTriggerCategory("transitAnomalyCheck"),
      data: { shipmentId: shipment.id, type: "shipment" },
    });
  } catch (err) {
    logger?.warn(
      { err, event: "notification_dispatch_failed", shipmentId: shipment.id },
      "No se pudo enviar la push de chequeo de entrega al transportista"
    );
  }
}

/** MOVO-278 (DD-045): aviso previo al transportista -- si no confirma la entrega, el envío
 * demorado pasa a disputa y queda bloqueado para operar. */
async function dispatchTransitAnomalyWarningPush(
  notificationsClient: NotificationsClient,
  logger: SweepLogger,
  shipment: Shipment
): Promise<void> {
  if (!shipment.carrierId) return;
  try {
    const { title, body } = renderNotificationTrigger("transitAnomalyDisputeWarning", undefined);
    await notificationsClient.sendPush({
      userId: shipment.carrierId,
      title,
      body,
      category: notificationTriggerCategory("transitAnomalyDisputeWarning"),
      data: { shipmentId: shipment.id, type: "shipment" },
    });
  } catch (err) {
    // Evento propio: `warnedAt` ya quedó persistido y no se reintenta, así que este log es lo único
    // que permite contar a los transportistas que van a la disputa sin haber recibido el aviso.
    logger?.warn(
      { err, event: "transit_anomaly_warning_push_failed", shipmentId: shipment.id, carrierId: shipment.carrierId },
      "No se pudo enviar la push de aviso previo a la disputa al transportista"
    );
  }
}

/** MOVO-278 (DD-045): el envío demorado pasó a disputa -- avisa a emisor, receptor y
 * transportista, cada uno con su propio copy. Un fallo de una push nunca frena a las otras. */
async function dispatchTransitAnomalyDisputePushes(
  notificationsClient: NotificationsClient,
  logger: SweepLogger,
  shipment: Shipment,
  disputeId: string
): Promise<void> {
  const targets: Array<{
    userId: string | null;
    trigger:
      | "transitAnomalyDisputeOpenedSender"
      | "transitAnomalyDisputeOpenedReceiver"
      | "transitAnomalyDisputeOpenedCarrier";
  }> = [
    { userId: shipment.senderId, trigger: "transitAnomalyDisputeOpenedSender" },
    { userId: shipment.receiverId, trigger: "transitAnomalyDisputeOpenedReceiver" },
    { userId: shipment.carrierId, trigger: "transitAnomalyDisputeOpenedCarrier" },
  ];
  await Promise.all(
    targets.map(async ({ userId, trigger }) => {
      if (!userId) return;
      try {
        const { title, body } = renderNotificationTrigger(trigger, undefined);
        await notificationsClient.sendPush({
          userId,
          title,
          body,
          category: notificationTriggerCategory(trigger),
          // MOVO-335: mismo `type` que la apertura por una parte, con el id para abrir el expediente.
          data: { type: "dispute_opened", disputeId, shipmentId: shipment.id },
        });
      } catch (err) {
        logger?.warn(
          { err, event: "notification_dispatch_failed", shipmentId: shipment.id, userId },
          "No se pudo enviar la push de disputa automática por entrega demorada"
        );
      }
    })
  );
}

export interface ShipmentsServiceOptions {
  receiverConfirmationTimeoutHours?: number;
  /** MOVO-253: horas que tiene el emisor para elegir otro receptor tras un rechazo
   * (`RECEIVER_REDESIGNATION_TIMEOUT_HOURS`), con tope en la ventana de retiro. */
  receiverRedesignationTimeoutHours?: number;
  /** Requerido solo para `cancelShipment` (AC7 de MOVO-108, notificar ofertas
   * pendientes) — el barrido de MOVO-130 no lo necesita, nunca cancela por esa vía. */
  offerRepository?: OfferRepository;
  /** MOVO-116 (DD-036): cuenta de MP del transportista para el bloqueo de ofertar (sin él,
   * ofertar lanza: no se saltea el chequeo). MOVO-210 (AC12): también libera el hold al cancelar
   * un envío con la reserva creada (`cancelShipment` desde `assignment_pending` y el barrido de
   * retiro no realizado); sin cliente inyectado no se llama a payments por ese camino. */
  paymentsClient?: PaymentsClient;
  /** Requerido solo para `createShipment` (MOVO-82) — mismo criterio que
   * `offerRepository`: viaja en `opts` en vez de como parámetro posicional propio,
   * para no romper la firma que ya usan `acceptShipment`/`rejectShipment`/el barrido
   * de MOVO-130. Sin cliente inyectado, `createShipment` degrada directo a "precio a
   * estimar" (mismo resultado que si el cliente estuviera pero fallara, AC6). */
  pricingClient?: PricingClient;
  /**
   * Requerido solo para `createOfferForShipment` (MOVO-143, AC7): resuelve
   * `carrierRatingAtOffer` sin HTTP contra sí mismo -- criterio documentado en
   * MOVO-147 (`ratings.service.ts#getReputationSummary` es una llamada local, misma
   * DB/proceso). Inyectado como callback en vez de importar `ratings.service.ts`
   * directo acá para no acoplar este servicio a la construcción completa de
   * `RatingsService` (repositorio + config de reputación), que ya arma
   * `shipments.routes.ts`.
   */
  getCarrierReputationScore?: (carrierId: string) => Promise<number | null>;
  /** Requerido solo para `createOfferForShipment` (MOVO-187): equivalente de
   * `getCarrierReputationScore` para `senderRatingAtOffer` (`getReputationSummary
   * (senderId).asSender.reputationScore`), misma llamada local sin HTTP. */
  getSenderReputationScore?: (senderId: string) => Promise<number | null>;
  /** Requerido solo para `createOfferForShipment` cuando el caller manda `tripId`
   * (MOVO-162) -- valida que el viaje exista, sea del mismo transportista y siga
   * `active` antes de dejar que la oferta lo referencie. */
  tripRepository?: TripRepository;
  /** Requerido para `getMyRoute` (MOVO-206) -- solver de optimización VRPTW. */
  pricingLogisticsClient?: PricingLogisticsClient;
  /** MOVO-346: camino por calles de `getMyRoute`. Sin store, la ruta sale sin `polyline`. */
  routePolylineStore?: CarrierRoutePolylineStore;
  /**
   * Requerido solo para `listPendingRatings` (MOVO-222) -- resuelve qué calificaciones
   * ya hizo el caller (`listByRaterForShipments`). Sin repositorio inyectado degrada a
   * lista vacía, mismo criterio best-effort que `pricingClient` en `createShipment`:
   * varios tests existentes construyen el servicio sin pasar todas las opciones.
   */
  ratingRepository?: RatingRepository;
  /** MOVO-179: radio de desvío (km) para el matching inverso de `dispatchTripMatchPushes`
   * en `acceptShipment` -- mismo valor (`TRIP_DEFAULT_MAX_DETOUR_KM`) que usa
   * `trips.service.ts#getTripMatches` como default, sin override por viaje (`Trip` no
   * persiste un `radiusKm` propio). Sin este valor inyectado, el trigger no dispara
   * (mismo criterio best-effort/opcional que `tripRepository`). */
  tripMatchDetourRadiusKm?: number;
  /** Requerido para `quoteShipmentPrice` y para `createShipment` con `quoteId`
   * (MOVO-255) -- cotizaciones congeladas en Redis. */
  quoteStore?: QuoteStore;
  /** MOVO-258 (D1): horas de gracia tras cerrar la ventana de retiro antes de cancelar
   * un envío con transportista (`PICKUP_MISSED_GRACE_HOURS`, default 24). */
  pickupMissedGraceHours?: number;
  /** MOVO-258 (D4): plazo fijo (horas desde el retiro) para un `in_transit` cuya oferta
   * no declaró entrega estimada (`IN_TRANSIT_ANOMALY_FALLBACK_HOURS`, default 48). */
  transitAnomalyFallbackHours?: number;
  /** MOVO-278 (DD-045): horas desde la marca de D4 hasta el aviso previo al transportista
   * (`IN_TRANSIT_ANOMALY_WARN_AFTER_HOURS`, default 12). */
  transitAnomalyWarnAfterHours?: number;
  /** MOVO-278 (DD-045): horas desde la marca de D4 hasta pasar el envío a `disputed`
   * (`IN_TRANSIT_ANOMALY_DISPUTE_AFTER_HOURS`, default 24). */
  transitAnomalyDisputeAfterHours?: number;
  /** MOVO-258 (D6): dedupe de avisos de los barridos -- devuelve `true` solo la primera
   * vez que se reclama `key` dentro de `ttlSeconds` (Redis `SET NX` en el plugin). Sin
   * esta dependencia el aviso de "ofertas para revisar" no se manda: un barrido corre
   * cada pocos minutos y repetiría la push en cada vuelta. */
  claimNotificationOnce?: (key: string, ttlSeconds: number) => Promise<boolean>;
  /** Deshace un `claimNotificationOnce` cuando el envío de la push falló, para que el
   * próximo barrido lo reintente en vez de dar el aviso por mandado durante todo el TTL. */
  releaseNotificationClaim?: (key: string) => Promise<void>;
  /**
   * MOVO-307: cobra en línea la penalidad de una cancelación tardía (`app.settlements`, el
   * mismo service que retoma el barrido). Sin él la penalidad queda `pending` hasta el
   * barrido. Lanza si no se pudo cobrar: `cancelShipment` lo atrapa (el envío ya está
   * cancelado).
   */
  settleCancellationPenalty?: (shipmentId: string) => Promise<unknown>;
  /**
   * MOVO-310: registra en línea la penalidad de una baja del transportista como deuda en su
   * cuenta corriente (`app.settlements`, mismo criterio que `settleCancellationPenalty`). Sin él
   * queda `pending` hasta el barrido.
   */
  registerWithdrawalPenalty?: (offerId: string) => Promise<unknown>;
  /** MOVO-37: `CASH_SHIPMENT_MAX_CARRIER_DEBT_ARS`, tope de deuda del transportista para ofertar en efectivo. Sin él,
   * ofertar en un envío en efectivo lanza (no se saltea el chequeo). */
  cashShipmentMaxCarrierDebtArs?: number;
  /**
   * MOVO-270 (DD-052): evidencia GPS del retiro. La usan el barrido de retiro no realizado (sin
   * ella atribuye todo como "sin evidencia", salvo el viaje nunca iniciado) y la cotización de la
   * cancelación del emisor (AC13).
   */
  pickupEvidenceRepository?: PickupEvidenceRepository;
  /** MOVO-270 (AC12): la push al emisor de un no-retiro atribuido invita a calificar al
   * transportista. Apagado hasta que MOVO-337 habilite calificar envíos no entregados
   * (`PICKUP_NO_SHOW_RATING_INVITE_ENABLED`). */
  pickupNoShowRatingInviteEnabled?: boolean;
}

export type ShipmentsService = ReturnType<typeof createShipmentsService>;

export function createShipmentsService(
  repository: ShipmentRepository,
  usersClient: UsersClient,
  notificationsClient?: NotificationsClient,
  logger?: FastifyBaseLogger | { info: (obj: unknown, msg?: string) => void; warn: (obj: unknown, msg?: string) => void; error: (obj: unknown, msg?: string) => void },
  opts: ShipmentsServiceOptions = {}
) {
  const timeoutHours = opts.receiverConfirmationTimeoutHours ?? 48;
  const redesignationTimeoutHours = opts.receiverRedesignationTimeoutHours ?? 48;
  const pickupMissedGraceHours = opts.pickupMissedGraceHours ?? 24;
  const transitAnomalyFallbackHours = opts.transitAnomalyFallbackHours ?? 48;
  const transitAnomalyWarnAfterHours = opts.transitAnomalyWarnAfterHours ?? 12;
  const transitAnomalyDisputeAfterHours = opts.transitAnomalyDisputeAfterHours ?? 24;
  const offerRepository = opts.offerRepository;
  const paymentsClient = opts.paymentsClient;

  function requirePaymentsClient(method: string): PaymentsClient {
    if (!opts.paymentsClient) {
      throw new Error(`${method} requiere paymentsClient (ShipmentsServiceOptions) para un envío en efectivo.`);
    }
    return opts.paymentsClient;
  }

  const pricingClient = opts.pricingClient;
  const pricingLogisticsClient = opts.pricingLogisticsClient;
  const routePolylineStore = opts.routePolylineStore;
  const getCarrierReputationScore = opts.getCarrierReputationScore;
  const getSenderReputationScore = opts.getSenderReputationScore;
  const tripRepository = opts.tripRepository;

  /** MOVO-270 (AC13): ¿hay evidencia GPS de que el transportista llegó al retiro? Solo importa en `assigned`. */
  async function carrierArrivedAtPickup(shipment: Shipment): Promise<boolean> {
    if (shipment.status !== ShipmentStatus.ASSIGNED || !shipment.carrierId || !opts.pickupEvidenceRepository) return false;
    return Boolean((await opts.pickupEvidenceRepository.find(shipment.id, shipment.carrierId))?.arrivedAt);
  }
  const ratingRepository = opts.ratingRepository;
  const tripMatchDetourRadiusKm = opts.tripMatchDetourRadiusKm;
  const quoteStore = opts.quoteStore;

  /**
   * MOVO-210 (AC12): libera el hold de un envío que YA se canceló. Nunca lanza: el envío no se
   * puede "descancelar", así que una liberación fallida queda logueada y el hold vence solo en MP.
   */
  /** MOVO-310: el envío existe, el caller es su transportista asignado y todavía se puede bajar. */
  async function findWithdrawableShipment(shipmentId: string, callerId: string): Promise<Shipment> {
    const shipment = await repository.findById(shipmentId);
    if (!shipment) {
      throw new ApiError(404, "NOT_FOUND", "Envío no encontrado.");
    }
    if (shipment.carrierId !== callerId) {
      throw new ApiError(403, "AUTH_FORBIDDEN", "Solo el transportista asignado puede bajarse de este envío.");
    }
    if (!CARRIER_WITHDRAWABLE_STATUSES.includes(shipment.status)) {
      throw new ApiError(409, "SHIPMENT_INVALID_TRANSITION", "Ya no te podés bajar de este envío.");
    }
    return shipment;
  }

  async function releaseHoldAfterCancel(client: PaymentsClient, shipmentId: string): Promise<void> {
    try {
      await releaseHoldBeforeCancel(client, shipmentId, logger);
    } catch (err) {
      logger?.error(
        { err, event: "funding_hold_release_after_cancel_failed", shipmentId },
        "El envío se canceló pero no se pudo liberar el hold: vence solo en MP",
      );
    }
  }

  function requireQuoteStore(): QuoteStore {
    if (!quoteStore) {
      throw new Error("quoteStore no inyectado -- requerido para cotizaciones congeladas (MOVO-255)");
    }
    return quoteStore;
  }

  async function consumeFrozenQuote(quoteId: string, senderId: string, input: ShipmentQuoteRequest) {
    const result = await requireQuoteStore().consume(quoteId, senderId, quoteFingerprint(input));
    if (result.status === "expired") {
      throw new ApiError(409, "QUOTE_EXPIRED", "La cotización venció. Volvé a cotizar el envío.");
    }
    if (result.status === "mismatch") {
      throw new ApiError(
        409,
        "QUOTE_MISMATCH",
        "Los datos del envío cambiaron después de cotizar. Volvé a cotizar el envío."
      );
    }
    const { suggestedPriceArs, calculationMethod, highDemand, breakdown, demandContext } = result.quote;
    return { suggestedPriceArs, calculationMethod, highDemand, ...(breakdown ? { breakdown } : {}), ...(demandContext ? { demandContext } : {}) };
  }

  return {
    /**
     * MOVO-255 (DD-028): cotización previa del resumen del wizard. Misma función de
     * precio que `createShipment` (`quoteShipment`), así el número que ve el emisor es
     * el que se guarda al crear. Con precio, lo congela en Redis por
     * `SHIPMENT_QUOTE_TTL_SECONDS`; sin precio (pricing caído) no guarda nada.
     */
    async quoteShipmentPrice(senderId: string, input: ShipmentQuoteRequest): Promise<ShipmentQuoteResponse> {
      assertPickupDeliveryApart(input);
      const store = requireQuoteStore();

      const quote = await quoteShipment(
        { pricingClient, shipmentRepository: repository, tripRepository, logger },
        priceQuoteInput(input)
      );
      if (quote.suggestedPriceArs === null || quote.calculationMethod === null) {
        logger?.warn(
          { event: "pricing_quote_unavailable", senderId },
          "No se pudo cotizar el envío -- el resumen muestra 'precio a estimar'"
        );
        return { quoteId: null, suggestedPriceArs: null, highDemand: null, calculationMethod: null, expiresAt: null };
      }

      const { quoteId, expiresAt } = await store.save({
        userId: senderId,
        suggestedPriceArs: quote.suggestedPriceArs,
        highDemand: quote.highDemand,
        calculationMethod: quote.calculationMethod,
        ...(quote.breakdown ? { breakdown: quote.breakdown } : {}),
        ...(quote.demandContext ? { demandContext: quote.demandContext } : {}),
        fingerprint: quoteFingerprint(input),
      });
      return {
        quoteId,
        suggestedPriceArs: quote.suggestedPriceArs,
        highDemand: quote.highDemand,
        calculationMethod: quote.calculationMethod,
        expiresAt: expiresAt.toISOString(),
      };
    },

    async createShipment(input: CreateShipmentServiceInput): Promise<Shipment> {
      // AC4 — auto-designación, primero por ser el chequeo más barato (sin I/O).
      if (input.senderId === input.receiverId) {
        throw new ApiError(422, "SHIPMENT_RECEIVER_IS_SENDER", "No podés designarte a vos mismo como receptor.");
      }

      // MOVO-126 — retiro y entrega no pueden ser la misma ubicación, todavía sin I/O.
      assertPickupDeliveryApart(input);

      // AC6 — validación de fecha/franja, todavía sin I/O.
      const windowStartAt = combineDateAndTime(input.pickupDate, input.pickupTimeWindowStart);
      const windowEndAt = combineDateAndTime(input.pickupDate, input.pickupTimeWindowEnd);
      if (windowEndAt <= windowStartAt) {
        throw new ApiError(
          422,
          "SHIPMENT_PICKUP_WINDOW_INVALID",
          "El fin de la franja de retiro debe ser posterior al inicio."
        );
      }
      // DD-060: una franja en curso sigue sirviendo; solo se rechaza la que ya terminó.
      if (toRealInstant(windowEndAt) <= new Date()) {
        throw new ApiError(422, "SHIPMENT_PICKUP_WINDOW_IN_PAST", "La franja de retiro ya terminó.");
      }

      // AC5 — el receptor tiene que existir y tener KYC de identidad aprobado.
      // `PublicProfile.isVerified` ya es exactamente `kycStatusIdentity === APPROVED`
      // del lado de svc-users (models/user-profile.ts#toPublicProfile).
      const receiverProfile = await usersClient.findPublicProfile(input.receiverId, input.senderId);
      if (!receiverProfile) {
        throw new ApiError(404, "USER_NOT_FOUND", "El receptor indicado no existe.");
      }
      if (!receiverProfile.isVerified) {
        throw new ApiError(
          422,
          "SHIPMENT_RECEIVER_KYC_NOT_APPROVED",
          "El receptor todavía no tiene su identidad verificada."
        );
      }
      // MOVO-175 (DD-026): no se puede designar como receptor a alguien con un bloqueo.
      await assertNotBlocked(usersClient, input.senderId, [input.receiverId]);

      // MOVO-37: en efectivo, sin deuda del emisor. Antes de consumir la cotización, igual que los 422 de arriba.
      const paymentMethod = input.paymentMethod ?? PaymentMethod.CARD;
      if (paymentMethod === PaymentMethod.CASH) {
        await assertSenderCanPayCash(requirePaymentsClient("createShipment"), input.senderId);
      }

      // MOVO-255 (DD-028): con `quoteId`, precio congelado sin volver a llamar a
      // pricing. Se consume recién acá, después de las validaciones de arriba, para que
      // un 422 por el receptor o la franja no queme la cotización. Un `quoteId`
      // inválido nunca cae a recalcular: eso anularía el precio que vio el emisor.
      //
      // Sin `quoteId` (builds viejos del mobile), MOVO-82: `quoteShipment` nunca lanza
      // -- degrada a "precio a estimar" (todo `null`) ante cualquier falla de
      // movo-svc-pricing-logistics (AC6), sin cliente inyectado, o datos incompletos.
      // MOVO-138: antes cuenta la demanda de la zona de retiro.
      // MOVO-325: ciudad del retiro y de la entrega (para filtrar en el panel) y nombre del emisor (para
      // listar y buscar). Best-effort: ningún fallo de svc-users frena la creación. Se lanzan acá y se
      // esperan recién antes de persistir, así su latencia se solapa con la de la cotización.
      const enrichment = Promise.all([
        usersClient.findCity(input.pickupLat, input.pickupLng, input.senderId),
        usersClient.findCity(input.deliveryLat, input.deliveryLng, input.senderId),
        resolveSnapshotProfile(usersClient, input.senderId, "emisor", logger),
      ]);

      const quote =
        input.quoteId !== undefined
          ? await consumeFrozenQuote(input.quoteId, input.senderId, input)
          : await quoteShipment(
              { pricingClient, shipmentRepository: repository, tripRepository, logger },
              priceQuoteInput(input)
            );

      if (quote.suggestedPriceArs === null) {
        logger?.warn(
          { event: "pricing_quote_unavailable", senderId: input.senderId },
          "No se pudo obtener un precio sugerido -- el envío se crea con 'precio a estimar'"
        );
      }

      // MOVO-130 AC1 (fix): deadline = min(now + RECEIVER_CONFIRMATION_TIMEOUT_HOURS, pickupDate + pickupTimeWindowEnd).
      // El timeout configurable es el máximo posible, pero si la ventana de retiro cierra antes,
      // se usa ese momento como tope: no tiene sentido que el receptor pueda aceptar un envío
      // cuya ventana de retiro ya cerró. `windowEndAt` viene anclado como reloj de pared
      // argentino (ver `combineDateAndTime`), así que hay que pasarlo por `toRealInstant`
      // antes de compararlo/persistirlo junto a instantes reales como `timeoutDeadline`.
      const receiverConfirmationDeadline = deadlineCappedByPickupWindow(
        new Date(),
        timeoutHours,
        toRealInstant(windowEndAt)
      );

      const [pickupCity, deliveryCity, senderProfile] = await enrichment;

      const created = await repository.create({
        senderId: input.senderId,
        receiverId: input.receiverId,
        pickupCity,
        deliveryCity,
        packageType: input.packageType,
        weightKg: input.weightKg,
        lengthCm: input.lengthCm,
        widthCm: input.widthCm,
        heightCm: input.heightCm,
        oversized: input.oversized ?? false,
        description: input.description,
        pickupAddress: input.pickupAddress,
        pickupLat: input.pickupLat,
        pickupLng: input.pickupLng,
        deliveryAddress: input.deliveryAddress,
        deliveryLat: input.deliveryLat,
        deliveryLng: input.deliveryLng,
        pickupDate: anchorDateUtc(input.pickupDate),
        pickupTimeWindowStart: toEpochTime(input.pickupTimeWindowStart),
        pickupTimeWindowEnd: toEpochTime(input.pickupTimeWindowEnd),
        suggestedPriceArs: quote.suggestedPriceArs,
        calculationMethod: quote.calculationMethod,
        highDemand: quote.highDemand,
        distanceKm:
          quote.breakdown?.distanceKm ??
          roadDistanceEstimateKm(input.pickupLat, input.pickupLng, input.deliveryLat, input.deliveryLng),
        quoteBreakdown: quote.breakdown ?? null,
        demandPublishedShipments: quote.demandContext?.publishedShipments ?? null,
        demandAvailableCarriers: quote.demandContext?.availableCarriers ?? null,
        receiverConfirmationDeadline,
        paymentMethod,
      });

      await recordDisplayNamesSafely(repository, logger, [
        { userId: input.senderId, name: senderProfile?.fullName },
        { userId: input.receiverId, name: receiverProfile.fullName },
      ]);

      // AC1/AC5 de MOVO-108: best-effort, nunca bloquea la creación ya confirmada.
      // El cliente puede rechazar (notifications-client.ts) -- mismo patrón caller-side
      // try/catch+log que dispatchReceiverDecisionPush (MOVO-129), pero acá sí se espera
      // (no fire-and-forget): no hay razón de negocio para no esperar el intento antes
      // de responder, a diferencia de accept/reject donde la latencia extra no aporta.
      if (notificationsClient) {
        await dispatchShipmentCreatedPush(notificationsClient, usersClient, logger, created);
      }

      return created;
    },

    /**
     * MOVO-37 (B1): el emisor cambia la modalidad de pago mientras el envío no recibió ninguna oferta (el
     * transportista oferta sabiendo cómo cobra). Pasar a efectivo exige no tener deuda, igual que al crear. El
     * cambio es un compare-and-swap (`updatePaymentMethod`): si entremedio llegó una oferta, 409.
     */
    async updatePaymentMethod(shipmentId: string, callerId: string, paymentMethod: PaymentMethod): Promise<Shipment> {
      const shipment = await repository.findById(shipmentId);
      if (!shipment) {
        throw new ApiError(404, "NOT_FOUND", "Envío no encontrado.");
      }
      if (shipment.senderId !== callerId) {
        throw new ApiError(403, "AUTH_FORBIDDEN", "Solo el emisor puede cambiar cómo se paga el envío.");
      }
      if (shipment.paymentMethod === paymentMethod) return shipment;
      if (paymentMethod === PaymentMethod.CASH) {
        await assertSenderCanPayCash(requirePaymentsClient("updatePaymentMethod"), callerId);
      }
      const updated = await repository.updatePaymentMethod(
        shipmentId,
        callerId,
        paymentMethod,
        PAYMENT_METHOD_EDITABLE_STATUSES
      );
      if (!updated) {
        throw new ApiError(
          409,
          "SHIPMENT_PAYMENT_METHOD_LOCKED",
          "Ya no podés cambiar cómo se paga este envío: recibió ofertas o ya no está publicado."
        );
      }
      return updated;
    },

    /**
     * AC8 de MOVO-142: además de las partes (emisor/receptor/transportista asignado/
     * admin, mismo criterio que `assertShipmentAccess`), un transportista verificado
     * (rol `carrier` + KYC de identidad aprobado) ve un envío `published` ajeno -- la
     * apertura de descubrimiento que necesita `GET /shipments/available`. Chequeo
     * inline porque ese caso necesita I/O async antes del 403 final.
     */
    async getShipmentDetail(
      shipmentId: string,
      callerId: string,
      callerRoles: UserRole[]
    ): Promise<ShipmentDetailResult> {
      const shipment = await repository.findById(shipmentId);
      if (!shipment) {
        throw new ApiError(404, "NOT_FOUND", "Envío no encontrado.");
      }

      // MOVO-244: si por inconsistencia previa agreedPriceArs es null pero el envío ya tiene
      // transportista asignado, completamos el precio pactado a partir de la oferta aceptada.
      if (shipment.agreedPriceArs === null && shipment.carrierId && offerRepository) {
        const offers = await offerRepository.listByShipment(shipment.id);
        const accepted = offers.find((o) => o.status === OfferStatus.ACCEPTED);
        if (accepted) {
          shipment.agreedPriceArs = accepted.priceOffered;
        }
      }

      if (hasShipmentAccess(shipment, callerId, callerRoles)) {
        if (paymentsClient && callerId === shipment.carrierId && DEBT_DISCOUNT_STATUSES.includes(shipment.status)) {
          return { ...shipment, ...(await resolveCarrierPaymentDisplay(paymentsClient, shipment)) };
        }
        return shipment;
      }

      if (shipment.status === ShipmentStatus.PUBLISHED) {
        // MOVO-211 AC6: el transportista cuya asignación se cayó por falta de pago entra por el
        // push "Envío liberado" y tiene que ver por qué, aunque ya no sea parte del envío. No
        // pasa por el chequeo de KYC ni recibe `offersSummary`: es su envío caído, no uno que
        // está evaluando.
        if (offerRepository) {
          const offers = await offerRepository.listByShipment(shipment.id);
          const own = offers.filter((o) => o.carrierId === callerId);
          // Si volvió a ofertar, lo está evaluando de nuevo: vista de descubrimiento normal.
          const lastEvent = own.some((o) => o.status === OfferStatus.ASSIGNMENT_LAPSED)
            ? await repository.findLatestEvent(shipment.id)
            : null;
          const lapsed = isLatestFundingLapseForCarrier(lastEvent, callerId, own);
          if (lapsed) return { ...shipment, viewerIsFormerCarrier: true };
        }
        await assertVerifiedCarrier(usersClient, callerId, callerRoles, CARRIER_READ_ROLE_MESSAGE);
        // MOVO-180 (adelantado): agregado de ofertas vigentes para el transportista
        // que está evaluando ofertar -- nunca bloquea la apertura del detalle si
        // falla o si el servicio corre sin `offerRepository` (algún test aislado).
        const [offersSummary, discounts] = await Promise.all([
          offerRepository ? computeOffersSummaryForCarrier(offerRepository, shipmentId, callerId) : null,
          // MOVO-37: en efectivo no hay cobro del que descontar la deuda.
          previewDebtDiscounts(paymentsClient, callerId,
            shipment.suggestedPriceArs != null && shipment.suggestedPriceArs > 0 && shipment.paymentMethod !== PaymentMethod.CASH
              ? [shipment.suggestedPriceArs]
              : []),
        ]);
        return { ...shipment, offersSummary, debtDiscount: discounts[0] ?? null };
      }

      throw new ApiError(403, "AUTH_FORBIDDEN", "No tenés permiso para ver este envío.");
    },

    async getShipmentEvents(shipmentId: string, callerId: string, callerRoles: UserRole[]): Promise<ShipmentEvent[]> {
      const shipment = await repository.findById(shipmentId);
      if (!shipment) {
        throw new ApiError(404, "NOT_FOUND", "Envío no encontrado.");
      }

      assertShipmentAccess(shipment, callerId, callerRoles);
      return repository.listEvents(shipmentId);
    },

    /**
     * AC1-AC5 de MOVO-144: lista las ofertas de un envío para el emisor. Usa
     * exclusivamente los snapshots ya guardados en la oferta
     * (`carrierNameAtOffer`/`carrierRatingAtOffer`, MOVO-102) — sin llamar a
     * `svc-users` por cada ítem (AC3). Por defecto solo devuelve ofertas
     * vigentes (`pending` efectivo, post expiración perezosa); `includeResolved`
     * suma las terminales (AC5).
     */
    async listShipmentOffers(
      shipmentId: string,
      callerId: string,
      callerRoles: UserRole[],
      query: ListShipmentOffersQuery = {}
    ): Promise<Offer[]> {
      const shipment = await repository.findById(shipmentId);
      if (!shipment) {
        throw new ApiError(404, "NOT_FOUND", "Envío no encontrado.");
      }

      assertIsSenderOrAdmin(shipment, callerId, callerRoles);

      if (!offerRepository) {
        throw new Error("listShipmentOffers requiere offerRepository (ShipmentsServiceOptions).");
      }

      // MOVO-189 (AC1/AC3): "vio la oferta" es una acción del EMISOR, no de un admin
      // que entra a auditar -- solo se marca cuando el caller es el emisor real.
      // Best-effort: un fallo acá nunca bloquea la respuesta 200 con las ofertas
      // (mismo criterio que las notificaciones push no bloqueantes).
      if (callerId === shipment.senderId) {
        try {
          await offerRepository.markPendingOffersViewedBySender(shipmentId);
        } catch (err) {
          logger?.warn(
            { err, event: "offer_viewed_mark_failed", shipmentId },
            "No se pudo marcar las ofertas como vistas por el emisor"
          );
        }
      }

      const offers = await offerRepository.listByShipment(shipmentId);
      // El emisor puede cancelar/el envío puede dejar de aceptar ofertas sin que
      // `cancelShipment` toque las filas de `offers` (solo notifica, ver
      // shipments.service.ts#cancelShipment) — filtrar acá por las ofertas
      // `pending` de un envío que ya no está `published`/`assignment_pending`
      // evita listarlas como vigentes/accionables cuando `POST /offers/:id/accept`
      // ya respondería 409 SHIPMENT_NOT_AVAILABLE_FOR_ASSIGNMENT.
      const shipmentAcceptsOffers =
        shipment.status === ShipmentStatus.PUBLISHED || shipment.status === ShipmentStatus.ASSIGNMENT_PENDING;
      const filtered = query.includeResolved
        ? offers
        : offers.filter((offer) => offer.status === OfferStatus.PENDING && shipmentAcceptsOffers);

      // MOVO-175 (DD-026): el emisor no ve ofertas pendientes de alguien con quien hay
      // un bloqueo (aceptarlas respondería 403 igual). Las resueltas sí se ven: una
      // oferta ya aceptada es un envío en curso, que el bloqueo no cancela. Un admin
      // ve todo. Falla abierto, como el feed.
      if (callerId !== shipment.senderId) {
        return sortOffers(filtered, query.sort ?? "price");
      }
      const blockedIds = new Set(await safeBlockRelatedUserIds(usersClient, callerId, logger));
      const visible = filtered.filter(
        (offer) => offer.status !== OfferStatus.PENDING || !blockedIds.has(offer.carrierId),
      );

      return sortOffers(visible, query.sort ?? "price");
    },

    /**
     * MOVO-143 (AC1-AC7/AC9): el transportista oferta un precio sobre un envío
     * `published`. Chequeo de rol primero (sin I/O, AC2), después el envío (AC1),
     * después que el caller no sea parte del envío (AC3) — mismo orden "más barato
     * primero" que el resto del servicio. `offer-repository.ts#create()` ya valida
     * `offeredDate` contra `pickupDate` (AC5, `OfferDateOutOfRangeError` -> 422) y la
     * duplicidad de oferta activa (AC4, `DuplicateActiveOfferError` -> 409) — no se
     * reimplementa acá.
     */
    async createOfferForShipment(input: CreateOfferForShipmentInput): Promise<CreateOfferForShipmentResult> {
      if (!offerRepository) {
        throw new Error("createOfferForShipment requiere offerRepository (ShipmentsServiceOptions).");
      }

      if (!paymentsClient) {
        throw new Error("createOfferForShipment requiere paymentsClient (ShipmentsServiceOptions).");
      }

      // MOVO-116 (DD-036): identidad + licencia + MP antes de cualquier lectura o
      // escritura del envío. Antes era `assertVerifiedCarrier` (sin licencia, MOVO-142).
      const eligibility = await assertCarrierCanOperate(
        { usersClient, paymentsClient, shipmentRepository: repository },
        input.carrierId,
        input.callerRoles
      );

      const shipment = await repository.findById(input.shipmentId);
      if (!shipment) {
        throw new ApiError(404, "NOT_FOUND", "Envío no encontrado.");
      }

      // AC1: solo se puede ofertar sobre un envío published.
      if (shipment.status !== ShipmentStatus.PUBLISHED) {
        throw new ApiError(
          409,
          "SHIPMENT_NOT_AVAILABLE_FOR_OFFER",
          "El envío no está disponible para recibir ofertas."
        );
      }
      // MOVO-258 (D6): un `published` con la ventana original vencida puede seguir vivo solo
      // porque tiene ofertas vigentes -- eso lo protege de la cancelación, pero no admite
      // ofertas NUEVAS (`isWithinOfferDateRange` dejaría ofertar hasta pickupDate + 3 días).
      if (isPickupWindowExpired(shipment.pickupDate, shipment.pickupTimeWindowEnd)) {
        throw new ApiError(
          409,
          "SHIPMENT_NOT_AVAILABLE_FOR_OFFER",
          "La ventana de retiro de este envío ya cerró: no recibe ofertas nuevas."
        );
      }

      assertIsNotShipmentParty(shipment, input.carrierId);
      // MOVO-175 (DD-026): falla cerrado -- sin confirmar que no hay bloqueo, no se oferta.
      await assertNotBlocked(usersClient, input.carrierId, [shipment.senderId, shipment.receiverId]);
      // MOVO-37 (B4): en efectivo, la deuda total del transportista no puede superar el tope.
      if (shipment.paymentMethod === PaymentMethod.CASH) {
        assertCarrierWithinCashDebtLimit(
          eligibility.debtBalanceArs,
          requireCashDebtLimit(opts.cashShipmentMaxCarrierDebtArs, "ShipmentsServiceOptions")
        );
      }

      if (input.priceNetArs <= 0) {
        throw new ApiError(422, "VALIDATION_FAILED", "El precio ofertado tiene que ser mayor a 0.");
      }

      // MOVO-177: la franja horaria alternativa de retiro es both-or-neither -- un
      // solo campo presente es un estado a medio construir que el cliente nunca
      // debería poder mandar, así que se lo trata como error de validación en vez de
      // interpretar cuál de los dos "vale".
      const hasOfferedPickupWindowStart = input.offeredPickupTimeWindowStart !== undefined;
      const hasOfferedPickupWindowEnd = input.offeredPickupTimeWindowEnd !== undefined;
      if (hasOfferedPickupWindowStart !== hasOfferedPickupWindowEnd) {
        throw new ApiError(
          422,
          "VALIDATION_FAILED",
          "La franja horaria de retiro propuesta requiere both inicio y fin, o ninguno."
        );
      }
      if (hasOfferedPickupWindowStart && hasOfferedPickupWindowEnd) {
        const offeredWindowStartAt = combineDateAndTime(input.offeredDate, input.offeredPickupTimeWindowStart!);
        const offeredWindowEndAt = combineDateAndTime(input.offeredDate, input.offeredPickupTimeWindowEnd!);
        if (offeredWindowEndAt <= offeredWindowStartAt) {
          throw new ApiError(
            422,
            "OFFER_PICKUP_WINDOW_INVALID",
            "El fin de la franja de retiro propuesta debe ser posterior al inicio."
          );
        }
      }

      // MOVO-180: los tres campos de entrega estimada son opcionales (el mobile
      // todavía no los recolecta), pero both-or-neither -- mandar uno o dos sin el
      // resto es un estado ambiguo. Validación puramente sincrónica, antes de
      // cualquier I/O (mismo criterio "más barato primero" que el resto del método).
      const hasEstimatedDelivery =
        input.estimatedDeliveryDate !== undefined ||
        input.estimatedDeliveryTimeWindowStart !== undefined ||
        input.estimatedDeliveryTimeWindowEnd !== undefined;
      let estimatedDeliveryDate: Date | null = null;
      let estimatedDeliveryTimeWindowStart: string | null = null;
      let estimatedDeliveryTimeWindowEnd: string | null = null;
      if (hasEstimatedDelivery) {
        if (
          input.estimatedDeliveryDate === undefined ||
          input.estimatedDeliveryTimeWindowStart === undefined ||
          input.estimatedDeliveryTimeWindowEnd === undefined
        ) {
          throw new ApiError(
            422,
            "VALIDATION_FAILED",
            "La entrega estimada requiere fecha y franja horaria completas, o ninguna de las tres."
          );
        }
        // Mismo criterio que la franja de retiro (AC6 más arriba): comparar los
        // objetos `Date` combinados, no los strings de horario normalizados.
        const estimatedWindowStartAt = combineDateAndTime(
          input.estimatedDeliveryDate,
          input.estimatedDeliveryTimeWindowStart
        );
        const estimatedWindowEndAt = combineDateAndTime(
          input.estimatedDeliveryDate,
          input.estimatedDeliveryTimeWindowEnd
        );
        if (estimatedWindowEndAt <= estimatedWindowStartAt) {
          throw new ApiError(
            422,
            "VALIDATION_FAILED",
            "La franja de entrega estimada tiene que terminar después de empezar."
          );
        }
        estimatedDeliveryDate = anchorDateUtc(input.estimatedDeliveryDate);
        const offeredDateAnchored = anchorDateUtc(input.offeredDate);
        if (estimatedDeliveryDate.getTime() < offeredDateAnchored.getTime()) {
          throw new ApiError(
            422,
            "VALIDATION_FAILED",
            "La entrega estimada no puede ser anterior a la fecha de retiro ofertada."
          );
        }
        estimatedDeliveryTimeWindowStart = normalizeTime(input.estimatedDeliveryTimeWindowStart);
        estimatedDeliveryTimeWindowEnd = normalizeTime(input.estimatedDeliveryTimeWindowEnd);
      }

      // MOVO-162: tripId opcional -- valida que el viaje exista, sea del mismo
      // transportista y siga disponible antes de dejar que la oferta lo referencie.
      // Sin este chequeo, cualquier caller podría taggear la oferta con el viaje de
      // otro transportista o uno ya cancelado, y Trip.hasAcceptedPackages
      // (trip-repository.ts) perdería sentido. Deliberadamente NO valida que el envío
      // caiga geométricamente dentro del corredor del viaje -- todavía no hay ningún
      // consumidor real que dispare este campo (MOVO-163/MOVO-149 no lo contemplan en
      // su AC), así que esa validación queda para cuando exista ese flujo y se sepa
      // qué radio/semántica espera.
      //
      // MOVO-221: el chequeo original exigía `trip.status === ACTIVE` a secas -- con
      // el rediseño de estados de viaje (declared/active/completed), una oferta se
      // hace normalmente mientras el viaje todavía está `declared` (antes de que el
      // transportista lo arranque, `POST /trips/:id/start`), así que restringir a
      // `active` habría bloqueado el caso normal. Se amplía a "vivo" (declared o
      // active), rechazando solo cancelled/completed -- mismo criterio ya aplicado al
      // gating de `GET /trips/:id/matches` (`trips.service.ts`). `TRIP_NOT_ACTIVE`
      // nunca se renombra (contrato de wire, `@movo/shared`) -- queda sin uso, el
      // reemplazo es el código nuevo `TRIP_NOT_AVAILABLE`.
      if (input.tripId) {
        if (!tripRepository) {
          throw new Error("createOfferForShipment requiere tripRepository (ShipmentsServiceOptions) para validar tripId.");
        }
        const trip = await tripRepository.findById(input.tripId);
        if (!trip) {
          throw new ApiError(404, "TRIP_NOT_FOUND", `El viaje '${input.tripId}' no existe.`);
        }
        // allowAdmin: false -- a diferencia del resto de los usos de assertTripAccess,
        // ofertar es una acción 100% self-service del transportista (input.carrierId
        // siempre es el propio caller, nunca "en nombre de"); un admin no tiene ningún
        // caso de uso legítimo para taggear la oferta de otro con este tripId.
        assertTripAccess(trip, input.carrierId, input.callerRoles, {
          allowAdmin: false,
          forbiddenMessage: "No podés ofertar en nombre de un viaje que no es tuyo.",
        });
        // MOVO-258 (D5): solo un viaje `declared` toma paquetes -- al iniciarlo (`active`)
        // los paquetes quedan fijos.
        if (trip.status !== TripStatus.DECLARED) {
          throw new ApiError(
            409,
            "TRIP_NOT_AVAILABLE",
            `El viaje '${input.tripId}' no admite nuevas ofertas en su estado actual ('${trip.status}').`,
          );
        }
      }

      // AC6: el transportista ingresa el NETO, el servidor calcula el BRUTO -- nunca
      // al revés. `computeOfferGrossPrice` es una función pura de `@movo/shared`
      // (misma tasa que usará el split real de movo-svc-payments más adelante, ver
      // shared/movo-shared/src/config/commission.ts).
      const { netArs, commissionAmountArs, grossArs } = computeOfferGrossPrice(input.priceNetArs);

      // AC7 de MOVO-143 / AC1 de MOVO-187: snapshot del transportista y del emisor,
      // resueltos en paralelo. El nombre/verificación de cada uno sigue el mismo
      // criterio cross-servicio que ya usa `createShipment` para el receptor
      // (`usersClient.findPublicProfile`), envuelto en `resolveSnapshotProfile` (AC3
      // de MOVO-187: un fallo de `usersClient` no bloquea la creación de la oferta,
      // mismo patrón try/catch+log ya usado más arriba en `createShipment` para el
      // nombre del emisor en el copy del push -- ANTES de este ticket, el snapshot del
      // transportista no tenía este resguardo: un `usersClient` caído sí bloqueaba la
      // creación pese a lo que ya documentaba este mismo comentario). El rating de
      // cada uno sigue el criterio de MOVO-147 -- llamada LOCAL (misma DB/proceso) vía
      // `getCarrierReputationScore`/`getSenderReputationScore`, envuelto en
      // `resolveSnapshotRating` (mismo try/catch+log que `resolveSnapshotProfile`,
      // sin esto un error de DB dentro de `getReputationSummary` rechazaba el
      // `Promise.all` completo y bloqueaba la oferta -- fix de review, PR #150).
      // Cualquiera de los 4 valores puede resolver `null` (perfil no encontrado, sin
      // calificaciones todavía, o fallo tolerado) -- nunca bloquea la creación de la
      // oferta.
      const [carrierProfile, carrierRatingAtOffer, senderProfile, senderRatingAtOffer] = await Promise.all([
        resolveSnapshotProfile(usersClient, input.carrierId, "transportista", logger),
        resolveSnapshotRating(getCarrierReputationScore, input.carrierId, "transportista", logger),
        resolveSnapshotProfile(usersClient, shipment.senderId, "emisor", logger),
        resolveSnapshotRating(getSenderReputationScore, shipment.senderId, "emisor", logger),
      ]);

      // Bug real encontrado probando "Mis ofertas" en dispositivo (sin ticket
      // propio): `expiresAt` nunca se completaba acá -- quedaba `null` para SIEMPRE
      // (el repositorio lo defaultea a `null` cuando falta, `offer-repository.ts`),
      // así que `deriveEffectiveOfferStatus` (AC11 de MOVO-102, expiración
      // perezosa) nunca podía devolver `expired` sin importar cuánto hubiera pasado
      // la fecha de retiro -- el footer "Las ofertas pendientes se cierran solas..."
      // de MOVO-151 describía un comportamiento que este flujo nunca cableó. Vence
      // cuando cierra la ventana de retiro EFECTIVA de la oferta (`offerExpiresAtInstant`:
      // la franja propuesta si el transportista propuso una, MOVO-177; si no, la del
      // envío tal cual).
      const expiresAt = offerExpiresAtInstant(
        anchorDateUtc(input.offeredDate),
        input.offeredPickupTimeWindowEnd || null,
        shipment.pickupTimeWindowEnd
      );
      // DD-060: con ofertas para hoy, la franja efectiva puede haber terminado (una ya
      // pasada, o la del envío aplicada a un día anterior): la oferta nacería vencida.
      if (expiresAt <= new Date()) {
        throw new ApiError(422, "OFFER_PICKUP_WINDOW_IN_PAST", "La franja de retiro propuesta ya terminó.");
      }

      const offer = await offerRepository.create({
        shipmentId: input.shipmentId,
        expectedPaymentMethod: shipment.paymentMethod,
        carrierId: input.carrierId,
        priceOffered: grossArs,
        offeredDate: anchorDateUtc(input.offeredDate),
        offeredPickupTimeWindowStart: input.offeredPickupTimeWindowStart ?? null,
        offeredPickupTimeWindowEnd: input.offeredPickupTimeWindowEnd ?? null,
        expiresAt,
        message: input.message,
        tripId: input.tripId ?? null,
        carrierNameAtOffer: carrierProfile?.fullName ?? null,
        carrierRatingAtOffer,
        senderNameAtOffer: senderProfile?.fullName ?? null,
        senderVerifiedAtOffer: senderProfile?.isVerified ?? null,
        senderRatingAtOffer,
        estimatedDeliveryDate,
        estimatedDeliveryTimeWindowStart,
        estimatedDeliveryTimeWindowEnd,
      });

      await recordDisplayNamesSafely(repository, logger, [
        { userId: input.carrierId, name: carrierProfile?.fullName },
        { userId: shipment.senderId, name: senderProfile?.fullName },
      ]);

      // AC9: best-effort, fire-and-forget -- un fallo de la notificación no revierte
      // la creación de la oferta (que ya commiteó arriba).
      void dispatchNewOfferPush(notificationsClient, logger, {
        senderId: shipment.senderId,
        carrierName: offer.carrierNameAtOffer,
        deliveryShort: shortAddress(shipment.deliveryAddress),
        shipmentId: shipment.id,
        offerId: offer.id,
      });

      return { ...offer, priceNetArs: netArs, commissionAmountArs };
    },

    async acceptShipment(shipmentId: string, callerId: string): Promise<Shipment> {
      const shipment = await repository.findById(shipmentId);
      if (!shipment) {
        throw new ApiError(404, "NOT_FOUND", "Envío no encontrado.");
      }

      assertIsReceiver(shipment, callerId);

      // MOVO-130 AC5: si la deadline venció, 409 aunque el barrido todavía no haya corrido
      if (
        shipment.status === ShipmentStatus.AWAITING_RECEIVER_CONFIRMATION &&
        shipment.receiverConfirmationDeadline &&
        shipment.receiverConfirmationDeadline < new Date()
      ) {
        throw new ApiError(
          409,
          "SHIPMENT_RECEIVER_CONFIRMATION_EXPIRED",
          "El plazo para que el receptor confirme o rechace este envío ha expirado."
        );
      }

      const updated = await repository.updateStatus(shipmentId, ShipmentStatus.PUBLISHED, callerId);

      // Best-effort push notification al emisor (AC9 de MOVO-129): deliberadamente
      // sin await -- el estado ya está commiteado y la push no debe agregar latencia
      // ni poder hacer fallar la respuesta.
      if (notificationsClient) {
        void dispatchReceiverDecisionPush(notificationsClient, usersClient, logger, {
          shipment,
          callerId,
          triggerKey: "shipmentAccepted",
          type: "shipment_accepted",
        });
      }

      // MOVO-179 (AC1/AC5): el trigger es puntual, solo en el momento de la
      // publicación -- vive acá y en ningún otro lugar del ciclo de vida del envío.
      // Best-effort/fire-and-forget, mismo criterio que la push de arriba.
      if (tripMatchDetourRadiusKm !== undefined) {
        void dispatchTripMatchPushes(
          tripRepository,
          pricingLogisticsClient,
          notificationsClient,
          usersClient,
          logger,
          tripMatchDetourRadiusKm,
          updated
        );
      }

      return updated;
    },

    async rejectShipment(shipmentId: string, callerId: string, reason?: string): Promise<Shipment> {
      const shipment = await repository.findById(shipmentId);
      if (!shipment) {
        throw new ApiError(404, "NOT_FOUND", "Envío no encontrado.");
      }

      assertIsReceiver(shipment, callerId);

      // MOVO-130 AC5: si la deadline venció, 409 aunque el barrido todavía no haya corrido
      if (
        shipment.status === ShipmentStatus.AWAITING_RECEIVER_CONFIRMATION &&
        shipment.receiverConfirmationDeadline &&
        shipment.receiverConfirmationDeadline < new Date()
      ) {
        throw new ApiError(
          409,
          "SHIPMENT_RECEIVER_CONFIRMATION_EXPIRED",
          "El plazo para que el receptor confirme o rechace este envío ha expirado."
        );
      }

      // MOVO-253: el emisor tiene hasta este plazo para elegir otro receptor, con el
      // mismo tope por ventana de retiro que la confirmación.
      const receiverRedesignationDeadline = deadlineCappedByPickupWindow(
        new Date(),
        redesignationTimeoutHours,
        pickupWindowEndInstant(shipment.pickupDate, shipment.pickupTimeWindowEnd)
      );
      const updated = await repository.updateStatus(shipmentId, ShipmentStatus.REJECTED_BY_RECEIVER, callerId, reason, {
        receiverRedesignationDeadline,
      });

      // Best-effort push notification al emisor (AC8 de MOVO-129): deliberadamente
      // sin await -- el estado ya está commiteado y la push no debe agregar latencia
      // ni poder hacer fallar la respuesta.
      if (notificationsClient) {
        void dispatchReceiverDecisionPush(notificationsClient, usersClient, logger, {
          shipment,
          callerId,
          triggerKey: "shipmentRejected",
          type: "shipment_rejected",
        });
      }

      return updated;
    },

    /**
     * MOVO-253 AC1/AC2: el emisor elige otro receptor para un envío rechazado. Mismas
     * validaciones que `createShipment` sobre el receptor, más no elegir a alguien que
     * ya rechazó este envío. La dirección de entrega no cambia (decisión de producto):
     * solo se cambia la persona, así que el precio sugerido tampoco se recalcula.
     */
    async redesignateReceiver(shipmentId: string, callerId: string, receiverId: string): Promise<Shipment> {
      const shipment = await repository.findById(shipmentId);
      if (!shipment) {
        throw new ApiError(404, "NOT_FOUND", "Envío no encontrado.");
      }

      assertIsSender(shipment, callerId, "Solo el emisor puede elegir otro receptor.");

      if (shipment.status !== ShipmentStatus.REJECTED_BY_RECEIVER) {
        throw new ApiError(
          409,
          "SHIPMENT_INVALID_TRANSITION",
          "Solo se puede elegir otro receptor cuando el anterior rechazó el envío."
        );
      }

      // Mismo criterio que MOVO-130 AC5: el plazo manda aunque el barrido todavía no
      // haya corrido. Un plazo nulo es un rechazo anterior a MOVO-253, que el barrido
      // cierra en su primera corrida -- se trata como vencido.
      const now = new Date();
      if (!shipment.receiverRedesignationDeadline || shipment.receiverRedesignationDeadline < now) {
        throw new ApiError(
          409,
          "SHIPMENT_REDESIGNATION_EXPIRED",
          "Venció el plazo para elegir otro receptor para este envío."
        );
      }

      if (receiverId === shipment.senderId) {
        throw new ApiError(422, "SHIPMENT_RECEIVER_IS_SENDER", "No podés designarte a vos mismo como receptor.");
      }

      // Sin columna propia: quien rechazó sale de los eventos `-> rejected_by_receiver`
      // del envío (el actor es el receptor de ese momento).
      const events = await repository.listEvents(shipmentId);
      const rejectedBy = new Set(
        events
          .filter((event) => event.toStatus === ShipmentStatus.REJECTED_BY_RECEIVER && event.actorId)
          .map((event) => event.actorId)
      );
      if (rejectedBy.has(receiverId)) {
        throw new ApiError(
          422,
          "SHIPMENT_RECEIVER_ALREADY_REJECTED",
          "Esta persona ya rechazó este envío. Elegí a otra."
        );
      }

      const receiverProfile = await usersClient.findPublicProfile(receiverId, callerId);
      if (!receiverProfile) {
        throw new ApiError(404, "USER_NOT_FOUND", "El receptor indicado no existe.");
      }
      if (!receiverProfile.isVerified) {
        throw new ApiError(
          422,
          "SHIPMENT_RECEIVER_KYC_NOT_APPROVED",
          "El receptor todavía no tiene su identidad verificada."
        );
      }

      // MOVO-175 (DD-026): no se puede designar como receptor a alguien con un bloqueo.
      await assertNotBlocked(usersClient, callerId, [receiverId]);

      const updated = await repository.redesignateReceiver({
        id: shipmentId,
        receiverId,
        actorId: callerId,
        receiverConfirmationDeadline: deadlineCappedByPickupWindow(
          now,
          timeoutHours,
          pickupWindowEndInstant(shipment.pickupDate, shipment.pickupTimeWindowEnd)
        ),
      });

      // Mismo aviso que al crear el envío: para el receptor nuevo es un envío por
      // confirmar como cualquier otro. Fire-and-forget, el cambio ya está commiteado.
      if (notificationsClient) {
        void dispatchShipmentCreatedPush(notificationsClient, usersClient, logger, updated);
      }

      return updated;
    },

    async listMyShipments(
      userId: string,
      page: number,
      limit: number,
      statuses?: readonly ShipmentStatus[],
      filters?: { withPendingOffers?: boolean }
    ): Promise<ListMineResult> {
      const { items, total } = await repository.listByUser(userId, page, limit, statuses, filters);
      // MOVO-257: conteo de ofertas vigentes en batch sobre la página (una sola query),
      // solo para los envíos publicados donde el caller es el emisor.
      const countableIds = items
        .filter((s) => s.senderId === userId && s.status === ShipmentStatus.PUBLISHED)
        .map((s) => s.id);
      const counts =
        offerRepository && countableIds.length > 0
          ? await offerRepository.countPendingOffersByShipmentIds(countableIds)
          : new Map<string, number>();
      const countable = new Set(countableIds);
      const completedIds = items.filter((s) => s.status === ShipmentStatus.COMPLETED).map((s) => s.id);
      const closedByDispute =
        completedIds.length > 0 ? await repository.findClosedByDisputeIds(completedIds) : new Set<string>();
      return {
        items: items.map((s) => ({
          ...s,
          pendingOffersCount: countable.has(s.id) ? counts.get(s.id) ?? 0 : null,
          closedByDispute: closedByDispute.has(s.id),
        })),
        page,
        limit,
        total,
      };
    },

    /**
     * MOVO-142: descubrimiento del transportista. Gate primero (AC6, sin gastar la
     * query geográfica si el caller ni siquiera es carrier verificado), después el
     * filtro de radio/AND sobre el trayecto (`repository.listAvailable`), y por
     * último `hasMyOffer` en batch sobre la página ya resuelta (AC5, sin N+1).
     */
    async listAvailableShipments(
      callerId: string,
      callerRoles: UserRole[],
      query: ListAvailableShipmentsQuery
    ): Promise<ListAvailableResult> {
      if (!offerRepository) {
        throw new Error("listAvailableShipments requiere offerRepository (ShipmentsServiceOptions).");
      }
      // El destino es opcional, pero es un par -- mandar uno sin el otro no tiene
      // forma de resolverse (ni bounding box ni Haversine de un solo lado). Chequeo
      // más barato primero, sin I/O, antes del gate de KYC.
      if ((query.destinationLat !== undefined) !== (query.destinationLng !== undefined)) {
        throw new ApiError(
          400,
          "VALIDATION_FAILED",
          "destinationLat y destinationLng van juntos: mandá los dos o ninguno."
        );
      }
      await assertVerifiedCarrier(usersClient, callerId, callerRoles, CARRIER_READ_ROLE_MESSAGE);
      // MOVO-175 (DD-026): falla abierto -- un svc-users caído no tira el feed.
      const blockedIds = await safeBlockRelatedUserIds(usersClient, callerId, logger);

      const { items, total } = await repository.listAvailable({
        originLat: query.originLat,
        originLng: query.originLng,
        destinationLat: query.destinationLat,
        destinationLng: query.destinationLng,
        radiusKm: query.radiusKm,
        maxDistanceKm: query.maxDistanceKm,
        excludeUserId: callerId,
        excludePartyIds: blockedIds,
        page: query.page,
        limit: query.limit,
      });
      // MOVO-37: un envío en efectivo no tiene descuento por deuda (no hay cobro del que descontarla).
      const priced = items.filter(
        (item) => item.suggestedPriceArs != null && item.suggestedPriceArs > 0 && item.paymentMethod !== PaymentMethod.CASH
      );
      const [offeredIds, preview] = await Promise.all([
        offerRepository.listPendingOfferedShipmentIds(callerId, items.map((item) => item.id)),
        previewDebtDiscounts(paymentsClient, callerId, priced.map((item) => item.suggestedPriceArs!)),
      ]);
      const discounts = new Map(priced.map((item, index) => [item.id, preview[index]]));

      return {
        items: items.map((item) => {
          return { ...item, hasMyOffer: offeredIds.has(item.id), debtDiscount: discounts.get(item.id) ?? null };
        }),
        page: query.page,
        limit: query.limit,
        total,
      };
    },

    /**
     * MOVO-307 (DD-047): lo que el emisor pagaría si cancela ahora. Solo el emisor, y solo
     * sobre un envío que todavía se puede cancelar; `0` donde no hay penalidad.
     */
    async getCancellationQuote(shipmentId: string, callerId: string): Promise<CancellationQuoteResponse> {
      const shipment = await repository.findById(shipmentId);
      if (!shipment) {
        throw new ApiError(404, "NOT_FOUND", "Envío no encontrado.");
      }
      if (shipment.senderId !== callerId) {
        throw new ApiError(403, "AUTH_FORBIDDEN", "Solo el emisor puede cancelar este envío.");
      }
      if (!canTransition(shipment.status, ShipmentStatus.CANCELLED)) {
        throw new ApiError(409, "SHIPMENT_INVALID_TRANSITION", "Este envío ya no se puede cancelar.");
      }
      const quote = quoteShipmentCancellation(shipment, new Date(), await carrierArrivedAtPickup(shipment));
      return {
        penaltyArs: quote.penaltyArs,
        reason: quote.reason,
        freeUntil: quote.freeUntil?.toISOString() ?? null,
      };
    },

    /**
     * MOVO-29/MOVO-108: cancelación del emisor. MOVO-307 (DD-047) habilita `assigned`: con
     * 12 h o más hasta el retiro (o la ventana ya cerrada) es sin cargo y se libera el hold;
     * con menos, se cobra el 25 % del precio acordado capturando parte del hold. El emisor
     * confirma el monto que vio (`expectedPenaltyArs`, ausente = 0): si cambió, 409 y no se
     * cancela nada (mismo criterio que la cotización congelada, DD-028).
     */
    async cancelShipment(
      shipmentId: string,
      callerId: string,
      reason?: string,
      expectedPenaltyArs?: number,
      options: { onlyFrom?: readonly ShipmentStatus[]; admin?: AdminStatusActor; sanctionWithdrawal?: boolean } = {}
    ): Promise<Shipment> {
      const shipment = await repository.findById(shipmentId);
      if (!shipment) {
        throw new ApiError(404, "NOT_FOUND", "Envío no encontrado.");
      }

      // MOVO-297: quien cancela por una sanción lista los envíos antes y no debe cancelar uno que entremedio
      // se comprometió (un pago o una aceptación lo pasó a `assignment_pending`/`assigned_unfunded`): esa
      // vía no libera el hold. Mismo error que pierde el compare-and-swap de `updateStatus`.
      if (options.onlyFrom && !options.onlyFrom.includes(shipment.status)) {
        throw new ShipmentConcurrentModificationError(shipmentId);
      }

      // Solo el emisor puede cancelar -- a diferencia de assertShipmentAccess (lectura,
      // también habilita a receptor/admin), cancelar es una acción exclusiva del emisor.
      // MOVO-331: la cancelación de un admin (`options.admin`) no pasa por acá: la autorización la
      // decide `svc-admin` y el servicio de cambio forzado valida el par contra la matriz.
      if (!options.admin && shipment.senderId !== callerId) {
        throw new ApiError(403, "AUTH_FORBIDDEN", "Solo el emisor puede cancelar este envío.");
      }

      // MOVO-307: la penalidad se calcula acá y se compara con la que confirmó el emisor.
      // `SHIPMENT_CANCELLATION_PENALTY_NOT_SUPPORTED` deja de usarse (sigue en el contrato).
      // MOVO-331 (DD-055): una cancelación de admin no penaliza a nadie ni exige confirmar monto.
      const penaltyArs =
        shipment.status === ShipmentStatus.ASSIGNED && !options.admin
          ? quoteShipmentCancellation(shipment, new Date(), await carrierArrivedAtPickup(shipment)).penaltyArs
          : 0;
      if (!options.admin && shipment.status === ShipmentStatus.ASSIGNED && Math.round((expectedPenaltyArs ?? 0) * 100) !== Math.round(penaltyArs * 100)) {
        throw new ApiError(
          409,
          "CANCELLATION_PENALTY_MISMATCH",
          penaltyArs > 0
            ? "La penalidad por cancelar cambió: revisá el monto y confirmá de nuevo."
            : "Ya no corresponde una penalidad por cancelar: confirmá de nuevo.",
          { penaltyArs }
        );
      }

      const previousStatus = shipment.status;
      // AC7 de MOVO-108: solo un `published` o una asignación que espera el pago pueden tener
      // ofertas `pending` colgando (desde `awaiting_receiver_confirmation` el envío ni
      // publicado está, no puede tener ofertas; desde MOVO-210 las demás ofertas recién se
      // cierran al confirmarse el hold, así que `assigned_unfunded` también las tiene). Se
      // listan ANTES de cancelar: desde MOVO-258 `updateStatus` pasa esas ofertas a
      // `shipment_cancelled` en la misma transacción, y después de eso ya no se las distinguiría.
      const awaitingFunding = AWAITING_FUNDING_STATUSES.includes(previousStatus);
      // MOVO-307: desde `assigned` no quedan `pending` (se cerraron al confirmarse el hold),
      // pero se lista igual para avisarle al transportista asignado.
      const hasAssignment = awaitingFunding || previousStatus === ShipmentStatus.ASSIGNED;
      const mayHavePendingOffers = previousStatus === ShipmentStatus.PUBLISHED || hasAssignment;
      if (mayHavePendingOffers && !offerRepository) {
        throw new Error("cancelShipment requiere offerRepository (ShipmentsServiceOptions) para notificar ofertas pendientes.");
      }
      const shipmentOffers = mayHavePendingOffers && offerRepository ? await offerRepository.listByShipment(shipmentId) : [];
      const pendingOffers = shipmentOffers.filter((offer) => offer.status === OfferStatus.PENDING);
      // MOVO-281: la oferta del transportista ya asignado, para mandarle su `offerId` en el aviso.
      const assignedOffer = hasAssignment
        ? shipmentOffers.find((offer) => offer.status === OfferStatus.ACCEPTED && offer.carrierId === shipment.carrierId)
        : undefined;

      // Cualquier otro estado sin salida hacia `cancelled` (delivered, in_transit,
      // disputed, cancelled) llega hasta acá y
      // shipment-state-machine.ts lo rechaza con InvalidShipmentTransitionError
      // (409 SHIPMENT_INVALID_TRANSITION, ver plugins/error-handler.ts).
      //
      // MOVO-210: `expectedFrom` ata la cancelación al estado que se validó arriba. Sin él, un
      // pago concurrente que pasó el envío a `assigned` entre la lectura y este UPDATE quedaba
      // `cancelled` con el hold autorizado sin liberar (`assigned -> cancelled` es una arista
      // válida): ahora falla con 409 de modificación concurrente y el emisor ve que ya se pagó.
      //
      // MOVO-307 (AC4): desde `assigned` el orden es el mismo -- primero se cancela con
      // compare-and-swap y recién después se cobra la penalidad o se libera el hold. Un
      // handshake de retiro concurrente gana (el envío ya es `in_transit`) y esto da 409. La
      // penalidad queda persistida junto con la cancelación, así nunca se pierde lo que hay
      // que cobrar aunque el proceso se caiga antes de llamar a payments.
      //
      // MOVO-331: desde `assigned` el hold ya está autorizado (no hay pago concurrente que pueda
      // llegar), así que la cancelación de un admin lo libera ANTES de cancelar: si payments falla, el
      // envío queda como estaba y el caller devuelve 502 en vez de dejar un cancelado con fondos retenidos.
      // MOVO-37: un envío en efectivo no tiene hold: ni antes ni después de cancelar se llama a payments para liberar.
      const hasHold = shipment.paymentMethod !== PaymentMethod.CASH;
      const releasedBeforeCancel = hasHold && options.admin !== undefined && previousStatus === ShipmentStatus.ASSIGNED;
      if (releasedBeforeCancel) {
        if (!opts.paymentsClient) {
          throw new Error("La cancelación de un admin desde assigned requiere paymentsClient (ShipmentsServiceOptions).");
        }
        await releaseHoldBeforeCancel(opts.paymentsClient, shipmentId, logger);
      }
      let cancelled = await repository.updateStatus(shipmentId, ShipmentStatus.CANCELLED, options.admin?.adminId ?? callerId, reason, {
        expectedFrom: previousStatus,
        ...(penaltyArs > 0 ? { cancellationPenaltyArs: penaltyArs } : {}),
        ...(options.admin ? { adminActor: { kind: options.admin.kind, name: options.admin.adminName } } : {}),
        ...(options.sanctionWithdrawal ? { sanctionWithdrawal: true } : {}),
      });

      // MOVO-210 (AC12): mientras la asignación espera el pago puede haber un hold ya creado (el
      // emisor pagó pero MP todavía no resolvió, `in_process`), tanto en la ruta cercana
      // (`assignment_pending`) como en la ventana de la lejana (`assigned_unfunded`). Se libera
      // DESPUÉS de cancelar, no antes: liberar primero dejaba una ventana en la que un pago
      // concurrente autorizaba, el envío pasaba a `assigned` con el hold ya cancelado y la
      // cancelación fallaba -- un envío asignado sin fondos. Cancelar primero hace que ese pago
      // concurrente falle al transicionar y libere su propio hold
      // (`funding.service.ts#submitFunding`). Sin hold, payments no tiene nada que liberar. Si la
      // liberación no se puede confirmar (payments caído, un hold `creating` reciente,
      // transportista desvinculado) el envío ya está cancelado: queda logueado con evento propio
      // y el hold vence solo en MP.
      if (hasHold && !releasedBeforeCancel && (awaitingFunding || (hasAssignment && penaltyArs === 0)) && opts.paymentsClient) {
        await releaseHoldAfterCancel(opts.paymentsClient, shipmentId);
      }

      // MOVO-307: la penalidad se cobra en línea (best-effort); si falla, queda `pending` y la
      // retoma el barrido de liquidaciones. Se relee el envío para devolver su estado final.
      if (penaltyArs > 0 && opts.settleCancellationPenalty) {
        try {
          await opts.settleCancellationPenalty(shipmentId);
        } catch (err) {
          logger?.warn(
            { err, event: "cancellation_penalty_inline_failed", shipmentId },
            "No se pudo cobrar la penalidad al cancelar: la retoma el barrido de liquidaciones"
          );
        }
        cancelled = (await repository.findById(shipmentId)) ?? cancelled;
      }

      if (notificationsClient) {
        // MOVO-210 (AC17): el transportista ya asignado (su oferta estaba `accepted`, no
        // `pending`, así que no entra en `pendingOffers`) también se entera. MOVO-307: si la
        // penalidad se capturó en línea ya recibió la push de compensación, así que no se le
        // manda además la de oferta cancelada (mismo criterio que `expireUnpickedAssignedShipments`).
        // MOVO-331: si lo cancela un admin, el transportista asignado recibe el aviso de soporte (lo manda el
        // servicio de cambio forzado), no además el de oferta cancelada. Las ofertas pendientes de otros sí se avisan.
        // MOVO-37: en efectivo la penalidad como deuda le acredita la compensación (y su push) al transportista solo si
        // es mayor que cero: con una penalidad chica `cashPenaltyCompensationArs` da 0, no hay push y se lo avisa de
        // la cancelación como a cualquier otro.
        const carrierCompensated =
          cancelled.cancellationPenaltyStatus === "captured" ||
          (cancelled.paymentMethod === PaymentMethod.CASH &&
            cancelled.cancellationPenaltyStatus === "debt" &&
            cancelled.agreedPriceArs !== null &&
            cashPenaltyCompensationArs(cancelled.agreedPriceArs, penaltyArs) > 0);
        const notifyAssignedOffer = assignedOffer && !carrierCompensated && !options.admin;
        const voidedOffers = notifyAssignedOffer ? [assignedOffer, ...pendingOffers] : pendingOffers;
        await dispatchOfferVoidedPushes(
          notificationsClient,
          logger,
          shipmentId,
          voidedOffers.map((offer) => ({ carrierId: offer.carrierId, offerId: offer.id }))
        );
      }

      return cancelled;
    },

    /**
     * MOVO-310: lo que el transportista asignado debería si se baja ahora. Mismos tramos que el
     * emisor (DD-047): menos de 12 h y la ventana abierta, en cualquier estado con transportista.
     */
    async getCarrierWithdrawalQuote(shipmentId: string, callerId: string): Promise<CancellationQuoteResponse> {
      const shipment = await findWithdrawableShipment(shipmentId, callerId);
      const quote = quoteCarrierWithdrawal(shipment);
      return {
        penaltyArs: shipment.carrierWithdrawalPending ? (shipment.carrierWithdrawalPenaltyArs ?? 0) : quote.penaltyArs,
        reason: shipment.carrierWithdrawalPending
          ? ((shipment.carrierWithdrawalPenaltyArs ?? 0) > 0 ? "late_cancellation" : "before_free_deadline")
          : quote.reason,
        freeUntil: quote.freeUntil?.toISOString() ?? null,
      };
    },

    /**
     * MOVO-310: el transportista asignado se baja del envío desde `assignment_pending`,
     * `assigned_unfunded` o `assigned`. El envío vuelve SIEMPRE a `published` (AC5) con la misma
     * desasignación que la saga de MOVO-210, su oferta queda `carrier_withdrawn` y las demás no se
     * tocan. El emisor no paga nada: el hold se libera entero. Con menos de 12 h para el retiro
     * (desde cualquiera de los tres estados) la penalidad va a la cuenta corriente del
     * transportista como deuda. Confirma el monto que vio (`expectedPenaltyArs`, ausente = 0),
     * igual que la cancelación del emisor.
     */
    async withdrawCarrierFromShipment(
      shipmentId: string,
      callerId: string,
      reason?: string,
      expectedPenaltyArs?: number,
      options: { admin?: AdminStatusActor } = {}
    ): Promise<Shipment> {
      if (!offerRepository) {
        throw new Error("withdrawCarrierFromShipment requiere offerRepository (ShipmentsServiceOptions).");
      }
      if (!opts.paymentsClient) {
        throw new Error("withdrawCarrierFromShipment requiere paymentsClient (ShipmentsServiceOptions).");
      }
      const shipment = await findWithdrawableShipment(shipmentId, callerId);

      // MOVO-331 (DD-055): la baja que ejecuta un admin condona la penalidad del transportista.
      const penaltyArs = options.admin
        ? 0
        : shipment.carrierWithdrawalPending
          ? (shipment.carrierWithdrawalPenaltyArs ?? 0)
          : quoteCarrierWithdrawal(shipment).penaltyArs;
      if (!options.admin && !shipment.carrierWithdrawalPending && Math.round((expectedPenaltyArs ?? 0) * 100) !== Math.round(penaltyArs * 100)) {
        throw new ApiError(
          409,
          "CANCELLATION_PENALTY_MISMATCH",
          penaltyArs > 0
            ? "La penalidad por bajarte del envío cambió: revisá el monto y confirmá de nuevo."
            : "Ya no corresponde una penalidad por bajarte del envío: confirmá de nuevo.",
          { penaltyArs }
        );
      }

      const previousStatus = shipment.status;
      const acceptedOffer = (await offerRepository.listByShipment(shipmentId)).find(
        (offer) => offer.status === OfferStatus.ACCEPTED && offer.carrierId === callerId
      );

      // El claim se persiste antes de llamar a Payments. Mientras está pendiente ninguna
      // transición (incluidos pickup y funding) puede ganar la carrera ni se puede volver
      // a aceptar una oferta. Si Payments falla, el barrido reintenta la liberación.
      const claimedHere = !shipment.carrierWithdrawalPending;
      if (claimedHere) {
        const claimed = await repository.claimCarrierWithdrawal(shipmentId, callerId, previousStatus, penaltyArs);
        if (!claimed) throw new ShipmentConcurrentModificationError(shipmentId);
      }

      // Payments verifica el transportista del hold antes de liberarlo. Esto protege a
      // una asignación posterior incluso si llega una petición retrasada. MOVO-37: en efectivo no hay hold.
      try {
        const hold =
          shipment.paymentMethod === PaymentMethod.CASH
            ? null
            : await opts.paymentsClient.findHoldByShipment(shipmentId, { sync: true });
        if (hold) {
          await opts.paymentsClient.releaseHold(shipmentId, callerId, hold.id);
        }
      } catch (err) {
        // MOVO-331: si lo pidió un admin, el barrido no puede completar la baja después como si fuera
        // del transportista (evento `normal`, aviso falso al emisor): se deshace el claim que creó esta
        // llamada y el envío queda realmente como estaba. La baja del propio transportista sí se reintenta.
        if (options.admin && claimedHere) {
          await repository.releaseCarrierWithdrawalClaim(shipmentId, callerId);
        }
        throw err;
      }

      const republished = await repository.updateStatus(
        shipmentId,
        ShipmentStatus.PUBLISHED,
        options.admin?.adminId ?? callerId,
        reason ?? "El transportista se bajó del envío",
        {
          expectedFrom: previousStatus,
          expectedCarrierId: callerId,
          carrierWithdrawal: { penaltyArs },
          ...(options.admin ? { adminActor: { kind: options.admin.kind, name: options.admin.adminName } } : {}),
        }
      );

      // AC4: la deuda ya quedó `pending` en la oferta junto con la transición; acá se registra en
      // línea (best-effort). Si falla, la retoma el barrido de liquidaciones.
      if (penaltyArs > 0 && acceptedOffer && opts.registerWithdrawalPenalty) {
        try {
          await opts.registerWithdrawalPenalty(acceptedOffer.id);
        } catch (err) {
          logger?.warn(
            { err, event: "carrier_withdrawal_penalty_inline_failed", shipmentId, offerId: acceptedOffer.id },
            "No se pudo registrar la penalidad al bajarse del envío: la retoma el barrido de liquidaciones"
          );
        }
      }

      // AC6: aviso al emisor. El de la deuda al transportista lo manda quien la registra.
      // MOVO-331: si lo hizo un admin, el aviso es el de soporte (lo manda el servicio de cambio forzado).
      if (notificationsClient && !options.admin) {
        await sendCustodyPush({
          notificationsClient,
          userId: shipment.senderId,
          triggerKey: "carrierWithdrewSender",
          params: { carrierName: acceptedOffer?.carrierNameAtOffer ?? null },
          data: { type: "shipment", shipmentId },
          logger,
          onErrorContext: {
            event: "notification_dispatch_failed",
            message: "No se pudo avisar al emisor que el transportista se bajó del envío",
            extra: { shipmentId },
          },
        });
      }

      return republished;
    },

    async retryPendingCarrierWithdrawals(batchSize = 100): Promise<void> {
      let afterId: string | undefined;
      for (let page = 0; page < 20; page++) {
        const batch = await repository.listPendingCarrierWithdrawals(batchSize, afterId);
        for (const shipment of batch) {
          if (!shipment.carrierId) continue;
          try {
            await this.withdrawCarrierFromShipment(
              shipment.id,
              shipment.carrierId,
              undefined,
              shipment.carrierWithdrawalPenaltyArs ?? 0
            );
          } catch (err) {
            logger?.warn({ err, event: "carrier_withdrawal_retry_failed", shipmentId: shipment.id },
              "No se pudo completar la baja pendiente del transportista");
          }
        }
        if (batch.length < batchSize) return;
        afterId = batch.at(-1)?.id;
      }
    },

    /**
     * MOVO-130 AC3/AC4: Barrido periódico de envíos no confirmados por el receptor.
     * Transiciona a cancelled en lotes y envía notificación push al emisor (best-effort).
     */
    async expireOverdueShipments(batchSize = 100): Promise<{ expiredCount: number; errorsCount: number }> {
      const now = new Date();
      const overdueShipments = await repository.findExpiredAwaitingConfirmation(now, batchSize);
      let expiredCount = 0;
      let errorsCount = 0;

      for (const shipment of overdueShipments) {
        try {
          await repository.updateStatus(
            shipment.id,
            ShipmentStatus.CANCELLED,
            null,
            "El receptor no confirmó dentro del plazo"
          );
          expiredCount++;

          if (notificationsClient) {
            void dispatchReceiverTimeoutPush(notificationsClient, usersClient, logger, shipment);
          }
        } catch (err) {
          errorsCount++;
          logger?.error(
            { err, shipmentId: shipment.id, event: "receiver_confirmation_sweep_error" },
            "Error al expirar envío no confirmado en barrido"
          );
        }
      }

      if (overdueShipments.length > 0) {
        logger?.info(
          {
            event: "receiver_confirmation_sweep",
            totalFound: overdueShipments.length,
            expiredCount,
            errorsCount,
          },
          `Barrido de confirmación de receptor finalizado: ${expiredCount} expirados, ${errorsCount} fallos`
        );
      }

      return { expiredCount, errorsCount };
    },

    /**
     * MOVO-253 AC3: cancela los `rejected_by_receiver` cuyo plazo para elegir otro
     * receptor venció, o es nulo (rechazos anteriores a MOVO-253). Mismo esqueleto que
     * `expireOverdueShipments`: lote acotado, `actorId: null`, push best-effort al emisor.
     */
    async expireRejectedShipments(batchSize = 100): Promise<{ expiredCount: number; errorsCount: number }> {
      const expired = await repository.findExpiredRejected(new Date(), batchSize);
      let expiredCount = 0;
      let errorsCount = 0;

      for (const shipment of expired) {
        try {
          await repository.updateStatus(
            shipment.id,
            ShipmentStatus.CANCELLED,
            null,
            "El emisor no eligió otro receptor dentro del plazo"
          );
          expiredCount++;

          if (notificationsClient) {
            void dispatchRedesignationExpiredPush(notificationsClient, logger, shipment);
          }
        } catch (err) {
          errorsCount++;
          logger?.error(
            { err, shipmentId: shipment.id, event: "receiver_redesignation_sweep_error" },
            "Error al cancelar envío rechazado con plazo vencido en barrido"
          );
        }
      }

      if (expired.length > 0) {
        logger?.info(
          { event: "receiver_redesignation_sweep", totalFound: expired.length, expiredCount, errorsCount },
          `Barrido de re-designación de receptor finalizado: ${expiredCount} cancelados, ${errorsCount} fallos`
        );
      }

      return { expiredCount, errorsCount };
    },

    /**
     * Barrido periódico de envíos `published` cuya ventana de retiro venció sin que
     * ningún transportista lo tomara — corrección directa sobre un bug reportado
     * (`GET /shipments/available` los seguía devolviendo como disponibles, sin ticket
     * propio, ver CLAUDE.md). Mismo esqueleto que `expireOverdueShipments` (MOVO-130):
     * lote acotado, cancela con `actorId: null`, notifica al emisor best-effort. La
     * diferencia está en `repository.findPotentiallyExpiredPublished()`, que no puede
     * filtrar "ya venció" en la propia query (ver el comentario de esa interfaz) —
     * acá se filtra con `isPickupWindowExpired()` antes de tocar nada, así que un
     * `published` todavía vigente que entró en el batch (por estar entre los primeros
     * `batchSize` ordenados por fecha de retiro) simplemente se ignora, sin contar
     * como error.
     */
    async expireOverduePublishedShipments(
      batchSize = 100
    ): Promise<{ expiredCount: number; errorsCount: number; keptForOffersCount: number }> {
      const now = new Date();
      // Los `published` que se conservan por ofertas vigentes (D6) quedan siempre al frente
      // del orden: se pagina con cursor para no dejar sin evaluar a los que vienen después.
      const candidates: Shipment[] = [];
      for (let page = 0; page < MAX_SWEEP_PAGES; page++) {
        const lastId = candidates[candidates.length - 1]?.id;
        const batch = await (lastId
          ? repository.findPotentiallyExpiredPublished(batchSize, lastId)
          : repository.findPotentiallyExpiredPublished(batchSize));
        candidates.push(...batch);
        if (batch.length < batchSize) break;
      }

      // MOVO-258 (D6): el envío sigue vivo mientras tenga ofertas vigentes (cada oferta
      // vence por SU propia ventana, MOVO-177), y el día de retiro se avisa al emisor
      // para que las revise. Solo se mira a los que ya llegaron a su día de retiro.
      // Sin `offerRepository` inyectado se conserva el comportamiento anterior.
      const todayAr = toArgentinaCalendarDateString(now);
      const dueToday = candidates.filter((shipment) => shipment.pickupDate.toISOString().slice(0, 10) <= todayAr);
      const isPickupDay = (shipment: Shipment) => shipment.pickupDate.toISOString().slice(0, 10) === todayAr;
      const pendingByShipment =
        offerRepository && dueToday.length > 0
          ? await offerRepository.countPendingOffersByShipmentIds(
              dueToday.map((shipment) => shipment.id),
              now
            )
          : new Map<string, number>();

      const overdueShipments: Shipment[] = [];
      let keptForOffersCount = 0;
      for (const shipment of candidates) {
        const pendingCount = pendingByShipment.get(shipment.id) ?? 0;
        if (pendingCount > 0) {
          keptForOffersCount++;
          // El texto dice "hoy es el día de retiro": solo se manda ese día. Si el barrido no
          // corrió ese día (deploy, Redis caído), el aviso se saltea en vez de salir tarde.
          if (notificationsClient && isPickupDay(shipment)) {
            void dispatchOffersNeedReviewPush(
              notificationsClient,
              logger,
              shipment,
              pendingCount,
              opts.claimNotificationOnce,
              opts.releaseNotificationClaim
            );
          }
          continue;
        }
        if (isPickupWindowExpired(shipment.pickupDate, shipment.pickupTimeWindowEnd, now)) {
          overdueShipments.push(shipment);
        }
      }
      let expiredCount = 0;
      let errorsCount = 0;

      for (const shipment of overdueShipments) {
        try {
          await repository.updateStatus(
            shipment.id,
            ShipmentStatus.CANCELLED,
            null,
            "Nadie retiró el paquete dentro de la ventana de retiro publicada"
          );
          expiredCount++;

          if (notificationsClient) {
            void dispatchPickupExpiredPush(notificationsClient, logger, shipment);
          }
        } catch (err) {
          errorsCount++;
          logger?.error(
            { err, shipmentId: shipment.id, event: "pickup_expiry_sweep_error" },
            "Error al cancelar envío publicado con retiro vencido en barrido"
          );
        }
      }

      if (overdueShipments.length > 0 || keptForOffersCount > 0) {
        logger?.info(
          {
            event: "pickup_expiry_sweep",
            totalFound: overdueShipments.length,
            expiredCount,
            errorsCount,
            keptForOffersCount,
          },
          `Barrido de retiro vencido finalizado: ${expiredCount} expirados, ${errorsCount} fallos, ${keptForOffersCount} conservados por ofertas vigentes`
        );
      }

      return { expiredCount, errorsCount, keptForOffersCount };
    },

    /**
     * MOVO-258 (D1): cierra los envíos con transportista asignado (`assignment_pending`/
     * `assigned_unfunded`/`assigned`) cuya ventana de retiro efectiva (la acordada, ya copiada al
     * envío por `acceptOffer`, D3) cerró hace más del margen de gracia. Al cancelar, `updateStatus`
     * cierra las ofertas (D7) y el viaje se destraba solo (`ACCEPTED_OFFER_FILTER`).
     *
     * MOVO-270 (DD-052) reemplaza el "sin culpables" de D2 por una atribución con evidencia GPS
     * (`attributePickupMiss`), solo para `assigned`:
     * - **no llegó**: cancela con `attribution: carrier` y la penalidad de baja de DD-047 como
     *   deuda del transportista (`pending` en la oferta en la misma transacción, la reintenta el
     *   barrido de liquidaciones si el registro en línea falla);
     * - **llegó y no hubo handshake**: pasa a `disputed` (no cobra nada; no bloquea al transportista);
     * - **sin evidencia**: cancela sin culpables, como antes (`attribution: none`).
     *
     * Libera el hold de fondos (MOVO-210, `paymentsClient`): desde `assigned` ANTES de transicionar
     * (si no se puede confirmar la liberación el envío no se toca en esa vuelta y se reintenta en la
     * siguiente, en vez de dejar fondos del emisor retenidos sin envío -- también al pasar a
     * disputa: `disputed` no tiene salida hasta MOVO-34); desde `assignment_pending`/
     * `assigned_unfunded` DESPUÉS, misma razón que `cancelShipment`. En esos dos estados las demás
     * ofertas siguen `pending` (se cierran recién al confirmarse el hold), así que también se avisa
     * a esos transportistas (con `offerRepository` inyectado).
     */
    async expireUnpickedAssignedShipments(
      batchSize = 100
    ): Promise<{ expiredCount: number; disputedCount: number; errorsCount: number }> {
      const now = new Date();
      const candidates = await repository.findPotentiallyPickupMissed(batchSize);
      const overdueShipments = candidates.filter((shipment) =>
        isPickupMissed(shipment.pickupDate, shipment.pickupTimeWindowEnd, pickupMissedGraceHours, now)
      );
      let expiredCount = 0;
      let disputedCount = 0;
      let errorsCount = 0;

      for (const shipment of overdueShipments) {
        try {
          const awaitingFunding = AWAITING_FUNDING_STATUSES.includes(shipment.status);
          // Antes de cancelar: `updateStatus` las pasa a `shipment_cancelled` en la misma
          // transacción y después ya no se distinguen (mismo criterio que `cancelShipment`).
          const pendingVoidedOffers =
            awaitingFunding && offerRepository
              ? (await offerRepository.listByShipment(shipment.id))
                  .filter((offer) => offer.status === OfferStatus.PENDING)
                  .map((offer) => ({ carrierId: offer.carrierId, offerId: offer.id }))
              : [];

          const assigned = shipment.status === ShipmentStatus.ASSIGNED;
          const acceptedOffer = assigned ? await repository.findAcceptedOfferTrip(shipment.id) : null;
          const attribution: PickupMissAttribution = assigned
            ? attributePickupMiss({
                shipmentStatus: shipment.status,
                trip: acceptedOffer?.trip ?? null,
                evidence:
                  opts.pickupEvidenceRepository && shipment.carrierId
                    ? await opts.pickupEvidenceRepository.find(shipment.id, shipment.carrierId)
                    : null,
                pickupWindowEnd: pickupWindowEndInstant(shipment.pickupDate, shipment.pickupTimeWindowEnd),
              })
            : "no_evidence";

          // MOVO-210: cerrar un retiro no realizado tiene que liberar la reserva del emisor. Desde
          // `assigned` se libera antes y, si no se puede confirmar la liberación, no se transiciona
          // (se reintenta en el próximo barrido en vez de dejar fondos retenidos sin envío). El
          // retiro ya no se puede confirmar a esta altura (`assertPickupStillAllowed`).
          // MOVO-37: un envío en efectivo no tiene hold que liberar.
          if (opts.paymentsClient && assigned && shipment.paymentMethod !== PaymentMethod.CASH) {
            await releaseHoldBeforeCancel(opts.paymentsClient, shipment.id, logger);
          }

          if (attribution === "carrier_arrived") {
            // `expectedFrom`: un retiro concurrente gana y este envío se saltea.
            const pickupDisputeReason =
              "El transportista llegó al punto de retiro y no se registró el handshake dentro del plazo";
            const pickupDisputeId = randomUUID();
            await repository.updateStatus(shipment.id, ShipmentStatus.DISPUTED, null, pickupDisputeReason, {
              expectedFrom: ShipmentStatus.ASSIGNED,
              // MOVO-334: disputa de sistema; no bloquea al transportista (`hasOpenDisputeAsCarrier`).
              dispute: {
                id: pickupDisputeId,
                openedBy: null,
                openedByRole: null,
                reason: DisputeReason.PICKUP_NO_SHOW,
                description: pickupDisputeReason,
              },
            });
            disputedCount++;
            logger?.warn(
              { event: "pickup_no_show_disputed", shipmentId: shipment.id, carrierId: shipment.carrierId },
              "Retiro no realizado con llegada del transportista: el envío pasó a disputa"
            );
            if (notificationsClient) {
              // `await`: el envío ya no está `assigned`, ningún barrido reenvía estas pushes.
              await dispatchPickupDisputePushes(notificationsClient, logger, shipment, pickupDisputeId);
            }
            continue;
          }

          const carrierNoShow = attribution === "carrier_no_show";
          const carrierPenaltyArs = carrierNoShow ? quoteCarrierWithdrawal(shipment, now).penaltyArs : 0;
          // `expectedFrom`: el estado que se evaluó. Un `assignment_pending` que un pago
          // concurrente acaba de pasar a `assigned` no se cancela (409 de modificación concurrente).
          await repository.updateStatus(
            shipment.id,
            ShipmentStatus.CANCELLED,
            null,
            carrierNoShow
              ? "El transportista no se presentó al retiro dentro del plazo (ventana de retiro más margen de gracia)"
              : "El retiro no se realizó dentro del plazo (ventana de retiro más margen de gracia)",
            {
              expectedFrom: shipment.status,
              pickupMiss: { attribution: carrierNoShow ? "carrier" : "none", carrierPenaltyArs },
            }
          );
          expiredCount++;

          // Mientras la asignación espera el pago puede haber un hold vivo (pago en revisión o en
          // vuelo): se libera DESPUÉS de cancelar (misma razón que `cancelShipment`).
          if (opts.paymentsClient && awaitingFunding) {
            await releaseHoldAfterCancel(opts.paymentsClient, shipment.id);
          }

          if (carrierNoShow && carrierPenaltyArs > 0 && acceptedOffer && opts.registerWithdrawalPenalty) {
            // Best-effort: ya quedó `pending` en la oferta, el barrido de liquidaciones la retoma.
            try {
              await opts.registerWithdrawalPenalty(acceptedOffer.offerId);
            } catch (err) {
              logger?.warn(
                { err, event: "pickup_no_show_penalty_deferred", shipmentId: shipment.id, offerId: acceptedOffer.offerId },
                "No se pudo registrar la penalidad por no-retiro en línea, queda para el barrido"
              );
            }
          }

          if (notificationsClient) {
            // El transportista asignado NO recibe además `offer_voided` (a diferencia de
            // `cancelShipment`): ya le llega el aviso propio del retiro no realizado, y sigue
            // siendo `carrierId` del envío cancelado, así que su detalle le abre sin 403.
            void (carrierNoShow
              ? dispatchPickupNoShowPushes(notificationsClient, logger, shipment, opts.pickupNoShowRatingInviteEnabled ?? false)
              : dispatchPickupMissedPushes(notificationsClient, logger, shipment));
            if (pendingVoidedOffers.length > 0) {
              void dispatchOfferVoidedPushes(notificationsClient, logger, shipment.id, pendingVoidedOffers);
            }
          }
        } catch (err) {
          if (err instanceof ShipmentConcurrentModificationError) {
            // Se retiró o cambió de estado entre la lectura y la transición: nada que hacer.
            continue;
          }
          errorsCount++;
          logger?.error(
            { err, shipmentId: shipment.id, event: "pickup_missed_sweep_error" },
            "Error al cerrar envío asignado con retiro no realizado en barrido"
          );
        }
      }

      if (overdueShipments.length > 0) {
        logger?.info(
          { event: "pickup_missed_sweep", totalFound: overdueShipments.length, expiredCount, disputedCount, errorsCount },
          `Barrido de retiro no realizado finalizado: ${expiredCount} cancelados, ${disputedCount} en disputa, ${errorsCount} fallos`
        );
      }

      return { expiredCount, disputedCount, errorsCount };
    },

    /**
     * MOVO-258 (D4): marca para revisión (NO cancela: el paquete está en manos de alguien)
     * los envíos `in_transit` que pasaron su entrega estimada más el 50% de la duración
     * estimada, y le pregunta al transportista si tuvo un inconveniente. Se marca una sola
     * vez (`transitAnomalyFlaggedAt`, compare-and-swap) así que la push no se repite.
     * La salida de la marca (aviso previo y disputa automática) la da MOVO-278, ver
     * `warnFlaggedInTransitShipments`/`disputeOverdueFlaggedShipments`.
     */
    async flagAnomalousInTransitShipments(batchSize = 100): Promise<{ flaggedCount: number; errorsCount: number }> {
      const now = new Date();
      const candidates = await repository.findInTransitUnflagged(batchSize, {
        now,
        fallbackHours: transitAnomalyFallbackHours,
      });
      let flaggedCount = 0;
      let errorsCount = 0;

      for (const shipment of candidates) {
        const anomalous = isTransitAnomalous(
          {
            inTransitSince: shipment.lastStatusChangedAt ?? shipment.updatedAt,
            estimatedDeliveryDate: shipment.estimatedDeliveryDate,
            estimatedDeliveryTimeWindowStart: shipment.estimatedDeliveryTimeWindowStart,
            estimatedDeliveryTimeWindowEnd: shipment.estimatedDeliveryTimeWindowEnd,
            fallbackHours: transitAnomalyFallbackHours,
          },
          now
        );
        if (!anomalous) {
          continue;
        }

        try {
          const flagged = await repository.flagTransitAnomaly(shipment.id, now);
          if (!flagged) {
            continue;
          }
          flaggedCount++;
          logger?.warn(
            { event: "transit_anomaly_flagged", shipmentId: shipment.id, carrierId: shipment.carrierId },
            "Envío en tránsito marcado para revisión: pasó su entrega estimada"
          );

          if (notificationsClient && shipment.carrierId) {
            void dispatchTransitAnomalyPush(notificationsClient, logger, shipment);
          }
        } catch (err) {
          errorsCount++;
          logger?.error(
            { err, shipmentId: shipment.id, event: "transit_anomaly_sweep_error" },
            "Error al marcar envío en tránsito anómalo en barrido"
          );
        }
      }

      return { flaggedCount, errorsCount };
    },

    /**
     * MOVO-278 (DD-045, AC8): a las `transitAnomalyWarnAfterHours` de la marca, si el envío
     * sigue `in_transit`, le avisa al transportista que se abre una disputa si no confirma la
     * entrega. Una sola vez por envío: el compare-and-swap de `transitAnomalyWarnedAt` se hace
     * antes de la push, así una réplica concurrente nunca la repite (a cambio, una push que
     * falla no se reintenta: el aviso es best-effort, la disputa igual llega).
     */
    async warnFlaggedInTransitShipments(batchSize = 100): Promise<{ warnedCount: number; errorsCount: number }> {
      const now = new Date();
      const cutoff = new Date(now.getTime() - transitAnomalyWarnAfterHours * 60 * 60 * 1000);
      const candidates = await repository.findFlaggedInTransitUnwarned(batchSize, cutoff);
      let warnedCount = 0;
      let errorsCount = 0;

      for (const shipment of candidates) {
        if (!isTransitAnomalyDeadlinePassed(shipment.transitAnomalyFlaggedAt, transitAnomalyWarnAfterHours, now)) {
          continue;
        }
        try {
          const warned = await repository.markTransitAnomalyWarned(shipment.id, now);
          if (!warned) {
            continue;
          }
          warnedCount++;
          if (notificationsClient) {
            void dispatchTransitAnomalyWarningPush(notificationsClient, logger, shipment);
          }
        } catch (err) {
          errorsCount++;
          logger?.error(
            { err, shipmentId: shipment.id, event: "transit_anomaly_warning_sweep_error" },
            "Error al avisar al transportista de un envío demorado en barrido"
          );
        }
      }

      return { warnedCount, errorsCount };
    },

    /**
     * MOVO-278 (DD-045, AC3): pasa a `disputed` los envíos que siguen `in_transit` pasadas
     * `transitAnomalyDisputeAfterHours` desde la marca, sin actor y con motivo explícito, y
     * avisa a las tres partes. No toca el hold de fondos (eso queda para la resolución,
     * MOVO-34). El viaje se cierra solo en la siguiente corrida de `completeFinishedActive`
     * (`disputed` cuenta como terminado). `expectedFrom: in_transit`: una entrega confirmada
     * mientras corre el barrido gana y este envío se saltea (AC6).
     */
    async disputeOverdueFlaggedShipments(batchSize = 100): Promise<{ disputedCount: number; errorsCount: number }> {
      const now = new Date();
      const cutoff = new Date(now.getTime() - transitAnomalyDisputeAfterHours * 60 * 60 * 1000);
      // El transportista tiene que haber recibido el aviso al menos `dispute - warn` horas antes
      // (las 12 h que dice la push), sin importar cuánto hace que se marcó el envío.
      const graceHours = transitAnomalyDisputeAfterHours - transitAnomalyWarnAfterHours;
      const warnedCutoff = new Date(now.getTime() - graceHours * 60 * 60 * 1000);
      const candidates = await repository.findFlaggedInTransitBefore(batchSize, cutoff, warnedCutoff);
      let disputedCount = 0;
      let errorsCount = 0;

      for (const shipment of candidates) {
        if (!isTransitAnomalyDeadlinePassed(shipment.transitAnomalyFlaggedAt, transitAnomalyDisputeAfterHours, now)) {
          continue;
        }
        if (!isTransitAnomalyDeadlinePassed(shipment.transitAnomalyWarnedAt, graceHours, now)) {
          continue;
        }
        try {
          const transitDisputeReason = "La entrega no se confirmó dentro del plazo posterior a la demora detectada";
          const transitDisputeId = randomUUID();
          await repository.updateStatus(shipment.id, ShipmentStatus.DISPUTED, null, transitDisputeReason, {
            expectedFrom: ShipmentStatus.IN_TRANSIT,
            // MOVO-334: disputa de sistema con la entidad nueva.
            dispute: {
              id: transitDisputeId,
              openedBy: null,
              openedByRole: null,
              reason: DisputeReason.TRANSIT_ANOMALY,
              description: transitDisputeReason,
            },
          });
          disputedCount++;
          logger?.warn(
            { event: "transit_anomaly_disputed", shipmentId: shipment.id, carrierId: shipment.carrierId },
            "Envío demorado pasado a disputa automáticamente"
          );
          if (notificationsClient) {
            // `await` (no fire-and-forget): el envío ya no está `in_transit`, así que ningún barrido
            // reenvía estas pushes si el proceso se reinicia justo después de la transición. Nunca
            // lanza: cada push tiene su propio try/catch.
            await dispatchTransitAnomalyDisputePushes(notificationsClient, logger, shipment, transitDisputeId);
          }
        } catch (err) {
          if (err instanceof ShipmentConcurrentModificationError) {
            // Se entregó (o cambió de estado) entre la lectura y la transición: nada que hacer.
            continue;
          }
          errorsCount++;
          logger?.error(
            { err, shipmentId: shipment.id, event: "transit_anomaly_dispute_sweep_error" },
            "Error al pasar a disputa un envío demorado en barrido"
          );
        }
      }

      if (disputedCount > 0 || errorsCount > 0) {
        logger?.info(
          { event: "transit_anomaly_dispute_sweep", disputedCount, errorsCount },
          `Barrido de disputa por entrega demorada finalizado: ${disputedCount} en disputa, ${errorsCount} fallos`
        );
      }

      return { disputedCount, errorsCount };
    },

    /**
     * MOVO-170: historial de envíos compartido entre el viewer y otro usuario
     * cualquiera, sin importar el rol de cada uno -- `GET /shipments/history-with/:userId`.
     * Sin autorización adicional más allá de estar autenticado (a diferencia de
     * `getShipmentDetail`): no expone ningún envío puntual, solo un agregado.
     */
    async getSharedHistory(
      viewerId: string,
      otherUserId: string
    ): Promise<{ sharedShipmentCount: number; lastSharedAt: Date | null; allDelivered: boolean }> {
      return repository.getSharedHistory(viewerId, otherUserId);
    },

    /**
     * MOVO-192: envíos activos del caller en un rol (`GET /shipments/sending|
     * transporting|receiving`). El rol sale siempre del endpoint consultado, nunca de
     * un parámetro del caller (AC8) -- por eso esta firma ni siquiera acepta un
     * `userId` de otra persona. Sin autorización adicional más allá de estar
     * autenticado (a diferencia de `getShipmentDetail`): la query de
     * `repository.listActiveShipments` ya está acotada a filas donde `callerId`
     * participa, así que no hay nada que autorizar aparte.
     */
    async listActiveShipments(role: ActiveShipmentRole, callerId: string): Promise<ActiveShipmentResult[]> {
      const shipments = await repository.listActiveShipments(ACTIVE_SHIPMENT_ROLE_TO_COLUMN[role], callerId);
      if (shipments.length === 0) {
        return [];
      }

      // Dedup antes de llamar a usersClient: varios envíos activos del mismo caller
      // pueden compartir la misma contraparte (ej. dos envíos con el mismo
      // transportista) -- un solo findPublicProfile por id único, no uno por ítem.
      const counterpartyIds = new Set(shipments.map((shipment) => resolveActiveShipmentCounterpartyId(role, shipment)));
      const profileById = new Map<string, PublicProfile | null>();
      await Promise.all(
        Array.from(counterpartyIds).map(async (counterpartyId) => {
          try {
            profileById.set(counterpartyId, await usersClient.findPublicProfile(counterpartyId, callerId));
          } catch (err) {
            logger?.warn(
              { err, event: "active_shipment_counterparty_lookup_failed", counterpartyId },
              "No se pudo resolver el perfil de la contraparte de un envío activo"
            );
            profileById.set(counterpartyId, null);
          }
        })
      );

      const tripIdByShipmentId = new Map<string, string | null>();
      if (offerRepository) {
        await Promise.all(
          shipments.map(async (shipment) => {
            try {
              const offers = await offerRepository.listByShipment(shipment.id);
              const accepted = offers.find((o) => o.status === OfferStatus.ACCEPTED);
              tripIdByShipmentId.set(shipment.id, accepted?.tripId ?? null);
            } catch (err) {
              logger?.warn(
                { err, event: "active_shipment_offers_lookup_failed", shipmentId: shipment.id },
                "No se pudieron resolver las ofertas de un envío activo"
              );
              tripIdByShipmentId.set(shipment.id, null);
            }
          })
        );
      }

      // Si el viaje del transportista ya arrancó (feedback de TestFlight: el receptor veía "todavía no salió" con el
      // transportista yendo a retirar). Un lookup por viaje distinto; si falla, se informa como no iniciado.
      const startedTripIds = new Set<string>();
      const tripIds = new Set(Array.from(tripIdByShipmentId.values()).filter((id): id is string => id !== null));
      if (tripRepository && tripIds.size > 0) {
        await Promise.all(
          Array.from(tripIds).map(async (tripId) => {
            try {
              const trip = await tripRepository.findById(tripId);
              if (trip?.status === TripStatus.ACTIVE) startedTripIds.add(tripId);
            } catch (err) {
              logger?.warn(
                { err, event: "active_shipment_trip_lookup_failed", tripId },
                "No se pudo resolver el estado del viaje de un envío activo"
              );
            }
          })
        );
      }

      const now = new Date();
      return shipments.map((shipment) => {
        // Garantizado por `ACTIVE_SHIPMENT_STATUSES` -- `repository.listActiveShipments`
        // ya filtró por ese subconjunto antes de llegar acá.
        const status = shipment.status as ActiveShipmentStatus;
        const counterpartyId = resolveActiveShipmentCounterpartyId(role, shipment);
        const counterpartyProfile = profileById.get(counterpartyId) ?? null;
        return {
          id: shipment.id,
          status,
          pickupDate: shipment.pickupDate,
          pickupTimeWindowStart: shipment.pickupTimeWindowStart,
          pickupTimeWindowEnd: shipment.pickupTimeWindowEnd,
          pickupAddress: shipment.pickupAddress,
          deliveryAddress: shipment.deliveryAddress,
          agreedPriceArs: shipment.agreedPriceArs,
          counterparty: {
            name: counterpartyProfile?.fullName ?? UNKNOWN_COUNTERPARTY_NAME,
            initials: getInitials(counterpartyProfile?.fullName),
          },
          isToday: isShipmentPickupToday(shipment.pickupDate, now),
          pickupWindowExpired: isActiveShipmentPickupWindowExpired(
            status,
            shipment.pickupDate,
            shipment.pickupTimeWindowEnd,
            now
          ),
          tripId: tripIdByShipmentId.get(shipment.id) ?? null,
          tripStarted: startedTripIds.has(tripIdByShipmentId.get(shipment.id) ?? ""),
          transitAnomalyFlaggedAt: shipment.transitAnomalyFlaggedAt,
          paymentMethod: shipment.paymentMethod,
        };
      });
    },

    /**
     * MOVO-206: Ruta optimizada multi-parada del transportista autenticado (`GET /shipments/my-route`).
     * - Consulta envíos activos del transportista.
     * - Agrega paradas (pickup y delivery para `assigned`, solo delivery para `in_transit`).
     * - Si no hay paradas: devuelve ruta vacía (200, AC4).
     * - Llama a OR-Tools vía `pricingLogisticsClient.optimizeRoute` (AC5).
     * - Si el solver falla: aplica degradación heurística con `optimized: false` (AC6).
     * - On-demand, sin persistencia en BD (AC7, AC9).
     *
     * MOVO-235: `tripId` opcional acota la ruta a las paradas de ESE viaje (en vez de
     * todos los envíos activos del transportista) -- el mapa de MOVO-207 navega acá
     * recién después de "Iniciar viaje", así que se exige `trip.status === active`
     * (409 `TRIP_NOT_ACTIVE`, código que había quedado sin uso desde MOVO-221) en vez
     * del criterio más laxo "declared o active" que usan `getTripMatches`/
     * `createOfferForShipment`. AC5 del ticket (¿reusar la ruta que ya calculó
     * `POST /trips/:id/start`?): no aplica -- el warm-up de `/start` es fire-and-forget
     * y descarta su resultado (no hay dónde persistirlo en `Trip`, mismo criterio
     * "on-demand sin persistencia" de MOVO-206 AC7/AC9), así que no hay ningún cache
     * real del que esta ruta pueda leer.
     * Autorización vía `assertTripAccess` (`../trips/trip-access.ts`, admin incluido
     * por default -- fix de review: la primera versión no aceptaba `callerRoles` y
     * bloqueaba con 403 incluso a un administrador).
     */
    async getMyRoute(
      carrierId: string,
      location: { lat: number; lng: number },
      options: {
        tripId?: string;
        callerRoles?: UserRole[];
        /** MOVO-357: rumbo del auto, solo para la línea por calles (el optimizador no lo usa). */
        heading?: number;
      } = {},
    ): Promise<CarrierRoute> {
      const { tripId, callerRoles = [], heading } = options;
      if (tripId) {
        if (!tripRepository) {
          throw new Error("getMyRoute requiere tripRepository (ShipmentsServiceOptions) para validar tripId.");
        }
        const trip = await tripRepository.findById(tripId);
        if (!trip) {
          throw new ApiError(404, "TRIP_NOT_FOUND", `El viaje '${tripId}' no existe.`);
        }
        assertTripAccess(trip, carrierId, callerRoles, {
          forbiddenMessage: "No tenés permiso para ver la ruta de este viaje.",
        });
        if (trip.status !== TripStatus.ACTIVE) {
          // Fix de review: el mensaje anterior siempre decía "iniciá el viaje", pero
          // este 409 también dispara para CANCELLED/COMPLETED -- confuso para un viaje
          // que ya terminó y no va a "iniciarse" nunca.
          const message =
            trip.status === TripStatus.DECLARED
              ? `El viaje '${tripId}' todavía no está iniciado (estado actual: '${trip.status}'). Iniciá el viaje antes de pedir su ruta.`
              : `El viaje '${tripId}' ya no está en curso (estado actual: '${trip.status}').`;
          throw new ApiError(409, "TRIP_NOT_ACTIVE", message);
        }
      }

      // 1. Envíos activos del transportista (aprovecha query de MOVO-192), acotados al
      // viaje si vino tripId (MOVO-235 AC1)
      const shipments = await repository.listActiveShipments("carrierId", carrierId, tripId);

      // 2. Composición de paradas (AC2)
      const stops = aggregateCarrierStops(shipments);

      // 3. Si no hay paradas activas, ruta vacía (AC4)
      if (stops.length === 0) {
        return buildEmptyRoute();
      }

      // 4. Invocación a pricing-logistics con fallback de degradación heurística (AC6)
      let route: CarrierRoute;
      if (!pricingLogisticsClient) {
        logger?.warn(
          { event: "my_route_solver_missing", carrierId },
          "pricingLogisticsClient no inyectado -- retornando ruta degradada"
        );
        route = buildDegradedRoute(stops);
      } else {
        try {
          const result = await pricingLogisticsClient.optimizeRoute({
            carrierLocation: { lat: location.lat, lng: location.lng },
            stops,
            // MOVO-346: sin hora de partida, el solver usaba su reloj sin zona.
            departureTime: new Date().toISOString(),
          });
          route = mapOptimizedRoute(result);
        } catch (err) {
          logger?.warn(
            { err, event: "my_route_solver_failed", carrierId },
            "Fallo al invocar el optimizador de rutas -- aplicando degradación heurística (AC6)"
          );
          route = buildDegradedRoute(stops);
        }
      }

      // 5. MOVO-346: camino por calles en el orden de la ruta (optimizada o degradada). El store
      // nunca tira: si el proveedor falla, `polyline: null` y el mapa cae a las rectas.
      if (!routePolylineStore) return route;
      const polyline = await routePolylineStore.get(
        carrierId,
        heading === undefined ? location : { ...location, heading },
        route.stops,
      );
      return { ...route, polyline };
    },

    /**
     * MOVO-222: envíos `delivered`/`completed` de `callerId` (en cualquier rol --
     * emisor, receptor o transportista) donde todavía le falta calificar a alguna
     * contraparte dentro de la ventana de 72hs. Solo se devuelven ítems con algo
     * pendiente (AC del ticket: `pendingRatingFor` nunca viaja vacío acá).
     */
    async listPendingRatings(callerId: string): Promise<PendingRatingResult[]> {
      if (!ratingRepository) {
        return [];
      }

      // MOVO-222 (corregido en review): el prefiltro SQL suma `MAX_DISPUTE_FREEZE_HOURS`
      // de margen sobre `RATING_WINDOW_HOURS` -- antes cortaba a secas en las 72hs y
      // podía descartar en la propia query un candidato cuya ventana real (extendida
      // por un freeze de disputa) `isRatingWindowOpen` todavía consideraría abierta.
      const deliveredSince = new Date(
        Date.now() - (RATING_WINDOW_HOURS + MAX_DISPUTE_FREEZE_HOURS) * 60 * 60 * 1000
      );
      const candidates = await repository.findPendingRatingCandidates(callerId, deliveredSince);
      if (candidates.length === 0) {
        return [];
      }

      const [myRatings, eventsByShipment] = await Promise.all([
        ratingRepository.listByRaterForShipments(
          callerId,
          candidates.map((shipment) => shipment.id)
        ),
        // MOVO-222 (corregido en review): en paralelo -- antes se traía en un `for`
        // secuencial, un round-trip a la DB por candidato, mismo N+1 que este método ya
        // evita explícitamente para `listByRaterForShipments`.
        Promise.all(candidates.map((shipment) => repository.listEvents(shipment.id))),
      ]);
      const ratedRolesByShipment = new Map<string, Set<RatingRole>>();
      for (const rating of myRatings) {
        const roles = ratedRolesByShipment.get(rating.shipmentId) ?? new Set<RatingRole>();
        roles.add(rating.role);
        ratedRolesByShipment.set(rating.shipmentId, roles);
      }

      const results: PendingRatingResult[] = [];
      candidates.forEach((shipment, index) => {
        // `carrierId` es nullable en el schema, pero `delivered`/`completed` solo se
        // alcanza después de `in_transit`, que ya requiere `carrierId` asignado --
        // guarda explícita en vez de un cast ciego: si esta invariante del state
        // machine se rompiera alguna vez, se descarta el ítem (con warning) en vez de
        // tirar un 500 de serialización para el resto de la lista.
        if (!shipment.carrierId) {
          logger?.warn(
            { shipmentId: shipment.id, status: shipment.status },
            "listPendingRatings: envío fulfilled sin carrierId, se omite"
          );
          return;
        }

        const events = eventsByShipment[index] ?? [];
        const alreadyRated = ratedRolesByShipment.get(shipment.id) ?? new Set<RatingRole>();
        const pendingRatingFor = computePendingRatingFor(shipment, events, callerId, alreadyRated);
        if (pendingRatingFor.length === 0) {
          return;
        }
        results.push({
          id: shipment.id,
          // Garantizado por `FULFILLED_SHIPMENT_STATUSES` -- `findPendingRatingCandidates`
          // ya filtró por ese subconjunto antes de llegar acá.
          status: shipment.status as ShipmentStatus.DELIVERED | ShipmentStatus.COMPLETED,
          // Garantizado por `computePendingRatingFor` (nunca deja pasar sin `deliveredAt`).
          deliveredAt: shipment.deliveredAt as Date,
          ratingDeadline: computeRatingWindowDeadline(shipment.deliveredAt as Date, events),
          senderId: shipment.senderId,
          receiverId: shipment.receiverId,
          carrierId: shipment.carrierId,
          pendingRatingFor,
        });
      });
      return results;
    },
  };
}
