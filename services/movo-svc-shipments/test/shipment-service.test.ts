import { describe, it, expect, vi } from "vitest";
import { ApiError, OfferStatus, PaymentMethod, ShipmentStatus, UserRole } from "@movo/shared";
import { createShipmentsService, CreateShipmentServiceInput } from "../src/modules/shipments/shipments.service";
import { ShipmentRepository } from "../src/repositories/shipment-repository";
import { OfferRepository } from "../src/repositories/offer-repository";
import { UsersClient } from "../src/adapters/users-client";
import { NotificationsClient } from "../src/adapters/notifications-client";
import { Shipment, ShipmentEvent, PackageType } from "../src/models/shipment";
import { createFakeUsersClient, fakePublicProfile } from "./fake-users-client";
import { createFakeNotificationsClient } from "./fake-notifications-client";
import { createFakeOfferRepository, fakeOffer } from "./fake-offer-repository";
import { createFakePricingClient } from "./fake-pricing-client";
import { PricingClient } from "../src/adapters/pricing-client";
import { createFakeTripRepository, fakeTrip } from "./fake-trip-repository";
import { createFakePricingLogisticsClient } from "./fake-pricing-logistics-client";
import { createFakePaymentsClient } from "./fake-payments-client";

/**
 * Wrapper de `createShipmentsService` para este archivo: los tests que no ejercitan
 * ofertas/notificaciones/pricing (la mayoría, preexistentes a MOVO-108/82) no tienen
 * que pasar esas dependencias nuevas a mano — usan el default (fakes no-op/deterministas).
 * `offerRepository`/`pricingClient` viajan en `opts` (no como parámetros posicionales
 * propios) porque `createShipmentsService` también lo usan MOVO-129/130, que nunca los
 * necesitan.
 */
function createTestShipmentsService(
  repository: ShipmentRepository,
  usersClient: UsersClient,
  offerRepository: OfferRepository = createFakeOfferRepository(),
  notificationsClient: NotificationsClient = createFakeNotificationsClient(),
  pricingClient: PricingClient = createFakePricingClient()
) {
  return createShipmentsService(repository, usersClient, notificationsClient, undefined, {
    offerRepository,
    pricingClient,
  });
}

