import { KycStatus } from "@movo/shared";
import { VerificationType } from "../models/kyc-verification";
import { createHttpDiditClient, createHttpDiditSessionReader } from "./http-didit-client";
import { createMockDiditClient } from "./mock-didit-client";

/** Sesión de verificación creada contra Didit.me (AC1). */
export interface DiditSession {
  sessionId: string;
  sessionToken: string;
  url: string;
}

export interface CreateDiditSessionInput {
  /** `userId` de Movo — Didit lo guarda como `vendor_data` y lo devuelve intacto en
   * el webhook de resultado (dedupe implícito de Didit: un `vendor_data` con una
   * sesión sin terminar devuelve la sesión existente, según el spike MOVO-48). */
  vendorData: string;
  /** Determina qué `workflow_id` de Didit se usa (MOVO-15: identidad y licencia son
   * dos workflows distintos en la consola de Didit). */
  verificationType: VerificationType;
  callbackUrl?: string;
}

/** Decisión actual de una sesión ya creada, consultada bajo demanda. */
export interface DiditSessionDecision {
  sessionId: string;
  /** Vocabulario crudo de Didit (`DiditRawStatus`) — mapear con
   * `mapDiditStatusToKycStatus` antes de usarlo en el resto del servicio. */
  rawStatus: string;
  /** Cuerpo completo de la respuesta. Mismo criterio que `decision` en el webhook: no
   * se tipa en detalle porque trae PII que AC9 prohíbe persistir — solo debe pasar por
   * `extractDecisionWarnings`, nunca copiarse tal cual. */
  decision: unknown;
}

/** Interfaz detrás de la que vive la integración con Didit.me (MOVO-72), mismo
 * criterio que `SmsProvider` (MOVO-71): permite testear `kyc.service.ts` sin red y
 * cambiar de implementación (real/mock) sin tocar el resto del servicio. */
export interface DiditClient {
  createSession(input: CreateDiditSessionInput): Promise<DiditSession>;
  /**
   * Consulta la decisión actual de una sesión ya creada. Es la contraparte *pull* del
   * webhook (que es *push*): se usa para reconciliar un intento `pending` antes de
   * descartarlo como abandonado, cerrando la ventana en la que el usuario terminó la
   * verificación pero el webhook todavía no llegó (ver
   * `kyc.service.ts#reconcilePendingAttempt`).
   *
   * Devuelve `null` si Didit no conoce la sesión (404) — ese intento se puede descartar
   * sin perder nada. Cualquier otro fallo (red, 5xx, credenciales) tira `ApiError`: la
   * política de qué hacer con un proveedor caído es del servicio, no del adapter.
   */
  getSessionDecision(sessionId: string): Promise<DiditSessionDecision | null>;
  /**
   * Resuelve a mano una sesión en revisión (`PATCH /v3/session/{id}/update-status/`): es lo
   * que hace un operador en la consola de Didit, pero disparado desde el panel de admin.
   * Siempre se manda `send_email: false`: el aviso al usuario lo da Movo (push), no Didit.
   *
   * Tira `ApiError` 404 `KYC_SESSION_NOT_FOUND` si Didit no conoce la sesión; 502
   * `KYC_PROVIDER_ERROR` si Didit rechazó el pedido (4xx: no se aplicó nada); y 502
   * `KYC_PROVIDER_UNCONFIRMED` si no se sabe (red caída, timeout de 10 s o 5xx): el cambio pudo
   * haberse aplicado.
   */
  updateSessionStatus(input: UpdateDiditSessionStatusInput): Promise<void>;
}

export interface UpdateDiditSessionStatusInput {
  sessionId: string;
  newStatus: "Approved" | "Declined";
  /** Motivo de la decisión; queda en el historial de revisiones de Didit. */
  comment?: string;
}

/**
 * Estados reales que devuelve Didit.me (relevados en el spike MOVO-48 contra la
 * documentación oficial, no contra el sandbox real todavía — ver Paso 7 del plan de
 * MOVO-72). Case-sensitive y con espacios, NO son snake_case ni coinciden con
 * `KycStatus` de `@movo/shared`.
 */
