import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import {
  disputesClient,
  type OpenDisputeInput,
  type SubmitDisputeStatementInput,
} from "../api/disputes-client";
import { CARRIER_ELIGIBILITY_QUERY_KEY } from "./use-carrier-eligibility";
import { type PresignPhoto, useDraftPhotos } from "./use-report-photos";

export const disputeQueryKey = (disputeId: string | undefined) => ["disputes", disputeId] as const;

/**
 * Lo que cambia al abrir una disputa o cargar un descargo: el expediente, el envío (estado y `dispute`), las listas
 * propias y de viajes/ofertas, y los requisitos del transportista (una disputa abierta lo bloquea). Mismos prefijos que
 * `useShipmentsSync` para una push de disputa.
 */
function invalidateDisputeQueries(queryClient: QueryClient) {
  for (const queryKey of [
    ["disputes"],
    ["shipments"],
    ["trips"],
    ["offers", "mine"],
    ["chat"],
    CARRIER_ELIGIBILITY_QUERY_KEY,
  ]) {
    void queryClient.invalidateQueries({ queryKey });
  }
}

/** Expediente de una disputa (MOVO-335), `GET /disputes/:id`. */
export function useDispute(disputeId: string | undefined) {
  return useQuery({
    queryKey: disputeQueryKey(disputeId),
    queryFn: () => disputesClient.get(disputeId!),
    enabled: !!disputeId,
  });
}

export function useOpenDispute(shipmentId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: OpenDisputeInput) => disputesClient.open(shipmentId, input),
    onSuccess: (dispute) => {
      queryClient.setQueryData(disputeQueryKey(dispute.id), dispute);
      invalidateDisputeQueries(queryClient);
    },
  });
}

export function useSubmitDisputeStatement(disputeId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: SubmitDisputeStatementInput) => disputesClient.submitStatement(disputeId, input),
    onSuccess: (dispute) => {
      queryClient.setQueryData(disputeQueryKey(dispute.id), dispute);
      invalidateDisputeQueries(queryClient);
    },
  });
}

/** Fotos de evidencia de una disputa: mismo borrador que los reportes, con el presign del envío. */
export function useDisputePhotos(shipmentId: string) {
  const presign = useCallback<PresignPhoto>(
    (contentLength) => disputesClient.presignPhoto(shipmentId, contentLength),
    [shipmentId],
  );
  return useDraftPhotos(presign);
}
