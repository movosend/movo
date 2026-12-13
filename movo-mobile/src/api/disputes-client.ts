import type {
  DisputeDetail,
  DisputePhotoUploadUrl,
  DisputeReason,
} from "@movo/shared/dist/types/dispute";
import { httpClient } from "./http-client";

export interface OpenDisputeInput {
  reason: DisputeReason;
  description: string;
  photoKeys?: string[];
}

export interface SubmitDisputeStatementInput {
  text: string;
  photoKeys?: string[];
}

/** MOVO-335: disputas de un envío (`svc-shipments`, MOVO-334). Sin `kind` en el descargo: lo decide el backend según
 * quién llama (quien abrió la disputa amplía, el resto cuenta su versión). */
export const disputesClient = {
  /** `POST /shipments/:id/disputes/photos/presign` — presigned PUT de una foto de evidencia. El PUT a S3 va fuera de
   * `httpClient` (ver `s3-upload.ts`). */
  presignPhoto(shipmentId: string, contentLength: number): Promise<DisputePhotoUploadUrl> {
    return httpClient.post<DisputePhotoUploadUrl>(`/shipments/${shipmentId}/disputes/photos/presign`, {
      contentType: "image/jpeg",
      contentLength,
    });
  },
  /** `POST /shipments/:id/disputes` — abre la disputa y devuelve el expediente. */
  open(shipmentId: string, input: OpenDisputeInput): Promise<DisputeDetail> {
    return httpClient.post<DisputeDetail>(`/shipments/${shipmentId}/disputes`, input);
  },
  /** `GET /disputes/:id` — el expediente, solo para las partes. */
  get(disputeId: string): Promise<DisputeDetail> {
    return httpClient.get<DisputeDetail>(`/disputes/${disputeId}`);
  },
  /** `POST /disputes/:id/statements` — descargo o ampliación, una sola vez por persona. */
  submitStatement(disputeId: string, input: SubmitDisputeStatementInput): Promise<DisputeDetail> {
    return httpClient.post<DisputeDetail>(`/disputes/${disputeId}/statements`, input);
  },
};
