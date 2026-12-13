import { act, render } from "@testing-library/react-native";
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { spy } = require("./mocks/react-native-maps-spy") as {
  spy: { fit: jest.Mock; tracks: Array<boolean | undefined>; polylines: Array<Array<{ latitude: number; longitude: number }>> };
};
import type { CarrierRoute } from "@movo/shared/dist/types/routing";
import { TripDetailMap } from "../components/trips/trip-detail-map";
import { TripStatus, type TripWithAcceptedPackages } from "../src/api/trips-client";
import { ShipmentStatus } from "@movo/shared/dist/types/shipment";
import { formatRouteDistanceKm } from "../src/lib/shipment-format";
import { formatDurationSeconds } from "../src/lib/time-format";

jest.mock("react-native-maps", () => require("./mocks/react-native-maps-spy"));

const mockShipmentRoute = jest.fn((_origin: unknown, _destination: unknown) => ({ data: undefined, isError: true }));
jest.mock("../src/hooks/use-shipments", () => ({
  useShipmentRoute: (origin: unknown, destination: unknown) => mockShipmentRoute(origin, destination),
}));

let mockPlanned: { data: CarrierRoute | undefined; isError: boolean } = { data: undefined, isError: true };
const mockPlannedRoute = jest.fn((_trip: unknown, _enabled: boolean) => mockPlanned);
jest.mock("../src/hooks/use-trips", () => ({
  useTripPlannedRoute: (trip: unknown, enabled: boolean) => mockPlannedRoute(trip, enabled),
}));

const BASE: TripWithAcceptedPackages = {
  id: "trip-1",
  carrierId: "c-1",
  originAddress: "Córdoba",
  originLat: -31.4,
  originLng: -64.18,
  destinationAddress: "Villa María",
  destinationLat: -32.4,
  destinationLng: -63.24,
  departureAt: "2026-10-12T12:00:00.000Z",
  vehicleType: "Fiat Cronos",
  status: TripStatus.DECLARED,
  cancelledAt: null,
  createdAt: "2026-10-01T00:00:00.000Z",
  updatedAt: "2026-10-01T00:00:00.000Z",
  hasAcceptedPackages: false,
  acceptedPackagesCount: 0,
  executablePackagesCount: 0,
  packages: [],
} as unknown as TripWithAcceptedPackages;

const PKG = {
  shipmentId: "ship-1",
  pickupLat: -31.5,
  pickupLng: -64.1,
  deliveryLat: -32.1,
  deliveryLng: -63.5,
} as unknown as NonNullable<TripWithAcceptedPackages["packages"]>[number];

describe("TripDetailMap (review PR #225)", () => {
  beforeEach(() => {
    spy.fit.mockClear();
    spy.tracks.length = 0;
  });

  it("los marcadores de origen y destino también dejan de trackear cambios de vista", async () => {
    jest.useFakeTimers();
    try {
      const { rerender } = await render(<TripDetailMap trip={BASE} />);
      expect(spy.tracks.slice(0, 2)).toEqual([true, true]);

      await act(async () => {
        jest.advanceTimersByTime(700);
      });
      spy.tracks.length = 0;
      await rerender(<TripDetailMap trip={BASE} />);
      expect(spy.tracks).toEqual([false, false]);
    } finally {
      jest.useRealTimers();
    }
  });

  it("se re-encuadra cuando un refetch trae paquetes nuevos, y no si los puntos no cambian", async () => {
    const { rerender } = await render(<TripDetailMap trip={BASE} />);
    expect(spy.fit).toHaveBeenCalledTimes(1); // onMapReady

    await rerender(<TripDetailMap trip={{ ...BASE }} />); // mismo contenido, objeto nuevo
    expect(spy.fit).toHaveBeenCalledTimes(1);

    await rerender(<TripDetailMap trip={{ ...BASE, packages: [PKG] }} />);
    expect(spy.fit).toHaveBeenCalledTimes(2);
    expect(spy.fit.mock.calls[1][0]).toHaveLength(4);
  });
});

