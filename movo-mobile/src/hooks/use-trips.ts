import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  tripsClient,
  type Trip,
  type TripListScope,
  type TripWithAcceptedPackages,
  type CreateTripInput,
  type UpdateTripInput,
} from "../api/trips-client";
import { markTripAsSeen } from "../lib/seen-trips";

export const TRIPS_LIST_QUERY_KEY = ["trips", "mine", "list"];

/**
 * "Mis viajes" (MOVO-162): una sola página con `limit` generoso en vez de scroll
 * infinito (mismo criterio de simplicidad que `useAddresses` — el AC no pide
 * paginación y el volumen esperado de viajes de un transportista no la justifica).
 *
 * `enabled` (MOVO-163): `useActiveTripMatchAlert` monta este hook globalmente para
 * cualquier usuario autenticado, no solo transportistas — sin gate, un emisor o un
 * transportista sin KYC dispara igual `GET /trips`, condenado a un 403
 * `CARRIER_NOT_VERIFIED` (`assertVerifiedCarrier`). `retry: false` porque ese 403 es
 * un estado esperado, no una falla transitoria — sin esto, el default de 3 reintentos
 * de TanStack Query dispara la misma request 3 veces por sesión para la mayoría de
 * los usuarios, para una feature que nunca les aplica.
 */
export function useMyTrips(scope: TripListScope = "upcoming", enabled = true) {
  return useQuery({
    // MOVO-262: una query key por tab; las invalidaciones por prefijo (`TRIPS_LIST_QUERY_KEY`)
    // alcanzan a las dos.
    queryKey: [...TRIPS_LIST_QUERY_KEY, scope],
    queryFn: () => tripsClient.list({ page: 1, limit: 50, scope }),
    enabled,
    retry: false,
  });
}

const TRIPS_PAGE_SIZE = 50;

/**
 * "Mis viajes" paginado (review de PR #219): una página de `TRIPS_PAGE_SIZE` por vez y
 * `hasNextPage` según el `total` del backend, para que con más de 50 viajes los más viejos
 * del historial no desaparezcan sin aviso. La key empieza con `TRIPS_LIST_QUERY_KEY`, así que
 * las invalidaciones por prefijo (crear/cancelar/iniciar un viaje) la alcanzan.
 */
export function useMyTripsPaged(scope: TripListScope) {
  return useInfiniteQuery({
    queryKey: [...TRIPS_LIST_QUERY_KEY, scope, "paged"],
    queryFn: ({ pageParam }) => tripsClient.list({ page: pageParam, limit: TRIPS_PAGE_SIZE, scope }),
    initialPageParam: 1,
    getNextPageParam: (lastPage) => (lastPage.page * lastPage.limit < lastPage.total ? lastPage.page + 1 : undefined),
    retry: false,
  });
}

/** Detalle de un viaje propio — usado por la pantalla de editar para precargar el
 * formulario y reconfirmar `hasAcceptedPackages` justo antes de mostrarlo (defensa
 * contra un listado desactualizado por una carrera real). */
export function useTrip(id: string | undefined) {
  return useQuery({
    queryKey: ["trips", "detail", id],
    queryFn: () => tripsClient.getById(id!),
    enabled: !!id,
  });
}

/**
 * MOVO-366: recorrido planificado de un viaje `declared` para el mapa del detalle. La key lleva los
 * paquetes del viaje (id y estado): cuando el detalle se refresca con un paquete nuevo, retirado o
 * cancelado, la ruta se vuelve a pedir sola, sin sumar invalidaciones en cada mutación. Sin reintentos:
 * si falla, el mapa cae a la línea origen → destino.
 */
export function useTripPlannedRoute(trip: TripWithAcceptedPackages | undefined, enabled: boolean) {
  const packagesKey = (trip?.packages ?? [])
    .map((p) => `${p.shipmentId}:${p.status}`)
    .sort()
    .join("|");
  return useQuery({
    queryKey: ["trips", "planned-route", trip?.id, packagesKey],
    queryFn: () => tripsClient.getPlannedRoute(trip!.id),
    enabled: enabled && !!trip,
    staleTime: 5 * 60 * 1000,
    retry: false,
  });
}

