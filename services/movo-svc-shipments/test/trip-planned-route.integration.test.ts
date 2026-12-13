import { randomUUID } from "node:crypto";
import {
  describe,
  it,
  expect,
  beforeAll,
  beforeEach,
  afterAll,
  vi,
} from "vitest";
import { FastifyInstance } from "fastify";
import {
  OptimizationStatus,
  OptimizeRouteRequest,
  OptimizeRouteResponse,
  ShipmentStatus,
  TripStatus,
} from "@movo/shared";
import { buildApp } from "../src/app";
import {
  createTripRepository,
  TripRepository,
} from "../src/repositories/trip-repository";
import { CreateTripInput } from "../src/models/trip";
import { RouteInput } from "../src/adapters/routes-provider";
import { attachAcceptedPackage } from "./trip-package-fixture";
import { createFakePricingLogisticsClient } from "./fake-pricing-logistics-client";
import { createFakeUsersClient } from "./fake-users-client";
import { createFakePaymentsClient } from "./fake-payments-client";
import { createFakeRoutesProvider } from "./fake-routes-provider";

const HOUR_MS = 60 * 60 * 1000;

/** Optimizador de mentira: devuelve las paradas en orden inverso, para ver que la respuesta usa SU orden. */
function reversedOptimizer(input: OptimizeRouteRequest): OptimizeRouteResponse {
  return {
    stops: [...input.stops].reverse().map((stop, i) => ({
      stopOrder: i + 1,
      shipmentId: stop.shipmentId,
      type: stop.type,
      lat: stop.lat,
      lng: stop.lng,
      estimatedArrivalMinutes: (i + 1) * 10,
      outsideTimeWindow: false,
    })),
    totalDistanceKm: 12.5,
    totalDurationMinutes: 40,
    status: OptimizationStatus.OPTIMAL,
    calculationMethod: "or_tools_v1",
    disclaimer: "Estimación",
  };
}

/**
 * MOVO-366: `GET /trips/:id/planned-route`, el recorrido de un viaje sin iniciar para el mapa del
 * detalle. Contra Postgres/Redis reales; optimizador y Google Routes de mentira.
 */
