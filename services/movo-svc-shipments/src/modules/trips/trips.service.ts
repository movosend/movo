import { randomUUID } from "node:crypto";
import { FastifyBaseLogger } from "fastify";
import {
  ApiError,
  CarrierRoute,
  MAX_ACTIVE_RECURRING_SERIES,
  TRIP_DEPARTURE_PAST_TOLERANCE_MS,
  ShipmentStatus,
  PaymentMethod,
  UserRole,
  canStartTripOn,
  tripStartAvailableOn,
} from "@movo/shared";
import {
  TripRepository,
  TripNotFoundError,
  TripHasAcceptedPackagesError,
  TripNotDeclaredError,
  TripAlreadyHasActiveTripError,
  TripHasNoPackagesError,
  TripPackagesNotReadyError,
  TripNotSeriesHeadError,
} from "../../repositories/trip-repository";
import { isStopRecurrencePatch, validateRecurrence } from "../../domain/trip-recurrence";
import { ShipmentRepository } from "../../repositories/shipment-repository";
import { OfferRepository } from "../../repositories/offer-repository";
import { UsersClient } from "../../adapters/users-client";
import { safeBlockRelatedUserIds } from "../../utils/block-relations";
import { PaymentsClient } from "../../adapters/payments-client";
import { previewDebtDiscounts } from "../../utils/debt-discount";
import { assertCarrierCanOperate, assertCarrierEligible, assertVerifiedCarrier } from "../../utils/carrier-gate";
import { NotificationsClient } from "../../adapters/notifications-client";
import { RoutesProvider } from "../../adapters/routes-provider";
import { sendCustodyPush } from "../../utils/dispatch-push";
import { Trip, TripStatus, CreateTripInput, UpdateTripInput, TripWithAcceptedPackages } from "../../models/trip";
import { MatchedShipment } from "../../models/shipment";
import { formatPickupInstant, toArgentinaCalendarDate } from "../../domain/pickup-window";
import { aggregateCarrierStops } from "../../domain/carrier-route";
import { PricingLogisticsClient } from "../../adapters/pricing-logistics-client";
import { assertTripAccess } from "./trip-access";
import { buildCarrierRoute } from "../shipments/build-carrier-route";
import type { CarrierRoutePolylineStore } from "../shipments/carrier-route-polyline-store";

export interface TripsService {
  createTrip(params: {
    callerId: string;
    callerRoles: UserRole[];
    input: Omit<CreateTripInput, "carrierId">;
  }): Promise<Trip>;

  getTrip(params: {
    tripId: string;
    callerId: string;
    callerRoles: UserRole[];
  }): Promise<TripWithAcceptedPackages>;

  /** MOVO-366: recorrido planificado de un viaje sin iniciar, desde su origen. */
  getTripPlannedRoute(params: {
    tripId: string;
    callerId: string;
    callerRoles: UserRole[];
  }): Promise<CarrierRoute>;

  listCarrierTrips(params: {
    callerId: string;
    callerRoles: UserRole[];
    page: number;
    limit: number;
    status?: TripStatus;
    scope?: "upcoming" | "history";
  }): Promise<{ items: TripWithAcceptedPackages[]; total: number; page: number; limit: number }>;

  updateTrip(params: {
    tripId: string;
    callerId: string;
    callerRoles: UserRole[];
    input: UpdateTripInput;
  }): Promise<Trip>;

  cancelTrip(params: {
    tripId: string;
    callerId: string;
    callerRoles: UserRole[];
    /** MOVO-265: además de cancelar la ocurrencia, deja de repetir el viaje. */
    stopRecurrence?: boolean;
  }): Promise<Trip>;

  deleteTrip(params: {
    tripId: string;
    callerId: string;
    callerRoles: UserRole[];
  }): Promise<void>;

  /**
   * MOVO-221: `declared -> active` (solo puede haber 1 `active` por cuenta a la
   * vez -- 409 `TRIP_ALREADY_HAS_ACTIVE_TRIP` si ya tiene otro). Dispara además,
   * best-effort y fire-and-forget, un warm-up del motor VRPTW (AC2 del ticket) --
   * nunca bloquea ni afecta la respuesta.
   */
  startTrip(params: {
    tripId: string;
    callerId: string;
    callerRoles: UserRole[];
  }): Promise<Trip>;

  getTripMatches(params: {
    tripId: string;
    callerId: string;
    callerRoles: UserRole[];
    radiusKm?: number;
    page: number;
    limit: number;
  }): Promise<{
    items: MatchedShipment[];
    total: number;
    page: number;
    limit: number;
    tripId: string;
    radiusKm: number;
  }>;
}

function distanceMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

/**
 * MOVO-221 (AC2): warm-up best-effort del motor VRPTW al iniciar un viaje -- fire-
 * and-forget, el resultado se descarta (no hay columna en `Trip` donde persistirlo,
 * mismo criterio "on-demand sin persistencia" de `GET /shipments/my-route`,
 * MOVO-206 AC7/AC9). El mobile sigue pidiendo la ruta real por separado con la
 * posición GPS real del transportista en ese momento -- más precisa que usar acá el
 * origen declarado del viaje como proxy. Nunca lanza: cualquier falla (sin envíos
 * activos, el solver caído, timeout) solo se loguea.
 */
async function triggerRouteWarmup(
  trip: Trip,
  deps: {
    shipmentRepository: ShipmentRepository;
    pricingLogisticsClient: PricingLogisticsClient;
    logger?: FastifyBaseLogger;
  },
): Promise<void> {
  try {
    const shipments = await deps.shipmentRepository.listActiveShipments("carrierId", trip.carrierId);
    const stops = aggregateCarrierStops(shipments);
    if (stops.length === 0) {
      return;
    }
    await deps.pricingLogisticsClient.optimizeRoute({
      carrierLocation: { lat: trip.originLat, lng: trip.originLng },
      stops,
      departureTime: new Date().toISOString(),
    });
  } catch (err) {
    deps.logger?.warn(
      { err, event: "trip_start_route_warmup_failed", tripId: trip.id, carrierId: trip.carrierId },
      "Fallo al disparar el warm-up del motor VRPTW al iniciar el viaje -- no bloquea la transición",
    );
  }
}

/**
 * Ajuste post-MOVO-245: avisa a emisor y receptor de cada envío de ESTE viaje
 * (`listActiveShipments(..., trip.id)`, MOVO-235 AC1 -- el vínculo real es
 * `Offer.tripId`, no una columna en `Shipment`) que todavía no fue retirado
 * (`ASSIGNED`) de que el transportista arrancó el viaje. MOVO-277: `assigned_unfunded`
 * ya no entra -- no es un paquete ejecutable del viaje (no aparece en la ruta ni se
 * puede retirar), avisar que el transportista "sale a buscarlo" sería falso. Un envío
 * ya `IN_TRANSIT` no entra acá -- ya recibió su propio push al confirmarse el retiro
 * (`custodyPickupConfirmed*`, `handshake.service.ts`), avisar dos veces sería ruido.
 *
 * Al emisor con el ETA estimado hasta el RETIRO de su paquete (`routesProvider`,
 * origen del viaje -> pickup del envío -- best-effort, igual que en el handshake: sin
 * `routesProvider` o si la llamada falla, el push sale igual sin ETA). Al receptor sin
 * ETA -- prometer un horario de ENTREGA acá sería un dato que ni el transportista tiene
 * todavía (recién sale a buscar el paquete, puede haber más paradas de por medio antes
 * de llegar a la de este envío). Fire-and-forget, nunca bloquea `startTrip`.
 */
