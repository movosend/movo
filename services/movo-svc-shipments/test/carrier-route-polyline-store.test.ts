import { describe, it, expect } from "vitest";
import {
  CARRIER_ROUTE_POLYLINE_TIMEOUT_MS,
  createCarrierRoutePolylineStore,
} from "../src/modules/shipments/carrier-route-polyline-store";
import { RouteInput } from "../src/adapters/routes-provider";
import { createFakeRoutesProvider } from "./fake-routes-provider";

// MOVO-346 (punto 14): el camino de "Mi ruta" es accesorio; si el proveedor o Redis fallan, la ruta sale igual.
const route = { polyline: "abc", distanceMeters: 1000, durationSeconds: 60 };
const ORIGIN = { lat: -31.4, lng: -64.2 };
const stop = (shipmentId: string, type: string, lat: number) => ({ shipmentId, type, lat, lng: -64.1 });
const STOPS = [stop("s1", "pickup", -31.41), stop("s1", "delivery", -31.42), stop("s2", "delivery", -31.43)];

function memoryRedis(opts: { failGet?: boolean; failSet?: boolean } = {}) {
  const store = new Map<string, string>();
  return {
    store,
    async get(key: string) {
      if (opts.failGet) throw new Error("redis caído");
      return store.get(key) ?? null;
    },
    async set(key: string, value: string) {
      if (opts.failSet) throw new Error("redis caído");
      store.set(key, value);
      return "OK" as const;
    },
  };
}