function fakeShipment(overrides: Partial<Shipment> = {}): Shipment {
  return {
    id: "shipment-id",
    senderId: "sender-id",
    receiverId: "receiver-id",
    carrierId: null,
    packageType: PackageType.standard_package,
    weightKg: 2,
    lengthCm: 30,
    widthCm: 20,
    heightCm: 15,
    description: null,
    urgent: false,
    pickupAddress: "Av. Colón 1234, Córdoba",
    pickupLat: -31.4201,
    pickupLng: -64.1888,
    deliveryAddress: "Bv. San Juan 500, Córdoba",
    deliveryLat: -31.4201,
    deliveryLng: -64.1888,
    pickupDate: new Date("2030-01-01T00:00:00.000Z"),
    pickupTimeWindowStart: new Date("1970-01-01T09:00:00.000Z"),
    pickupTimeWindowEnd: new Date("1970-01-01T12:00:00.000Z"),
    suggestedPriceArs: 2100,
    calculationMethod: "euclidean_linear_v1",
    highDemand: null,
    agreedPriceArs: null,
    paymentMethod: PaymentMethod.CARD,
    status: ShipmentStatus.AWAITING_RECEIVER_CONFIRMATION,
    lastStatusChangedAt: null,
    deliveredAt: null,
    receiverConfirmationDeadline: null,
    transitAnomalyFlaggedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

function fakeEvent(overrides: Partial<ShipmentEvent> = {}): ShipmentEvent {
  return {
    id: "event-id",
    shipmentId: "shipment-id",
    fromStatus: null,
    toStatus: ShipmentStatus.AWAITING_RECEIVER_CONFIRMATION,
    actorId: "sender-id",
    reason: null,
    createdAt: new Date(),
    ...overrides,
  };
}

function fakeRepository(overrides: Partial<ShipmentRepository> = {}): ShipmentRepository {
  return {
    create: vi.fn().mockResolvedValue(fakeShipment()),
    findById: vi.fn().mockResolvedValue(null),
    updateStatus: vi.fn(),
    listEvents: vi.fn(),
    addPhoto: vi.fn(),
    listPhotos: vi.fn(),
    existsPhotoByS3Key: vi.fn().mockResolvedValue(false),
    listByUser: vi.fn(),
    listAvailable: vi.fn().mockResolvedValue({ items: [], total: 0 }),
    countPublishedNearPickup: vi.fn().mockResolvedValue(0),
    findExpiredAwaitingConfirmation: vi.fn().mockResolvedValue([]),
    findPotentiallyExpiredPublished: vi.fn().mockResolvedValue([]),
    findPotentiallyPickupMissed: vi.fn().mockResolvedValue([]),
    findInTransitUnflagged: vi.fn().mockResolvedValue([]),
    flagTransitAnomaly: vi.fn().mockResolvedValue(true),
    hasOpenDisputeAsCarrier: vi.fn().mockResolvedValue(false),
    findOpenDisputeIdAsCarrier: vi.fn().mockResolvedValue(null),
    hasActiveShipmentsForUser: vi.fn().mockResolvedValue({ hasActiveDispute: false, hasActiveShipments: false }),
    countCompletedTransactions: vi.fn().mockResolvedValue({ asSender: 0, asCarrier: 0 }),
    countDeliveredAsCarrierByIds: vi.fn().mockResolvedValue(new Map()),
    getUsageStatsByRole: vi.fn().mockResolvedValue({
      asSender: { cancelled: 0, avgPackageWeightKg: null },
      asCarrier: { cancelled: 0, avgPackageWeightKg: null },
    }),
    getSharedHistory: vi.fn().mockResolvedValue({ sharedShipmentCount: 0, lastSharedAt: null, allDelivered: false }),
    ...overrides,
  };
}

// Pickup/delivery a ~1.04km entre sí (MOVO-126: ya no pueden ser el mismo punto, ver
// describe de más abajo). El precio ya no lo calcula este servicio (MOVO-82) --
// `createTestShipmentsService` inyecta `createFakePricingClient()` por default, que
// devuelve un `suggestedPriceArs` fijo (2256) sin llamar a ningún servicio real.
const baseInput: CreateShipmentServiceInput = {
  senderId: "sender-id",
  receiverId: "receiver-id",
  packageType: PackageType.standard_package,
  weightKg: 2,
  lengthCm: 30,
  widthCm: 20,
  heightCm: 15,
  pickupAddress: "Av. Colón 1234, Córdoba",
  pickupLat: -31.4201,
  pickupLng: -64.1888,
  deliveryAddress: "Bv. San Juan 500, Córdoba",
  deliveryLat: -31.4135,
  deliveryLng: -64.181,
  pickupDate: "2030-01-01",
  pickupTimeWindowStart: "09:00",
  pickupTimeWindowEnd: "12:00",
};

describe("shipments.service — createShipment", () => {
  it("rechaza la auto-designación como receptor sin llamar al repositorio ni a svc-users", async () => {
    const repository = fakeRepository();
    const usersClient = createFakeUsersClient({});
    const findPublicProfileSpy = vi.spyOn(usersClient, "findPublicProfile");
    const service = createTestShipmentsService(repository, usersClient);

    await expect(
      service.createShipment({ ...baseInput, senderId: "same-id", receiverId: "same-id" })
    ).rejects.toMatchObject({ statusCode: 422, code: "SHIPMENT_RECEIVER_IS_SENDER" });

    expect(repository.create).not.toHaveBeenCalled();
    expect(findPublicProfileSpy).not.toHaveBeenCalled();
  });

  it("rechaza una franja de retiro con fin anterior o igual al inicio", async () => {
    const repository = fakeRepository();
    const usersClient = createFakeUsersClient({});
    const service = createTestShipmentsService(repository, usersClient);

    await expect(
      service.createShipment({ ...baseInput, pickupTimeWindowStart: "12:00", pickupTimeWindowEnd: "12:00" })
    ).rejects.toMatchObject({ statusCode: 422, code: "SHIPMENT_PICKUP_WINDOW_INVALID" });

    expect(repository.create).not.toHaveBeenCalled();
  });

  it("DD-060: acepta una franja de hoy que ya empezó pero no terminó", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2030-01-01T13:30:00.000Z")); // 10:30 en Argentina.
    const repository = fakeRepository();
    const usersClient = createFakeUsersClient({
      "receiver-id": fakePublicProfile({ id: "receiver-id", isVerified: true }),
    });
    const service = createTestShipmentsService(repository, usersClient);

    await expect(
      service.createShipment({ ...baseInput, pickupDate: "2030-01-01", pickupTimeWindowStart: "09:00", pickupTimeWindowEnd: "12:00" })
    ).resolves.toBeDefined();
    vi.useRealTimers();

    expect(repository.create).toHaveBeenCalled();
  });

  it("rechaza una franja de retiro en el pasado", async () => {
    const repository = fakeRepository();
    const usersClient = createFakeUsersClient({});
    const service = createTestShipmentsService(repository, usersClient);

    await expect(
      service.createShipment({ ...baseInput, pickupDate: "2020-01-01", pickupTimeWindowStart: "09:00", pickupTimeWindowEnd: "10:00" })
    ).rejects.toMatchObject({ statusCode: 422, code: "SHIPMENT_PICKUP_WINDOW_IN_PAST" });

    expect(repository.create).not.toHaveBeenCalled();
  });

  it("acepta una franja de retiro futura en hora local aunque sea anterior al instante UTC actual", async () => {
    // Regresión: la hora de pared ("11:00") se ancla como si fuera UTC para persistir,
    // pero acá tiene que compararse como hora argentina real (UTC-3). "now" = 13:30 UTC
    // = 10:30 en Argentina; la franja empieza a las 11:00 ARG (14:00 UTC real) -> todavía
    // futura, aunque 11:00 (el valor anclado) sea "menor" que 13:30 en UTC naive.
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2030-01-01T13:30:00.000Z"));
    try {
      const repository = fakeRepository();
      const usersClient = createFakeUsersClient({
        "receiver-id": fakePublicProfile({ id: "receiver-id", isVerified: true }),
      });
      const service = createTestShipmentsService(repository, usersClient);

      await expect(
        service.createShipment({ ...baseInput, pickupDate: "2030-01-01", pickupTimeWindowStart: "11:00", pickupTimeWindowEnd: "12:00" })
      ).resolves.toBeDefined();

      expect(repository.create).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("falla con 404 si el receptor no existe", async () => {
    const repository = fakeRepository();
    const usersClient = createFakeUsersClient({});
    const service = createTestShipmentsService(repository, usersClient);

    await expect(service.createShipment(baseInput)).rejects.toMatchObject({
      statusCode: 404,
      code: "USER_NOT_FOUND",
    });
    expect(repository.create).not.toHaveBeenCalled();
  });

  it("falla con 422 si el receptor no tiene KYC de identidad aprobado", async () => {
    const repository = fakeRepository();
    const usersClient = createFakeUsersClient({
      "receiver-id": fakePublicProfile({ id: "receiver-id", isVerified: false }),
    });
    const service = createTestShipmentsService(repository, usersClient);

    await expect(service.createShipment(baseInput)).rejects.toMatchObject({
      statusCode: 422,
      code: "SHIPMENT_RECEIVER_KYC_NOT_APPROVED",
    });
    expect(repository.create).not.toHaveBeenCalled();
  });

  it("propaga sin envolver un error de svc-users caído (502)", async () => {
    const repository = fakeRepository();
    const usersClient = {
      findPublicProfile: vi.fn().mockRejectedValue(new ApiError(502, "USERS_SERVICE_UNAVAILABLE", "caído")),
    };
    const service = createTestShipmentsService(repository, usersClient);

    await expect(service.createShipment(baseInput)).rejects.toMatchObject({
      statusCode: 502,
      code: "USERS_SERVICE_UNAVAILABLE",
    });
    expect(repository.create).not.toHaveBeenCalled();
  });

  it("crea el envío con el precio sugerido que devuelve pricingClient (happy path, MOVO-82)", async () => {
    const repository = fakeRepository();
    const usersClient = createFakeUsersClient({
      "receiver-id": fakePublicProfile({ id: "receiver-id", isVerified: true }),
    });
    const pricingClient = createFakePricingClient();
    const service = createTestShipmentsService(repository, usersClient, undefined, undefined, pricingClient);

    await service.createShipment(baseInput);

    expect(pricingClient.getQuote).toHaveBeenCalledWith(
      expect.objectContaining({
        weightKg: baseInput.weightKg,
        lengthCm: baseInput.lengthCm,
        widthCm: baseInput.widthCm,
        heightCm: baseInput.heightCm,
        packageType: baseInput.packageType,
        originLat: baseInput.pickupLat,
        originLng: baseInput.pickupLng,
        destinationLat: baseInput.deliveryLat,
        destinationLng: baseInput.deliveryLng,
      })
    );
    expect(repository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        senderId: "sender-id",
        receiverId: "receiver-id",
        suggestedPriceArs: 2256,
        calculationMethod: "demand_fuel_routes_v1",
        highDemand: false,
        pickupDate: new Date("2030-01-01T00:00:00.000Z"),
        pickupTimeWindowStart: new Date("1970-01-01T09:00:00.000Z"),
        pickupTimeWindowEnd: new Date("1970-01-01T12:00:00.000Z"),
      })
    );
  });

  it("crea el envío con 'precio a estimar' si pricingClient falla (fallback, AC6 de MOVO-82)", async () => {
    const repository = fakeRepository();
    const usersClient = createFakeUsersClient({
      "receiver-id": fakePublicProfile({ id: "receiver-id", isVerified: true }),
    });
    // Mismo contrato que el cliente real (pricing-client.ts) ante una falla real: nunca
    // rechaza, resuelve al fallback -- acá se simula directo el resultado ya resuelto.
    const pricingClient = createFakePricingClient({
      getQuote: vi.fn().mockResolvedValue({ suggestedPriceArs: null, calculationMethod: null, highDemand: null }),
    });
    const service = createTestShipmentsService(repository, usersClient, undefined, undefined, pricingClient);

    await expect(service.createShipment(baseInput)).resolves.toBeDefined();

    expect(repository.create).toHaveBeenCalledWith(
      expect.objectContaining({ suggestedPriceArs: null, calculationMethod: null, highDemand: null })
    );
  });

  it("crea el envío con 'precio a estimar' si no hay pricingClient inyectado (AC6 de MOVO-82)", async () => {
    const repository = fakeRepository();
    const usersClient = createFakeUsersClient({
      "receiver-id": fakePublicProfile({ id: "receiver-id", isVerified: true }),
    });
    const service = createShipmentsService(repository, usersClient, undefined, undefined, {
      offerRepository: createFakeOfferRepository(),
    });

    await expect(service.createShipment(baseInput)).resolves.toBeDefined();

    expect(repository.create).toHaveBeenCalledWith(
      expect.objectContaining({ suggestedPriceArs: null, calculationMethod: null, highDemand: null })
    );
  });

  it("cuenta la demanda de la zona, la manda a pricing y persiste highDemand (MOVO-138)", async () => {
    const repository = fakeRepository({ countPublishedNearPickup: vi.fn().mockResolvedValue(9) });
    const tripRepository = createFakeTripRepository({ countAvailableCarriersNear: vi.fn().mockResolvedValue(2) });
    const usersClient = createFakeUsersClient({
      "receiver-id": fakePublicProfile({ id: "receiver-id", isVerified: true }),
    });
    const pricingClient = createFakePricingClient({
      getQuote: vi.fn().mockResolvedValue({
        suggestedPriceArs: 36220,
        calculationMethod: "demand_fuel_routes_v1",
        highDemand: true,
      }),
    });
    const service = createShipmentsService(repository, usersClient, undefined, undefined, {
      pricingClient,
      tripRepository,
    });

    await service.createShipment(baseInput);

    expect(pricingClient.getQuote).toHaveBeenCalledWith(
      expect.objectContaining({ demandContext: { publishedShipments: 9, availableCarriers: 2 } })
    );
    expect(repository.create).toHaveBeenCalledWith(
      expect.objectContaining({ suggestedPriceArs: 36220, highDemand: true })
    );
  });

  it("asigna receiverConfirmationDeadline = now + timeout cuando la ventana de retiro es más lejana (MOVO-130 fix)", async () => {
    // baseInput tiene pickupDate "2030-01-01" con fin de ventana a las 12:00 UTC,
    // muy por encima de now + 24hs (2026) → gana el timeout.
    const repository = fakeRepository();
    const usersClient = createFakeUsersClient({
      "receiver-id": fakePublicProfile({ id: "receiver-id", isVerified: true }),
    });
    const service = createShipmentsService(repository, usersClient, undefined, undefined, {
      receiverConfirmationTimeoutHours: 24,
    });

    const before = Date.now();
    await service.createShipment(baseInput);
    const after = Date.now();

    const callArg = (repository.create as ReturnType<typeof vi.fn>).mock.calls[0][0];
    const deadline: number = callArg.receiverConfirmationDeadline.getTime();
    expect(deadline).toBeGreaterThanOrEqual(before + 24 * 3600 * 1000);
    expect(deadline).toBeLessThanOrEqual(after + 24 * 3600 * 1000);
  });

  it("envía push al receptor con el nombre del emisor al crear el envío (MOVO-108 / MOVO-132)", async () => {
    const repository = fakeRepository();
    const usersClient = createFakeUsersClient({
      "sender-id": fakePublicProfile({ id: "sender-id", fullName: "Lucas Romero", isVerified: true }),
      "receiver-id": fakePublicProfile({ id: "receiver-id", isVerified: true }),
    });
    const fakeNotifications = createFakeNotificationsClient();
    const service = createShipmentsService(repository, usersClient, fakeNotifications);

    await service.createShipment(baseInput);

    expect(fakeNotifications.sendPush).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "receiver-id",
        title: "Tenés un envío nuevo para confirmar",
        body: expect.stringContaining("Lucas Romero te envió un paquete"),
        data: expect.objectContaining({ type: "shipment" }),
      })
    );
  });

  it("asigna receiverConfirmationDeadline = cierre de ventana de retiro cuando es anterior al timeout (MOVO-130 fix)", async () => {
    // Simula un envío creado hoy con retiro mañana a las 10:00 hora local argentina.
    // Con timeout de 48hs, el cierre de ventana (mañana 10:00 ART) gana sobre now + 48hs.
    vi.useFakeTimers();
    const now = new Date("2026-08-22T12:00:00.000Z");
    vi.setSystemTime(now);
    try {
      const repository = fakeRepository();
      const usersClient = createFakeUsersClient({
        "receiver-id": fakePublicProfile({ id: "receiver-id", isVerified: true }),
      });
      const service = createShipmentsService(repository, usersClient, undefined, undefined, {
        receiverConfirmationTimeoutHours: 48,
      });

      // Retiro: mañana 2026-08-23, ventana 09:00–10:00 hora local argentina
      await service.createShipment({
        ...baseInput,
        pickupDate: "2026-08-23",
        pickupTimeWindowStart: "09:00",
        pickupTimeWindowEnd: "10:00",
      });

      const callArg = (repository.create as ReturnType<typeof vi.fn>).mock.calls[0][0];
      const deadline: Date = callArg.receiverConfirmationDeadline;

      // El deadline esperado es el instante real del cierre de ventana: 10:00 en
      // Argentina (UTC-3) es 2026-08-23T13:00:00.000Z, no 10:00Z.
      const expectedDeadline = new Date("2026-08-23T13:00:00.000Z");
      expect(deadline.getTime()).toBe(expectedDeadline.getTime());
    } finally {
      vi.useRealTimers();
    }
  });

  it("rechaza retiro y entrega en exactamente la misma ubicación, sin llamar al repositorio ni a svc-users (MOVO-126)", async () => {
    const repository = fakeRepository();
    const usersClient = createFakeUsersClient({});
    const findPublicProfileSpy = vi.spyOn(usersClient, "findPublicProfile");
    const service = createTestShipmentsService(repository, usersClient);

    await expect(
      service.createShipment({ ...baseInput, deliveryLat: baseInput.pickupLat, deliveryLng: baseInput.pickupLng })
    ).rejects.toMatchObject({ statusCode: 422, code: "SHIPMENT_PICKUP_DELIVERY_TOO_CLOSE" });

    expect(repository.create).not.toHaveBeenCalled();
    expect(findPublicProfileSpy).not.toHaveBeenCalled();
  });

  it("rechaza retiro y entrega a ~50m entre sí, por debajo del umbral de 100m (MOVO-126)", async () => {
    const repository = fakeRepository();
    const usersClient = createFakeUsersClient({});
    const service = createTestShipmentsService(repository, usersClient);

    await expect(
      service.createShipment({ ...baseInput, deliveryLat: baseInput.pickupLat + 0.00045, deliveryLng: baseInput.pickupLng })
    ).rejects.toMatchObject({ statusCode: 422, code: "SHIPMENT_PICKUP_DELIVERY_TOO_CLOSE" });

    expect(repository.create).not.toHaveBeenCalled();
  });

  it("acepta retiro y entrega justo por encima del umbral de 100m (MOVO-126)", async () => {
    const repository = fakeRepository();
    const usersClient = createFakeUsersClient({
      "receiver-id": fakePublicProfile({ id: "receiver-id", isVerified: true }),
    });
    const service = createTestShipmentsService(repository, usersClient);

    await expect(
      service.createShipment({ ...baseInput, deliveryLat: baseInput.pickupLat + 0.0011, deliveryLng: baseInput.pickupLng })
    ).resolves.toBeDefined();

    expect(repository.create).toHaveBeenCalled();
  });

  it("MOVO-317: crea un paquete de cualquier peso y medida, sin límites duros, y persiste `oversized`", async () => {
    const repository = fakeRepository();
    const usersClient = createFakeUsersClient({
      "receiver-id": fakePublicProfile({ id: "receiver-id", isVerified: true }),
    });
    const service = createShipmentsService(repository, usersClient, createFakeNotificationsClient(), undefined, {
      pricingClient: createFakePricingClient(),
    });

    await expect(
      service.createShipment({
        ...baseInput,
        weightKg: 250,
        lengthCm: 300,
        widthCm: 300,
        heightCm: 300,
        oversized: true,
      })
    ).resolves.toBeDefined();

    expect(repository.create).toHaveBeenCalledWith(
      expect.objectContaining({ weightKg: 250, lengthCm: 300, heightCm: 300, oversized: true })
    );
  });

  it("MOVO-317: sin `oversized` el envío se crea con `oversized: false`", async () => {
    const repository = fakeRepository();
    const usersClient = createFakeUsersClient({
      "receiver-id": fakePublicProfile({ id: "receiver-id", isVerified: true }),
    });
    const service = createShipmentsService(repository, usersClient, createFakeNotificationsClient(), undefined, {
      pricingClient: createFakePricingClient(),
    });

    await service.createShipment(baseInput);

    expect(repository.create).toHaveBeenCalledWith(expect.objectContaining({ oversized: false }));
  });

  it("notifica al receptor tras crear el envío (AC1 de MOVO-108)", async () => {
    const repository = fakeRepository();
    const usersClient = createFakeUsersClient({
      "receiver-id": fakePublicProfile({ id: "receiver-id", isVerified: true }),
    });
    const notificationsClient = createFakeNotificationsClient();
    const service = createTestShipmentsService(repository, usersClient, createFakeOfferRepository(), notificationsClient);

    await service.createShipment(baseInput);

    expect(notificationsClient.sendPush).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "receiver-id",
        data: { type: "shipment", shipmentId: "shipment-id" },
      })
    );
  });

  it("un fallo del cliente de notificaciones no bloquea la creación del envío (AC5)", async () => {
    const repository = fakeRepository();
    const usersClient = createFakeUsersClient({
      "receiver-id": fakePublicProfile({ id: "receiver-id", isVerified: true }),
    });
    const notificationsClient = createFakeNotificationsClient({
      sendPush: vi.fn().mockRejectedValue(new Error("svc-users caído")),
    });
    const service = createTestShipmentsService(repository, usersClient, createFakeOfferRepository(), notificationsClient);

    await expect(service.createShipment(baseInput)).resolves.toBeDefined();
    expect(repository.create).toHaveBeenCalled();
  });
});

