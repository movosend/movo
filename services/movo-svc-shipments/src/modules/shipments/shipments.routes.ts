import { FastifyInstance, FastifyPluginOptions, FastifyReply, FastifyRequest } from "fastify";
import { PaymentMethod, ShipmentQuoteRequest, ShipmentStatus, TripStatus } from "@movo/shared";
import { TRACKABLE_SHIPMENT_STATUSES } from "../../domain/shipment-state-machine";
import {
  createShipmentsService,
  CreateShipmentServiceInput,
  ShipmentsService,
} from "./shipments.service";
import { createPhotosService, ConfirmPhotoInput, PresignPhotoInput } from "./photos.service";
import { createQuoteStore } from "./quote-store";
import { shipmentsSchemas } from "./shipments.schema";
import { requireUserIdFromHeader } from "../../utils/require-user-id";
import { getUserRolesFromHeader } from "../../utils/get-user-roles";
import { createUsersClient, UsersClient } from "../../adapters/users-client";
import { PaymentsClient } from "../../adapters/payments-client";
import { createAppPaymentsClient } from "../../adapters/simulated-payments-client";
import { createStorageProvider, StorageProvider } from "../../adapters/storage-provider";
import { createRoutesProvider, RoutesProvider } from "../../adapters/routes-provider";
import { createNotificationsClient, NotificationsClient } from "../../adapters/notifications-client";
import { createPricingClient, PricingClient } from "../../adapters/pricing-client";
import {
  createPricingLogisticsClient,
  PricingLogisticsClient,
} from "../../adapters/pricing-logistics-client";
import { createShipmentRepository } from "../../repositories/shipment-repository";
import { findResolvedDisputeSummaries, findUnresolvedDisputeSummaries } from "../../repositories/dispute-repository";
import { createOfferRepository } from "../../repositories/offer-repository";
import { createPickupEvidenceRepository } from "../../repositories/pickup-evidence-repository";
import { createTripRepository, TripRepository } from "../../repositories/trip-repository";
import { createRatingRepository } from "../../repositories/rating-repository";
import { createRatingsService } from "../ratings/ratings.service";
import { AvailableShipment, Shipment, ShipmentEvent } from "../../models/shipment";
import {
  ActiveShipmentResult,
  CreateOfferForShipmentResult,
  ListShipmentOffersQuery,
  ListShipmentOffersSort,
  PendingRatingResult,
  ShipmentDetailResult,
} from "./shipments.service";
import { ActiveShipmentRole } from "../../domain/active-shipment";
import { toOfferDto } from "../offers/offer.dto";
import { hasShipmentAccess } from "./assert-shipment-access";
import { buildReceiverTransfersService } from "../receiver-transfers/receiver-transfers.routes";
import { buildFundingService } from "../funding/funding.routes";
import { resolveCarrierEligibility } from "../../utils/carrier-gate";
import { createCarrierRoutePolylineStore } from "./carrier-route-polyline-store";

export interface ShipmentsRoutesOptions extends FastifyPluginOptions {
  /** Override solo para tests de integración — evita depender de un `movo-svc-users`
   * real levantado, mismo criterio que `storageProvider`/`diditClient` en
   * movo-svc-users. */
  usersClient?: UsersClient;
  /** Override solo para tests de integración -- MOVO-116, mismo criterio que `usersClient`. */
  paymentsClient?: PaymentsClient;
  /** Override solo para tests de integración — evita depender de un bucket real/
   * credenciales de AWS (MOVO-81), mismo criterio que `storageProvider` en
   * movo-svc-users. */
  storageProvider?: StorageProvider;
  /** Override solo para tests de integración — evita depender de credenciales reales
   * de Google (MOVO-123), mismo criterio que `usersClient`. */
  routesProvider?: RoutesProvider;
  /** Override solo para tests de integración — evita depender de un `movo-svc-users`
   * real levantado (MOVO-108/129), mismo criterio que `usersClient`. */
  notificationsClient?: NotificationsClient;
  /** Override solo para tests de integración — evita depender de un
   * `movo-svc-pricing-logistics` real levantado (MOVO-82), mismo criterio que
   * `usersClient`. */
  pricingClient?: PricingClient;
  /** Override solo para tests de integración — mismo criterio que `usersClient`. */
  tripRepository?: TripRepository;
  /** Requerido para `GET /shipments/my-route` (MOVO-206) — solver VRPTW. */
  pricingLogisticsClient?: PricingLogisticsClient;
  /** Override solo para tests — inyecta el servicio completo. */
  service?: ShipmentsService;
}

type CreateShipmentBody = Omit<CreateShipmentServiceInput, "senderId">;

/**
 * `pickupDate`/`pickupTimeWindowStart`/`pickupTimeWindowEnd` se guardan como `Date`
 * ancladas a UTC (medianoche UTC / fecha epoch 1970 + hora UTC) -- valores de
 * calendario/reloj de pared, no instantes reales. Los serializadores `asDate`/`asTime`
 * de fast-json-stringify (detrás de `format: "date"`/`"time"`) le restan el
 * `getTimezoneOffset()` del proceso antes de recortar el ISO string: pensado para un
 * instante real que se quiere mostrar en hora local, así que sobre un valor ya
 * anclado a UTC corre el campo (verificado en local, TZ -03:00 de Córdoba: "09:00"
 * salía como "06:00"). Se convierten acá a string ya formateado -- `asDate`/`asTime`
 * dejan pasar un string tal cual, sin tocarlo.
 */
function toShipmentDto(shipment: Shipment | ShipmentDetailResult) {
  return {
    ...shipment,
    pickupDate: shipment.pickupDate.toISOString().slice(0, 10),
    pickupTimeWindowStart: shipment.pickupTimeWindowStart.toISOString().slice(11, 19),
    pickupTimeWindowEnd: shipment.pickupTimeWindowEnd.toISOString().slice(11, 19),
    receiverConfirmationDeadline: shipment.receiverConfirmationDeadline
      ? shipment.receiverConfirmationDeadline.toISOString()
      : null,
    receiverRedesignationDeadline: shipment.receiverRedesignationDeadline
      ? shipment.receiverRedesignationDeadline.toISOString()
      : null,
    transitAnomalyFlaggedAt: shipment.transitAnomalyFlaggedAt
      ? shipment.transitAnomalyFlaggedAt.toISOString()
      : null,
    // MOVO-180: mismo gotcha de timezone que pickupDate (@db.Date anclada a UTC) --
    // estimatedDeliveryTimeWindowStart/End no lo necesitan, se persisten como string
    // simple (ver schema.prisma).
    estimatedDeliveryDate: shipment.estimatedDeliveryDate
      ? shipment.estimatedDeliveryDate.toISOString().slice(0, 10)
      : null,
  };
}

/** Mismo fix de formato UTC que toShipmentDto (ver su comentario) -- no se reusa esa
 * función porque su input es Shipment completo, no AvailableShipment (MOVO-142,
 * AC9: sin senderId/receiverId). No se extrae a un archivo shipments.dto.ts propio a
 * diferencia de toOfferDto (MOVO-144, compartida entre dos route files): esta función
 * solo la usa esta ruta. */
function toAvailableShipmentDto(item: AvailableShipment & { hasMyOffer: boolean; debtDiscount: { amountArs: number; reason: "pending_balance" } | null }) {
  return {
    ...item,
    pickupDate: item.pickupDate.toISOString().slice(0, 10),
    pickupTimeWindowStart: item.pickupTimeWindowStart.toISOString().slice(11, 19),
    pickupTimeWindowEnd: item.pickupTimeWindowEnd.toISOString().slice(11, 19),
  };
}