async function dispatchTripStartedPushes(
  trip: Trip,
  deps: {
    shipmentRepository: ShipmentRepository;
    usersClient: UsersClient;
    notificationsClient?: NotificationsClient;
    routesProvider?: RoutesProvider;
    logger?: FastifyBaseLogger;
  },
): Promise<void> {
  const { notificationsClient } = deps;
  if (!notificationsClient) {
    return;
  }
  try {
    const shipments = await deps.shipmentRepository.listActiveShipments("carrierId", trip.carrierId, trip.id);
    const pending = shipments.filter((shipment) => shipment.status === ShipmentStatus.ASSIGNED);
    if (pending.length === 0) {
      return;
    }

    const carrierProfile = await deps.usersClient.findPublicProfile(trip.carrierId, trip.carrierId).catch(() => null);
    const carrierName = carrierProfile?.fullName ?? "El transportista";

    // Una sola llamada `Compute Route Matrix` (1 origen x N destinos) en vez de un
    // `getRoute` por envío pendiente -- hallazgo de code review de PR #182 (N envíos
    // pendientes en el mismo viaje disparaban N llamadas billables con el mismo
    // origen). Best-effort igual que antes: sin `routesProvider`, o si la matriz entera
    // falla, todos los pushes salen igual sin ETA.
    const etaMinutesByShipmentId = new Map<string, number | null>();
    if (deps.routesProvider) {
      try {
        const durations = await deps.routesProvider.getRouteDurations({
          origin: { lat: trip.originLat, lng: trip.originLng },
          destinations: pending.map((shipment) => ({ lat: shipment.pickupLat, lng: shipment.pickupLng })),
        });
        for (const result of durations) {
          const shipment = pending[result.destinationIndex];
          if (shipment) {
            etaMinutesByShipmentId.set(
              shipment.id,
              result.durationSeconds !== null ? Math.round(result.durationSeconds / 60) : null,
            );
          }
        }
      } catch (err) {
        deps.logger?.warn(
          { err, event: "trip_started_route_matrix_failed", tripId: trip.id },
          "Fallo al calcular la matriz de ETA para el inicio del viaje -- los pushes salen sin ETA",
        );
      }
    }

    await Promise.all(
      pending.map((shipment) => {
        const etaMinutes = etaMinutesByShipmentId.get(shipment.id) ?? null;

        return Promise.all([
          sendCustodyPush({
            notificationsClient,
            userId: shipment.senderId,
            triggerKey: "tripStartedSender",
            params: { carrierName, etaMinutes },
            data: { type: "trip_started", tripId: trip.id, shipmentId: shipment.id },
            logger: deps.logger,
            onErrorContext: {
              event: "notification_dispatch_failed",
              message: "No se pudo notificar el inicio del viaje al emisor",
              extra: { tripId: trip.id, shipmentId: shipment.id },
            },
          }),
          sendCustodyPush({
            notificationsClient,
            userId: shipment.receiverId,
            triggerKey: "tripStartedReceiver",
            params: { carrierName },
            data: { type: "trip_started", tripId: trip.id, shipmentId: shipment.id },
            logger: deps.logger,
            onErrorContext: {
              event: "notification_dispatch_failed",
              message: "No se pudo notificar el inicio del viaje al receptor",
              extra: { tripId: trip.id, shipmentId: shipment.id },
            },
          }),
        ]);
      }),
    );
  } catch (err) {
    deps.logger?.warn(
      { err, event: "trip_started_push_failed", tripId: trip.id, carrierId: trip.carrierId },
      "Fallo al notificar el inicio del viaje -- no bloquea la transición",
    );
  }
}

/** MOVO-366: más lejos que esto del origen del viaje, la preview no reusa la línea guardada. */
const PLANNED_ROUTE_MAX_ORIGIN_DRIFT_METERS = 200;