describe("shipments.service — getShipmentDetail", () => {
  it("devuelve el envío al emisor", async () => {
    const shipment = fakeShipment({ senderId: "sender-id", receiverId: "receiver-id" });
    const repository = fakeRepository({ findById: vi.fn().mockResolvedValue(shipment) });
    const service = createTestShipmentsService(repository, createFakeUsersClient({}));

    await expect(service.getShipmentDetail(shipment.id, "sender-id", [])).resolves.toBe(shipment);
  });

  it("devuelve el envío al receptor", async () => {
    const shipment = fakeShipment({ senderId: "sender-id", receiverId: "receiver-id" });
    const repository = fakeRepository({ findById: vi.fn().mockResolvedValue(shipment) });
    const service = createTestShipmentsService(repository, createFakeUsersClient({}));

    await expect(service.getShipmentDetail(shipment.id, "receiver-id", [])).resolves.toBe(shipment);
  });

  it("devuelve el envío a un admin ajeno al envío", async () => {
    const shipment = fakeShipment({ senderId: "sender-id", receiverId: "receiver-id" });
    const repository = fakeRepository({ findById: vi.fn().mockResolvedValue(shipment) });
    const service = createTestShipmentsService(repository, createFakeUsersClient({}));

    await expect(service.getShipmentDetail(shipment.id, "admin-id", [UserRole.ADMIN])).resolves.toBe(shipment);
  });

  it("rechaza con 403 (no 404) a un tercero sin rol admin", async () => {
    const shipment = fakeShipment({ senderId: "sender-id", receiverId: "receiver-id" });
    const repository = fakeRepository({ findById: vi.fn().mockResolvedValue(shipment) });
    const service = createTestShipmentsService(repository, createFakeUsersClient({}));

    await expect(service.getShipmentDetail(shipment.id, "stranger-id", [])).rejects.toMatchObject({
      statusCode: 403,
      code: "AUTH_FORBIDDEN",
    });
  });

  it("responde 404 si el envío no existe", async () => {
    const repository = fakeRepository({ findById: vi.fn().mockResolvedValue(null) });
    const service = createTestShipmentsService(repository, createFakeUsersClient({}));

    await expect(service.getShipmentDetail("unknown-id", "any-id", [])).rejects.toMatchObject({
      statusCode: 404,
      code: "NOT_FOUND",
    });
  });

  // MOVO-142 (AC8): apertura de visibilidad para el transportista.
  it("el carrierId ya asignado ve su propio envío en cualquier estado no-published", async () => {
    const shipment = fakeShipment({
      senderId: "sender-id",
      receiverId: "receiver-id",
      carrierId: "carrier-id",
      status: ShipmentStatus.ASSIGNED,
    });
    const repository = fakeRepository({ findById: vi.fn().mockResolvedValue(shipment) });
    const service = createTestShipmentsService(repository, createFakeUsersClient({}));

    await expect(service.getShipmentDetail(shipment.id, "carrier-id", [])).resolves.toBe(shipment);
  });

  it("MOVO-244: si agreedPriceArs es null en un envío asignado, recupera el monto de la oferta aceptada", async () => {
    const shipment = fakeShipment({
      senderId: "sender-id",
      receiverId: "receiver-id",
      carrierId: "carrier-id",
      status: ShipmentStatus.ASSIGNMENT_PENDING,
      suggestedPriceArs: 4500,
      agreedPriceArs: null,
    });
    const repository = fakeRepository({ findById: vi.fn().mockResolvedValue(shipment) });
    const offerRepository = createFakeOfferRepository({
      listByShipment: vi.fn().mockResolvedValue([
        fakeOffer({
          shipmentId: shipment.id,
          carrierId: "carrier-id",
          priceOffered: 5200,
          status: OfferStatus.ACCEPTED,
        }),
      ]),
    });
    const service = createTestShipmentsService(repository, createFakeUsersClient({}), offerRepository);

    const result = await service.getShipmentDetail(shipment.id, "sender-id", []);
    expect(result.agreedPriceArs).toBe(5200);
  });

  it("un transportista verificado ve un envío published ajeno", async () => {
    const shipment = fakeShipment({ senderId: "sender-id", receiverId: "receiver-id", status: ShipmentStatus.PUBLISHED });
    const repository = fakeRepository({ findById: vi.fn().mockResolvedValue(shipment) });
    const usersClient = createFakeUsersClient({
      "carrier-id": fakePublicProfile({ id: "carrier-id", isVerified: true }),
    });
    const service = createTestShipmentsService(repository, usersClient);

    await expect(
      service.getShipmentDetail(shipment.id, "carrier-id", [UserRole.CARRIER])
    ).resolves.toEqual({ ...shipment, offersSummary: null, debtDiscount: null });
  });

  it("MOVO-315: muestra el descuento estimado al transportista en el detalle público", async () => {
    const shipment = fakeShipment({ status: ShipmentStatus.PUBLISHED });
    const repository = fakeRepository({ findById: vi.fn().mockResolvedValue(shipment) });
    const usersClient = createFakeUsersClient({
      "carrier-id": fakePublicProfile({ id: "carrier-id", isVerified: true }),
    });
    const paymentsClient = createFakePaymentsClient([], {}, {
      pendingDebtByUserId: new Map([["carrier-id", 1000]]),
    });
    const service = createShipmentsService(repository, usersClient, undefined, undefined, {
      offerRepository: createFakeOfferRepository(), paymentsClient,
    });

    const result = await service.getShipmentDetail(shipment.id, "carrier-id", [UserRole.CARRIER]);

    expect(paymentsClient.previewCarrierDebt).toHaveBeenCalledWith("carrier-id", [2100]);
    expect(result.debtDiscount).toEqual({ amountArs: 630, reason: "pending_balance" });
  });

  it("MOVO-285: el transportista asignado ve lo que recibe, exacto, calculado con el hold", async () => {
    const shipment = fakeShipment({
      status: ShipmentStatus.ASSIGNED,
      carrierId: "carrier-id",
      agreedPriceArs: 2000,
    });
    const repository = fakeRepository({ findById: vi.fn().mockResolvedValue(shipment) });
    const usersClient = createFakeUsersClient({});
    const paymentsClient = createFakePaymentsClient([], {}, {});
    // Bruto 2000, comisión de Movo 260 (la del hold, no la del cliente), fee real de MP 82 y deuda propia 100.
    paymentsClient.findHoldByShipment.mockResolvedValue({
      status: "authorized",
      baseAmountArs: 2000,
      commissionArs: 260,
      debtOffsetArs: 100,
      carrierMpFeeArs: 82,
    } as Awaited<ReturnType<typeof paymentsClient.findHoldByShipment>>);
    const service = createShipmentsService(repository, usersClient, undefined, undefined, {
      offerRepository: createFakeOfferRepository(), paymentsClient,
    });

    const result = await service.getShipmentDetail(shipment.id, "carrier-id", [UserRole.CARRIER]);

    expect(result.carrierReceivedArs).toBe(1558);
    expect(result.debtDiscount).toEqual({ amountArs: 100, reason: "pending_balance" });
    expect(paymentsClient.findHoldByShipment).toHaveBeenCalledTimes(1);
  });

  it("MOVO-285: nunca es negativo, y sin fee informado en el hold no hay monto exacto", async () => {
    const shipment = fakeShipment({ status: ShipmentStatus.ASSIGNED, carrierId: "carrier-id", agreedPriceArs: 200 });
    const repository = fakeRepository({ findById: vi.fn().mockResolvedValue(shipment) });
    const paymentsClient = createFakePaymentsClient([], {}, {});
    const service = createShipmentsService(repository, createFakeUsersClient({}), undefined, undefined, {
      offerRepository: createFakeOfferRepository(), paymentsClient,
    });
    const hold = { status: "authorized", baseAmountArs: 200, commissionArs: 26, debtOffsetArs: 200 };

    paymentsClient.findHoldByShipment.mockResolvedValue({ ...hold, carrierMpFeeArs: 8 } as never);
    expect((await service.getShipmentDetail(shipment.id, "carrier-id", [UserRole.CARRIER])).carrierReceivedArs).toBe(0);

    paymentsClient.findHoldByShipment.mockResolvedValue({ ...hold, carrierMpFeeArs: null } as never);
    expect((await service.getShipmentDetail(shipment.id, "carrier-id", [UserRole.CARRIER])).carrierReceivedArs).toBeNull();
  });

  it("MOVO-285: sin hold el detalle trae carrierReceivedArs null (la app muestra el estimado)", async () => {
    const shipment = fakeShipment({ status: ShipmentStatus.ASSIGNED_UNFUNDED, carrierId: "carrier-id", agreedPriceArs: 2000 });
    const repository = fakeRepository({ findById: vi.fn().mockResolvedValue(shipment) });
    const paymentsClient = createFakePaymentsClient([], {}, {});
    paymentsClient.findHoldByShipment.mockResolvedValue(null);
    const service = createShipmentsService(repository, createFakeUsersClient({}), undefined, undefined, {
      offerRepository: createFakeOfferRepository(), paymentsClient,
    });

    const result = await service.getShipmentDetail(shipment.id, "carrier-id", [UserRole.CARRIER]);

    expect(result.carrierReceivedArs).toBeNull();
  });

  it("MOVO-180: un transportista verificado ve el agregado de ofertas vigentes (sin identidad de competidores)", async () => {
    const shipment = fakeShipment({ senderId: "sender-id", receiverId: "receiver-id", status: ShipmentStatus.PUBLISHED });
    const repository = fakeRepository({ findById: vi.fn().mockResolvedValue(shipment) });
    const usersClient = createFakeUsersClient({
      "carrier-id": fakePublicProfile({ id: "carrier-id", isVerified: true }),
    });
    const offerRepository = createFakeOfferRepository({
      listByShipment: vi.fn().mockResolvedValue([
        fakeOffer({ shipmentId: shipment.id, carrierId: "other-carrier-1", priceOffered: 2300 }),
        fakeOffer({ shipmentId: shipment.id, carrierId: "other-carrier-2", priceOffered: 2000 }),
        fakeOffer({ shipmentId: shipment.id, carrierId: "other-carrier-3", priceOffered: 5000, status: OfferStatus.WITHDRAWN }),
      ]),
    });
    const service = createTestShipmentsService(repository, usersClient, offerRepository);

    const result = await service.getShipmentDetail(shipment.id, "carrier-id", [UserRole.CARRIER]);

    // 15% de comisión (default): neto = bruto / 1.15 -> 2000 / 1.15 ≈ 1739.13
    expect(result.offersSummary).toEqual({ count: 2, minPriceNetArs: 1739.13 });
  });

  // Fix de review, PR #136: computeOffersSummaryForCarrier no excluía la oferta
  // propia del callerId -- un transportista con oferta pendiente que reabre el
  // detalle se contaba a sí mismo como competencia.
  it("MOVO-180: el agregado de ofertas excluye la oferta propia del transportista que consulta", async () => {
    const shipment = fakeShipment({ senderId: "sender-id", receiverId: "receiver-id", status: ShipmentStatus.PUBLISHED });
    const repository = fakeRepository({ findById: vi.fn().mockResolvedValue(shipment) });
    const usersClient = createFakeUsersClient({
      "carrier-id": fakePublicProfile({ id: "carrier-id", isVerified: true }),
    });
    const offerRepository = createFakeOfferRepository({
      listByShipment: vi.fn().mockResolvedValue([
        fakeOffer({ shipmentId: shipment.id, carrierId: "carrier-id", priceOffered: 1000 }),
        fakeOffer({ shipmentId: shipment.id, carrierId: "other-carrier-1", priceOffered: 2000 }),
      ]),
    });
    const service = createTestShipmentsService(repository, usersClient, offerRepository);

    const result = await service.getShipmentDetail(shipment.id, "carrier-id", [UserRole.CARRIER]);

    expect(result.offersSummary).toEqual({ count: 1, minPriceNetArs: 1739.13 });
  });

  it("MOVO-180: el agregado resuelve a null si la única oferta pendiente es la propia", async () => {
    const shipment = fakeShipment({ senderId: "sender-id", receiverId: "receiver-id", status: ShipmentStatus.PUBLISHED });
    const repository = fakeRepository({ findById: vi.fn().mockResolvedValue(shipment) });
    const usersClient = createFakeUsersClient({
      "carrier-id": fakePublicProfile({ id: "carrier-id", isVerified: true }),
    });
    const offerRepository = createFakeOfferRepository({
      listByShipment: vi.fn().mockResolvedValue([
        fakeOffer({ shipmentId: shipment.id, carrierId: "carrier-id", priceOffered: 1000 }),
      ]),
    });
    const service = createTestShipmentsService(repository, usersClient, offerRepository);

    const result = await service.getShipmentDetail(shipment.id, "carrier-id", [UserRole.CARRIER]);

    expect(result.offersSummary).toBeNull();
  });

  it("un transportista verificado NO ve un envío assignment_pending ajeno (403 se mantiene)", async () => {
    const shipment = fakeShipment({
      senderId: "sender-id",
      receiverId: "receiver-id",
      status: ShipmentStatus.ASSIGNMENT_PENDING,
    });
    const repository = fakeRepository({ findById: vi.fn().mockResolvedValue(shipment) });
    const usersClient = createFakeUsersClient({
      "carrier-id": fakePublicProfile({ id: "carrier-id", isVerified: true }),
    });
    const service = createTestShipmentsService(repository, usersClient);

    await expect(
      service.getShipmentDetail(shipment.id, "carrier-id", [UserRole.CARRIER])
    ).rejects.toMatchObject({ statusCode: 403, code: "AUTH_FORBIDDEN" });
  });

  it("un transportista sin rol carrier recibe 403 CARRIER_NOT_VERIFIED (no AUTH_FORBIDDEN) sobre un published ajeno", async () => {
    const shipment = fakeShipment({ senderId: "sender-id", receiverId: "receiver-id", status: ShipmentStatus.PUBLISHED });
    const repository = fakeRepository({ findById: vi.fn().mockResolvedValue(shipment) });
    const service = createTestShipmentsService(repository, createFakeUsersClient({}));

    await expect(service.getShipmentDetail(shipment.id, "stranger-id", [])).rejects.toMatchObject({
      statusCode: 403,
      code: "CARRIER_NOT_VERIFIED",
    });
  });

  it("un transportista con rol carrier pero sin KYC aprobado recibe 403 CARRIER_NOT_VERIFIED sobre un published ajeno", async () => {
    const shipment = fakeShipment({ senderId: "sender-id", receiverId: "receiver-id", status: ShipmentStatus.PUBLISHED });
    const repository = fakeRepository({ findById: vi.fn().mockResolvedValue(shipment) });
    const usersClient = createFakeUsersClient({
      "carrier-id": fakePublicProfile({ id: "carrier-id", isVerified: false }),
    });
    const service = createTestShipmentsService(repository, usersClient);

    await expect(
      service.getShipmentDetail(shipment.id, "carrier-id", [UserRole.CARRIER])
    ).rejects.toMatchObject({ statusCode: 403, code: "CARRIER_NOT_VERIFIED" });
  });
});

