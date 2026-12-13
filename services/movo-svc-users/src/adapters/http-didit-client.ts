import { ApiError } from "@movo/shared";
import { VerificationType } from "../models/kyc-verification";
import {
  CreateDiditSessionInput,
  DiditClient,
  DiditSession,
  DiditPersonStatus,
  DiditSessionDecision,
  DiditSessionReader,
  DiditSessionSummary,
  UpdateDiditSessionStatusInput,
} from "./didit-client";

export interface HttpDiditClientConfig {
  baseUrl: string;
  apiKey: string;
  /** Un `workflow_id` de Didit por tipo de verificación (MOVO-15: identidad y
   * licencia son workflows distintos en la consola de Didit). */
  workflowIds: Record<VerificationType, string>;
}

interface DiditCreateSessionResponse {
  session_id: string;
  session_token: string;
  url: string;
}

/**
 * Respuesta de `GET /v3/session/{id}/decision/`. A diferencia del webhook (donde el
 * detalle viene anidado bajo `decision`), acá los bloques por feature
 * (`id_verifications`, `liveness_checks`, `face_matches`, …) viven en el nivel
 * superior junto a `status` — por eso el cuerpo entero es lo que se pasa como
 * `decision` a `extractDecisionWarnings`.
 */
interface DiditSessionDecisionResponse {
  session_id?: string;
  status?: string;
  [key: string]: unknown;
}

/** Tope de espera del pedido de decisión a Didit. */
export const DIDIT_UPDATE_TIMEOUT_MS = 10_000;

const unconfirmed = () =>
  new ApiError(
    502,
    "KYC_PROVIDER_UNCONFIRMED",
    "El proveedor de verificación no confirmó el cambio: puede haberse aplicado o no."
  );

/** `GET /v3/session/{id}/decision/`: `null` si Didit no conoce la sesión (404, o es de otra aplicación). */
async function fetchSessionDecision(baseUrl: string, apiKey: string, sessionId: string): Promise<DiditSessionDecision | null> {
  let response: Response;
  try {
    response = await fetch(`${baseUrl}/v3/session/${encodeURIComponent(sessionId)}/decision/`, {
      method: "GET",
      headers: { "x-api-key": apiKey },
    });
  } catch {
    throw new ApiError(502, "KYC_PROVIDER_ERROR", "No se pudo conectar con el proveedor de verificación de identidad.");
  }

  if (response.status === 404) {
    // Didit no conoce esta sesión (borrada, o de otra aplicación). No es un error:
    // el caller lo interpreta como "no hay decisión que preservar".
    return null;
  }

  if (!response.ok) {
    throw new ApiError(502, "KYC_PROVIDER_ERROR", "El proveedor de verificación de identidad devolvió un error.");
  }

  const body = (await response.json()) as DiditSessionDecisionResponse;
  if (typeof body.status !== "string") {
    // Sin `status` no hay nada que mapear — se trata como "sin decisión" en vez de
    // inventar una transición a partir de un cuerpo que no entendemos.
    return null;
  }

  return { sessionId: body.session_id ?? sessionId, rawStatus: body.status, decision: body };
}

/**
 * Implementación real de `DiditClient` sobre la API HTTP de Didit.me (AC1). Endpoint
 * y forma del payload/respuesta relevados en el spike MOVO-48 contra la documentación
 * oficial — `POST {baseUrl}/v3/session/` (con barra final), no `/sessions`.
 */
export function createHttpDiditClient(config: HttpDiditClientConfig): DiditClient {
  return {
    async createSession(input: CreateDiditSessionInput): Promise<DiditSession> {
      let response: Response;
      try {
        response = await fetch(`${config.baseUrl}/v3/session/`, {
          method: "POST",
          headers: {
            "x-api-key": config.apiKey,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            workflow_id: config.workflowIds[input.verificationType],
            vendor_data: input.vendorData,
            ...(input.callbackUrl ? { callback: input.callbackUrl } : {}),
          }),
        });
      } catch {
        // Red caída / timeout — no es un error de negocio, es el proveedor externo
        // no disponible (AC1 no puede cumplirse, pero no es culpa del usuario).
        throw new ApiError(502, "KYC_PROVIDER_ERROR", "No se pudo conectar con el proveedor de verificación de identidad.");
      }

      if (!response.ok) {
        // 403 documentado en el spike MOVO-48 para api-key inválida/faltante (Didit no
        // usa 401 acá, inconsistente con lo intuitivo) — se normaliza a un único código
        // de error propio en vez de propagar el status crudo del proveedor.
        throw new ApiError(502, "KYC_PROVIDER_ERROR", "El proveedor de verificación de identidad devolvió un error.");
      }

      const body = (await response.json()) as DiditCreateSessionResponse;
      return {
        sessionId: body.session_id,
        sessionToken: body.session_token,
        url: body.url,
      };
    },

    getSessionDecision: (sessionId: string) => fetchSessionDecision(config.baseUrl, config.apiKey, sessionId),

    updateSessionStatus: (input: UpdateDiditSessionStatusInput) => patchSessionStatus(config.baseUrl, config.apiKey, input),
  };
}