describe("carrier-route-polyline-store", () => {
  it("pide la ruta desde el transportista por las paradas en orden, con la última como destino", async () => {
    const calls: RouteInput[] = [];
    const store = createCarrierRoutePolylineStore({
      redis: memoryRedis(),
      provider: "google",
      routesProvider: createFakeRoutesProvider(route, {
        async getRoute(input) {
          calls.push(input);
          return route;
        },
      }),
    });

    expect(await store.get("c1", ORIGIN, STOPS)).toBe("abc");
    expect(calls[0]).toMatchObject({
      origin: ORIGIN,
      destination: { lat: -31.43, lng: -64.1 },
      intermediates: [
        { lat: -31.41, lng: -64.1 },
        { lat: -31.42, lng: -64.1 },
      ],
      timeoutMs: CARRIER_ROUTE_POLYLINE_TIMEOUT_MS,
    });
  });

  it("pasa el rumbo del origen al proveedor, y el rumbo no cambia la clave del cache (MOVO-357)", async () => {
    const calls: RouteInput[] = [];
    const store = createCarrierRoutePolylineStore({
      redis: memoryRedis(),
      provider: "google",
      routesProvider: createFakeRoutesProvider(route, {
        async getRoute(input) {
          calls.push(input);
          return route;
        },
      }),
    });

    expect(await store.get("c1", { ...ORIGIN, heading: 90 }, STOPS)).toBe("abc");
    expect(await store.get("c1", { ...ORIGIN, heading: 180 }, STOPS)).toBe("abc");

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ origin: ORIGIN, originHeading: 90 });
    expect(calls[0]!.origin).not.toHaveProperty("heading");
  });

  it("una línea armada sin rumbo se rearma una sola vez con el primer pedido que trae rumbo (MOVO-357)", async () => {
    const calls: RouteInput[] = [];
    let n = 0;
    const store = createCarrierRoutePolylineStore({
      redis: memoryRedis(),
      provider: "google",
      routesProvider: createFakeRoutesProvider(route, {
        async getRoute(input) {
          calls.push(input);
          n += 1;
          return { ...route, polyline: `linea-${n}` };
        },
      }),
    });
    const moved = { lat: -31.39, lng: -64.21 };

    expect(await store.get("c1", ORIGIN, STOPS)).toBe("linea-1");
    expect(await store.get("c1", ORIGIN, STOPS)).toBe("linea-1");
    expect(await store.get("c1", { ...moved, heading: 90 }, STOPS)).toBe("linea-2");
    expect(await store.get("c1", { ...moved, heading: 270 }, STOPS)).toBe("linea-2");
    expect(await store.get("c1", ORIGIN, STOPS)).toBe("linea-2");

    expect(calls).toHaveLength(2);
    expect(calls[1]).toMatchObject({ origin: moved, originHeading: 90 });
  });

  it("si falla el rearmado con rumbo, sigue la línea que había y no reintenta hasta que venza la falla (MOVO-357)", async () => {
    let n = 0;
    const store = createCarrierRoutePolylineStore({
      redis: memoryRedis(),
      provider: "google",
      routesProvider: createFakeRoutesProvider(route, {
        async getRoute() {
          n += 1;
          if (n > 1) throw new Error("google caído");
          return route;
        },
      }),
    });

    expect(await store.get("c1", ORIGIN, STOPS)).toBe("abc");
    expect(await store.get("c1", { ...ORIGIN, heading: 90 }, STOPS)).toBe("abc");
    expect(await store.get("c1", { ...ORIGIN, heading: 90 }, STOPS)).toBe("abc");
    expect(n).toBe(2);
  });

  it("cachea por orden de paradas: el mismo orden no vuelve a pedir, otro orden sí", async () => {
    let calls = 0;
    const store = createCarrierRoutePolylineStore({
      redis: memoryRedis(),
      provider: "google",
      routesProvider: createFakeRoutesProvider(route, {
        async getRoute() {
          calls++;
          return route;
        },
      }),
    });

    await store.get("c1", ORIGIN, STOPS);
    await store.get("c1", { lat: -31.0, lng: -64.0 }, STOPS);
    expect(calls).toBe(1);

    await store.get("c1", ORIGIN, STOPS.slice(1));
    expect(calls).toBe(2);
  });

  it("si el proveedor falla devuelve null y no reintenta durante el cooldown", async () => {
    let calls = 0;
    const store = createCarrierRoutePolylineStore({
      redis: memoryRedis(),
      provider: "google",
      routesProvider: createFakeRoutesProvider(route, {
        async getRoute() {
          calls++;
          throw new Error("quota");
        },
      }),
    });

    expect(await store.get("c1", ORIGIN, STOPS)).toBeNull();
    expect(await store.get("c1", ORIGIN, STOPS)).toBeNull();
    expect(calls).toBe(1);
  });

  it("con Redis caído pide al proveedor y devuelve el camino igual", async () => {
    const store = createCarrierRoutePolylineStore({
      redis: memoryRedis({ failGet: true, failSet: true }),
      provider: "google",
      routesProvider: createFakeRoutesProvider(route),
    });

    expect(await store.get("c1", ORIGIN, STOPS)).toBe("abc");
  });

  it("sin paradas no pide nada", async () => {
    const store = createCarrierRoutePolylineStore({
      redis: memoryRedis(),
      provider: "google",
      routesProvider: createFakeRoutesProvider(route, {
        async getRoute() {
          throw new Error("no debería llamarse");
        },
      }),
    });

    expect(await store.get("c1", ORIGIN, [])).toBeNull();
  });

  describe("origen de la línea (MOVO-366, review de la #358)", () => {
    // ~3 km al norte del origen.
    const FAR = { lat: -31.373, lng: -64.2 };

    function counting() {
      const origins: Array<{ lat: number; lng: number }> = [];
      const store = createCarrierRoutePolylineStore({
        redis: memoryRedis(),
        provider: "google",
        routesProvider: createFakeRoutesProvider(route, {
          async getRoute(input) {
            origins.push(input.origin);
            return { ...route, polyline: `from:${input.origin.lat}` };
          },
        }),
      });
      return { store, origins };
    }

    it("sin la opción, reusa la línea aunque se haya armado desde otro punto (\"Mi ruta\" la recorta)", async () => {
      const { store, origins } = counting();
      await store.get("c1", FAR, STOPS);

      expect(await store.get("c1", ORIGIN, STOPS)).toBe(`from:${FAR.lat}`);
      expect(origins).toHaveLength(1);
    });

    it("con maxOriginDriftMeters, rearma desde el origen pedido si la guardada salió de lejos", async () => {
      const { store, origins } = counting();
      await store.get("c1", FAR, STOPS);

      expect(await store.get("c1", ORIGIN, STOPS, { maxOriginDriftMeters: 200 })).toBe(`from:${ORIGIN.lat}`);
      expect(origins).toEqual([FAR, ORIGIN]);
    });

    it("con maxOriginDriftMeters, reusa la guardada si salió cerca", async () => {
      const { store, origins } = counting();
      await store.get("c1", ORIGIN, STOPS);

      expect(await store.get("c1", { lat: ORIGIN.lat + 0.0005, lng: ORIGIN.lng }, STOPS, { maxOriginDriftMeters: 200 })).toBe(
        `from:${ORIGIN.lat}`,
      );
      expect(origins).toHaveLength(1);
    });

    it("con maxOriginDriftMeters, si el proveedor falla al rearmar, no devuelve la línea de otro punto", async () => {
      const redis = memoryRedis();
      let fail = false;
      const store = createCarrierRoutePolylineStore({
        redis,
        provider: "google",
        routesProvider: createFakeRoutesProvider(route, {
          async getRoute() {
            if (fail) throw new Error("google caído");
            return route;
          },
        }),
      });
      await store.get("c1", FAR, STOPS);
      fail = true;

      expect(await store.get("c1", ORIGIN, STOPS, { maxOriginDriftMeters: 200 })).toBeNull();
    });
  });
});