describe("shipments.service — listAvailableShipments (MOVO-142)", () => {
  const query = {
    originLat: -31.4201,
    originLng: -64.1888,
    destinationLat: -31.4135,
    destinationLng: -64.1811,
    radiusKm: 50,
    page: 1,
    limit: 20,
  };

  it("tira si no se inyectó offerRepository", async () => {
    const repository = fakeRepository();
    const service = createShipmentsService(repository, createFakeUsersClient({}));

    await expect(service.listAvailableShipments("carrier-id", [UserRole.CARRIER], query)).rejects.toThrow(
      "listAvailableShipments requiere offerRepository"
    );
  });

  it("rechaza sin rol carrier antes de tocar el repositorio (chequeo más barato primero)", async () => {
    const repository = fakeRepository();
    const service = createTestShipmentsService(repository, createFakeUsersClient({}));

    await expect(service.listAvailableShipments("stranger-id", [], query)).rejects.toMatchObject({
      statusCode: 403,
      code: "CARRIER_NOT_VERIFIED",
    });
    expect(repository.listAvailable).not.toHaveBeenCalled();
  });

  it("rechaza destinationLat sin destinationLng (o viceversa) con 400, antes de tocar KYC/repositorio", async () => {
    const repository = fakeRepository();
    const usersClient = createFakeUsersClient({
      "carrier-id": fakePublicProfile({ id: "carrier-id", isVerified: true }),
    });
    const service = createTestShipmentsService(repository, usersClient);

    await expect(
      service.listAvailableShipments("carrier-id", [UserRole.CARRIER], { ...query, destinationLng: undefined })
    ).rejects.toMatchObject({ statusCode: 400, code: "VALIDATION_FAILED" });
    expect(repository.listAvailable).not.toHaveBeenCalled();
  });

  it("sin destino: pasa originLat/Lng al repositorio sin destinationLat/Lng", async () => {
    const repository = fakeRepository({
      listAvailable: vi.fn().mockResolvedValue({ items: [], total: 0 }),
    });
    const usersClient = createFakeUsersClient({
      "carrier-id": fakePublicProfile({ id: "carrier-id", isVerified: true }),
    });
    const service = createTestShipmentsService(repository, usersClient);
    const { destinationLat, destinationLng, ...queryWithoutDestination } = query;
    void destinationLat;
    void destinationLng;

    await service.listAvailableShipments("carrier-id", [UserRole.CARRIER], queryWithoutDestination);

    expect(repository.listAvailable).toHaveBeenCalledWith(
      expect.objectContaining({ destinationLat: undefined, destinationLng: undefined })
    );
  });

  it("marca hasMyOffer combinando el resultado del repositorio con las ofertas pending del caller", async () => {
    const available = { ...fakeShipment({ id: "shipment-1" }), pickupDistanceKm: 1, deliveryDistanceKm: 1, distanceKm: 2 };
    const repository = fakeRepository({
      listAvailable: vi.fn().mockResolvedValue({ items: [available], total: 1 }),
    });
    const offerRepository = createFakeOfferRepository({
      listPendingOfferedShipmentIds: vi.fn().mockResolvedValue(new Set(["shipment-1"])),
    });
    const usersClient = createFakeUsersClient({
      "carrier-id": fakePublicProfile({ id: "carrier-id", isVerified: true }),
    });
    const service = createShipmentsService(repository, usersClient, undefined, undefined, { offerRepository });

    const result = await service.listAvailableShipments("carrier-id", [UserRole.CARRIER], query);

    expect(result.items[0].hasMyOffer).toBe(true);
    expect(result.total).toBe(1);
    expect(result.page).toBe(1);
    expect(result.limit).toBe(20);
    expect(offerRepository.listPendingOfferedShipmentIds).toHaveBeenCalledWith("carrier-id", ["shipment-1"]);
  });

  it("MOVO-315: calcula los descuentos del feed en un solo preview y mantiene el orden", async () => {
    const first = { ...fakeShipment({ id: "shipment-1", suggestedPriceArs: 2100 }), pickupDistanceKm: 1, deliveryDistanceKm: 1, distanceKm: 2 };
    const second = { ...fakeShipment({ id: "shipment-2", suggestedPriceArs: 1000 }), pickupDistanceKm: 2, deliveryDistanceKm: 2, distanceKm: 4 };
    const repository = fakeRepository({
      listAvailable: vi.fn().mockResolvedValue({ items: [first, second], total: 2 }),
    });
    const usersClient = createFakeUsersClient({
      "carrier-id": fakePublicProfile({ id: "carrier-id", isVerified: true }),
    });
    const paymentsClient = createFakePaymentsClient([], {}, {
      pendingDebtByUserId: new Map([["carrier-id", 1000]]),
    });
    const service = createShipmentsService(repository, usersClient, undefined, undefined, {
      offerRepository: createFakeOfferRepository(), paymentsClient,
    });

    const result = await service.listAvailableShipments("carrier-id", [UserRole.CARRIER], query);

    expect(paymentsClient.previewCarrierDebt).toHaveBeenCalledTimes(1);
    expect(paymentsClient.previewCarrierDebt).toHaveBeenCalledWith("carrier-id", [2100, 1000]);
    expect(result.items.map((item) => item.debtDiscount)).toEqual([
      { amountArs: 630, reason: "pending_balance" },
      { amountArs: 300, reason: "pending_balance" },
    ]);
  });
});