describe("TripDetailMap: preview del recorrido (MOVO-366)", () => {
  const TRIP = { ...BASE, packages: [PKG, { ...PKG, shipmentId: "ship-2" }] } as TripWithAcceptedPackages;
  const PLANNED: CarrierRoute = {
    stops: [
      { stopOrder: 1, shipmentId: "ship-1", type: "pickup", lat: -31.5, lng: -64.1, estimatedArrivalMinutes: 10, outsideTimeWindow: false },
      { stopOrder: 2, shipmentId: "ship-2", type: "pickup", lat: -31.6, lng: -64.0, estimatedArrivalMinutes: 20, outsideTimeWindow: false },
      { stopOrder: 3, shipmentId: "ship-2", type: "delivery", lat: -32.0, lng: -63.6, estimatedArrivalMinutes: 50, outsideTimeWindow: false },
      { stopOrder: 4, shipmentId: "ship-1", type: "delivery", lat: -32.1, lng: -63.5, estimatedArrivalMinutes: 60, outsideTimeWindow: false },
    ],
    totalDistanceKm: 12.5,
    totalDurationMinutes: 40,
    optimized: true,
    disclaimer: null,
    // Ejemplo del algoritmo de Google: (38.5,-120.2) (40.7,-120.95) (43.252,-126.453).
    polyline: "_p~iF~ps|U_ulLnnqC_mqNvxq`@",
  };

  beforeEach(() => {
    spy.polylines.length = 0;
    mockShipmentRoute.mockClear();
    mockPlannedRoute.mockClear();
  });

  it("con el viaje declared y paquetes, dibuja las paradas en orden, la línea del recorrido y sus km/min", async () => {
    mockPlanned = { data: PLANNED, isError: false };
    const { getByTestId, queryByTestId } = await render(<TripDetailMap testID="m" trip={TRIP} />);

    expect(mockPlannedRoute).toHaveBeenCalledWith(TRIP, true);
    for (const order of [1, 2, 3, 4]) expect(getByTestId(`m-stop-${order}`)).toBeTruthy();
    expect(queryByTestId("m-stop-5")).toBeNull();
    expect(spy.polylines[0]).toEqual([
      { latitude: 38.5, longitude: -120.2 },
      { latitude: 40.7, longitude: -120.95 },
      { latitude: 43.252, longitude: -126.453 },
    ]);
    expect(getByTestId("m-distance").props.children).toBe(
      `${formatRouteDistanceKm(12500)} · ${formatDurationSeconds(2400)}`,
    );
    // Con la preview no se pide la ruta origen → destino.
    expect(mockShipmentRoute).toHaveBeenLastCalledWith(null, null);
  });

  it("sin camino por calles, une el origen y las paradas en orden con rectas", async () => {
    mockPlanned = { data: { ...PLANNED, polyline: null }, isError: false };
    await render(<TripDetailMap trip={TRIP} />);

    expect(spy.polylines[0]).toEqual([
      { latitude: BASE.originLat, longitude: BASE.originLng },
      ...PLANNED.stops.map((s) => ({ latitude: s.lat, longitude: s.lng })),
    ]);
  });

  it("si la preview falla, vuelve a la línea origen → destino con los marcadores por paquete", async () => {
    mockPlanned = { data: undefined, isError: true };
    const { queryByTestId } = await render(<TripDetailMap testID="m" trip={TRIP} />);

    expect(queryByTestId("m-stop-1")).toBeNull();
    expect(mockShipmentRoute).toHaveBeenLastCalledWith(
      { lat: BASE.originLat, lng: BASE.originLng },
      { lat: BASE.destinationLat, lng: BASE.destinationLng },
    );
  });

  it("con estados mezclados, el paquete sin paradas queda atenuado y el mapa avisa que no entra en el recorrido", async () => {
    const pending = { ...PKG, shipmentId: "ship-3", status: ShipmentStatus.ASSIGNMENT_PENDING } as typeof PKG;
    const mixed = { ...TRIP, packages: [...(TRIP.packages ?? []), pending] } as TripWithAcceptedPackages;
    mockPlanned = { data: PLANNED, isError: false };
    const { getByTestId } = await render(<TripDetailMap testID="m" trip={mixed} />);

    expect(getByTestId("m-stop-1")).toBeTruthy();
    expect(getByTestId("m-pending-ship-3")).toBeTruthy();
    expect(getByTestId("m-distance").props.children).toBe(`${formatRouteDistanceKm(12500)} · ${formatDurationSeconds(2400)}`);
    expect(getByTestId("m-pending-note").props.children).toBe("1 paquete todavía no entra en el recorrido");
  });

  it("con el orden por defecto (optimizador caído) avisa que es aproximado en vez de mostrar 0 km", async () => {
    mockPlanned = {
      data: { ...PLANNED, optimized: false, totalDistanceKm: 0, totalDurationMinutes: 0 },
      isError: false,
    };
    const { getByTestId } = await render(<TripDetailMap testID="m" trip={TRIP} />);

    expect(getByTestId("m-stop-1")).toBeTruthy();
    expect(getByTestId("m-distance").props.children).toBe("Orden aproximado");
  });

  it("no pide la preview de un viaje sin paquetes ni de uno en curso", async () => {
    mockPlanned = { data: undefined, isError: false };
    await render(<TripDetailMap trip={BASE} />);
    expect(mockPlannedRoute).toHaveBeenLastCalledWith(BASE, false);

    const active = { ...TRIP, status: TripStatus.ACTIVE } as TripWithAcceptedPackages;
    await render(<TripDetailMap trip={active} />);
    expect(mockPlannedRoute).toHaveBeenLastCalledWith(active, false);
  });
});
