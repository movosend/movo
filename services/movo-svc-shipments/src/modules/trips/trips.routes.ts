import { FastifyInstance, FastifyPluginOptions, FastifyReply, FastifyRequest } from "fastify";
import { TripStatus } from "@movo/shared";
import { createTripsService, TripsService } from "./trips.service";
import { tripsSchemas } from "./trips.schema";
import { requireUserIdFromHeader } from "../../utils/require-user-id";
import { getUserRolesFromHeader } from "../../utils/get-user-roles";
import { createUsersClient, UsersClient } from "../../adapters/users-client";
import { PaymentsClient } from "../../adapters/payments-client";
import { createAppPaymentsClient } from "../../adapters/simulated-payments-client";
import { createTripRepository, TripRepository } from "../../repositories/trip-repository";
import { createShipmentRepository, ShipmentRepository } from "../../repositories/shipment-repository";
import { createOfferRepository, OfferRepository } from "../../repositories/offer-repository";
import { MatchedShipment } from "../../models/shipment";
import { toTripDto } from "./trip.dto";
import {
  createPricingLogisticsClient,
  PricingLogisticsClient,
} from "../../adapters/pricing-logistics-client";
import { createNotificationsClient, NotificationsClient } from "../../adapters/notifications-client";
import { createRoutesProvider, RoutesProvider } from "../../adapters/routes-provider";
import { createCarrierRoutePolylineStore } from "../shipments/carrier-route-polyline-store";
import { shipmentsSchemas } from "../shipments/shipments.schema";

export interface TripsRoutesOptions extends FastifyPluginOptions {
  usersClient?: UsersClient;
  /** Override solo para tests de integración -- MOVO-116, mismo criterio que `usersClient`. */
  paymentsClient?: PaymentsClient;
  tripRepository?: TripRepository;
  shipmentRepository?: ShipmentRepository;
  offerRepository?: OfferRepository;
  pricingLogisticsClient?: PricingLogisticsClient;
  /** Override solo para tests de integración -- avisos de "viaje iniciado" a emisor/receptor. */
  notificationsClient?: NotificationsClient;
  /** Override solo para tests de integración -- mismo criterio que `notificationsClient`. */
  routesProvider?: RoutesProvider;
  service?: TripsService;
}

interface CreateTripBody {
  originAddress: string;
  originLat: number;
  originLng: number;
  destinationAddress: string;
  destinationLat: number;
  destinationLng: number;
  departureAt: string;
  vehicleType: string;
  recurrenceWeekdays?: number[];
  recurrenceUntil?: string;
}

interface UpdateTripBody {
  originAddress?: string;
  originLat?: number;
  originLng?: number;
  destinationAddress?: string;
  destinationLat?: number;
  destinationLng?: number;
  departureAt?: string;
  vehicleType?: string;
  recurrenceWeekdays?: number[] | null;
  recurrenceUntil?: string | null;
}

function toAvailableShipmentDto(item: MatchedShipment) {
  return {
    ...item,
    detourDistanceKm: item.detourDistanceKm ?? 0,
    detourDurationMinutes: item.detourDurationMinutes ?? 0,
    pickupDate: item.pickupDate instanceof Date ? item.pickupDate.toISOString().slice(0, 10) : item.pickupDate,
    pickupTimeWindowStart:
      item.pickupTimeWindowStart instanceof Date
        ? item.pickupTimeWindowStart.toISOString().slice(11, 19)
        : item.pickupTimeWindowStart,
    pickupTimeWindowEnd:
      item.pickupTimeWindowEnd instanceof Date
        ? item.pickupTimeWindowEnd.toISOString().slice(11, 19)
        : item.pickupTimeWindowEnd,
    createdAt: item.createdAt instanceof Date ? item.createdAt.toISOString() : item.createdAt,
  };
}