/** Mismo fix de formato UTC que toShipmentDto (ver su comentario): pickupDate/
 * pickupTimeWindowStart/pickupTimeWindowEnd se convierten a string ya formateado antes
 * de llegar al serializador -- `pickupWindowExpired`/`isToday` ya se calcularon en el
 * servicio contra los `Date` reales, así que reformatear acá no afecta esas cuentas. */
function toActiveShipmentDto(item: ActiveShipmentResult) {
  return {
    ...item,
    pickupDate: item.pickupDate.toISOString().slice(0, 10),
    pickupTimeWindowStart: item.pickupTimeWindowStart.toISOString().slice(11, 19),
    pickupTimeWindowEnd: item.pickupTimeWindowEnd.toISOString().slice(11, 19),
    transitAnomalyFlaggedAt: item.transitAnomalyFlaggedAt ? item.transitAnomalyFlaggedAt.toISOString() : null,
  };
}

/** MOVO-222: `deliveredAt` ya es un instante real (`@db.Timestamptz`, no anclado como
 * `pickupDate`) -- `.toISOString()` directo, sin el ajuste de offset que sí necesitan
 * `pickupDate`/`pickupTimeWindowStart`/`pickupTimeWindowEnd` en `toShipmentDto`. */
function toPendingRatingShipmentDto(item: PendingRatingResult) {
  return {
    ...item,
    deliveredAt: item.deliveredAt.toISOString(),
    ratingDeadline: item.ratingDeadline.toISOString(),
  };
}

function toShipmentEventDto(event: ShipmentEvent) {
  // MOVO-331 (DD-055): el motivo y la identidad de un admin son internos. Las partes ven que fue
  // soporte (`kind`) y el cambio de estado, nunca quién ni por qué.
  const byAdmin = event.kind !== "normal";
  return {
    id: event.id,
    shipmentId: event.shipmentId,
    fromStatus: event.fromStatus,
    toStatus: event.toStatus,
    actorId: byAdmin ? null : event.actorId,
    reason: byAdmin ? null : event.reason,
    kind: event.kind,
    createdAt: event.createdAt,
  };
}