describe("GET /trips/:id/planned-route (MOVO-366)", () => {
  let app: FastifyInstance;
  let tripRepo: TripRepository;
  const optimizeRoute = vi.fn(async (input: OptimizeRouteRequest) =>
    reversedOptimizer(input),
  );
  const getRoute = vi.fn(async (_input: RouteInput) => ({
    polyline: "planned_polyline",
    distanceMeters: 12500,
    durationSeconds: 2400,
  }));

  function tripInput(
    overrides: Partial<CreateTripInput> = {},
  ): CreateTripInput {
    return {
      carrierId: randomUUID(),
      originAddress: "Las Mulitas 7565, Córdoba",
      originLat: -31.375696,
      originLng: -64.282127,
      destinationAddress: "Av. San Martín 100, Villa María",
      destinationLat: -32.4104,
      destinationLng: -63.2404,
      departureAt: new Date(Date.now() + 2 * HOUR_MS),
      vehicleType: "auto",
      ...overrides,
    };
  }

  function plannedRoute(tripId: string, callerId: string, roles = "carrier") {
    return app.inject({
      method: "GET",
      url: `/trips/${tripId}/planned-route`,
      headers: { "x-user-id": callerId, "x-user-roles": roles },
    });
  }

  beforeAll(async () => {
    process.env.JWT_SECRET = "test-secret";
    process.env.DATABASE_URL =
      process.env.DATABASE_URL || "postgresql://movo:movo@localhost:5432/movo";
    process.env.REDIS_URL = process.env.REDIS_URL || "redis://localhost:6379";
    app = buildApp({
      paymentsClient: createFakePaymentsClient(),
      pricingLogisticsClient: createFakePricingLogisticsClient({
        optimizeRoute,
      }),
      routesProvider: createFakeRoutesProvider(
        {
          polyline: "direct_polyline",
          distanceMeters: 1000,
          durationSeconds: 60,
        },
        { getRoute },
      ),
      usersClient: createFakeUsersClient({}),
    });
    await app.ready();
    tripRepo = createTripRepository(app.db);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await app.db.$executeRawUnsafe(
      "TRUNCATE TABLE shipments.shipments RESTART IDENTITY CASCADE",
    );
    optimizeRoute.mockClear();
    getRoute.mockClear();
    optimizeRoute.mockImplementation(async (input: OptimizeRouteRequest) =>
      reversedOptimizer(input),
    );
  });

  it("arma el recorrido desde el origen del viaje, a la hora de salida, con las paradas en el orden del optimizador", async () => {
    const trip = await tripRepo.create(tripInput());
    const first = await attachAcceptedPackage(app.db, trip);
    const second = await attachAcceptedPackage(app.db, trip);

    const res = await plannedRoute(trip.id, trip.carrierId);

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.optimized).toBe(true);
    expect(body.totalDistanceKm).toBe(12.5);
    expect(body.totalDurationMinutes).toBe(40);
    expect(body.polyline).toBe("planned_polyline");
    expect(body.stops).toHaveLength(4);
    expect(body.stops.map((s: { stopOrder: number }) => s.stopOrder)).toEqual([
      1, 2, 3, 4,
    ]);
    expect(
      new Set(body.stops.map((s: { shipmentId: string }) => s.shipmentId)),
    ).toEqual(new Set([first.shipmentId, second.shipmentId]));

    const request = optimizeRoute.mock.calls[0]![0];
    expect(request.carrierLocation).toEqual({
      lat: -31.375696,
      lng: -64.282127,
    });
    expect(request.departureTime).toBe(trip.departureAt.toISOString());

    // La línea sale del origen del viaje y pasa por las paradas en el orden de la respuesta.
    const routeInput = getRoute.mock.calls[0]![0];
    expect(routeInput.origin).toEqual({ lat: -31.375696, lng: -64.282127 });
    const ordered = body.stops.map((s: { lat: number; lng: number }) => ({
      lat: s.lat,
      lng: s.lng,
    }));
    expect(
      routeInput.intermediates?.map((p) => ({ lat: p.lat, lng: p.lng })),
    ).toEqual(ordered.slice(0, -1));
    expect({
      lat: routeInput.destination.lat,
      lng: routeInput.destination.lng,
    }).toEqual(ordered[ordered.length - 1]);
  });

  it("con la salida ya pasada, sale ahora y no en el pasado", async () => {
    const trip = await tripRepo.create(
      tripInput({ departureAt: new Date(Date.now() - HOUR_MS) }),
    );
    await attachAcceptedPackage(app.db, trip);
    const before = Date.now();

    const res = await plannedRoute(trip.id, trip.carrierId);

    expect(res.statusCode).toBe(200);
    expect(
      new Date(optimizeRoute.mock.calls[0]![0].departureTime!).getTime(),
    ).toBeGreaterThanOrEqual(before);
  });

  it("reusa la línea cacheada: el segundo pedido con el mismo orden no vuelve a Google", async () => {
    const trip = await tripRepo.create(tripInput());
    await attachAcceptedPackage(app.db, trip);

    await plannedRoute(trip.id, trip.carrierId);
    const second = await plannedRoute(trip.id, trip.carrierId);

    expect(second.json().polyline).toBe("planned_polyline");
    expect(getRoute).toHaveBeenCalledTimes(1);
  });

  it("si \"Mi ruta\" ya guardó la línea desde otro punto, la preview la rearma desde el origen del viaje", async () => {
    const trip = await tripRepo.create(tripInput());
    await attachAcceptedPackage(app.db, trip);
    // "Mi ruta" sin tripId (todos los envíos activos del transportista) con el GPS a ~3 km del origen.
    await app.inject({
      method: "GET",
      url: "/shipments/my-route?lat=-31.348&lng=-64.282127",
      headers: { "x-user-id": trip.carrierId, "x-user-roles": "carrier" },
    });
    expect(getRoute).toHaveBeenCalledTimes(1);

    const res = await plannedRoute(trip.id, trip.carrierId);

    expect(res.statusCode).toBe(200);
    expect(getRoute).toHaveBeenCalledTimes(2);
    expect(getRoute.mock.calls[1]![0].origin).toEqual({ lat: -31.375696, lng: -64.282127 });
  });

  it("si el optimizador falla, devuelve la ruta degradada con todas las paradas", async () => {
    optimizeRoute.mockRejectedValueOnce(new Error("solver caído"));
    const trip = await tripRepo.create(tripInput());
    await attachAcceptedPackage(app.db, trip);

    const res = await plannedRoute(trip.id, trip.carrierId);

    expect(res.statusCode).toBe(200);
    expect(res.json().optimized).toBe(false);
    expect(res.json().stops).toHaveLength(2);
  });

  it("sin paquetes ejecutables devuelve la ruta vacía, sin llamar al optimizador ni a Google", async () => {
    const trip = await tripRepo.create(tripInput());
    await attachAcceptedPackage(
      app.db,
      trip,
      ShipmentStatus.ASSIGNMENT_PENDING,
    );

    const res = await plannedRoute(trip.id, trip.carrierId);

    expect(res.statusCode).toBe(200);
    expect(res.json().stops).toEqual([]);
    expect(optimizeRoute).not.toHaveBeenCalled();
    expect(getRoute).not.toHaveBeenCalled();
  });

  it.each([TripStatus.ACTIVE, TripStatus.COMPLETED, TripStatus.CANCELLED])(
    "responde 409 TRIP_NOT_DECLARED con el viaje %s",
    async (status) => {
      const trip = await tripRepo.create(tripInput());
      await attachAcceptedPackage(app.db, trip);
      await app.db.trip.update({ where: { id: trip.id }, data: { status } });

      const res = await plannedRoute(trip.id, trip.carrierId);

      expect(res.statusCode).toBe(409);
      expect(res.json().error.code).toBe("TRIP_NOT_DECLARED");
    },
  );

  it("responde 403 a otro usuario y 404 a un viaje inexistente", async () => {
    const trip = await tripRepo.create(tripInput());

    expect((await plannedRoute(trip.id, randomUUID())).statusCode).toBe(403);
    expect((await plannedRoute(randomUUID(), trip.carrierId)).statusCode).toBe(
      404,
    );
  });

  it("un admin puede verlo", async () => {
    const trip = await tripRepo.create(tripInput());
    await attachAcceptedPackage(app.db, trip);

    expect(
      (await plannedRoute(trip.id, randomUUID(), "admin")).statusCode,
    ).toBe(200);
  });
});