export type DiditRawStatus =
  | "Not Started"
  | "In Progress"
  | "Awaiting User"
  | "Resubmitted"
  | "Approved"
  | "Declined"
  | "In Review"
  | "Expired"
  | "Abandoned"
  | "Kyc Expired";

/**
 * Mapea el vocabulario de Didit al de `@movo/shared` — el resto del servicio nunca ve
 * un `DiditRawStatus`. Los estados intermedios (`Not Started`/`In Progress`/
 * `Awaiting User`/`Resubmitted`) no disparan transición y se ignoran (`null`).
 *
 * `Expired`/`Abandoned`/`Kyc Expired` mapean a `KycStatus.EXPIRED`: son las tres formas
 * en que Didit da por muerta una sesión que nadie completó. Es una transición terminal
 * pero NO definitiva — `EXPIRED` está en `ALLOWED_SESSION_SOURCE_STATUSES`
 * (`kyc.service.ts`), así que el usuario puede pedir una sesión nueva. Mapearlos a un
 * estado sin salida sería peor que ignorarlos.
 *
 * Siguen sin validarse contra el sandbox real (el mismo hueco que dejó abierto el Paso 7
 * del plan de MOVO-72: no hay forma de generar estos escenarios desde "Probar Webhook" de
 * la consola de Didit). El riesgo de mapearlos mal es bajo: el peor caso es que un
 * usuario tenga que reintentar el KYC.
 */
export function mapDiditStatusToKycStatus(raw: string): KycStatus | null {
  switch (raw as DiditRawStatus) {
    case "Approved":
      return KycStatus.APPROVED;
    case "Declined":
      return KycStatus.REJECTED;
    case "In Review":
      return KycStatus.MANUAL_REVIEW;
    case "Expired":
    case "Abandoned":
    case "Kyc Expired":
      return KycStatus.EXPIRED;
    default:
      return null;
  }
}

export interface DiditClientConfig {
  DIDIT_MODE: "mock" | "live";
  DIDIT_BASE_URL?: string;
  DIDIT_API_KEY?: string;
  // Didit maneja un workflow distinto por tipo de verificación (DNI vs. licencia) —
  // MOVO-15 agrega el segundo, que hasta ahora sólo tenía el lugar reservado.
  DIDIT_WORKFLOW_ID_IDENTITY?: string;
  DIDIT_WORKFLOW_ID_LICENSE?: string;
  DIDIT_WEBHOOK_SECRET?: string;
}

const DEFAULT_DIDIT_BASE_URL = "https://verification.didit.me";

/**
 * Selecciona la implementación según `DIDIT_MODE` (default "mock" — mismo criterio
 * que `SMS_PROVIDER=console`, MOVO-71): no depender de credenciales de Didit para
 * levantar el servicio en dev/test/CI, ni bloquear el resto de la US si las
 * credenciales de sandbox tardan (riesgo de cronograma señalado en la guía de
 * MOVO-72). Falla rápido al arrancar si se pide `live` sin las credenciales completas.
 */
export function createDiditClient(config: DiditClientConfig): DiditClient {
  if (config.DIDIT_MODE === "live") {
    if (
      !config.DIDIT_API_KEY ||
      !config.DIDIT_WORKFLOW_ID_IDENTITY ||
      !config.DIDIT_WORKFLOW_ID_LICENSE ||
      !config.DIDIT_WEBHOOK_SECRET
    ) {
      throw new Error(
        "DIDIT_MODE=live requiere DIDIT_API_KEY, DIDIT_WORKFLOW_ID_IDENTITY, " +
          "DIDIT_WORKFLOW_ID_LICENSE y DIDIT_WEBHOOK_SECRET"
      );
    }
    return createHttpDiditClient({
      baseUrl: config.DIDIT_BASE_URL ?? DEFAULT_DIDIT_BASE_URL,
      apiKey: config.DIDIT_API_KEY,
      workflowIds: {
        identity: config.DIDIT_WORKFLOW_ID_IDENTITY,
        license: config.DIDIT_WORKFLOW_ID_LICENSE,
      },
    });
  }
  return createMockDiditClient();
}