/** `PATCH /v3/session/{id}/update-status/`: lo usan el cliente de `DIDIT_API_KEY` y el lector del panel. */
async function patchSessionStatus(baseUrl: string, apiKey: string, input: UpdateDiditSessionStatusInput): Promise<void> {
      let response: Response;
      try {
        response = await fetch(
          `${baseUrl}/v3/session/${encodeURIComponent(input.sessionId)}/update-status/`,
          {
            method: "PATCH",
            headers: { "x-api-key": apiKey, "Content-Type": "application/json" },
            body: JSON.stringify({
              new_status: input.newStatus,
              ...(input.comment ? { comment: input.comment } : {}),
              send_email: false,
            }),
            // Menor que los 15 s con los que svc-admin espera a este servicio: así nunca se sigue esperando a Didit después
            // de que el panel ya le informó al admin.
            signal: AbortSignal.timeout(DIDIT_UPDATE_TIMEOUT_MS),
          }
        );
      } catch {
        // Red caída o timeout: Didit pudo haber aplicado el cambio antes de que se cortara la respuesta. No es un rechazo.
        throw unconfirmed();
      }

      if (response.status === 404) {
        throw new ApiError(404, "KYC_SESSION_NOT_FOUND", "El proveedor no conoce la sesión de verificación.");
      }
      if (response.status >= 500) {
        // Un 5xx tampoco dice si el cambio quedó aplicado.
        throw unconfirmed();
      }
      if (!response.ok) {
        // 4xx: Didit rechazó el pedido y no aplicó nada (credenciales sin permiso, estado que no admite el cambio…).
        throw new ApiError(502, "KYC_PROVIDER_ERROR", "El proveedor de verificación de identidad rechazó el pedido.");
      }
    }

/** Filas por página al listar (Didit acepta mucho más; con esto una cuenta chica entra en un pedido). */
const LIST_PAGE_SIZE = 500;
/** Tope de páginas por listado: un corte por si `next` no termina nunca. */
const LIST_MAX_PAGES = 10;
/** Un listado más lento que esto no le sirve al panel (`svc-admin` espera 15 s a este servicio). */
const LIST_TIMEOUT_MS = 10_000;

const text = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value.trim() : null);

function toSummary(row: unknown): DiditSessionSummary | null {
  if (!row || typeof row !== "object") return null;
  const r = row as Record<string, unknown>;
  const sessionId = text(r.session_id);
  const rawStatus = text(r.status);
  if (!sessionId || !rawStatus) return null;
  const warnings = Array.isArray(r.top_warnings)
    ? r.top_warnings
        .map((w) => (w && typeof w === "object" ? text((w as Record<string, unknown>).short_description) : null))
        .filter((d): d is string => d !== null)
    : [];
  const portrait = text(r.portrait_image);
  return {
    sessionId,
    rawStatus,
    vendorData: text(r.vendor_data),
    fullName: text(r.full_name),
    portraitImage: portrait?.startsWith("https://") ? portrait : null,
    documentType: text(r.document_type),
    createdAt: text(r.created_at) ?? new Date(0).toISOString(),
    warnings,
  };
}

/** El estado de persona de Didit. `FLAGGED` es el nombre que usa parte de su documentación para `IN_REVIEW`. */
const PERSON_STATUS: Record<string, DiditPersonStatus> = {
  ACTIVE: "active",
  IN_REVIEW: "in_review",
  FLAGGED: "in_review",
  BLOCKED: "blocked",
};