describe("shipments.service — shipment interactions (events, accept, reject)", () => {
  it("devuelve la lista de eventos al emisor", async () => {
    const shipment = fakeShipment({ senderId: "sender-id", receiverId: "receiver-id" });
    const events = [
      fakeEvent({ shipmentId: shipment.id, fromStatus: null, toStatus: ShipmentStatus.AWAITING_RECEIVER_CONFIRMATION }),
      fakeEvent({
        id: "event-2",
        shipmentId: shipment.id,
        fromStatus: ShipmentStatus.AWAITING_RECEIVER_CONFIRMATION,
        toStatus: ShipmentStatus.PUBLISHED,
        actorId: "receiver-id",
      }),
    ];
    const repository = fakeRepository({
      findById: vi.fn().mockResolvedValue(shipment),
      listEvents: vi.fn().mockResolvedValue(events),
    });
    const service = createTestShipmentsService(repository, createFakeUsersClient({}));

    await expect(service.getShipmentEvents(shipment.id, "sender-id", [])).resolves.toBe(events);
    expect(repository.listEvents).toHaveBeenCalledWith(shipment.id);
  });

  it("devuelve la lista de eventos al receptor", async () => {
    const shipment = fakeShipment({ senderId: "sender-id", receiverId: "receiver-id" });
    const events = [fakeEvent({ shipmentId: shipment.id })];
    const repository = fakeRepository({
      findById: vi.fn().mockResolvedValue(shipment),
      listEvents: vi.fn().mockResolvedValue(events),
    });
    const service = createTestShipmentsService(repository, createFakeUsersClient({}));

    await expect(service.getShipmentEvents(shipment.id, "receiver-id", [])).resolves.toBe(events);
    expect(repository.listEvents).toHaveBeenCalledWith(shipment.id);
  });

  it("devuelve la lista de eventos a un admin ajeno al envío", async () => {
    const shipment = fakeShipment({ senderId: "sender-id", receiverId: "receiver-id" });
    const events = [fakeEvent({ shipmentId: shipment.id })];
    const repository = fakeRepository({
      findById: vi.fn().mockResolvedValue(shipment),
      listEvents: vi.fn().mockResolvedValue(events),
    });
    const service = createTestShipmentsService(repository, createFakeUsersClient({}));

    await expect(service.getShipmentEvents(shipment.id, "admin-id", [UserRole.ADMIN])).resolves.toBe(events);
    expect(repository.listEvents).toHaveBeenCalledWith(shipment.id);
  });

  it("rechaza con 403 (no 404) a un tercero sin rol admin (events)", async () => {
    const shipment = fakeShipment({ senderId: "sender-id", receiverId: "receiver-id" });
    const repository = fakeRepository({ findById: vi.fn().mockResolvedValue(shipment) });
    const service = createTestShipmentsService(repository, createFakeUsersClient({}));

    await expect(service.getShipmentEvents(shipment.id, "stranger-id", [])).rejects.toMatchObject({
      statusCode: 403,
      code: "AUTH_FORBIDDEN",
    });
    expect(repository.listEvents).not.toHaveBeenCalled();
  });

  it("responde 404 si el envío no existe (events)", async () => {
    const repository = fakeRepository({ findById: vi.fn().mockResolvedValue(null) });
    const service = createTestShipmentsService(repository, createFakeUsersClient({}));

    await expect(service.getShipmentEvents("unknown-id", "any-id", [])).rejects.toMatchObject({
      statusCode: 404,
      code: "NOT_FOUND",
    });
    expect(repository.listEvents).not.toHaveBeenCalled();
  });

  it("el receptor puede aceptar el envío y dispara push notification al emisor", async () => {
    const shipment = fakeShipment({ senderId: "sender-id", receiverId: "receiver-id" });
    const updatedShipment = fakeShipment({ ...shipment, status: ShipmentStatus.PUBLISHED });
    const repository = fakeRepository({
      findById: vi.fn().mockResolvedValue(shipment),
      updateStatus: vi.fn().mockResolvedValue(updatedShipment),
    });
    const usersClient = createFakeUsersClient({
      "receiver-id": fakePublicProfile({ id: "receiver-id", fullName: "María" }),
    });
    const notificationsClient = createFakeNotificationsClient();
    const service = createShipmentsService(repository, usersClient, notificationsClient);

    const result = await service.acceptShipment(shipment.id, "receiver-id");

    expect(result.status).toBe(ShipmentStatus.PUBLISHED);
    expect(repository.updateStatus).toHaveBeenCalledWith(shipment.id, ShipmentStatus.PUBLISHED, "receiver-id");
    await vi.waitFor(() => {
      expect(notificationsClient.sendPush).toHaveBeenCalledWith({
        userId: "sender-id",
        title: "Envío aceptado",
        body: "María aceptó el envío, ya está publicado",
        category: "shipments",
        data: { shipmentId: shipment.id, type: "shipment_accepted" },
      });
    });
  });

  // MOVO-179: quinto disparador de push -- envíos compatibles con un viaje `active`
  // declarado por otro transportista, disparado desde acceptShipment (AC1).
  describe("MOVO-179: push de envío compatible con viaje al publicarse", () => {
    it("notifica al transportista con un viaje active que matchea geométricamente Y es viable según pricing-logistics (AC1-AC3)", async () => {
      const shipment = fakeShipment({ senderId: "sender-id", receiverId: "receiver-id" });
      const updatedShipment = fakeShipment({ ...shipment, status: ShipmentStatus.PUBLISHED });
      const repository = fakeRepository({
        findById: vi.fn().mockResolvedValue(shipment),
        updateStatus: vi.fn().mockResolvedValue(updatedShipment),
      });
      const trip = fakeTrip({ id: "trip-1", carrierId: "carrier-1" });
      const tripRepository = createFakeTripRepository({
        findDeclaredTripsMatchingShipment: vi.fn().mockResolvedValue([trip]),
      });
      const pricingLogisticsClient = createFakePricingLogisticsClient();
      const notificationsClient = createFakeNotificationsClient();
      const service = createShipmentsService(repository, createFakeUsersClient({}), notificationsClient, undefined, {
        tripRepository,
        pricingLogisticsClient,
        tripMatchDetourRadiusKm: 15,
      });

      await service.acceptShipment(shipment.id, "receiver-id");

      // Fire-and-forget: desde MOVO-175 resuelve los bloqueos antes de buscar viajes.
      await vi.waitFor(() => {
        expect(tripRepository.findDeclaredTripsMatchingShipment).toHaveBeenCalledWith({
          pickupLat: shipment.pickupLat,
          pickupLng: shipment.pickupLng,
          deliveryLat: shipment.deliveryLat,
          deliveryLng: shipment.deliveryLng,
          excludeCarrierIds: [shipment.senderId, shipment.receiverId],
          radiusKm: 15,
          // MOVO-314: ventana de retiro 09:00-12:00 ART del 2030-01-01.
          pickupWindow: {
            start: new Date("2030-01-01T12:00:00.000Z"),
            end: new Date("2030-01-01T15:00:00.000Z"),
          },
        });
      });
      // Peter (comentario de Linear): solo se llama a pricing-logistics para los
      // candidatos que YA pasaron el prefiltro geométrico, no para todo el universo
      // de viajes active.
      expect(pricingLogisticsClient.evaluateCandidates).toHaveBeenCalledWith(
        expect.objectContaining({ trip: expect.objectContaining({ id: "trip-1" }) })
      );
      await vi.waitFor(() => {
        expect(notificationsClient.sendPush).toHaveBeenCalledWith({
          userId: "carrier-1",
          title: "Nuevo paquete compatible",
          body: expect.stringContaining("Hay un envío compatible con tu viaje"),
          category: "trips",
          data: { type: "trip_match", tripId: "trip-1", shipmentId: shipment.id },
        });
      });
    });

    it("no notifica un viaje que matchea geométricamente pero que pricing-logistics marca no viable", async () => {
      const shipment = fakeShipment({ senderId: "sender-id", receiverId: "receiver-id" });
      const updatedShipment = fakeShipment({ ...shipment, status: ShipmentStatus.PUBLISHED });
      const repository = fakeRepository({
        findById: vi.fn().mockResolvedValue(shipment),
        updateStatus: vi.fn().mockResolvedValue(updatedShipment),
      });
      const trip = fakeTrip({ id: "trip-1", carrierId: "carrier-1" });
      const tripRepository = createFakeTripRepository({
        findDeclaredTripsMatchingShipment: vi.fn().mockResolvedValue([trip]),
      });
      const pricingLogisticsClient = createFakePricingLogisticsClient({
        evaluateCandidates: vi.fn().mockResolvedValue({
          directDistanceKm: 10,
          directDurationMinutes: 15,
          calculationMethod: "or_tools_v1",
          evaluations: [{ candidateId: shipment.id, feasible: false, detourDistanceKm: null, detourDurationMinutes: null }],
        }),
      });
      const notificationsClient = createFakeNotificationsClient();
      const service = createShipmentsService(repository, createFakeUsersClient({}), notificationsClient, undefined, {
        tripRepository,
        pricingLogisticsClient,
        tripMatchDetourRadiusKm: 15,
      });

      await service.acceptShipment(shipment.id, "receiver-id");

      const tripMatchCalls = (notificationsClient.sendPush as ReturnType<typeof vi.fn>).mock.calls.filter(
        ([input]) => input.data?.type === "trip_match"
      );
      expect(tripMatchCalls).toHaveLength(0);
    });

    it("si pricing-logistics falla para un candidato, se descarta ese match sin notificar y sin lanzar (best-effort)", async () => {
      const shipment = fakeShipment({ senderId: "sender-id", receiverId: "receiver-id" });
      const updatedShipment = fakeShipment({ ...shipment, status: ShipmentStatus.PUBLISHED });
      const repository = fakeRepository({
        findById: vi.fn().mockResolvedValue(shipment),
        updateStatus: vi.fn().mockResolvedValue(updatedShipment),
      });
      const trip = fakeTrip({ id: "trip-1", carrierId: "carrier-1" });
      const tripRepository = createFakeTripRepository({
        findDeclaredTripsMatchingShipment: vi.fn().mockResolvedValue([trip]),
      });
      const pricingLogisticsClient = createFakePricingLogisticsClient({
        evaluateCandidates: vi.fn().mockRejectedValue(new Error("Routing service down")),
      });
      const notificationsClient = createFakeNotificationsClient();
      const service = createShipmentsService(repository, createFakeUsersClient({}), notificationsClient, undefined, {
        tripRepository,
        pricingLogisticsClient,
        tripMatchDetourRadiusKm: 15,
      });

      const result = await service.acceptShipment(shipment.id, "receiver-id");

      expect(result.status).toBe(ShipmentStatus.PUBLISHED);
      const tripMatchCalls = (notificationsClient.sendPush as ReturnType<typeof vi.fn>).mock.calls.filter(
        ([input]) => input.data?.type === "trip_match"
      );
      expect(tripMatchCalls).toHaveLength(0);
    });

    it("no notifica dos veces al mismo transportista si tiene más de un viaje viable que matchea (AC4, dedup por carrierId)", async () => {
      const shipment = fakeShipment({ senderId: "sender-id", receiverId: "receiver-id" });
      const updatedShipment = fakeShipment({ ...shipment, status: ShipmentStatus.PUBLISHED });
      const repository = fakeRepository({
        findById: vi.fn().mockResolvedValue(shipment),
        updateStatus: vi.fn().mockResolvedValue(updatedShipment),
      });
      const earlierTrip = fakeTrip({
        id: "trip-early",
        carrierId: "carrier-1",
        departureAt: new Date("2030-01-01T08:00:00.000Z"),
      });
      const laterTrip = fakeTrip({
        id: "trip-late",
        carrierId: "carrier-1",
        departureAt: new Date("2030-01-02T08:00:00.000Z"),
      });
      const tripRepository = createFakeTripRepository({
        findDeclaredTripsMatchingShipment: vi.fn().mockResolvedValue([laterTrip, earlierTrip]),
      });
      const pricingLogisticsClient = createFakePricingLogisticsClient();
      const notificationsClient = createFakeNotificationsClient();
      const service = createShipmentsService(repository, createFakeUsersClient({}), notificationsClient, undefined, {
        tripRepository,
        pricingLogisticsClient,
        tripMatchDetourRadiusKm: 15,
      });

      await service.acceptShipment(shipment.id, "receiver-id");

      // `sendPush` también recibe el "Envío aceptado" al emisor (disparador
      // preexistente de MOVO-129) -- se filtra por tipo para aislar solo las pushes
      // de trip_match.
      await vi.waitFor(() => {
        const tripMatchCalls = (notificationsClient.sendPush as ReturnType<typeof vi.fn>).mock.calls.filter(
          ([input]) => input.data?.type === "trip_match"
        );
        expect(tripMatchCalls).toHaveLength(1);
      });
      // Desempate: el viaje con departureAt más próximo (earlierTrip), no el primero
      // devuelto por el repositorio.
      expect(notificationsClient.sendPush).toHaveBeenCalledWith(
        expect.objectContaining({ data: { type: "trip_match", tripId: "trip-early", shipmentId: shipment.id } })
      );
    });

    it("un fallo del servicio de notificaciones no bloquea la transición a published", async () => {
      const shipment = fakeShipment({ senderId: "sender-id", receiverId: "receiver-id" });
      const updatedShipment = fakeShipment({ ...shipment, status: ShipmentStatus.PUBLISHED });
      const repository = fakeRepository({
        findById: vi.fn().mockResolvedValue(shipment),
        updateStatus: vi.fn().mockResolvedValue(updatedShipment),
      });
      const tripRepository = createFakeTripRepository({
        findDeclaredTripsMatchingShipment: vi.fn().mockResolvedValue([fakeTrip({ carrierId: "carrier-1" })]),
      });
      const pricingLogisticsClient = createFakePricingLogisticsClient();
      const notificationsClient = createFakeNotificationsClient({
        sendPush: vi.fn().mockRejectedValue(new Error("Push service down")),
      });
      const service = createShipmentsService(repository, createFakeUsersClient({}), notificationsClient, undefined, {
        tripRepository,
        pricingLogisticsClient,
        tripMatchDetourRadiusKm: 15,
      });

      const result = await service.acceptShipment(shipment.id, "receiver-id");

      expect(result.status).toBe(ShipmentStatus.PUBLISHED);
    });

    it("MOVO-175: excluye a los transportistas con un bloqueo con el emisor o el receptor", async () => {
      const shipment = fakeShipment({ senderId: "sender-id", receiverId: "receiver-id" });
      const updatedShipment = fakeShipment({ ...shipment, status: ShipmentStatus.PUBLISHED });
      const repository = fakeRepository({
        findById: vi.fn().mockResolvedValue(shipment),
        updateStatus: vi.fn().mockResolvedValue(updatedShipment),
      });
      const tripRepository = createFakeTripRepository();
      const usersClient = createFakeUsersClient({}, {}, [
        ["sender-id", "carrier-blocked-by-sender"],
        ["carrier-who-blocked-receiver", "receiver-id"],
      ]);
      const service = createShipmentsService(repository, usersClient, createFakeNotificationsClient(), undefined, {
        tripRepository,
        pricingLogisticsClient: createFakePricingLogisticsClient(),
        tripMatchDetourRadiusKm: 15,
      });

      await service.acceptShipment(shipment.id, "receiver-id");

      await vi.waitFor(() => {
        expect(tripRepository.findDeclaredTripsMatchingShipment).toHaveBeenCalledWith(
          expect.objectContaining({
            excludeCarrierIds: ["sender-id", "receiver-id", "carrier-blocked-by-sender", "carrier-who-blocked-receiver"],
          })
        );
      });
    });

    it("sin viajes que matcheen geométricamente, no llama a pricing-logistics ni dispara ninguna push de este tipo", async () => {
      const shipment = fakeShipment({ senderId: "sender-id", receiverId: "receiver-id" });
      const updatedShipment = fakeShipment({ ...shipment, status: ShipmentStatus.PUBLISHED });
      const repository = fakeRepository({
        findById: vi.fn().mockResolvedValue(shipment),
        updateStatus: vi.fn().mockResolvedValue(updatedShipment),
      });
      const tripRepository = createFakeTripRepository();
      const pricingLogisticsClient = createFakePricingLogisticsClient();
      const notificationsClient = createFakeNotificationsClient();
      const service = createShipmentsService(repository, createFakeUsersClient({}), notificationsClient, undefined, {
        tripRepository,
        pricingLogisticsClient,
        tripMatchDetourRadiusKm: 15,
      });

      await service.acceptShipment(shipment.id, "receiver-id");

      await vi.waitFor(() => {
        expect(tripRepository.findDeclaredTripsMatchingShipment).toHaveBeenCalled();
      });
      expect(pricingLogisticsClient.evaluateCandidates).not.toHaveBeenCalled();
      const tripMatchCalls = (notificationsClient.sendPush as ReturnType<typeof vi.fn>).mock.calls.filter(
        ([input]) => input.data?.type === "trip_match"
      );
      expect(tripMatchCalls).toHaveLength(0);
    });

    it("sin tripMatchDetourRadiusKm configurado, no llama al matching inverso", async () => {
      const shipment = fakeShipment({ senderId: "sender-id", receiverId: "receiver-id" });
      const updatedShipment = fakeShipment({ ...shipment, status: ShipmentStatus.PUBLISHED });
      const repository = fakeRepository({
        findById: vi.fn().mockResolvedValue(shipment),
        updateStatus: vi.fn().mockResolvedValue(updatedShipment),
      });
      const tripRepository = createFakeTripRepository();
      const service = createShipmentsService(
        repository,
        createFakeUsersClient({}),
        createFakeNotificationsClient(),
        undefined,
        { tripRepository, pricingLogisticsClient: createFakePricingLogisticsClient() }
      );

      await service.acceptShipment(shipment.id, "receiver-id");

      expect(tripRepository.findDeclaredTripsMatchingShipment).not.toHaveBeenCalled();
    });

    it("sin pricingLogisticsClient inyectado, no dispara ninguna push de este tipo (dependencia requerida)", async () => {
      const shipment = fakeShipment({ senderId: "sender-id", receiverId: "receiver-id" });
      const updatedShipment = fakeShipment({ ...shipment, status: ShipmentStatus.PUBLISHED });
      const repository = fakeRepository({
        findById: vi.fn().mockResolvedValue(shipment),
        updateStatus: vi.fn().mockResolvedValue(updatedShipment),
      });
      const tripRepository = createFakeTripRepository({
        findDeclaredTripsMatchingShipment: vi.fn().mockResolvedValue([fakeTrip({ carrierId: "carrier-1" })]),
      });
      const notificationsClient = createFakeNotificationsClient();
      const service = createShipmentsService(repository, createFakeUsersClient({}), notificationsClient, undefined, {
        tripRepository,
        tripMatchDetourRadiusKm: 15,
      });

      await service.acceptShipment(shipment.id, "receiver-id");

      const tripMatchCalls = (notificationsClient.sendPush as ReturnType<typeof vi.fn>).mock.calls.filter(
        ([input]) => input.data?.type === "trip_match"
      );
      expect(tripMatchCalls).toHaveLength(0);
    });

    it("un fallo de tripRepository.findDeclaredTripsMatchingShipment no revienta el proceso (fix de review, Lucas — PR #172)", async () => {
      const shipment = fakeShipment({ senderId: "sender-id", receiverId: "receiver-id" });
      const updatedShipment = fakeShipment({ ...shipment, status: ShipmentStatus.PUBLISHED });
      const repository = fakeRepository({
        findById: vi.fn().mockResolvedValue(shipment),
        updateStatus: vi.fn().mockResolvedValue(updatedShipment),
      });
      const tripRepository = createFakeTripRepository({
        findDeclaredTripsMatchingShipment: vi.fn().mockRejectedValue(new Error("Connection timeout")),
      });
      const pricingLogisticsClient = createFakePricingLogisticsClient();
      const notificationsClient = createFakeNotificationsClient();
      const logger = { warn: vi.fn() };
      const service = createShipmentsService(repository, createFakeUsersClient({}), notificationsClient, logger, {
        tripRepository,
        pricingLogisticsClient,
        tripMatchDetourRadiusKm: 15,
      });

      const result = await service.acceptShipment(shipment.id, "receiver-id");

      expect(result.status).toBe(ShipmentStatus.PUBLISHED);
      await vi.waitFor(() => {
        expect(logger.warn).toHaveBeenCalledWith(
          expect.objectContaining({ event: "trip_match_dispatch_failed", shipmentId: shipment.id }),
          expect.any(String)
        );
      });
      const tripMatchCalls = (notificationsClient.sendPush as ReturnType<typeof vi.fn>).mock.calls.filter(
        ([input]) => input.data?.type === "trip_match"
      );
      expect(tripMatchCalls).toHaveLength(0);
    });
  });

  it("el emisor recibe 403 al intentar aceptar", async () => {
    const shipment = fakeShipment({ senderId: "sender-id", receiverId: "receiver-id" });
    const repository = fakeRepository({ findById: vi.fn().mockResolvedValue(shipment) });
    const service = createShipmentsService(repository, createFakeUsersClient({}));

    await expect(service.acceptShipment(shipment.id, "sender-id")).rejects.toMatchObject({
      statusCode: 403,
      code: "AUTH_FORBIDDEN",
    });
    expect(repository.updateStatus).not.toHaveBeenCalled();
  });

  it("un admin recibe 403 al intentar aceptar", async () => {
    const shipment = fakeShipment({ senderId: "sender-id", receiverId: "receiver-id" });
    const repository = fakeRepository({ findById: vi.fn().mockResolvedValue(shipment) });
    const service = createShipmentsService(repository, createFakeUsersClient({}));

    await expect(service.acceptShipment(shipment.id, "admin-id")).rejects.toMatchObject({
      statusCode: 403,
      code: "AUTH_FORBIDDEN",
    });
    expect(repository.updateStatus).not.toHaveBeenCalled();
  });

  it("un tercero recibe 403 al intentar aceptar", async () => {
    const shipment = fakeShipment({ senderId: "sender-id", receiverId: "receiver-id" });
    const repository = fakeRepository({ findById: vi.fn().mockResolvedValue(shipment) });
    const service = createShipmentsService(repository, createFakeUsersClient({}));

    await expect(service.acceptShipment(shipment.id, "stranger-id")).rejects.toMatchObject({
      statusCode: 403,
      code: "AUTH_FORBIDDEN",
    });
    expect(repository.updateStatus).not.toHaveBeenCalled();
  });

  it("responde 404 si el envío no existe al aceptar", async () => {
    const repository = fakeRepository({ findById: vi.fn().mockResolvedValue(null) });
    const service = createShipmentsService(repository, createFakeUsersClient({}));

    await expect(service.acceptShipment("unknown-id", "receiver-id")).rejects.toMatchObject({
      statusCode: 404,
      code: "NOT_FOUND",
    });
    expect(repository.updateStatus).not.toHaveBeenCalled();
  });

  it("si la notificación push falla, la aceptación se completa igual (best-effort)", async () => {
    const shipment = fakeShipment({ senderId: "sender-id", receiverId: "receiver-id" });
    const updatedShipment = fakeShipment({ ...shipment, status: ShipmentStatus.PUBLISHED });
    const repository = fakeRepository({
      findById: vi.fn().mockResolvedValue(shipment),
      updateStatus: vi.fn().mockResolvedValue(updatedShipment),
    });
    const usersClient = createFakeUsersClient({});
    const notificationsClient = createFakeNotificationsClient({
      sendPush: vi.fn().mockRejectedValue(new Error("Push service down")),
    });
    const service = createShipmentsService(repository, usersClient, notificationsClient);

    const result = await service.acceptShipment(shipment.id, "receiver-id");
    expect(result.status).toBe(ShipmentStatus.PUBLISHED);
    expect(repository.updateStatus).toHaveBeenCalledWith(shipment.id, ShipmentStatus.PUBLISHED, "receiver-id");
  });

  it("falla con 409 si la deadline de confirmación del receptor ya expiró (MOVO-130 AC5)", async () => {
    const expiredDeadline = new Date(Date.now() - 60_000);
    const shipment = fakeShipment({
      senderId: "sender-id",
      receiverId: "receiver-id",
      receiverConfirmationDeadline: expiredDeadline,
    });
    const repository = fakeRepository({
      findById: vi.fn().mockResolvedValue(shipment),
    });
    const service = createShipmentsService(repository, createFakeUsersClient({}));

    await expect(service.acceptShipment(shipment.id, "receiver-id")).rejects.toMatchObject({
      statusCode: 409,
      code: "SHIPMENT_RECEIVER_CONFIRMATION_EXPIRED",
    });
    expect(repository.updateStatus).not.toHaveBeenCalled();
  });

  it("si el envío ya no está en awaiting_receiver_confirmation, no lanza error de expiración aunque la deadline haya vencido", async () => {
    const expiredDeadline = new Date(Date.now() - 60_000);
    const shipment = fakeShipment({
      senderId: "sender-id",
      receiverId: "receiver-id",
      status: ShipmentStatus.PUBLISHED,
      receiverConfirmationDeadline: expiredDeadline,
    });
    const repository = fakeRepository({
      findById: vi.fn().mockResolvedValue(shipment),
      updateStatus: vi.fn().mockRejectedValue(new Error("Transición inválida")),
    });
    const service = createShipmentsService(repository, createFakeUsersClient({}));

    await expect(service.acceptShipment(shipment.id, "receiver-id")).rejects.toThrow("Transición inválida");
    expect(repository.updateStatus).toHaveBeenCalledWith(shipment.id, ShipmentStatus.PUBLISHED, "receiver-id");
  });

  it("el receptor puede rechazar el envío con motivo y dispara push notification al emisor", async () => {
    const shipment = fakeShipment({ senderId: "sender-id", receiverId: "receiver-id" });
    const updatedShipment = fakeShipment({ ...shipment, status: ShipmentStatus.REJECTED_BY_RECEIVER });
    const repository = fakeRepository({
      findById: vi.fn().mockResolvedValue(shipment),
      updateStatus: vi.fn().mockResolvedValue(updatedShipment),
    });
    const usersClient = createFakeUsersClient({
      "receiver-id": fakePublicProfile({ id: "receiver-id", fullName: "Carlos" }),
    });
    const notificationsClient = createFakeNotificationsClient();
    const service = createShipmentsService(repository, usersClient, notificationsClient);

    const result = await service.rejectShipment(shipment.id, "receiver-id", "No lo pedí");

    expect(result.status).toBe(ShipmentStatus.REJECTED_BY_RECEIVER);
    expect(repository.updateStatus).toHaveBeenCalledWith(
      shipment.id,
      ShipmentStatus.REJECTED_BY_RECEIVER,
      "receiver-id",
      "No lo pedí",
      // MOVO-253: el plazo para elegir otro receptor se persiste junto con el rechazo.
      { receiverRedesignationDeadline: expect.any(Date) }
    );
    await vi.waitFor(() => {
      expect(notificationsClient.sendPush).toHaveBeenCalledWith({
        userId: "sender-id",
        title: "Envío rechazado",
        body: "Carlos rechazó el envío. Podés elegir otro receptor.",
        category: "shipments",
        data: { shipmentId: shipment.id, type: "shipment_rejected" },
      });
    });
  });

  it("el receptor puede rechazar el envío sin motivo", async () => {
    const shipment = fakeShipment({ senderId: "sender-id", receiverId: "receiver-id" });
    const updatedShipment = fakeShipment({ ...shipment, status: ShipmentStatus.REJECTED_BY_RECEIVER });
    const repository = fakeRepository({
      findById: vi.fn().mockResolvedValue(shipment),
      updateStatus: vi.fn().mockResolvedValue(updatedShipment),
    });
    const usersClient = createFakeUsersClient({});
    const notificationsClient = createFakeNotificationsClient();
    const service = createShipmentsService(repository, usersClient, notificationsClient);

    const result = await service.rejectShipment(shipment.id, "receiver-id");

    expect(result.status).toBe(ShipmentStatus.REJECTED_BY_RECEIVER);
    expect(repository.updateStatus).toHaveBeenCalledWith(
      shipment.id,
      ShipmentStatus.REJECTED_BY_RECEIVER,
      "receiver-id",
      undefined,
      { receiverRedesignationDeadline: expect.any(Date) }
    );
  });

  it("falla con 409 si la deadline de confirmación del receptor ya expiró al rechazar (MOVO-130 AC5)", async () => {
    const expiredDeadline = new Date(Date.now() - 60_000);
    const shipment = fakeShipment({
      senderId: "sender-id",
      receiverId: "receiver-id",
      receiverConfirmationDeadline: expiredDeadline,
    });
    const repository = fakeRepository({
      findById: vi.fn().mockResolvedValue(shipment),
    });
    const service = createShipmentsService(repository, createFakeUsersClient({}));

    await expect(service.rejectShipment(shipment.id, "receiver-id")).rejects.toMatchObject({
      statusCode: 409,
      code: "SHIPMENT_RECEIVER_CONFIRMATION_EXPIRED",
    });
    expect(repository.updateStatus).not.toHaveBeenCalled();
  });

  it("si el envío ya no está en awaiting_receiver_confirmation al rechazar, no lanza error de expiración aunque la deadline haya vencido", async () => {
    const expiredDeadline = new Date(Date.now() - 60_000);
    const shipment = fakeShipment({
      senderId: "sender-id",
      receiverId: "receiver-id",
      status: ShipmentStatus.PUBLISHED,
      receiverConfirmationDeadline: expiredDeadline,
    });
    const repository = fakeRepository({
      findById: vi.fn().mockResolvedValue(shipment),
      updateStatus: vi.fn().mockRejectedValue(new Error("Transición inválida")),
    });
    const service = createShipmentsService(repository, createFakeUsersClient({}));

    await expect(service.rejectShipment(shipment.id, "receiver-id")).rejects.toThrow("Transición inválida");
    expect(repository.updateStatus).toHaveBeenCalledWith(
      shipment.id,
      ShipmentStatus.REJECTED_BY_RECEIVER,
      "receiver-id",
      undefined,
      { receiverRedesignationDeadline: expect.any(Date) }
    );
  });

  it("el emisor recibe 403 al intentar rechazar", async () => {
    const shipment = fakeShipment({ senderId: "sender-id", receiverId: "receiver-id" });
    const repository = fakeRepository({ findById: vi.fn().mockResolvedValue(shipment) });
    const service = createShipmentsService(repository, createFakeUsersClient({}));

    await expect(service.rejectShipment(shipment.id, "sender-id")).rejects.toMatchObject({
      statusCode: 403,
      code: "AUTH_FORBIDDEN",
    });
    expect(repository.updateStatus).not.toHaveBeenCalled();
  });

  it("un admin recibe 403 al intentar rechazar", async () => {
    const shipment = fakeShipment({ senderId: "sender-id", receiverId: "receiver-id" });
    const repository = fakeRepository({ findById: vi.fn().mockResolvedValue(shipment) });
    const service = createShipmentsService(repository, createFakeUsersClient({}));

    await expect(service.rejectShipment(shipment.id, "admin-id")).rejects.toMatchObject({
      statusCode: 403,
      code: "AUTH_FORBIDDEN",
    });
    expect(repository.updateStatus).not.toHaveBeenCalled();
  });

  it("un tercero recibe 403 al intentar rechazar", async () => {
    const shipment = fakeShipment({ senderId: "sender-id", receiverId: "receiver-id" });
    const repository = fakeRepository({ findById: vi.fn().mockResolvedValue(shipment) });
    const service = createShipmentsService(repository, createFakeUsersClient({}));

    await expect(service.rejectShipment(shipment.id, "stranger-id")).rejects.toMatchObject({
      statusCode: 403,
      code: "AUTH_FORBIDDEN",
    });
    expect(repository.updateStatus).not.toHaveBeenCalled();
  });

  it("responde 404 si el envío no existe al rechazar", async () => {
    const repository = fakeRepository({ findById: vi.fn().mockResolvedValue(null) });
    const service = createShipmentsService(repository, createFakeUsersClient({}));

    await expect(service.rejectShipment("unknown-id", "receiver-id")).rejects.toMatchObject({
      statusCode: 404,
      code: "NOT_FOUND",
    });
    expect(repository.updateStatus).not.toHaveBeenCalled();
  });

  it("si la notificación push falla, el rechazo se completa igual (best-effort)", async () => {
    const shipment = fakeShipment({ senderId: "sender-id", receiverId: "receiver-id" });
    const updatedShipment = fakeShipment({ ...shipment, status: ShipmentStatus.REJECTED_BY_RECEIVER });
    const repository = fakeRepository({
      findById: vi.fn().mockResolvedValue(shipment),
      updateStatus: vi.fn().mockResolvedValue(updatedShipment),
    });
    const usersClient = createFakeUsersClient({});
    const notificationsClient = createFakeNotificationsClient({
      sendPush: vi.fn().mockRejectedValue(new Error("Push service down")),
    });
    const service = createShipmentsService(repository, usersClient, notificationsClient);

    const result = await service.rejectShipment(shipment.id, "receiver-id");
    expect(result.status).toBe(ShipmentStatus.REJECTED_BY_RECEIVER);
    expect(repository.updateStatus).toHaveBeenCalledWith(
      shipment.id,
      ShipmentStatus.REJECTED_BY_RECEIVER,
      "receiver-id",
      undefined,
      { receiverRedesignationDeadline: expect.any(Date) }
    );
  });
});