export default async function shipmentsRoutes(app: FastifyInstance, opts: ShipmentsRoutesOptions) {
  const usersClient = opts.usersClient ?? createUsersClient(app.config);
  const paymentsClient = opts.paymentsClient ?? createAppPaymentsClient(app);
  const storageProvider = opts.storageProvider ?? createStorageProvider(app.config);
  const routesProvider = opts.routesProvider ?? createRoutesProvider(app.config, app.log);
  const notificationsClient = opts.notificationsClient ?? createNotificationsClient(app.config);
  const pricingClient = opts.pricingClient ?? createPricingClient(app.config);
  const pricingLogisticsClient =
    opts.pricingLogisticsClient ?? createPricingLogisticsClient(app.config);
  const repository = createShipmentRepository(app.db);
  const offerRepository = createOfferRepository(app.db);
  const tripRepository = opts.tripRepository ?? createTripRepository(app.db);
  // MOVO-222: instancia compartida -- también la usa `listPendingRatings` (vía
  // `ShipmentsServiceOptions.ratingRepository`) para saber qué ya calificó el caller,
  // sin construir un segundo repositorio.
  const ratingRepository = createRatingRepository(app.db);
  // MOVO-143 AC7: mismo criterio documentado en MOVO-147 -- getReputationSummary() se
  // llama LOCAL (misma DB/proceso, sin HTTP contra sí mismo) para snapshotear
  // carrierRatingAtOffer. Se construye acá un ratingsService propio (en vez de
  // reusar uno inyectado) porque este módulo no tiene otro motivo para depender de
  // `ratings.routes.ts`.
  const ratingsService = createRatingsService(repository, ratingRepository, undefined, app.log, {
    confidenceConstant: app.config.REPUTATION_CONFIDENCE_CONSTANT,
    decayHalfLifeDays: app.config.REPUTATION_DECAY_HALF_LIFE_DAYS,
  });
  const service =
    opts.service ??
    createShipmentsService(repository, usersClient, notificationsClient, app.log, {
      receiverConfirmationTimeoutHours: app.config.RECEIVER_CONFIRMATION_TIMEOUT_HOURS,
      receiverRedesignationTimeoutHours: app.config.RECEIVER_REDESIGNATION_TIMEOUT_HOURS,
      offerRepository,
      paymentsClient,
      pricingClient,
      pricingLogisticsClient,
      routePolylineStore: createCarrierRoutePolylineStore({
        redis: app.redis,
        routesProvider,
        provider: app.config.ROUTES_PROVIDER,
        logger: app.log,
      }),
      tripRepository,
      ratingRepository,
      // MOVO-179: radio de desvío del matching inverso (dispatchTripMatchPushes en
      // acceptShipment) -- mismo default (15) que ya usa trips.routes.ts para
      // GET /trips/:id/matches, `Trip` no persiste un radiusKm propio.
      tripMatchDetourRadiusKm: app.config.TRIP_DEFAULT_MAX_DETOUR_KM,
      quoteStore: createQuoteStore(app.redis),
      // MOVO-307: cobro en línea de la penalidad de cancelación. Se resuelve al llamar
      // (`app.settlements` se decora en un plugin registrado después de estas rutas).
      settleCancellationPenalty: (shipmentId: string) => app.settlements.settleCancellationPenalty(shipmentId),
      // MOVO-310: registro en línea de la penalidad por bajarse del envío, mismo criterio.
      registerWithdrawalPenalty: (offerId: string) => app.settlements.registerWithdrawalPenalty(offerId),
      // MOVO-37 (B4): tope de deuda del transportista para ofertar en un envío en efectivo.
      cashShipmentMaxCarrierDebtArs: app.config.CASH_SHIPMENT_MAX_CARRIER_DEBT_ARS,
      // MOVO-270 (AC13): la llegada del transportista al retiro cambia la cotización con la ventana cerrada.
      pickupEvidenceRepository: createPickupEvidenceRepository(app.db),
    getCarrierReputationScore: async (carrierId: string) => {
      const summary = await ratingsService.getReputationSummary(carrierId);
      return summary.asCarrier.reputationScore;
    },
    // MOVO-187: equivalente para el snapshot del emisor -- misma instancia de
    // ratingsService de arriba, sin construir una segunda.
    getSenderReputationScore: async (senderId: string) => {
      const summary = await ratingsService.getReputationSummary(senderId);
      return summary.asSender.reputationScore;
    },
  });
  const photosService = createPhotosService(repository, storageProvider, app.redis, app.log);
  // MOVO-275: resumen de la transferencia de receptor en el detalle y badge en `/mine`.
  const receiverTransfersService = buildReceiverTransfersService(app, { usersClient, notificationsClient });
  const fundingService = buildFundingService(app, { usersClient, notificationsClient, paymentsClient });

  app.post(
    "/",
    {
      schema: {
        summary: "Crear un envío",
        description:
          "AC1/AC2 de MOVO-80: crea el envío en estado awaiting_receiver_confirmation. " +
          "El senderId sale SIEMPRE del header x-user-id inyectado por el gateway (AC10) " +
          "— cualquier senderId en el body es rechazado por el schema (additionalProperties: " +
          "false), nunca leído. Falla con 404/422 si el receptor no existe, tiene KYC de " +
          "identidad sin aprobar, es el propio emisor, o la franja de retiro es inválida. " +
          "MOVO-255: con `quoteId` (de `POST /shipments/quote`) usa ese precio congelado sin " +
          "volver a cotizar; responde 409 QUOTE_EXPIRED si no existe, venció, ya se usó o es " +
          "de otro usuario, y 409 QUOTE_MISMATCH si los datos que afectan el precio no " +
          "coinciden con los cotizados. Sin `quoteId`, cotiza al crear. MOVO-317: sin " +
          "límites duros de peso ni medidas; `oversized: true` marca \"Más de 300 cm\" (las medidas " +
          "llevan el tope de 300 cm) y cada transportista decide si lo lleva. MOVO-37: `paymentMethod` " +
          "(`card` por defecto o `cash`); con `cash` y deuda en la cuenta corriente del emisor responde " +
          "403 CASH_PAYMENT_SENDER_HAS_DEBT (`details.missingRequirements: [\"no_pending_debt\"]`), y 502 " +
          "PAYMENTS_SERVICE_UNAVAILABLE si no se pudo consultar (falla cerrado).",
        tags: ["shipments"],
        body: shipmentsSchemas.createShipmentBody,
        response: {
          201: shipmentsSchemas.shipmentResponse,
          400: shipmentsSchemas.errorResponse,
          401: shipmentsSchemas.errorResponse,
          403: shipmentsSchemas.errorResponse,
          404: shipmentsSchemas.errorResponse,
          409: shipmentsSchemas.errorResponse,
          422: shipmentsSchemas.errorResponse,
          502: shipmentsSchemas.errorResponse,
        },
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const senderId = requireUserIdFromHeader(request);
      const body = request.body as CreateShipmentBody;
      const shipment = await service.createShipment({ ...body, senderId });
      reply.code(201);
      return toShipmentDto(shipment);
    }
  );

  app.post(
    "/quote",
    {
      schema: {
        summary: "Cotizar un envío antes de crearlo",
        description:
          "MOVO-255 (DD-028): precio real del resumen del wizard, con la misma lógica que " +
          "`POST /shipments`. Con precio, devuelve un `quoteId` de un solo uso que congela " +
          "ese precio hasta `expiresAt` (15 min) para el mismo usuario y los mismos datos. " +
          "Si pricing no responde, todos los campos vienen en null ('precio a estimar') y " +
          "sin `quoteId`. Rate limit por usuario en el gateway: cada cotización consulta " +
          "Google Routes. Sin límites duros de peso ni medidas (MOVO-317), igual que " +
          "`POST /shipments`.",
        tags: ["shipments"],
        body: shipmentsSchemas.quoteShipmentBody,
        response: {
          200: shipmentsSchemas.quoteShipmentResponse,
          400: shipmentsSchemas.errorResponse,
          401: shipmentsSchemas.errorResponse,
          422: shipmentsSchemas.errorResponse,
        },
      },
    },
    async (request: FastifyRequest) => {
      const senderId = requireUserIdFromHeader(request);
      return service.quoteShipmentPrice(senderId, request.body as ShipmentQuoteRequest);
    }
  );

  // Ruta estática — se registra antes de "/:id" por claridad para el próximo que lea
  // el archivo, aunque el radix router de Fastify (find-my-way) ya prioriza segmentos
  // estáticos sobre paramétricos sin importar el orden de registro.
  app.get("/carrier-eligibility", {
    schema: {
      tags: ["shipments"], summary: "Requisitos vigentes para operar como transportista",
      response: {
        200: { type: "object", required: ["identityApproved", "missingRequirements"], properties: {
          identityApproved: { type: "boolean" },
          missingRequirements: { type: "array", items: { type: "string", enum: [
            "no_open_dispute", "license", "mp_account", "no_overdue_debt",
          ] } },
          // MOVO-335: la disputa detrás de `no_open_dispute`, para que la app abra el expediente.
          openDisputeId: { type: ["string", "null"] },
        } },
        401: shipmentsSchemas.errorResponse,
        502: shipmentsSchemas.errorResponse,
      },
    },
  }, async (request) => {
    const userId = requireUserIdFromHeader(request);
    const status = await resolveCarrierEligibility({ usersClient, paymentsClient, shipmentRepository: repository }, userId);
    return {
      identityApproved: status.identityApproved,
      missingRequirements: status.missingRequirements,
      openDisputeId: status.openDisputeId,
    };
  });

  app.get(
    "/mine",
    {
      schema: {
        summary: "Mis envíos",
        description:
          "AC9 de MOVO-80: lista paginada de los envíos donde el usuario autenticado " +
          "participa como emisor o como receptor, más reciente primero. `status` " +
          "(opcional, repetible, MOVO-253) acota a esos estados. `withPendingOffers` " +
          "(opcional, MOVO-184) deja solo los envíos donde el usuario es emisor y hay " +
          "al menos una oferta vigente.",
        tags: ["shipments"],
        querystring: shipmentsSchemas.listMineQuery,
        response: {
          200: shipmentsSchemas.listMineResponse,
          401: shipmentsSchemas.errorResponse,
        },
      },
    },
    async (request: FastifyRequest) => {
      const userId = requireUserIdFromHeader(request);
      const { page, limit, status, withPendingOffers } = request.query as {
        page: number;
        limit: number;
        status?: ShipmentStatus[];
        withPendingOffers?: boolean;
      };
      const result = await service.listMyShipments(userId, page, limit, status, { withPendingOffers });
      // MOVO-275: envíos que el caller le pasó a otra persona (badge "Transferido").
      const transferredIds = result.items.filter((s) => s.formerReceiverId === userId).map((s) => s.id);
      const completed = await receiverTransfersService.completedByShipmentIds(transferredIds);
      return {
        ...result,
        items: result.items.map((s) => {
          const transfer = completed.get(s.id);
          return {
            ...toShipmentDto(s),
            transferredByMe: transfer
              ? {
                  newReceiverId: transfer.newReceiverId,
                  newReceiverName: transfer.newReceiverName,
                  at: (transfer.resolvedAt ?? transfer.createdAt).toISOString(),
                }
              : null,
          };
        }),
      };
    }
  );

  // Ruta estática — mismo criterio que "/mine": se registra antes de "/:id" por
  // claridad, aunque find-my-way ya prioriza segmentos estáticos.
  app.get(
    "/route",
    {
      schema: {
        summary: "Ruta origen→destino para el mapa",
        description:
          "MOVO-123: polyline codificado (algoritmo estándar de Google) de la ruta " +
          "real por calle entre dos puntos — consumido por el mapa del paso de resumen " +
          "del wizard de envíos (MOVO-83). Requiere autenticación (igual que el resto de " +
          "`/shipments`) pero no depende del `x-user-id`, cualquier usuario logueado " +
          "puede pedir cualquier ruta.",
        tags: ["shipments"],
        querystring: shipmentsSchemas.routeQuery,
        response: {
          200: shipmentsSchemas.routeResponse,
          400: shipmentsSchemas.errorResponse,
          401: shipmentsSchemas.errorResponse,
          422: shipmentsSchemas.errorResponse,
          502: shipmentsSchemas.errorResponse,
        },
      },
    },
    async (request: FastifyRequest) => {
      requireUserIdFromHeader(request);
      const { originLat, originLng, destinationLat, destinationLng } = request.query as {
        originLat: number;
        originLng: number;
        destinationLat: number;
        destinationLng: number;
      };
      return routesProvider.getRoute({
        origin: { lat: originLat, lng: originLng },
        destination: { lat: destinationLat, lng: destinationLng },
      });
    }
  );

  // MOVO-206: Ruta diaria optimizada del transportista (OR-Tools multi-parada).
  // Registrada antes de "/:id" para evitar ser tratada como parámetro dinámico.
  app.get(
    "/my-route",
    {
      schema: {
        summary: "Ruta optimizada multi-parada del transportista autenticado (MOVO-206)",
        description:
          "Devuelve la lista ordenada de paradas activas del transportista autenticado con ETAs, " +
          "tiempos estimados y advertencias de ventana horaria, utilizando el solver VRPTW de OR-Tools. " +
          "Si el optimizador falla o no está disponible, degrada a un orden heurístico por defecto (AC6). " +
          "MOVO-235: con `tripId`, acota las paradas a los envíos de ESE viaje (en vez de todos los " +
          "envíos activos del transportista) -- el viaje debe pertenecer al caller y estar `active` " +
          "(409 TRIP_NOT_ACTIVE si sigue `declared`).",
        tags: ["shipments"],
        querystring: shipmentsSchemas.myRouteQuery,
        response: {
          200: shipmentsSchemas.myRouteResponse,
          401: shipmentsSchemas.errorResponse,
          403: shipmentsSchemas.errorResponse,
          404: shipmentsSchemas.errorResponse,
          409: shipmentsSchemas.errorResponse,
          422: shipmentsSchemas.errorResponse,
        },
      },
    },
    async (request: FastifyRequest) => {
      const carrierId = requireUserIdFromHeader(request);
      const callerRoles = getUserRolesFromHeader(request);
      const { lat, lng, tripId, heading } = request.query as {
        lat: number;
        lng: number;
        tripId?: string;
        heading?: number;
      };
      return service.getMyRoute(carrierId, { lat, lng }, { tripId, callerRoles, heading });
    }
  );

  // Ruta estática — mismo criterio que "/mine"/"/route": se registra antes de "/:id"
  // por claridad, aunque find-my-way ya prioriza segmentos estáticos.
  app.get(
    "/available",
    {
      schema: {
        summary: "Envíos disponibles cerca mío (descubrimiento del transportista)",
        description:
          "MOVO-142: originLat/Lng (obligatorio) es de dónde parte el transportista -- " +
          "sin más, devuelve envíos published con el retiro dentro de radiusKm de ahí. " +
          "destinationLat/Lng es OPCIONAL (los dos juntos, o ninguno): si el " +
          "transportista tiene un viaje planificado, filtra por CORREDOR -- retiro y " +
          "entrega dentro de radiusKm del segmento origen→destino (no de cada punto " +
          "por separado, para no dejar afuera un envío en el medio del trayecto) -- y " +
          "el orden pasa a ser la suma de ambas distancias al corredor. Sin destino, " +
          "se ordena solo por la distancia al retiro. urgent viaja en la respuesta " +
          "pero no altera el orden. " +
          "maxDistanceKm (opcional, sin default) tapea la distancia PROPIA " +
          "retiro→entrega del envío, sin relación con el trayecto del caller. " +
          "Excluye los envíos propios del caller (sender o receiver). Requiere rol " +
          "carrier + KYC de identidad aprobado (403 CARRIER_NOT_VERIFIED). Es una " +
          "lectura: no exige licencia ni cuenta de Mercado Pago, que sí se exigen para " +
          "ofertar (MOVO-116, DD-036). " +
          "hasMyOffer marca los envíos donde el caller ya tiene una oferta pending.",
        tags: ["shipments"],
        querystring: shipmentsSchemas.listAvailableQuery,
        response: {
          200: shipmentsSchemas.listAvailableResponse,
          400: shipmentsSchemas.errorResponse,
          401: shipmentsSchemas.errorResponse,
          403: shipmentsSchemas.errorResponse,
          502: shipmentsSchemas.errorResponse,
        },
      },
    },
    async (request: FastifyRequest) => {
      const callerId = requireUserIdFromHeader(request);
      const callerRoles = getUserRolesFromHeader(request);
      const { originLat, originLng, destinationLat, destinationLng, radiusKm, maxDistanceKm, page, limit } =
        request.query as {
          originLat: number;
          originLng: number;
          destinationLat?: number;
          destinationLng?: number;
          radiusKm: number;
          maxDistanceKm?: number;
          page: number;
          limit: number;
        };
      const result = await service.listAvailableShipments(callerId, callerRoles, {
        originLat,
        originLng,
        destinationLat,
        destinationLng,
        radiusKm,
        maxDistanceKm,
        page,
        limit,
      });
      return { ...result, items: result.items.map(toAvailableShipmentDto) };
    }
  );

  // Ruta estática de dos segmentos ("/history-with/:userId") — no colisiona con
  // "/:id" (un solo segmento), pero se registra antes por el mismo criterio de
  // prolijidad que "/mine"/"/route"/"/available".
  app.get(
    "/history-with/:userId",
    {
      schema: {
        summary: "Historial de envíos compartido con otro usuario",
        description:
          "MOVO-170: cuántos envíos tuvo el caller en común con userId, sin importar " +
          "el rol de cada uno (emisor/receptor/transportista) en cada envío -- " +
          "consumido por el rediseño de perfil del mobile (MOVO-176) para mostrar " +
          "'ya viajaron/enviaron juntos N veces'. lastSharedAt es null únicamente sin " +
          "ningún envío en común; allDelivered es false también en ese caso.",
        tags: ["shipments"],
        params: shipmentsSchemas.historyWithUserIdParam,
        response: {
          200: shipmentsSchemas.sharedHistoryResponse,
          401: shipmentsSchemas.errorResponse,
        },
      },
    },
    async (request: FastifyRequest) => {
      const viewerId = requireUserIdFromHeader(request);
      const { userId } = request.params as { userId: string };
      const result = await service.getSharedHistory(viewerId, userId);
      return { ...result, lastSharedAt: result.lastSharedAt ? result.lastSharedAt.toISOString() : null };
    }
  );

  // Rutas estáticas ("/sending"/"/transporting"/"/receiving") -- mismo criterio que
  // "/mine"/"/route"/"/available"/"/history-with/:userId": se registran antes de
  // "/:id" por prolijidad, aunque find-my-way ya prioriza segmentos estáticos.
  function registerActiveShipmentsRoute(path: string, role: ActiveShipmentRole, summary: string, description: string) {
    app.get(
      path,
      {
        schema: {
          summary,
          description,
          tags: ["shipments"],
          response: {
            200: shipmentsSchemas.listActiveShipmentsResponse,
            401: shipmentsSchemas.errorResponse,
          },
        },
      },
      async (request: FastifyRequest) => {
        const callerId = requireUserIdFromHeader(request);
        const items = await service.listActiveShipments(role, callerId);
        return items.map(toActiveShipmentDto);
      }
    );
  }

  registerActiveShipmentsRoute(
    "/sending",
    "sending",
    "Envíos activos donde soy emisor",
    "AC1/AC4 de MOVO-192: envíos con transportista ya asignado (assigned_unfunded, " +
      "assigned, in_transit) donde el usuario autenticado es el emisor -- para la " +
      "sección 'Estoy enviando' del home operativo (MOVO-193). La contraparte es " +
      "siempre el transportista asignado. Lista vacía (200) si no tiene ninguno, " +
      "nunca 404. Orden por pickup_date y, dentro del mismo día, por la hora de " +
      "inicio de la ventana de retiro, ambos ascendente."
  );

  registerActiveShipmentsRoute(
    "/transporting",
    "transporting",
    "Envíos activos donde soy transportista",
    "AC2/AC4 de MOVO-192: envíos con transportista ya asignado donde el usuario " +
      "autenticado es el transportista -- para la sección 'Estoy transportando' del " +
      "home operativo (MOVO-193, fase 2). La contraparte es el emisor mientras el " +
      "paquete todavía no salió (assigned_unfunded/assigned, la próxima acción es " +
      "retirarlo) y pasa a ser el receptor una vez en camino (in_transit, la próxima " +
      "acción es entregarlo). Lista vacía (200) si no tiene ninguno, nunca 404. " +
      "Mismo orden que /sending."
  );

  registerActiveShipmentsRoute(
    "/receiving",
    "receiving",
    "Envíos activos donde soy receptor",
    "AC3/AC4 de MOVO-192: envíos con transportista ya asignado donde el usuario " +
      "autenticado es el receptor -- para la sección 'Voy a recibir' del home " +
      "operativo (MOVO-193). La contraparte es siempre el transportista asignado " +
      "(con quien el receptor coordina la entrega). Lista vacía (200) si no tiene " +
      "ninguno, nunca 404. Mismo orden que /sending."
  );

  // Ruta estática ("/pending-ratings") -- mismo criterio que "/mine"/"/sending"/etc:
  // se registra antes de "/:id" por prolijidad.
  app.get(
    "/pending-ratings",
    {
      schema: {
        summary: "Envíos con calificaciones pendientes de dar",
        description:
          "MOVO-222: envíos delivered/completed donde el usuario autenticado (en " +
          "cualquier rol -- emisor, receptor o transportista) todavía tiene, dentro " +
          "de la ventana de 72hs de MOVO-146, alguna contraparte sin calificar según " +
          "la regla de interacción física ya definida en MOVO-153 (emisor/receptor " +
          "califican solo al transportista; el transportista califica a ambos). Solo " +
          "se listan envíos con algo pendiente -- pendingRatingFor nunca viaja vacío " +
          "acá. Sin paginación, lista vacía (200) si no hay ninguno.",
        tags: ["shipments"],
        response: {
          200: shipmentsSchemas.listPendingRatingsResponse,
          401: shipmentsSchemas.errorResponse,
        },
      },
    },
    async (request: FastifyRequest) => {
      const callerId = requireUserIdFromHeader(request);
      const items = await service.listPendingRatings(callerId);
      return items.map(toPendingRatingShipmentDto);
    }
  );

  app.get(
    "/:id",
    {
      schema: {
        summary: "Detalle de un envío",
        description:
          "AC8 de MOVO-80: accesible para el emisor, el receptor, un admin, o (MOVO-142) " +
          "el carrier ya asignado (cualquier estado) o un transportista verificado " +
          "cuando el envío está published (apertura de descubrimiento). Un usuario " +
          "ajeno recibe 403, nunca 404 con datos filtrados. MOVO-275: el receptor que " +
          "le pasó la recepción a otra persona lo sigue viendo en solo lectura " +
          "(`receiverTransfer.viewerIsFormerReceiver`).",
        tags: ["shipments"],
        params: shipmentsSchemas.shipmentIdParam,
        response: {
          200: shipmentsSchemas.shipmentResponse,
          400: shipmentsSchemas.errorResponse,
          401: shipmentsSchemas.errorResponse,
          403: shipmentsSchemas.errorResponse,
          404: shipmentsSchemas.errorResponse,
          502: shipmentsSchemas.errorResponse,
        },
      },
    },
    async (request: FastifyRequest) => {
      const callerId = requireUserIdFromHeader(request);
      const callerRoles = getUserRolesFromHeader(request);
      const { id } = request.params as { id: string };
      const shipment = await service.getShipmentDetail(id, callerId, callerRoles);
      // MOVO-275: solo las partes del envío (no un transportista que lo está evaluando).
      const isParty = hasShipmentAccess(shipment, callerId, callerRoles);
      const [receiverTransfer, funding, acceptedOffer, disputes, resolvedDisputes] = await Promise.all([
        isParty
          ? receiverTransfersService.summaryForShipment(shipment, callerId)
          : Promise.resolve(null),
        fundingService.viewFor(shipment, callerId, {
          formerCarrier: shipment.viewerIsFormerCarrier === true,
        }),
        // MOVO-270 (AC14): mismo criterio que la ingesta de posiciones (estado trackeable + viaje activo).
        TRACKABLE_SHIPMENT_STATUSES.includes(shipment.status)
          ? repository.findAcceptedOfferTrip(shipment.id)
          : Promise.resolve(null),
        // Por qué está en disputa, para las partes (el motivo no es para un transportista que lo evalúa).
        shipment.status === ShipmentStatus.DISPUTED && isParty
          ? findUnresolvedDisputeSummaries(app.db, [shipment.id])
          : Promise.resolve(null),
        // MOVO-363: las ya resueltas, para decir quién la abrió, por qué y a favor de quién se resolvió.
        isParty ? findResolvedDisputeSummaries(app.db, shipment.id) : Promise.resolve([]),
      ]);
      const carrierTripActive = acceptedOffer?.trip?.status === TripStatus.ACTIVE;
      const dispute = disputes?.get(shipment.id) ?? null;
      return { ...toShipmentDto(shipment), receiverTransfer, funding, carrierTripActive, dispute, resolvedDisputes };
    }
  );

  app.post(
    "/:id/photos/presign",
    {
      schema: {
        summary: "Presigned URL para subir una foto del paquete",
        description:
          "AC1/AC2/AC3 de MOVO-81: devuelve una presigned URL de PUT a S3 (TTL 5 " +
          "minutos) para el tipo/tamaño declarados -- ambos quedan firmados dentro de " +
          "la URL, no solo validados acá. AC5 de MOVO-196: el emisor pide presign para " +
          "la etapa creation; el transportista asignado, para pickup/delivery (403 para " +
          "cualquier otro actor en cualquiera de las tres etapas). El s3Key lo genera el " +
          "servidor bajo shipments/{id}/{stage}/, nunca uno propuesto por el cliente.",
        tags: ["shipments"],
        params: shipmentsSchemas.shipmentIdParam,
        body: shipmentsSchemas.presignPhotoBody,
        response: {
          200: shipmentsSchemas.presignPhotoResponse,
          400: shipmentsSchemas.errorResponse,
          401: shipmentsSchemas.errorResponse,
          403: shipmentsSchemas.errorResponse,
          404: shipmentsSchemas.errorResponse,
        },
      },
    },
    async (request: FastifyRequest) => {
      const callerId = requireUserIdFromHeader(request);
      const { id } = request.params as { id: string };
      const body = request.body as PresignPhotoInput;
      return photosService.getPhotoUploadUrl(id, callerId, body);
    }
  );

  app.post(
    "/:id/photos/confirm",
    {
      schema: {
        summary: "Confirmar foto del paquete subida",
        description:
          "AC4/AC5 de MOVO-81: verifica contra S3 (HEAD) que el objeto exista antes de " +
          "registrarlo en shipment_photos -- sin esto, el cliente podría confirmar " +
          "fotos que nunca subió. AC5/AC8 de MOVO-196: mismo criterio de autorización " +
          "por etapa que /photos/presign, y rechaza con 422 PHOTO_STAGE_LIMIT_EXCEEDED " +
          "si la etapa pickup/delivery ya tiene el máximo de fotos confirmadas.",
        tags: ["shipments"],
        params: shipmentsSchemas.shipmentIdParam,
        body: shipmentsSchemas.confirmPhotoBody,
        response: {
          200: shipmentsSchemas.confirmPhotoResponse,
          401: shipmentsSchemas.errorResponse,
          403: shipmentsSchemas.errorResponse,
          404: shipmentsSchemas.errorResponse,
          422: shipmentsSchemas.errorResponse,
        },
      },
    },
    async (request: FastifyRequest) => {
      const callerId = requireUserIdFromHeader(request);
      const { id } = request.params as { id: string };
      const body = request.body as ConfirmPhotoInput;
      return photosService.confirmPhoto(id, callerId, body);
    }
  );

  app.get(
    "/:id/photos",
    {
      schema: {
        summary: "Fotos del paquete",
        description:
          "AC7/AC8 de MOVO-81: URLs prefirmadas de lectura, TTL corto -- el bucket es " +
          "privado para este prefijo, ningún objeto es accesible públicamente. " +
          "Accesible solo para emisor, receptor o admin.",
        tags: ["shipments"],
        params: shipmentsSchemas.shipmentIdParam,
        response: {
          200: shipmentsSchemas.listPhotosResponse,
          401: shipmentsSchemas.errorResponse,
          403: shipmentsSchemas.errorResponse,
          404: shipmentsSchemas.errorResponse,
        },
      },
    },
    async (request: FastifyRequest) => {
      const callerId = requireUserIdFromHeader(request);
      const callerRoles = getUserRolesFromHeader(request);
      const { id } = request.params as { id: string };
      return photosService.listPhotoUrls(id, callerId, callerRoles);
    }
  );

  app.get(
    "/:id/evidence-status",
    {
      schema: {
        summary: "Estado de la evidencia fotográfica del stage vigente",
        description:
          "AC6 de MOVO-196: devuelve, para el stage relevante según el estado actual del " +
          "envío (assigned -> pickup, in_transit -> delivery, cualquier otro -> ninguno), " +
          "si la evidencia mínima está cargada y cuántas fotos hay confirmadas -- pensado " +
          "para que el wizard del mobile habilite o deshabilite el paso siguiente sin " +
          "tener que intentar el handshake y fallar con PICKUP_EVIDENCE_MISSING/ " +
          "DELIVERY_EVIDENCE_MISSING. Accesible para emisor, receptor, transportista " +
          "asignado o admin.",
        tags: ["shipments"],
        params: shipmentsSchemas.shipmentIdParam,
        response: {
          200: shipmentsSchemas.evidenceStatusResponse,
          401: shipmentsSchemas.errorResponse,
          403: shipmentsSchemas.errorResponse,
          404: shipmentsSchemas.errorResponse,
        },
      },
    },
    async (request: FastifyRequest) => {
      const callerId = requireUserIdFromHeader(request);
      const callerRoles = getUserRolesFromHeader(request);
      const { id } = request.params as { id: string };
      return photosService.getEvidenceStatus(id, callerId, callerRoles);
    }
  );

  app.get(
    "/:id/events",
    {
      schema: {
        summary: "Historial de eventos de un envío",
        description:
          "MOVO-128: devuelve el historial completo de cambios de estado del envío en " +
          "orden cronológico ascendente. Accesible para el emisor, el receptor, el transportista " +
          "asignado, el receptor que transfirió la recepción (MOVO-275) o un admin. " +
          "Un usuario ajeno recibe 403, nunca 404 con datos filtrados.",
        tags: ["shipments"],
        params: shipmentsSchemas.shipmentIdParam,
        response: {
          200: shipmentsSchemas.shipmentEventsResponse,
          400: shipmentsSchemas.errorResponse,
          401: shipmentsSchemas.errorResponse,
          403: shipmentsSchemas.errorResponse,
          404: shipmentsSchemas.errorResponse,
        },
      },
    },
    async (request: FastifyRequest) => {
      const callerId = requireUserIdFromHeader(request);
      const callerRoles = getUserRolesFromHeader(request);
      const { id } = request.params as { id: string };
      const events = await service.getShipmentEvents(id, callerId, callerRoles);
      return events.map(toShipmentEventDto);
    }
  );

  app.get(
    "/:id/offers",
    {
      schema: {
        summary: "Ofertas de un envío",
        description:
          "AC1-AC5 de MOVO-144: lista las ofertas de un envío para que el emisor elija " +
          "un transportista. Solo el emisor o un admin -- el receptor y los transportistas " +
          "reciben 403. Por defecto solo devuelve ofertas vigentes (pending no vencidas); " +
          "?includeResolved=true suma el historial de ofertas terminales. Orden por precio " +
          "ascendente por defecto (?sort=price|rating|createdAt).",
        tags: ["shipments", "offers"],
        params: shipmentsSchemas.shipmentIdParam,
        querystring: shipmentsSchemas.listShipmentOffersQuery,
        response: {
          200: shipmentsSchemas.listShipmentOffersResponse,
          400: shipmentsSchemas.errorResponse,
          401: shipmentsSchemas.errorResponse,
          403: shipmentsSchemas.errorResponse,
          404: shipmentsSchemas.errorResponse,
        },
      },
    },
    async (request: FastifyRequest) => {
      const callerId = requireUserIdFromHeader(request);
      const callerRoles = getUserRolesFromHeader(request);
      const { id } = request.params as { id: string };
      const { sort, includeResolved } = request.query as {
        sort?: ListShipmentOffersSort;
        includeResolved?: boolean;
      };
      const query: ListShipmentOffersQuery = { sort, includeResolved };
      const offers = await service.listShipmentOffers(id, callerId, callerRoles, query);
      return offers.map(toOfferDto);
    }
  );

  app.post(
    "/:id/offers",
    {
      schema: {
        summary: "Ofertar sobre un envío",
        description:
          "AC1-AC7/AC9 de MOVO-143: el transportista oferta un precio sobre un envío " +
          "published. MOVO-116 (DD-036, reemplaza AC2 de MOVO-143): requiere rol " +
          "carrier + KYC de identidad aprobado (403 CARRIER_NOT_VERIFIED), licencia de " +
          "conducir aprobada y cuenta de Mercado Pago vinculada (403 " +
          "CARRIER_LICENSE_NOT_APPROVED o CARRIER_MP_ACCOUNT_NOT_LINKED, el primero que " +
          "falte, con details.missingRequirements listando todos), antes de persistir " +
          "nada; 502 USERS_SERVICE_UNAVAILABLE/PAYMENTS_SERVICE_UNAVAILABLE si no se " +
          "pudo verificar. MOVO-278 (DD-045): con un envío en disputa como " +
          "transportista, 403 CARRIER_DISPUTE_OPEN (va primero en missingRequirements). " +
          "MOVO-313 (DD-044): con una deuda de la cuenta corriente sin saldar hace más de " +
          "USER_DEBT_OVERDUE_DAYS (14), 403 USER_DEBT_OVERDUE (si es lo único que falta; con otros requisitos el code es el del " +
          "primero, la deuda se lista al final de details.missingRequirements y el mensaje la menciona). " +
          "MOVO-37: en un envío en efectivo, 403 CASH_DEBT_LIMIT_EXCEEDED " +
          "(details.missingRequirements: [\"cash_debt_within_limit\"]) si la deuda total del transportista " +
          "(vencida o no) supera CASH_SHIPMENT_MAX_CARRIER_DEBT_ARS. " +
          "Ni el emisor ni el receptor pueden ofertar " +
          "sobre su propio envío (403 AUTH_FORBIDDEN, AC3). `priceOfferedArs` es el " +
          "NETO que quiere cobrar el transportista -- el servidor calcula el bruto con " +
          "la comisión de Movo (AC6, @movo/shared#computeOfferGrossPrice) y devuelve el " +
          "desglose neto/comisión/bruto. 409 si el envío no está published o si ya " +
          "existe una oferta activa del mismo transportista (AC4); 422 si offeredDate " +
          "no coincide con la fecha de retiro del envío (AC5).",
        tags: ["shipments", "offers"],
        params: shipmentsSchemas.shipmentIdParam,
        body: shipmentsSchemas.createOfferBody,
        response: {
          201: shipmentsSchemas.createOfferResponse,
          400: shipmentsSchemas.errorResponse,
          401: shipmentsSchemas.errorResponse,
          403: shipmentsSchemas.errorResponse,
          404: shipmentsSchemas.errorResponse,
          409: shipmentsSchemas.errorResponse,
          422: shipmentsSchemas.errorResponse,
          502: shipmentsSchemas.errorResponse,
        },
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const carrierId = requireUserIdFromHeader(request);
      const callerRoles = getUserRolesFromHeader(request);
      const { id } = request.params as { id: string };
      const {
        priceOfferedArs,
        offeredDate,
        offeredPickupTimeWindowStart,
        offeredPickupTimeWindowEnd,
        message,
        tripId,
        estimatedDeliveryDate,
        estimatedDeliveryTimeWindowStart,
        estimatedDeliveryTimeWindowEnd,
      } = request.body as {
        priceOfferedArs: number;
        offeredDate: string;
        offeredPickupTimeWindowStart?: string;
        offeredPickupTimeWindowEnd?: string;
        message?: string;
        tripId?: string;
        estimatedDeliveryDate?: string;
        estimatedDeliveryTimeWindowStart?: string;
        estimatedDeliveryTimeWindowEnd?: string;
      };
      const offer: CreateOfferForShipmentResult = await service.createOfferForShipment({
        shipmentId: id,
        carrierId,
        callerRoles,
        priceNetArs: priceOfferedArs,
        offeredDate,
        offeredPickupTimeWindowStart,
        offeredPickupTimeWindowEnd,
        message,
        tripId,
        estimatedDeliveryDate,
        estimatedDeliveryTimeWindowStart,
        estimatedDeliveryTimeWindowEnd,
      });
      reply.code(201);
      return toOfferDto(offer);
    }
  );

  app.put(
    "/:id/payment-method",
    {
      schema: {
        summary: "Cambiar la modalidad de pago de un envío",
        description:
          "MOVO-37: el emisor cambia entre `card` y `cash` mientras el envío no tenga transportista " +
          "(`awaiting_receiver_confirmation`, `rejected_by_receiver` o `published`) y no haya recibido " +
          "ninguna oferta; si no, 409 SHIPMENT_PAYMENT_METHOD_LOCKED. Pasar a `cash` con deuda en la cuenta " +
          "corriente es 403 CASH_PAYMENT_SENDER_HAS_DEBT. Mandar la modalidad actual no cambia nada (200).",
        tags: ["shipments"],
        params: shipmentsSchemas.shipmentIdParam,
        body: shipmentsSchemas.updatePaymentMethodBody,
        response: {
          200: shipmentsSchemas.shipmentResponse,
          400: shipmentsSchemas.errorResponse,
          401: shipmentsSchemas.errorResponse,
          403: shipmentsSchemas.errorResponse,
          404: shipmentsSchemas.errorResponse,
          409: shipmentsSchemas.errorResponse,
          502: shipmentsSchemas.errorResponse,
        },
      },
    },
    async (request: FastifyRequest) => {
      const callerId = requireUserIdFromHeader(request);
      const { id } = request.params as { id: string };
      const { paymentMethod } = request.body as { paymentMethod: PaymentMethod };
      return toShipmentDto(await service.updatePaymentMethod(id, callerId, paymentMethod));
    }
  );

  app.post(
    "/:id/cancel",
    {
      // El body es enteramente opcional (`reason` es el único campo, y ni siquiera
      // ese es obligatorio) -- un cliente que no manda ningún payload llega acá con
      // `request.body === undefined`, que el schema de abajo (`type: "object"`)
      // rechazaría con 400 antes de llegar al handler. Default explícito a `{}` antes
      // de que corra la validación (`default` a nivel raíz del schema no es una opción
      // en modo estricto de Fastify).
      preValidation: (request, _reply, done) => {
        if (request.body === undefined) {
          request.body = {};
        }
        done();
      },
      schema: {
        summary: "Cancelar un envío",
        description:
          "MOVO-29/MOVO-108: cancela un envío propio. Solo el emisor puede cancelar. " +
          "Antes de `assigned` no hay penalidad y se libera el hold que hubiera. Desde " +
          "`assigned` (MOVO-307, DD-047) se cobra el 25 % del precio acordado si faltan " +
          "menos de 12 h para el retiro y la ventana sigue abierta: el emisor manda el " +
          "monto que vio en `GET /:id/cancellation-quote` como `expectedPenaltyArs` " +
          "(ausente = 0) y si no coincide responde 409 CANCELLATION_PENALTY_MISMATCH con " +
          "`details.penaltyArs`, sin cancelar. Un retiro concurrente gana (409). Se notifica " +
          "al transportista asignado y a cada uno con una oferta pending.",
        tags: ["shipments"],
        params: shipmentsSchemas.shipmentIdParam,
        body: shipmentsSchemas.cancelShipmentBody,
        response: {
          200: shipmentsSchemas.shipmentResponse,
          401: shipmentsSchemas.errorResponse,
          403: shipmentsSchemas.errorResponse,
          404: shipmentsSchemas.errorResponse,
          409: shipmentsSchemas.errorResponse,
        },
      },
    },
    async (request: FastifyRequest) => {
      const callerId = requireUserIdFromHeader(request);
      const { id } = request.params as { id: string };
      const { reason, expectedPenaltyArs } = request.body as { reason?: string; expectedPenaltyArs?: number };
      const shipment = await service.cancelShipment(id, callerId, reason, expectedPenaltyArs);
      return toShipmentDto(shipment);
    }
  );

  app.get(
    "/:id/cancellation-quote",
    {
      schema: {
        summary: "Penalidad por cancelar un envío",
        description:
          "MOVO-307 (DD-047): lo que el emisor pagaría si cancela ahora. Solo el emisor y solo " +
          "sobre un envío que todavía se puede cancelar (409 SHIPMENT_INVALID_TRANSITION si no). " +
          "`penaltyArs` es 0 salvo en un envío `assigned` cancelado con menos de 12 h hasta el " +
          "retiro y con la ventana todavía abierta (25 % del precio acordado). `freeUntil` es hasta " +
          "cuándo se puede cancelar sin cargo. El monto se devuelve al cancelar como `expectedPenaltyArs`.",
        tags: ["shipments"],
        params: shipmentsSchemas.shipmentIdParam,
        response: {
          200: shipmentsSchemas.cancellationQuoteResponse,
          401: shipmentsSchemas.errorResponse,
          403: shipmentsSchemas.errorResponse,
          404: shipmentsSchemas.errorResponse,
          409: shipmentsSchemas.errorResponse,
        },
      },
    },
    async (request: FastifyRequest) => {
      const callerId = requireUserIdFromHeader(request);
      const { id } = request.params as { id: string };
      return service.getCancellationQuote(id, callerId);
    }
  );

  app.post(
    "/:id/carrier-withdrawal",
    {
      // Body opcional, mismo criterio que `/:id/cancel`.
      preValidation: (request, _reply, done) => {
        if (request.body === undefined) {
          request.body = {};
        }
        done();
      },
      schema: {
        summary: "Bajarse de un envío asignado (transportista)",
        description:
          "MOVO-310: el transportista asignado deja el envío desde `assignment_pending`, " +
          "`assigned_unfunded` o `assigned`. El envío vuelve a `published` (carrierId y precio en " +
          "null, ventana original restaurada), su oferta pasa a `carrier_withdrawn` y las demás " +
          "ofertas vivas no se tocan. Se libera el hold entero: el emisor no paga nada. Con menos " +
          "de 12 h para el retiro y la ventana abierta (desde cualquiera de los tres estados), el 25 % del precio " +
          "acordado queda como deuda en la cuenta corriente del transportista (DD-047/044): manda " +
          "el monto de `GET /:id/carrier-withdrawal-quote` como `expectedPenaltyArs` (ausente = 0) y " +
          "si no coincide responde 409 CANCELLATION_PENALTY_MISMATCH con `details.penaltyArs`. Un " +
          "retiro o un pago concurrente gana (409). Se avisa al emisor.",
        tags: ["shipments"],
        params: shipmentsSchemas.shipmentIdParam,
        body: shipmentsSchemas.cancelShipmentBody,
        response: {
          200: shipmentsSchemas.shipmentResponse,
          401: shipmentsSchemas.errorResponse,
          403: shipmentsSchemas.errorResponse,
          404: shipmentsSchemas.errorResponse,
          409: shipmentsSchemas.errorResponse,
        },
      },
    },
    async (request: FastifyRequest) => {
      const callerId = requireUserIdFromHeader(request);
      const { id } = request.params as { id: string };
      const { reason, expectedPenaltyArs } = request.body as { reason?: string; expectedPenaltyArs?: number };
      const shipment = await service.withdrawCarrierFromShipment(id, callerId, reason, expectedPenaltyArs);
      return toShipmentDto(shipment);
    }
  );

  app.get(
    "/:id/carrier-withdrawal-quote",
    {
      schema: {
        summary: "Penalidad por bajarse de un envío (transportista)",
        description:
          "MOVO-310: lo que el transportista asignado debería si se baja ahora. Mismos tramos que la " +
          "cancelación del emisor, en cualquier estado con transportista: `penaltyArs` es 0 salvo con " +
          "menos de 12 h hasta el retiro y la ventana abierta. Solo el transportista asignado (403) y solo si todavía se " +
          "puede bajar (409 SHIPMENT_INVALID_TRANSITION).",
        tags: ["shipments"],
        params: shipmentsSchemas.shipmentIdParam,
        response: {
          200: shipmentsSchemas.cancellationQuoteResponse,
          401: shipmentsSchemas.errorResponse,
          403: shipmentsSchemas.errorResponse,
          404: shipmentsSchemas.errorResponse,
          409: shipmentsSchemas.errorResponse,
        },
      },
    },
    async (request: FastifyRequest) => {
      const callerId = requireUserIdFromHeader(request);
      const { id } = request.params as { id: string };
      return service.getCarrierWithdrawalQuote(id, callerId);
    }
  );

  app.post(
    "/:id/accept",
    {
      schema: {
        summary: "Aceptar un envío (receptor)",
        description:
          "MOVO-129 (backend de MOVO-16): transiciona el envío de awaiting_receiver_confirmation " +
          "a published. Solo el receptor designado puede llamar a este endpoint. El receptor " +
          "no puede editar ningún dato del envío (body vacío). Requiere al menos 2 fotos de creación " +
          "cargadas (409 si faltan fotos o si el envío no está en awaiting_receiver_confirmation). " +
          "Dispara notificación push best-effort al emisor.",
        tags: ["shipments"],
        params: shipmentsSchemas.shipmentIdParam,
        // Body vacío u omitido: se declara nullable para que un cliente que
        // mande content-type: application/json sin payload no reviente con
        // FST_ERR_CTP_EMPTY_JSON_BODY (mismo criterio que /:id/reject).
        body: shipmentsSchemas.acceptShipmentBody,
        response: {
          200: shipmentsSchemas.shipmentResponse,
          400: shipmentsSchemas.errorResponse,
          401: shipmentsSchemas.errorResponse,
          403: shipmentsSchemas.errorResponse,
          404: shipmentsSchemas.errorResponse,
          409: shipmentsSchemas.errorResponse,
        },
      },
    },
    async (request: FastifyRequest) => {
      const callerId = requireUserIdFromHeader(request);
      const { id } = request.params as { id: string };
      const shipment = await service.acceptShipment(id, callerId);
      return toShipmentDto(shipment);
    }
  );

  app.post(
    "/:id/reject",
    {
      schema: {
        summary: "Rechazar un envío (receptor)",
        description:
          "MOVO-129 (backend de MOVO-16): transiciona el envío de awaiting_receiver_confirmation " +
          "a rejected_by_receiver. Solo el receptor designado puede llamar a este endpoint. " +
          "Body opcional { reason: string } (máx 500 chars) persistido en shipment_events. " +
          "Fija receiverRedesignationDeadline: el plazo del emisor para elegir otro receptor " +
          "(MOVO-253). Dispara notificación push best-effort al emisor.",
        tags: ["shipments"],
        params: shipmentsSchemas.shipmentIdParam,
        body: shipmentsSchemas.rejectShipmentBody,
        response: {
          200: shipmentsSchemas.shipmentResponse,
          400: shipmentsSchemas.errorResponse,
          401: shipmentsSchemas.errorResponse,
          403: shipmentsSchemas.errorResponse,
          404: shipmentsSchemas.errorResponse,
          409: shipmentsSchemas.errorResponse,
        },
      },
    },
    async (request: FastifyRequest) => {
      const callerId = requireUserIdFromHeader(request);
      const { id } = request.params as { id: string };
      const body = (request.body ?? {}) as { reason?: string };
      const shipment = await service.rejectShipment(id, callerId, body.reason);
      return toShipmentDto(shipment);
    }
  );

  app.post(
    "/:id/receiver",
    {
      schema: {
        summary: "Elegir otro receptor tras un rechazo (emisor)",
        description:
          "MOVO-253: el emisor de un envío rejected_by_receiver elige otro receptor antes " +
          "de receiverRedesignationDeadline. El envío vuelve a awaiting_receiver_confirmation " +
          "con un plazo de confirmación nuevo y el receptor nuevo recibe la push de envío " +
          "por confirmar. La dirección de entrega no cambia. 409 SHIPMENT_REDESIGNATION_EXPIRED " +
          "si el plazo venció; 422 si el receptor es el propio emisor, no tiene KYC aprobado " +
          "o ya rechazó este envío; 403 USER_BLOCKED si hay un bloqueo entre ambos. " +
          "El receptor que rechazó deja de tener acceso al envío.",
        tags: ["shipments"],
        params: shipmentsSchemas.shipmentIdParam,
        body: shipmentsSchemas.redesignateReceiverBody,
        response: {
          200: shipmentsSchemas.shipmentResponse,
          400: shipmentsSchemas.errorResponse,
          401: shipmentsSchemas.errorResponse,
          403: shipmentsSchemas.errorResponse,
          404: shipmentsSchemas.errorResponse,
          409: shipmentsSchemas.errorResponse,
          422: shipmentsSchemas.errorResponse,
          502: shipmentsSchemas.errorResponse,
        },
      },
    },
    async (request: FastifyRequest) => {
      const callerId = requireUserIdFromHeader(request);
      const { id } = request.params as { id: string };
      const { receiverId } = request.body as { receiverId: string };
      const shipment = await service.redesignateReceiver(id, callerId, receiverId);
      return toShipmentDto(shipment);
    }
  );
}