export default async function tripsRoutes(app: FastifyInstance, opts: TripsRoutesOptions) {
  const usersClient = opts.usersClient ?? createUsersClient(app.config);
  const paymentsClient = opts.paymentsClient ?? createAppPaymentsClient(app);
  const tripRepository = opts.tripRepository ?? createTripRepository(app.db);
  const shipmentRepository = opts.shipmentRepository ?? createShipmentRepository(app.db);
  const offerRepository = opts.offerRepository ?? createOfferRepository(app.db);
  const pricingLogisticsClient =
    opts.pricingLogisticsClient ??
    createPricingLogisticsClient({
      PRICING_SERVICE_URL: app.config.PRICING_SERVICE_URL,
      PRICING_OPTIMIZE_TIMEOUT_MS: app.config.PRICING_OPTIMIZE_TIMEOUT_MS,
    });
  const defaultMaxDetourKm = app.config.TRIP_DEFAULT_MAX_DETOUR_KM ?? 15;
  const notificationsClient = opts.notificationsClient ?? createNotificationsClient(app.config);
  const routesProvider = opts.routesProvider ?? createRoutesProvider(app.config, app.log);

  const service =
    opts.service ??
    createTripsService({
      tripRepository,
      shipmentRepository,
      offerRepository,
      usersClient,
      paymentsClient,
      pricingLogisticsClient,
      defaultMaxDetourKm,
      logger: app.log,
      notificationsClient,
      routesProvider,
      // MOVO-366: mismo store (y misma clave) que `GET /shipments/my-route`.
      routePolylineStore: createCarrierRoutePolylineStore({
        redis: app.redis,
        routesProvider,
        provider: app.config.ROUTES_PROVIDER,
        logger: app.log,
      }),
    });

  // POST /trips: declara un nuevo viaje
  app.post(
    "/",
    {
      schema: {
        summary: "Declarar viaje (transportista)",
        description:
          "MOVO-161/MOVO-116 (DD-036): requiere rol carrier + KYC de identidad " +
          "aprobado (403 CARRIER_NOT_VERIFIED), licencia de conducir aprobada y cuenta " +
          "de Mercado Pago vinculada (403 CARRIER_LICENSE_NOT_APPROVED o " +
          "CARRIER_MP_ACCOUNT_NOT_LINKED, el primero que falte, con " +
          "details.missingRequirements listando todos), antes de persistir nada. 502 " +
          "USERS_SERVICE_UNAVAILABLE/PAYMENTS_SERVICE_UNAVAILABLE si no se pudo verificar. " +
          "MOVO-278 (DD-045): con un envío en disputa como transportista, 403 " +
          "CARRIER_DISPUTE_OPEN (va primero en missingRequirements). " +
          "MOVO-313 (DD-044): con una deuda de la cuenta corriente sin saldar hace más de " +
          "USER_DEBT_OVERDUE_DAYS (14), 403 USER_DEBT_OVERDUE (si es lo único que falta; con otros requisitos el code es el del " +
          "primero, la deuda se lista al final de details.missingRequirements y el mensaje la menciona). " +
          "MOVO-265 (DD-042): con recurrenceWeekdays el viaje nace recurrente (el día de " +
          "departureAt tiene que estar incluido, 400 VALIDATION_FAILED si no); 409 " +
          "RECURRING_SERIES_LIMIT si el transportista ya tiene 3 series activas.",
        body: tripsSchemas.createTripBody,
        response: {
          201: tripsSchemas.tripResponse,
          400: tripsSchemas.errorResponse,
          403: tripsSchemas.errorResponse,
          409: tripsSchemas.errorResponse,
          502: tripsSchemas.errorResponse,
        },
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const callerId = requireUserIdFromHeader(request);
      const callerRoles = getUserRolesFromHeader(request);
      const body = request.body as CreateTripBody;

      const trip = await service.createTrip({
        callerId,
        callerRoles,
        input: {
          ...body,
          departureAt: new Date(body.departureAt),
        },
      });

      return reply.code(201).send(toTripDto(trip));
    },
  );

  // GET /trips: listar viajes del transportista
  app.get(
    "/",
    {
      schema: {
        summary: "Listar mis viajes declarados (transportista)",
        querystring: tripsSchemas.listTripsQuery,
        response: {
          200: tripsSchemas.listTripsResponse,
          403: tripsSchemas.errorResponse,
        },
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const callerId = requireUserIdFromHeader(request);
      const callerRoles = getUserRolesFromHeader(request);
      const query = request.query as { page?: number; limit?: number; status?: TripStatus; scope?: "upcoming" | "history" };

      const result = await service.listCarrierTrips({
        callerId,
        callerRoles,
        page: query.page ?? 1,
        limit: query.limit ?? 20,
        status: query.status,
        scope: query.scope,
      });

      return reply.send({
        items: result.items.map(toTripDto),
        total: result.total,
        page: result.page,
        limit: result.limit,
      });
    },
  );

  // GET /trips/:id: detalle del viaje
  app.get(
    "/:id",
    {
      schema: {
        summary: "Detalle de viaje declarado",
        params: tripsSchemas.tripIdParam,
        response: {
          200: tripsSchemas.tripWithAcceptedPackagesResponse,
          403: tripsSchemas.errorResponse,
          404: tripsSchemas.errorResponse,
        },
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const callerId = requireUserIdFromHeader(request);
      const callerRoles = getUserRolesFromHeader(request);
      const { id } = request.params as { id: string };

      const trip = await service.getTrip({
        tripId: id,
        callerId,
        callerRoles,
      });

      return reply.send(toTripDto(trip));
    },
  );

  // GET /trips/:id/planned-route: recorrido de un viaje sin iniciar (MOVO-366)
  app.get(
    "/:id/planned-route",
    {
      schema: {
        summary: "Recorrido planificado de un viaje sin iniciar",
        description:
          "MOVO-366: el mismo recorrido que `GET /shipments/my-route` (paradas en el orden del optimizador " +
          "VRPTW, o en el heurístico si falla, con ETAs y camino por calles), pero desde el origen del viaje " +
          "y no desde el GPS del transportista, y a la hora de salida si todavía no llegó. Es la preview del " +
          "mapa del detalle. La línea por calles se cachea por transportista y orden de paradas: es la misma " +
          "que reusa \"Mi ruta\" al iniciar si el orden no cambia. Sin paquetes ejecutables devuelve la ruta " +
          "vacía. 409 TRIP_NOT_DECLARED si el viaje ya se inició o terminó (iniciado, la ruta es la de " +
          "`/shipments/my-route`).",
        params: tripsSchemas.tripIdParam,
        response: {
          200: shipmentsSchemas.myRouteResponse,
          403: tripsSchemas.errorResponse,
          404: tripsSchemas.errorResponse,
          409: tripsSchemas.errorResponse,
        },
      },
    },
    async (request: FastifyRequest) => {
      const callerId = requireUserIdFromHeader(request);
      const callerRoles = getUserRolesFromHeader(request);
      const { id } = request.params as { id: string };
      return service.getTripPlannedRoute({ tripId: id, callerId, callerRoles });
    },
  );

  // PATCH /trips/:id: editar viaje (solo si no tiene paquetes aceptados)
  app.patch(
    "/:id",
    {
      schema: {
        summary: "Editar viaje declarado",
        description:
          "409 TRIP_HAS_ACCEPTED_PACKAGES si el viaje tiene paquetes aceptados, sin importar qué " +
          "se edite; la única excepción es apagar la recurrencia (recurrenceWeekdays: null, con o " +
          "sin recurrenceUntil: null), la única forma de cortar una serie cuyo vigente ya tiene " +
          "paquetes (MOVO-265, DD-042). Prender o cambiar la recurrencia solo se puede en un " +
          "viaje declared o active (409 TRIP_NOT_EDITABLE en otro estado) y que sea el vigente de " +
          "su serie (409 TRIP_NOT_SERIES_HEAD). Prenderla con 3 series activas: 409 " +
          "RECURRING_SERIES_LIMIT.",
        params: tripsSchemas.tripIdParam,
        body: tripsSchemas.updateTripBody,
        response: {
          200: tripsSchemas.tripResponse,
          400: tripsSchemas.errorResponse,
          403: tripsSchemas.errorResponse,
          404: tripsSchemas.errorResponse,
          409: tripsSchemas.errorResponse,
        },
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const callerId = requireUserIdFromHeader(request);
      const callerRoles = getUserRolesFromHeader(request);
      const { id } = request.params as { id: string };
      const body = request.body as UpdateTripBody;

      const trip = await service.updateTrip({
        tripId: id,
        callerId,
        callerRoles,
        input: {
          ...body,
          departureAt: body.departureAt ? new Date(body.departureAt) : undefined,
        },
      });

      return reply.send(toTripDto(trip));
    },
  );

  // DELETE /trips/:id: cancelar o eliminar viaje (409 si tiene paquetes aceptados)
  app.delete(
    "/:id",
    {
      schema: {
        summary: "Eliminar o cancelar viaje declarado",
        deprecated: true,
        params: tripsSchemas.tripIdParam,
        response: {
          204: { type: "null", description: "Viaje eliminado exitosamente" },
          403: tripsSchemas.errorResponse,
          404: tripsSchemas.errorResponse,
          409: tripsSchemas.errorResponse,
        },
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const callerId = requireUserIdFromHeader(request);
      const callerRoles = getUserRolesFromHeader(request);
      const { id } = request.params as { id: string };

      await service.deleteTrip({
        tripId: id,
        callerId,
        callerRoles,
      });

      return reply.code(204).send();
    },
  );

  // POST /trips/:id/cancel: declared -> cancelled (MOVO-260)
  app.post(
    "/:id/cancel",
    {
      schema: {
        summary: "Cancelar viaje declarado (lógico)",
        description:
          "Solo viajes declared sin paquetes aceptados. MOVO-265: con stopRecurrence: true " +
          "además deja de repetir el viaje, en la misma transacción; sin el flag la serie sigue.",
        params: tripsSchemas.tripIdParam,
        body: tripsSchemas.cancelTripBody,
        response: {
          200: tripsSchemas.tripResponse,
          403: tripsSchemas.errorResponse,
          404: tripsSchemas.errorResponse,
          409: tripsSchemas.errorResponse,
        },
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const callerId = requireUserIdFromHeader(request);
      const callerRoles = getUserRolesFromHeader(request);
      const { id } = request.params as { id: string };

      const body = request.body as { stopRecurrence?: boolean } | null;

      const trip = await service.cancelTrip({
        tripId: id,
        callerId,
        callerRoles,
        stopRecurrence: body?.stopRecurrence === true,
      });

      return reply.send(toTripDto(trip));
    },
  );

  // POST /trips/:id/start: declared -> active (MOVO-221, máx 1 active por cuenta)
  app.post(
    "/:id/start",
    {
      schema: {
        summary: "Iniciar viaje declarado (transportista)",
        description:
          "MOVO-221/277. MOVO-116 (DD-036): el transportista dueño del viaje tiene " +
          "que seguir cumpliendo los requisitos para operar -- 403 CARRIER_NOT_VERIFIED, " +
          "CARRIER_LICENSE_NOT_APPROVED o CARRIER_MP_ACCOUNT_NOT_LINKED (con " +
          "details.missingRequirements); MOVO-278 (DD-045): 403 CARRIER_DISPUTE_OPEN con " +
          "un envío en disputa como transportista; MOVO-313 (DD-044): 403 USER_DEBT_OVERDUE " +
          "con una deuda vencida; 502 si no se pudo verificar.",
        params: tripsSchemas.tripIdParam,
        response: {
          200: tripsSchemas.tripResponse,
          403: tripsSchemas.errorResponse,
          404: tripsSchemas.errorResponse,
          409: tripsSchemas.errorResponse,
          502: tripsSchemas.errorResponse,
        },
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const callerId = requireUserIdFromHeader(request);
      const callerRoles = getUserRolesFromHeader(request);
      const { id } = request.params as { id: string };

      const trip = await service.startTrip({
        tripId: id,
        callerId,
        callerRoles,
      });

      return reply.send(toTripDto(trip));
    },
  );

  // GET /trips/:id/matches: paquetes compatibles con el corredor del viaje
  app.get(
    "/:id/matches",
    {
      schema: {
        summary: "Paquetes compatibles con el viaje declarado (radio de desvío)",
        params: tripsSchemas.tripIdParam,
        querystring: tripsSchemas.matchesQuery,
        response: {
          200: tripsSchemas.matchesResponse,
          403: tripsSchemas.errorResponse,
          404: tripsSchemas.errorResponse,
        },
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const callerId = requireUserIdFromHeader(request);
      const callerRoles = getUserRolesFromHeader(request);
      const { id } = request.params as { id: string };
      const query = request.query as { radiusKm?: number; page?: number; limit?: number };

      const result = await service.getTripMatches({
        tripId: id,
        callerId,
        callerRoles,
        radiusKm: query.radiusKm,
        page: query.page ?? 1,
        limit: query.limit ?? 20,
      });

      return reply.send({
        items: result.items.map(toAvailableShipmentDto),
        total: result.total,
        page: result.page,
        limit: result.limit,
        tripId: result.tripId,
        radiusKm: result.radiusKm,
      });
    },
  );
}