describe("shipments.service — expireOverdueShipments (MOVO-130)", () => {
  it("cancela los envíos vencidos con actorId null y envía push notification al emisor", async () => {
    const expired1 = fakeShipment({ id: "s-1", senderId: "sender-1", receiverId: "receiver-1" });
    const expired2 = fakeShipment({ id: "s-2", senderId: "sender-2", receiverId: "receiver-2" });
    const repository = fakeRepository({
      findExpiredAwaitingConfirmation: vi.fn().mockResolvedValue([expired1, expired2]),
      updateStatus: vi.fn().mockResolvedValue(fakeShipment()),
    });
    const usersClient = createFakeUsersClient({
      "receiver-1": fakePublicProfile({ id: "receiver-1", fullName: "Ana García" }),
      "receiver-2": fakePublicProfile({ id: "receiver-2", fullName: "Bruno Díaz" }),
    });
    const notificationsClient = createFakeNotificationsClient();
    const service = createShipmentsService(repository, usersClient, notificationsClient);

    const result = await service.expireOverdueShipments(50);

    expect(result.expiredCount).toBe(2);
    expect(result.errorsCount).toBe(0);
    expect(repository.findExpiredAwaitingConfirmation).toHaveBeenCalledWith(expect.any(Date), 50);
    expect(repository.updateStatus).toHaveBeenCalledWith(
      "s-1",
      ShipmentStatus.CANCELLED,
      null,
      "El receptor no confirmó dentro del plazo"
    );
    expect(repository.updateStatus).toHaveBeenCalledWith(
      "s-2",
      ShipmentStatus.CANCELLED,
      null,
      "El receptor no confirmó dentro del plazo"
    );
    await vi.waitFor(() => {
      expect(notificationsClient.sendPush).toHaveBeenCalledWith({
        userId: "sender-1",
        title: "Envío cancelado",
        body: "Tu envío se canceló: Ana García no lo confirmó a tiempo",
        category: "shipments",
        data: { shipmentId: "s-1", type: "shipment_cancelled" },
      });
      expect(notificationsClient.sendPush).toHaveBeenCalledWith({
        userId: "sender-2",
        title: "Envío cancelado",
        body: "Tu envío se canceló: Bruno Díaz no lo confirmó a tiempo",
        category: "shipments",
        data: { shipmentId: "s-2", type: "shipment_cancelled" },
      });
    });
  });

  it("continúa cancelando el lote si falla la notificación push (best-effort)", async () => {
    const expired1 = fakeShipment({ id: "s-1", senderId: "sender-1", receiverId: "receiver-1" });
    const expired2 = fakeShipment({ id: "s-2", senderId: "sender-2", receiverId: "receiver-2" });
    const repository = fakeRepository({
      findExpiredAwaitingConfirmation: vi.fn().mockResolvedValue([expired1, expired2]),
      updateStatus: vi.fn().mockResolvedValue(fakeShipment()),
    });
    const usersClient = createFakeUsersClient({
      "receiver-1": fakePublicProfile({ id: "receiver-1", fullName: "Ana García" }),
      "receiver-2": fakePublicProfile({ id: "receiver-2", fullName: "Bruno Díaz" }),
    });
    const notificationsClient = createFakeNotificationsClient({
      sendPush: vi.fn().mockRejectedValueOnce(new Error("Push error")).mockResolvedValueOnce(undefined),
    });
    const service = createShipmentsService(repository, usersClient, notificationsClient);

    const result = await service.expireOverdueShipments();

    expect(result.expiredCount).toBe(2);
    expect(result.errorsCount).toBe(0);
    expect(repository.updateStatus).toHaveBeenCalledTimes(2);
  });

  it("continúa cancelando el resto del lote si la actualización de un envío falla", async () => {
    const expired1 = fakeShipment({ id: "s-1" });
    const expired2 = fakeShipment({ id: "s-2" });
    const repository = fakeRepository({
      findExpiredAwaitingConfirmation: vi.fn().mockResolvedValue([expired1, expired2]),
      updateStatus: vi
        .fn()
        .mockRejectedValueOnce(new Error("DB error"))
        .mockResolvedValueOnce(fakeShipment()),
    });
    const service = createShipmentsService(repository, createFakeUsersClient({}));

    const result = await service.expireOverdueShipments();

    expect(result.expiredCount).toBe(1);
    expect(result.errorsCount).toBe(1);
    expect(repository.updateStatus).toHaveBeenCalledTimes(2);
  });
});

