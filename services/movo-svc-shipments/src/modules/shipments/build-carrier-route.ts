import { CarrierRoute, RouteStopInput } from "@movo/shared";
import { FastifyBaseLogger } from "fastify";
import { PricingLogisticsClient } from "../../adapters/pricing-logistics-client";
import {
  buildDegradedRoute,
  buildEmptyRoute,
  mapOptimizedRoute,
} from "../../domain/carrier-route";
import {
  CarrierRoutePolylineGetOptions,
  CarrierRoutePolylineOrigin,
  CarrierRoutePolylineStore,
} from "./carrier-route-polyline-store";

export interface BuildCarrierRouteDeps {
  pricingLogisticsClient?: Pick<PricingLogisticsClient, "optimizeRoute">;
  routePolylineStore?: CarrierRoutePolylineStore;
  logger?: Pick<FastifyBaseLogger, "warn">;
}

/**
 * Ruta del transportista desde `origin` por `stops`: orden del optimizador VRPTW (o el heurístico si
 * falla, MOVO-206 AC6) y camino por calles en ese orden (MOVO-346). La comparten "Mi ruta"
 * (`getMyRoute`, origen = GPS) y la preview del viaje sin iniciar (MOVO-366, origen = el del viaje):
 * como la línea se cachea por transportista y orden de paradas, las dos reusan la misma mientras el
 * orden no cambie.
 */
export async function buildCarrierRoute(
  deps: BuildCarrierRouteDeps,
  carrierId: string,
  origin: CarrierRoutePolylineOrigin,
  stops: RouteStopInput[],
  departureTime: Date,
  polylineOptions?: CarrierRoutePolylineGetOptions,
): Promise<CarrierRoute> {
  if (stops.length === 0) {
    return buildEmptyRoute();
  }

  let route: CarrierRoute;
  if (!deps.pricingLogisticsClient) {
    deps.logger?.warn(
      { event: "my_route_solver_missing", carrierId },
      "pricingLogisticsClient no inyectado -- retornando ruta degradada",
    );
    route = buildDegradedRoute(stops);
  } else {
    try {
      const result = await deps.pricingLogisticsClient.optimizeRoute({
        carrierLocation: { lat: origin.lat, lng: origin.lng },
        stops,
        // MOVO-346: sin hora de partida, el solver usaba su reloj sin zona.
        departureTime: departureTime.toISOString(),
      });
      route = mapOptimizedRoute(result);
    } catch (err) {
      deps.logger?.warn(
        { err, event: "my_route_solver_failed", carrierId },
        "Fallo al invocar el optimizador de rutas -- aplicando degradación heurística (AC6)",
      );
      route = buildDegradedRoute(stops);
    }
  }

  // MOVO-346: el store nunca tira: si el proveedor falla, `polyline: null` y el mapa cae a las rectas.
  if (!deps.routePolylineStore) return route;
  const polyline = polylineOptions
    ? await deps.routePolylineStore.get(
        carrierId,
        origin,
        route.stops,
        polylineOptions,
      )
    : await deps.routePolylineStore.get(carrierId, origin, route.stops);
  return { ...route, polyline };
}