export function createTripsService(deps: {
  tripRepository: TripRepository;
  shipmentRepository: ShipmentRepository;
  offerRepository: OfferRepository;
  usersClient: UsersClient;
  /** MOVO-116 (DD-036): cuenta de MP del transportista para el bloqueo de declarar e
   * iniciar viaje. Requerido, no opcional: sin él no hay forma de fallar cerrado. */
  paymentsClient: PaymentsClient;
  defaultMaxDetourKm: number;
  pricingLogisticsClient: PricingLogisticsClient;
  logger?: FastifyBaseLogger;
  /** Ajuste post-MOVO-245: avisos de "el transportista arrancó el viaje" a emisor y
   * receptor. Opcional (no rompe callers/tests existentes) -- sin él, `startTrip` no
   * notifica, mismo criterio best-effort que `pricingLogisticsClient`. */
  notificationsClient?: NotificationsClient;
  /** Solo alimenta el ETA del push al emisor -- best-effort, ver `dispatchTripStartedPushes`. */
  routesProvider?: RoutesProvider;
  /** MOVO-366: camino por calles de la preview del viaje, el mismo cache que "Mi ruta". Sin él la
   * preview sale con `polyline: null` y el mapa une las paradas con rectas. */
  routePolylineStore?: CarrierRoutePolylineStore;
}): TripsService {
  const {
    tripRepository,
    shipmentRepository,
    offerRepository,
    usersClient,
    paymentsClient,
    defaultMaxDetourKm,
    pricingLogisticsClient,
    logger,
    notificationsClient,
    routesProvider,
    routePolylineStore,
  } = deps;
  const carrierGate = { usersClient, paymentsClient, shipmentRepository };

  /** MOVO-265 (DD-042, punto 9). Dos PATCH concurrentes pueden dejar una serie de más:
   * aceptado, no justifica un lock por transportista para este volumen. */
  async function assertSeriesLimit(carrierId: string): Promise<void> {
    if ((await tripRepository.countActiveSeries(carrierId)) >= MAX_ACTIVE_RECURRING_SERIES) {
      throw new ApiError(
        409,
        "RECURRING_SERIES_LIMIT",
        `Ya tenés ${MAX_ACTIVE_RECURRING_SERIES} viajes que se repiten. Dejá de repetir alguno para sumar otro.`,
      );
    }
  }

  function notSeriesHeadError(tripId: string): ApiError {
    return new ApiError(
      409,
      "TRIP_NOT_SERIES_HEAD",
      `El viaje '${tripId}' ya tiene un viaje siguiente declarado: la recurrencia se edita en el último.`,
    );
  }

  return {
    async createTrip({ callerId, callerRoles, input }) {
      // MOVO-116 (DD-036): identidad + licencia + MP, antes de cualquier escritura.
      await assertCarrierCanOperate(carrierGate, callerId, callerRoles);

      if (input.departureAt.getTime() <= Date.now() - TRIP_DEPARTURE_PAST_TOLERANCE_MS) {
        throw new ApiError(400, "TRIP_DEPARTURE_IN_PAST", "La fecha y hora de salida debe ser futura.");
      }

      if (distanceMeters(input.originLat, input.originLng, input.destinationLat, input.destinationLng) < 100) {
        throw new ApiError(
          400,
          "TRIP_ORIGIN_DESTINATION_TOO_CLOSE",
          "El origen y el destino deben estar separados por al menos 100 metros.",
        );
      }

      // MOVO-265 (DD-042): un viaje que nace recurrente es el primero de su serie
      // (`seriesId = id`, por eso el id se genera acá y no en Postgres).
      let series: { id: string; seriesId: string } | null = null;
      if (input.recurrenceWeekdays !== undefined && input.recurrenceWeekdays !== null) {
        validateRecurrence({
          weekdays: input.recurrenceWeekdays,
          until: input.recurrenceUntil ?? null,
          departureAt: input.departureAt,
        });
        await assertSeriesLimit(callerId);
        const id = randomUUID();
        series = { id, seriesId: id };
      } else if (input.recurrenceUntil) {
        throw new ApiError(400, "VALIDATION_FAILED", "Elegí los días en que se repite el viaje antes de la fecha de fin.");
      }

      return tripRepository.create({
        ...input,
        ...series,
        recurrenceUntil: series ? (input.recurrenceUntil ?? null) : null,
        carrierId: callerId,
      });
    },

    async getTrip({ tripId, callerId, callerRoles }) {
      const trip = await tripRepository.findByIdWithPackages(tripId);
      if (!trip) {
        throw new ApiError(404, "TRIP_NOT_FOUND", `El viaje '${tripId}' no existe.`);
      }

      assertTripAccess(trip, callerId, callerRoles, { forbiddenMessage: "No tenés permiso para ver este viaje." });

      // Foto actual de cada emisor (no queda en el snapshot de la oferta). Si svc-users no
      // responde la fila cae a iniciales, el detalle del viaje no se rompe por eso.
      const photoBySender = new Map<string, Promise<string | null>>();
      const photoOf = (senderId: string) => {
        let found = photoBySender.get(senderId);
        if (!found) {
          found = usersClient
            .findPublicProfile(senderId, callerId)
            .then((profile) => profile?.photoUrl ?? null)
            .catch(() => null);
          photoBySender.set(senderId, found);
        }
        return found;
      };
      const packages = trip.packages
        ? await Promise.all(trip.packages.map(async (pkg) => ({ ...pkg, senderPhotoUrl: await photoOf(pkg.senderId) })))
        : trip.packages;

      return { ...trip, packages };
    },

    /**
     * MOVO-366: el recorrido de un viaje `declared` antes de iniciarlo, para el mapa del detalle. Es el
     * mismo armado de "Mi ruta" (`buildCarrierRoute`: optimizador, fallback heurístico y camino por
     * calles), con dos diferencias: arranca en el origen del viaje y no en el GPS, y sale a la hora de
     * salida si todavía no llegó. Iniciado, el recorrido es el de `GET /shipments/my-route`.
     */
    async getTripPlannedRoute({ tripId, callerId, callerRoles }) {
      const trip = await tripRepository.findById(tripId);
      if (!trip) {
        throw new ApiError(404, "TRIP_NOT_FOUND", `El viaje '${tripId}' no existe.`);
      }
      assertTripAccess(trip, callerId, callerRoles, {
        forbiddenMessage: "No tenés permiso para ver la ruta de este viaje.",
      });
      if (trip.status !== TripStatus.DECLARED) {
        throw new ApiError(
          409,
          "TRIP_NOT_DECLARED",
          `El recorrido planificado es de un viaje sin iniciar (estado actual: '${trip.status}').`,
        );
      }

      const shipments = await shipmentRepository.listActiveShipments("carrierId", trip.carrierId, trip.id);
      const now = new Date();
      const departureTime = trip.departureAt > now ? trip.departureAt : now;
      return buildCarrierRoute(
        { pricingLogisticsClient, routePolylineStore, logger },
        trip.carrierId,
        { lat: trip.originLat, lng: trip.originLng },
        aggregateCarrierStops(shipments),
        departureTime,
        // Review de la #358: si la línea guardada la armó "Mi ruta" desde otro punto, se rearma.
        { maxOriginDriftMeters: PLANNED_ROUTE_MAX_ORIGIN_DRIFT_METERS },
      );
    },

    async listCarrierTrips({ callerId, callerRoles, page, limit, status, scope }) {
      // `scope` ya fija su propio set de estados: combinarlo con `status` es ambiguo, se
      // rechaza en vez de dejar que uno pise al otro en silencio (review de PR #208).
      if (status && scope) {
        throw new ApiError(400, "VALIDATION_FAILED", "No se puede filtrar por 'status' y 'scope' a la vez.");
      }

      await assertVerifiedCarrier(usersClient, callerId, callerRoles);

      const { items, total } = await tripRepository.listByCarrier(callerId, page, limit, status, scope);
      return { items, total, page, limit };
    },

    async updateTrip({ tripId, callerId, callerRoles, input }) {
      const trip = await tripRepository.findById(tripId);
      if (!trip) {
        throw new ApiError(404, "TRIP_NOT_FOUND", `El viaje '${tripId}' no existe.`);
      }

      assertTripAccess(trip, callerId, callerRoles, {
        forbiddenMessage: "No tenés permiso para modificar este viaje.",
      });

      // MOVO-265 (DD-042, punto 6): la recurrencia solo se edita en el trip vigente. Con
      // paquetes aceptados el viaje no se edita, salvo para apagar la recurrencia.
      const touchesRecurrence = input.recurrenceWeekdays !== undefined || input.recurrenceUntil !== undefined;
      const stopRecurrenceOnly = isStopRecurrencePatch(input);
      if (touchesRecurrence && !trip.isSeriesHead) {
        throw notSeriesHeadError(tripId);
      }

      // Prender o cambiar la recurrencia de un viaje terminado lo haría candidato del barrido
      // (su `departureAt` ya pasó) y declararía uno nuevo a partir del historial.
      if (touchesRecurrence && !stopRecurrenceOnly && ![TripStatus.DECLARED, TripStatus.ACTIVE].includes(trip.status)) {
        throw new ApiError(
          409,
          "TRIP_NOT_EDITABLE",
          "Solo podés repetir un viaje declarado o en curso. Declará un viaje nuevo.",
        );
      }

      if (!stopRecurrenceOnly) {
        const acceptedCount = await tripRepository.countAcceptedOffers(tripId);
        if (acceptedCount > 0) {
          throw new ApiError(
            409,
            "TRIP_HAS_ACCEPTED_PACKAGES",
            "No podés modificar un viaje que ya tiene paquetes aceptados.",
          );
        }
      }

      if (input.departureAt && input.departureAt.getTime() <= Date.now() - TRIP_DEPARTURE_PAST_TOLERANCE_MS) {
        throw new ApiError(400, "TRIP_DEPARTURE_IN_PAST", "La fecha y hora de salida debe ser futura.");
      }

      const effectiveOriginLat = input.originLat ?? trip.originLat;
      const effectiveOriginLng = input.originLng ?? trip.originLng;
      const effectiveDestLat = input.destinationLat ?? trip.destinationLat;
      const effectiveDestLng = input.destinationLng ?? trip.destinationLng;

      if (distanceMeters(effectiveOriginLat, effectiveOriginLng, effectiveDestLat, effectiveDestLng) < 100) {
        throw new ApiError(
          400,
          "TRIP_ORIGIN_DESTINATION_TOO_CLOSE",
          "El origen y el destino deben estar separados por al menos 100 metros.",
        );
      }

      // Recurrencia efectiva después del PATCH: un cambio de `departureAt` en una serie
      // también tiene que seguir cayendo en uno de sus días.
      const effectiveWeekdays =
        input.recurrenceWeekdays !== undefined ? input.recurrenceWeekdays : trip.recurrenceWeekdays;
      const effectiveUntil = input.recurrenceUntil !== undefined ? input.recurrenceUntil : trip.recurrenceUntil;
      const normalizedInput = { ...input };
      let seriesId: string | undefined;
      if (effectiveWeekdays === null) {
        if (input.recurrenceUntil) {
          throw new ApiError(
            400,
            "VALIDATION_FAILED",
            "Elegí los días en que se repite el viaje antes de la fecha de fin.",
          );
        }
        // Apagar la recurrencia limpia también la fecha de fin; `seriesId` queda como histórico.
        if (input.recurrenceWeekdays === null) normalizedInput.recurrenceUntil = null;
      } else if (touchesRecurrence || input.departureAt) {
        validateRecurrence({
          weekdays: effectiveWeekdays,
          until: effectiveUntil,
          departureAt: input.departureAt ?? trip.departureAt,
        });
        // Prender la recurrencia cuenta como serie nueva; cambiar los días de una activa, no.
        if (trip.recurrenceWeekdays === null) {
          await assertSeriesLimit(trip.carrierId);
          seriesId = trip.seriesId ?? trip.id;
        }
      }

      try {
        const updated = await tripRepository.update(tripId, normalizedInput, {
          allowWithAcceptedPackages: stopRecurrenceOnly,
          seriesId,
        });
        if (trip.recurrenceWeekdays !== null && updated.recurrenceWeekdays === null) {
          logger?.info(
            { event: "trip_recurrence_stopped", tripId, seriesId: updated.seriesId, reason: "user_patch" },
            "El transportista dejó de repetir el viaje",
          );
        }
        return updated;
      } catch (err) {
        if (err instanceof TripNotFoundError) {
          throw new ApiError(404, "TRIP_NOT_FOUND", `El viaje '${tripId}' no existe.`);
        }
        if (err instanceof TripNotSeriesHeadError) {
          throw notSeriesHeadError(tripId);
        }
        if (err instanceof TripHasAcceptedPackagesError) {
          throw new ApiError(
            409,
            "TRIP_HAS_ACCEPTED_PACKAGES",
            "No podés modificar un viaje que ya tiene paquetes aceptados.",
          );
        }
        throw err;
      }
    },

    async cancelTrip({ tripId, callerId, callerRoles, stopRecurrence = false }) {
      const trip = await tripRepository.findById(tripId);
      if (!trip) {
        throw new ApiError(404, "TRIP_NOT_FOUND", `El viaje '${tripId}' no existe.`);
      }

      assertTripAccess(trip, callerId, callerRoles, {
        forbiddenMessage: "No tenés permiso para cancelar este viaje.",
      });

      try {
        const cancelled = await tripRepository.cancel(tripId, { stopRecurrence });
        if (trip.recurrenceWeekdays !== null && cancelled.recurrenceWeekdays === null) {
          logger?.info(
            { event: "trip_recurrence_stopped", tripId, seriesId: cancelled.seriesId, reason: "user_cancel" },
            "El transportista canceló el viaje y dejó de repetirlo",
          );
        }
        return cancelled;
      } catch (err) {
        if (err instanceof TripNotFoundError) {
          throw new ApiError(404, "TRIP_NOT_FOUND", `El viaje '${tripId}' no existe.`);
        }
        if (err instanceof TripHasAcceptedPackagesError) {
          throw new ApiError(
            409,
            "TRIP_HAS_ACCEPTED_PACKAGES",
            "No podés cancelar un viaje que ya tiene paquetes aceptados.",
          );
        }
        if (err instanceof TripNotDeclaredError) {
          throw new ApiError(409, "TRIP_NOT_DECLARED", err.message);
        }
        throw err;
      }
    },

    async deleteTrip({ tripId, callerId, callerRoles }) {
      const trip = await tripRepository.findById(tripId);
      if (!trip) {
        throw new ApiError(404, "TRIP_NOT_FOUND", `El viaje '${tripId}' no existe.`);
      }

      assertTripAccess(trip, callerId, callerRoles, {
        forbiddenMessage: "No tenés permiso para eliminar este viaje.",
      });

      const acceptedCount = await tripRepository.countAcceptedOffers(tripId);
      if (acceptedCount > 0) {
        throw new ApiError(
          409,
          "TRIP_HAS_ACCEPTED_PACKAGES",
          "No podés cancelar ni eliminar un viaje con paquetes ya aceptados. Seguí el flujo de cancelación correspondiente.",
        );
      }

      try {
        await tripRepository.delete(tripId);
      } catch (err) {
        if (err instanceof TripNotFoundError) {
          throw new ApiError(404, "TRIP_NOT_FOUND", `El viaje '${tripId}' no existe.`);
        }
        if (err instanceof TripHasAcceptedPackagesError) {
          throw new ApiError(
            409,
            "TRIP_HAS_ACCEPTED_PACKAGES",
            "No podés cancelar ni eliminar un viaje con paquetes ya aceptados.",
          );
        }
        throw err;
      }
    },

    async startTrip({ tripId, callerId, callerRoles }) {
      const trip = await tripRepository.findById(tripId);
      if (!trip) {
        throw new ApiError(404, "TRIP_NOT_FOUND", `El viaje '${tripId}' no existe.`);
      }

      assertTripAccess(trip, callerId, callerRoles, {
        forbiddenMessage: "No tenés permiso para iniciar este viaje.",
      });

      // MOVO-277 y DD-060: hasta 3 días antes de la salida (calendario argentino, regla
      // compartida con el mobile). Solo aplica a un `declared`: sobre otro estado manda el
      // `TRIP_NOT_DECLARED` de `start()`, que describe mejor el problema.
      if (trip.status === TripStatus.DECLARED && !canStartTripOn(trip.departureAt)) {
        throw new ApiError(
          409,
          "TRIP_START_TOO_EARLY",
          `El viaje '${tripId}' recién se puede iniciar el ${tripStartAvailableOn(trip.departureAt)}.`,
        );
      }

      // MOVO-116 (DD-036): el transportista dueño del viaje (no quien llama, que puede
      // ser un admin) tiene que seguir cumpliendo los requisitos al arrancar. Mismo
      // recorte que la fecha: sobre otro estado manda el `TRIP_NOT_DECLARED` de `start()`.
      if (trip.status === TripStatus.DECLARED) {
        await assertCarrierEligible(carrierGate, trip.carrierId);
      }

      let started: Trip;
      try {
        started = await tripRepository.start(tripId);
      } catch (err) {
        if (err instanceof TripNotFoundError) {
          throw new ApiError(404, "TRIP_NOT_FOUND", `El viaje '${tripId}' no existe.`);
        }
        if (err instanceof TripNotDeclaredError) {
          throw new ApiError(409, "TRIP_NOT_DECLARED", err.message);
        }
        if (err instanceof TripAlreadyHasActiveTripError) {
          throw new ApiError(409, "TRIP_ALREADY_HAS_ACTIVE_TRIP", err.message);
        }
        if (err instanceof TripHasNoPackagesError) {
          throw new ApiError(409, "TRIP_NO_PACKAGES", err.message);
        }
        if (err instanceof TripPackagesNotReadyError) {
          throw new ApiError(409, "TRIP_PACKAGES_NOT_READY", err.message);
        }
        throw err;
      }

      // Fire-and-forget: no se espera, ni su éxito ni su falla afectan la respuesta.
      void triggerRouteWarmup(started, { shipmentRepository, pricingLogisticsClient, logger });
      void dispatchTripStartedPushes(started, {
        shipmentRepository,
        usersClient,
        notificationsClient,
        routesProvider,
        logger,
      });

      return started;
    },

    async getTripMatches({ tripId, callerId, callerRoles, radiusKm, page, limit }) {
      const trip = await tripRepository.findById(tripId);
      if (!trip) {
        throw new ApiError(404, "TRIP_NOT_FOUND", `El viaje '${tripId}' no existe.`);
      }

      assertTripAccess(trip, callerId, callerRoles, {
        forbiddenMessage: "No tenés permiso para ver los matches de este viaje.",
      });
      const isAdmin = callerRoles.includes(UserRole.ADMIN);

      // MOVO-221: gap real cerrado -- antes `getTripMatches` no chequeaba `trip.status`
      // en absoluto, así que un viaje `cancelled`/`completed` seguía devolviendo
      // matches. Vigente mientras el viaje sigue "vivo" (declared o active, todavía
      // sin arrancar o ya en curso) -- mismo criterio que el chequeo ampliado de
      // `createOfferForShipment` (`shipments.service.ts`).
      // MOVO-258 (D5): un viaje iniciado tiene sus paquetes fijos, ya no busca más.
      if (trip.status !== TripStatus.DECLARED) {
        throw new ApiError(
          409,
          "TRIP_NOT_AVAILABLE",
          `El viaje '${tripId}' no admite matches en su estado actual ('${trip.status}').`,
        );
      }

      if (!isAdmin) {
        await assertVerifiedCarrier(usersClient, callerId, callerRoles);
      }

      const effectiveRadiusKm = radiusKm ?? defaultMaxDetourKm;

      // MOVO-175 (DD-026): mismo filtro de bloqueos que el feed "Transportar", falla abierto.
      const blockedIds = await safeBlockRelatedUserIds(usersClient, trip.carrierId, logger);

      // 1. Prefiltro geométrico (corredor <= 15 km y fecha calendario argentina)
      const { items, total } = await shipmentRepository.listAvailable({
        originLat: trip.originLat,
        originLng: trip.originLng,
        destinationLat: trip.destinationLat,
        destinationLng: trip.destinationLng,
        radiusKm: effectiveRadiusKm,
        pickupDate: toArgentinaCalendarDate(trip.departureAt),
        excludeUserId: trip.carrierId,
        excludePartyIds: blockedIds,
        page,
        limit,
      });

      // MOVO-37: un envío en efectivo no tiene descuento por deuda (no hay cobro del que descontarla).
      const priced = items.filter(
        (item) => item.suggestedPriceArs != null && item.suggestedPriceArs > 0 && item.paymentMethod !== PaymentMethod.CASH
      );
      const [offeredIds, preview] = await Promise.all([
        offerRepository.listPendingOfferedShipmentIds(trip.carrierId, items.map((item) => item.id)),
        previewDebtDiscounts(paymentsClient, trip.carrierId, priced.map((item) => item.suggestedPriceArs!)),
      ]);
      const discounts = new Map(priced.map((item, index) => [item.id, preview[index]]));

      // 2. Si no hay candidatos tras el prefiltro, retorna lista vacía inmediatamente sin llamar al servicio externo
      if (items.length === 0) {
        return {
          items: [],
          total: 0,
          page,
          limit,
          tripId: trip.id,
          radiusKm: effectiveRadiusKm,
        };
      }

      // 3. Evaluar candidatos con svc-pricing-logistics (MOVO-219)
      const evalResult = await pricingLogisticsClient.evaluateCandidates({
        trip: {
          id: trip.id,
          originLat: trip.originLat,
          originLng: trip.originLng,
          destinationLat: trip.destinationLat,
          destinationLng: trip.destinationLng,
          departureAt: trip.departureAt.toISOString(),
        },
        candidates: items.map((item) => ({
          id: item.id,
          pickupLat: item.pickupLat,
          pickupLng: item.pickupLng,
          dropoffLat: item.deliveryLat,
          dropoffLng: item.deliveryLng,
          pickupWindowStart:
            item.pickupDate && item.pickupTimeWindowStart instanceof Date
              ? formatPickupInstant(item.pickupDate, item.pickupTimeWindowStart)
              : typeof item.pickupTimeWindowStart === "string"
                ? item.pickupTimeWindowStart
                : undefined,
          pickupWindowEnd:
            item.pickupDate && item.pickupTimeWindowEnd instanceof Date
              ? formatPickupInstant(item.pickupDate, item.pickupTimeWindowEnd)
              : typeof item.pickupTimeWindowEnd === "string"
                ? item.pickupTimeWindowEnd
                : undefined,
        })),
      });

      const evaluationsMap = new Map<
        string,
        { detourDistanceKm: number; detourDurationMinutes: number; feasible: boolean }
      >();

      for (const ev of evalResult.evaluations) {
        if (
          ev.feasible &&
          typeof ev.detourDistanceKm === "number" &&
          typeof ev.detourDurationMinutes === "number"
        ) {
          evaluationsMap.set(ev.candidateId, {
            detourDistanceKm: ev.detourDistanceKm,
            detourDurationMinutes: ev.detourDurationMinutes,
            feasible: true,
          });
        }
      }

      // 4. Filtrar candidatos factibles y enriquecer con métricas de desvío
      // Fail-safe (No-Fallback DD-021): solo se incluyen candidatos con evaluación factible explícita
      const matchedItems: MatchedShipment[] = [];
      for (const item of items) {
        const ev = evaluationsMap.get(item.id);
        if (ev && ev.feasible) {
          matchedItems.push({
            ...item,
            hasMyOffer: offeredIds.has(item.id),
            debtDiscount: discounts.get(item.id) ?? null,
            detourDistanceKm: ev.detourDistanceKm,
            detourDurationMinutes: ev.detourDurationMinutes,
          });
        }
      }

      // 5. Ordenar de forma ascendente por menor desvío (detourDistanceKm)
      matchedItems.sort((a, b) => a.detourDistanceKm - b.detourDistanceKm);

      return {
        items: matchedItems,
        total,
        page,
        limit,
        tripId: trip.id,
        radiusKm: effectiveRadiusKm,
      };
    },
  };
}