/** Recorre un listado paginado de Didit (`{ results, next }`). Sigue `next` solo si es del mismo host: la key no sale de ahí. */
async function listAll(config: { baseUrl: string; apiKey: string }, firstUrl: string): Promise<unknown[]> {
  const rows: unknown[] = [];
  let url: string | null = firstUrl;
  for (let page = 0; url && page < LIST_MAX_PAGES; page += 1) {
    let response: Response;
    try {
      response = await fetch(url, { headers: { "x-api-key": config.apiKey }, signal: AbortSignal.timeout(LIST_TIMEOUT_MS) });
    } catch {
      throw new ApiError(502, "KYC_PROVIDER_ERROR", "No se pudo conectar con el proveedor de verificación de identidad.");
    }
    if (!response.ok) {
      throw new ApiError(502, "KYC_PROVIDER_ERROR", "El proveedor de verificación de identidad devolvió un error.");
    }
    const body = (await response.json()) as { results?: unknown; next?: unknown };
    if (Array.isArray(body.results)) rows.push(...body.results);
    const next = text(body.next);
    url = next && next.startsWith(config.baseUrl) ? next : null;
  }
  return rows;
}

/**
 * El panel contra una aplicación de Didit: lee sesiones (`GET /v3/sessions/`), personas (`GET /v3/users/`) y la decisión
 * de una sesión, y decide sesiones y cambia el estado de personas. La key necesita lectura y escritura de sesiones y de
 * personas. Un fallo al leer es 502 `KYC_PROVIDER_ERROR`.
 */
export function createHttpDiditSessionReader(config: { baseUrl: string; apiKey: string }): DiditSessionReader {
  return {
    async listSessions(): Promise<DiditSessionSummary[]> {
      const rows = await listAll(config, `${config.baseUrl}/v3/sessions/?session_kind=user&limit=${LIST_PAGE_SIZE}&offset=0`);
      return rows.map(toSummary).filter((s): s is DiditSessionSummary => s !== null);
    },

    async listPersonStatuses(): Promise<Map<string, DiditPersonStatus>> {
      const rows = await listAll(config, `${config.baseUrl}/v3/users/?limit=${LIST_PAGE_SIZE}&offset=0`);
      const statuses = new Map<string, DiditPersonStatus>();
      for (const row of rows) {
        if (!row || typeof row !== "object") continue;
        const r = row as Record<string, unknown>;
        const vendorData = text(r.vendor_data);
        const status = PERSON_STATUS[text(r.status)?.toUpperCase() ?? ""];
        if (vendorData && status) statuses.set(vendorData, status);
      }
      return statuses;
    },

    async updatePersonStatus(vendorData, status, reason): Promise<DiditPersonStatus> {
      let response: Response;
      try {
        response = await fetch(`${config.baseUrl}/v3/users/${encodeURIComponent(vendorData)}/update-status/`, {
          method: "PATCH",
          headers: { "x-api-key": config.apiKey, "Content-Type": "application/json" },
          // `reason` queda en el historial de la persona en Didit (hasta 1000 caracteres; el panel manda hasta 500).
          body: JSON.stringify({ status: status === "active" ? "ACTIVE" : "BLOCKED", reason }),
          signal: AbortSignal.timeout(DIDIT_UPDATE_TIMEOUT_MS),
        });
      } catch {
        throw unconfirmed();
      }
      if (response.status === 404) {
        throw new ApiError(404, "KYC_SESSION_NOT_FOUND", "El proveedor no conoce a esa persona.");
      }
      if (response.status >= 500) throw unconfirmed();
      if (!response.ok) {
        // 4xx: Didit no aplicó nada (key sin permiso de escritura sobre personas, estado inválido…).
        throw new ApiError(502, "KYC_PROVIDER_ERROR", "El proveedor de verificación de identidad rechazó el pedido.");
      }
      const body = (await response.json().catch(() => null)) as { status?: unknown } | null;
      return PERSON_STATUS[text(body?.status)?.toUpperCase() ?? ""] ?? status;
    },

    updateSessionStatus: (input: UpdateDiditSessionStatusInput) => patchSessionStatus(config.baseUrl, config.apiKey, input),

    getSessionDecision: (sessionId: string) => fetchSessionDecision(config.baseUrl, config.apiKey, sessionId),
  };
}