describe("shipments.service — expireOverduePublishedShipments (corrección de bug reportado, sin ticket propio)", () => {
  it("cancela los envíos published con la ventana de retiro vencida y notifica al emisor", async () => {
    const now = new Date("2026-09-03T12:00:00.000Z");
    vi.useFakeTimers();
    vi.setSystemTime(now);

    const expired = fakeShipment({
      id: "s-1",
      senderId: "sender-1",
      status: ShipmentStatus.PUBLISHED,
      pickupDate: new Date("2026-08-30T00:00:00.000Z"),
      pickupTimeWindowEnd: new Date("1970-01-01T22:00:00.000Z"),
    });
    const repository = fakeRepository({
      findPotentiallyExpiredPublished: vi.fn().mockResolvedValue([expired]),
      updateStatus: vi.fn().mockResolvedValue(fakeShipment()),
    });
    const notificationsClient = createFakeNotificationsClient();
    const service = createShipmentsService(repository, createFakeUsersClient({}), notificationsClient);

    const result = await service.expireOverduePublishedShipments(50);

    expect(result.expiredCount).toBe(1);
    expect(result.errorsCount).toBe(0);
    expect(repository.findPotentiallyExpiredPublished).toHaveBeenCalledWith(50);
    expect(repository.updateStatus).toHaveBeenCalledWith(
      "s-1",
      ShipmentStatus.CANCELLED,
      null,
      "Nadie retiró el paquete dentro de la ventana de retiro publicada"
    );
    await vi.waitFor(() => {
      expect(notificationsClient.sendPush).toHaveBeenCalledWith({
        userId: "sender-1",
        title: "Envío cancelado",
        body: "Tu envío se canceló: ningún transportista lo retiró dentro de la ventana publicada",
        category: "shipments",
        data: { shipmentId: "s-1", type: "shipment_cancelled" },
      });
    });

    vi.useRealTimers();
  });

  it("ignora sin contarlo como error un candidato del batch que todavía no venció", async () => {
    const now = new Date("2026-09-03T12:00:00.000Z");
    vi.useFakeTimers();
    vi.setSystemTime(now);

    const stillValid = fakeShipment({
      id: "s-vigente",
      status: ShipmentStatus.PUBLISHED,
      pickupDate: new Date("2026-09-10T00:00:00.000Z"),
      pickupTimeWindowEnd: new Date("1970-01-01T12:00:00.000Z"),
    });
    const repository = fakeRepository({
      findPotentiallyExpiredPublished: vi.fn().mockResolvedValue([stillValid]),
      updateStatus: vi.fn().mockResolvedValue(fakeShipment()),
    });
    const service = createShipmentsService(repository, createFakeUsersClient({}));

    const result = await service.expireOverduePublishedShipments();

    expect(result.expiredCount).toBe(0);
    expect(result.errorsCount).toBe(0);
    expect(repository.updateStatus).not.toHaveBeenCalled();

    vi.useRealTimers();
  });

  it("continúa cancelando el resto del lote si falla uno solo", async () => {
    const now = new Date("2026-09-03T12:00:00.000Z");
    vi.useFakeTimers();
    vi.setSystemTime(now);

    const expired1 = fakeShipment({
      id: "s-1",
      status: ShipmentStatus.PUBLISHED,
      pickupDate: new Date("2026-08-30T00:00:00.000Z"),
      pickupTimeWindowEnd: new Date("1970-01-01T22:00:00.000Z"),
    });
    const expired2 = fakeShipment({
      id: "s-2",
      status: ShipmentStatus.PUBLISHED,
      pickupDate: new Date("2026-08-31T00:00:00.000Z"),
      pickupTimeWindowEnd: new Date("1970-01-01T22:00:00.000Z"),
    });
    const repository = fakeRepository({
      findPotentiallyExpiredPublished: vi.fn().mockResolvedValue([expired1, expired2]),
      updateStatus: vi.fn().mockRejectedValueOnce(new Error("DB error")).mockResolvedValueOnce(fakeShipment()),
    });
    const service = createShipmentsService(repository, createFakeUsersClient({}));

    const result = await service.expireOverduePublishedShipments();

    expect(result.expiredCount).toBe(1);
    expect(result.errorsCount).toBe(1);
    expect(repository.updateStatus).toHaveBeenCalledTimes(2);

    vi.useRealTimers();
  });
});