export function useCreateTrip() {
  const queryClient = useQueryClient();
  return useMutation<Trip, unknown, CreateTripInput>({
    mutationFn: (body) => tripsClient.create(body),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: TRIPS_LIST_QUERY_KEY });
      // MOVO-236: marcado ANTES de que "Mis viajes" llegue a diffear contra el set de
      // vistos -- este viaje ya tiene su propio aviso (`?created=1`), no debe también
      // disparar el banner de auto-creado.
      void markTripAsSeen(data.id);
    },
  });
}

export function useUpdateTrip() {
  const queryClient = useQueryClient();
  return useMutation<Trip, unknown, { id: string; body: UpdateTripInput }>({
    mutationFn: ({ id, body }) => tripsClient.update(id, body),
    onSuccess: (_data, { id }) => {
      queryClient.invalidateQueries({ queryKey: TRIPS_LIST_QUERY_KEY });
      queryClient.invalidateQueries({ queryKey: ["trips", "detail", id] });
    },
  });
}

/**
 * Envíos compatibles con un viaje declarado (`GET /trips/:id/matches`, MOVO-161) para
 * el feed filtrado del tab Transportar (MOVO-163) — `useInfiniteQuery`, calcado de
 * `useAvailableShipments` (`use-shipments.ts`). Sin selector de radio en la UI todavía
 * (MOVO-163, decisión de alcance): `radiusKm` se omite y el servidor aplica su
 * default (`TRIP_DEFAULT_MAX_DETOUR_KM`).
 */
export function useTripMatches(tripId: string | undefined, radiusKm?: number, limit = 20) {
  return useInfiniteQuery({
    queryKey: ["trips", "matches", tripId, radiusKm ?? null],
    queryFn: ({ pageParam }) =>
      tripsClient.getMatches(tripId!, { radiusKm, page: pageParam, limit }),
    initialPageParam: 1,
    getNextPageParam: (lastPage) =>
      lastPage.page * lastPage.limit < lastPage.total ? lastPage.page + 1 : undefined,
    enabled: !!tripId,
  });
}

/**
 * Cancelar un viaje declarado (`POST /trips/:id/cancel`, MOVO-260/263). Reemplaza al borrado
 * físico (`DELETE /trips/:id`, deprecado por DD-029): el viaje pasa a "Historial" como
 * cancelado. Invalida las listas de ambos tabs, el detalle y los matches/viaje activo.
 */
export function useCancelTrip() {
  const queryClient = useQueryClient();
  return useMutation<Trip, unknown, { id: string; stopRecurrence?: boolean }>({
    mutationFn: ({ id, stopRecurrence }) => tripsClient.cancel(id, { stopRecurrence }),
    onSuccess: (_data, { id }) => {
      queryClient.invalidateQueries({ queryKey: TRIPS_LIST_QUERY_KEY });
      queryClient.invalidateQueries({ queryKey: ["trips", "detail", id] });
      queryClient.invalidateQueries({ queryKey: ["trips", "matches"] });
      queryClient.invalidateQueries({ queryKey: ["trips", "mine", "active"] });
    },
  });
}

/**
 * MOVO-252: Inicia un viaje declared con paquetes aceptados (`POST /trips/:id/start`).
 * Transiciona el viaje a `active` e invalida la lista de viajes, el detalle y la ruta.
 */
export function useStartTrip() {
  const queryClient = useQueryClient();
  return useMutation<Trip, unknown, string>({
    mutationFn: (id) => tripsClient.start(id),
    onSuccess: (_data, id) => {
      queryClient.invalidateQueries({ queryKey: TRIPS_LIST_QUERY_KEY });
      queryClient.invalidateQueries({ queryKey: ["trips", "detail", id] });
      queryClient.invalidateQueries({ queryKey: ["trips", "mine", "active"] });
      queryClient.invalidateQueries({ queryKey: ["shipments", "transporting"] });
      // DD-061: el detalle del envío decide con `carrierTripActive` si ya se puede retirar.
      queryClient.invalidateQueries({ queryKey: ["shipments", "detail"] });
      queryClient.invalidateQueries({ queryKey: ["route"] });
    },
  });
}

export type { Trip, TripWithAcceptedPackages };