/** Una fila de `GET /v3/sessions/` de Didit (proyección liviana: el detalle completo sale de `getSessionDecision`). */
export interface DiditSessionSummary {
  sessionId: string;
  /** Vocabulario crudo de Didit (`DiditRawStatus`). */
  rawStatus: string;
  /** El `userId` de Movo con el que se abrió la sesión (`null` si se creó desde la consola de Didit). */
  vendorData: string | null;
  fullName: string | null;
  /** Link temporal de Didit (vence en una hora): no se guarda. */
  portraitImage: string | null;
  /** Nombre del tipo de documento como lo informa Didit ("Driver's License", "Identity Card", …). */
  documentType: string | null;
  createdAt: string;
  /** `short_description` de las alertas principales que Didit marcó. */
  warnings: string[];
}

/** Estado de una persona en Didit (el selector Activo / En revisión / Bloqueado de su consola), aparte del de cada sesión. */
export type DiditPersonStatus = "active" | "in_review" | "blocked";

/**
 * Lecturas contra Didit del panel (`/kyc`): el listado de sesiones, el estado de cada persona y la decisión completa de una
 * sesión. Separado de `DiditClient` porque puede ir contra otra aplicación de Didit (`DIDIT_LIVE_API_KEY`, la de producción)
 * que la que crea las sesiones.
 */
export interface DiditSessionReader {
  /** Todas las sesiones de personas (KYC, no KYB), de la más nueva a la más vieja. */
  listSessions(): Promise<DiditSessionSummary[]>;
  /** Estado de cada persona (`GET /v3/users/`), por `vendor_data`. */
  listPersonStatuses(): Promise<Map<string, DiditPersonStatus>>;
  /**
   * Activa o bloquea a una persona (`PATCH /v3/users/{vendor_data}/update-status/`). No toca sus sesiones: Didit lo aplica a
   * las que vengan (una persona bloqueada tiene sus verificaciones nuevas rechazadas). Devuelve el estado que quedó.
   *
   * 404 `KYC_SESSION_NOT_FOUND` si Didit no conoce a la persona; 502 `KYC_PROVIDER_ERROR` si rechazó el pedido (no se aplicó
   * nada, p. ej. una key sin permiso de escritura sobre personas); 502 `KYC_PROVIDER_UNCONFIRMED` si no se sabe (red, timeout
   * o 5xx).
   */
  updatePersonStatus(vendorData: string, status: "active" | "blocked", reason: string): Promise<DiditPersonStatus>;
  /** Aprueba o rechaza una sesión, con la key del panel (mismos errores que `DiditClient.updateSessionStatus`). */
  updateSessionStatus(input: UpdateDiditSessionStatusInput): Promise<void>;
  getSessionDecision(sessionId: string): Promise<DiditSessionDecision | null>;
}

/**
 * El lector del panel, o `null` si no hay ninguna aplicación de Didit contra la que leer (`DIDIT_MODE=mock` sin
 * `DIDIT_LIVE_API_KEY`): ahí el listado sale de la base, como antes. `DIDIT_LIVE_API_KEY` gana sobre `DIDIT_API_KEY`.
 */
export function createDiditSessionReader(config: DiditClientConfig & { DIDIT_LIVE_API_KEY?: string }): DiditSessionReader | null {
  const baseUrl = config.DIDIT_BASE_URL || DEFAULT_DIDIT_BASE_URL;
  const liveKey = config.DIDIT_LIVE_API_KEY?.trim();
  if (liveKey) return createHttpDiditSessionReader({ baseUrl, apiKey: liveKey });
  if (config.DIDIT_MODE === "live" && config.DIDIT_API_KEY) {
    return createHttpDiditSessionReader({ baseUrl, apiKey: config.DIDIT_API_KEY });
  }
  return null;
}