describe("shipments.service — cancelShipment (MOVO-29/MOVO-108)", () => {
  it("responde 404 si el envío no existe", async () => {
    const repository = fakeRepository({ findById: vi.fn().mockResolvedValue(null) });
    const service = createTestShipmentsService(repository, createFakeUsersClient({}));

    await expect(service.cancelShipment("unknown-id", "sender-id")).rejects.toMatchObject({
      statusCode: 404,
      code: "NOT_FOUND",
    });
    expect(repository.updateStatus).not.toHaveBeenCalled();
  });

  it("rechaza con 403 a quien no sea el emisor (ni el receptor ni un tercero)", async () => {
    const shipment = fakeShipment({ senderId: "sender-id", receiverId: "receiver-id", status: ShipmentStatus.PUBLISHED });
    const repository = fakeRepository({ findById: vi.fn().mockResolvedValue(shipment) });
    const service = createTestShipmentsService(repository, createFakeUsersClient({}));

    await expect(service.cancelShipment(shipment.id, "receiver-id")).rejects.toMatchObject({
      statusCode: 403,
      code: "AUTH_FORBIDDEN",
    });
    expect(repository.updateStatus).not.toHaveBeenCalled();
  });

  it("MOVO-307: desde assigned con menos de 12 h, un monto confirmado distinto es 409 CANCELLATION_PENALTY_MISMATCH", async () => {
    // Retiro en 1 h (reloj argentino anclado a UTC, como las columnas @db.Date/@db.Time).
    const wallStart = new Date(Date.now() + 60 * 60 * 1000 - 3 * 60 * 60 * 1000);
    const shipment = fakeShipment({
      senderId: "sender-id",
      status: ShipmentStatus.ASSIGNED,
      agreedPriceArs: 1000,
      pickupDate: new Date(Date.UTC(wallStart.getUTCFullYear(), wallStart.getUTCMonth(), wallStart.getUTCDate())),
      pickupTimeWindowStart: new Date(Date.UTC(1970, 0, 1, wallStart.getUTCHours(), wallStart.getUTCMinutes())),
      pickupTimeWindowEnd: new Date(Date.UTC(1970, 0, 1, 23, 59, 59)),
    });
    const repository = fakeRepository({ findById: vi.fn().mockResolvedValue(shipment) });
    const service = createTestShipmentsService(repository, createFakeUsersClient({}));

    await expect(service.cancelShipment(shipment.id, "sender-id", undefined, 100)).rejects.toMatchObject({
      statusCode: 409,
      code: "CANCELLATION_PENALTY_MISMATCH",
      details: { penaltyArs: 250 },
    });
    expect(repository.updateStatus).not.toHaveBeenCalled();
  });

  it("cancela desde awaiting_receiver_confirmation sin consultar ofertas (no puede tener ninguna)", async () => {
    const shipment = fakeShipment({ senderId: "sender-id", status: ShipmentStatus.AWAITING_RECEIVER_CONFIRMATION });
    const cancelled = { ...shipment, status: ShipmentStatus.CANCELLED };
    const repository = fakeRepository({
      findById: vi.fn().mockResolvedValue(shipment),
      updateStatus: vi.fn().mockResolvedValue(cancelled),
    });
    const offerRepository = createFakeOfferRepository();
    const service = createTestShipmentsService(repository, createFakeUsersClient({}), offerRepository);

    await expect(service.cancelShipment(shipment.id, "sender-id", "me equivoqué")).resolves.toBe(cancelled);

    expect(repository.updateStatus).toHaveBeenCalledWith(
      shipment.id,
      ShipmentStatus.CANCELLED,
      "sender-id",
      "me equivoqué",
      { expectedFrom: ShipmentStatus.AWAITING_RECEIVER_CONFIRMATION }
    );
    expect(offerRepository.listByShipment).not.toHaveBeenCalled();
  });

  it.each([ShipmentStatus.PUBLISHED, ShipmentStatus.ASSIGNMENT_PENDING])(
    "cancelar desde %s notifica solo a los transportistas con oferta pending (AC7)",
    async (status) => {
      const shipment = fakeShipment({ id: "shipment-1", senderId: "sender-id", status });
      const cancelled = { ...shipment, status: ShipmentStatus.CANCELLED };
      const repository = fakeRepository({
        findById: vi.fn().mockResolvedValue(shipment),
        updateStatus: vi.fn().mockResolvedValue(cancelled),
      });
      const offers = [
        fakeOffer({ id: "offer-pending-1", shipmentId: shipment.id, carrierId: "carrier-1", status: OfferStatus.PENDING }),
        fakeOffer({ id: "offer-pending-2", shipmentId: shipment.id, carrierId: "carrier-2", status: OfferStatus.PENDING }),
        fakeOffer({ id: "offer-rejected", shipmentId: shipment.id, carrierId: "carrier-3", status: OfferStatus.REJECTED }),
      ];
      const offerRepository = createFakeOfferRepository({ listByShipment: vi.fn().mockResolvedValue(offers) });
      const notificationsClient = createFakeNotificationsClient();
      const service = createTestShipmentsService(
        repository,
        createFakeUsersClient({}),
        offerRepository,
        notificationsClient
      );

      await service.cancelShipment(shipment.id, "sender-id");

      expect(offerRepository.listByShipment).toHaveBeenCalledWith(shipment.id);
      expect(notificationsClient.sendPush).toHaveBeenCalledTimes(2);
      expect(notificationsClient.sendPush).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: "carrier-1",
          data: { type: "offer_voided", shipmentId: shipment.id, offerId: "offer-pending-1" },
        })
      );
      expect(notificationsClient.sendPush).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: "carrier-2",
          data: { type: "offer_voided", shipmentId: shipment.id, offerId: "offer-pending-2" },
        })
      );
      expect(notificationsClient.sendPush).not.toHaveBeenCalledWith(expect.objectContaining({ userId: "carrier-3" }));
    }
  );

  it("un fallo del cliente de notificaciones no bloquea la cancelación", async () => {
    const shipment = fakeShipment({ senderId: "sender-id", status: ShipmentStatus.PUBLISHED });
    const cancelled = { ...shipment, status: ShipmentStatus.CANCELLED };
    const repository = fakeRepository({
      findById: vi.fn().mockResolvedValue(shipment),
      updateStatus: vi.fn().mockResolvedValue(cancelled),
    });
    const offerRepository = createFakeOfferRepository({
      listByShipment: vi
        .fn()
        .mockResolvedValue([fakeOffer({ shipmentId: shipment.id, carrierId: "carrier-1", status: OfferStatus.PENDING })]),
    });
    const notificationsClient = createFakeNotificationsClient({
      sendPush: vi.fn().mockRejectedValue(new Error("svc-users caído")),
    });
    const service = createTestShipmentsService(
      repository,
      createFakeUsersClient({}),
      offerRepository,
      notificationsClient
    );

    await expect(service.cancelShipment(shipment.id, "sender-id")).resolves.toBe(cancelled);
  });
});

describe("shipments.service — createOfferForShipment (MOVO-187/PR #150)", () => {
  it("un getCarrierReputationScore/getSenderReputationScore que rechaza no bloquea la creación de la oferta (AC3)", async () => {
    const shipment = fakeShipment({
      id: "shipment-id",
      senderId: "sender-id",
      status: ShipmentStatus.PUBLISHED,
    });
    const repository = fakeRepository({ findById: vi.fn().mockResolvedValue(shipment) });
    const usersClient = createFakeUsersClient({
      "carrier-id": fakePublicProfile({ id: "carrier-id", fullName: "Transportista", isVerified: true }),
      "sender-id": fakePublicProfile({ id: "sender-id", fullName: "Emisor", isVerified: true }),
    });
    const offerRepository = createFakeOfferRepository({
      create: vi.fn().mockResolvedValue(
        fakeOffer({
          shipmentId: shipment.id,
          carrierId: "carrier-id",
          priceOffered: 5750,
          carrierRatingAtOffer: null,
          senderRatingAtOffer: null,
        })
      ),
    });
    const service = createShipmentsService(repository, usersClient, undefined, undefined, {
      offerRepository,
      paymentsClient: createFakePaymentsClient(),
      getCarrierReputationScore: vi.fn().mockRejectedValue(new Error("DB caída")),
      getSenderReputationScore: vi.fn().mockRejectedValue(new Error("DB caída")),
    });

    const result = await service.createOfferForShipment({
      shipmentId: shipment.id,
      carrierId: "carrier-id",
      callerRoles: [UserRole.CARRIER],
      priceNetArs: 5000,
      offeredDate: "2030-01-01",
    });

    expect(result.carrierRatingAtOffer).toBeNull();
    expect(result.senderRatingAtOffer).toBeNull();
    expect(offerRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({ carrierRatingAtOffer: null, senderRatingAtOffer: null })
    );
  });
});
