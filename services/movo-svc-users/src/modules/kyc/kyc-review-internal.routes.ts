import { randomUUID } from "node:crypto";
import { FastifyInstance, FastifyPluginOptions, FastifyRequest } from "fastify";
import {
  ADMIN_KYC_DECISION_REASON_MAX_LENGTH,
  ADMIN_KYC_DECISION_REASON_MIN_LENGTH,
  ADMIN_KYC_NAME_MAX_LENGTH,
  ADMIN_KYC_REVIEW_DEFAULT_PAGE_SIZE,
  ADMIN_KYC_REVIEW_MAX_PAGE_SIZE,
  AdminKycDecisionResponse,
  AdminKycReviewStatusFilter,
  AdminKycPersonStatusRequest,
  AdminKycPersonStatusResponse,
  AdminKycVerificationType,
  ApiError,
  KycStatus,
  KYC_DECISION_NAME_RULES,
  PERSON_NAME_FIELD_PATTERN,
} from "@movo/shared";
import { createDiditClient, createDiditSessionReader, DiditClient, DiditSessionReader } from "../../adapters/didit-client";
import { diditWebhookSecrets } from "../../adapters/didit-signature";
import { createPushNotificationProvider, PushNotificationProvider } from "../../adapters/push-notification-provider";
import { createNotificationsService } from "../notifications/notifications.service";
import { requireUserIdFromHeader } from "../../utils/require-user-id";
import { createKycService } from "./kyc.service";
import { createKycReviewService } from "./kyc-review.service";

export interface KycReviewInternalRoutesOptions extends FastifyPluginOptions {
  /** Override solo para tests de integración, mismo criterio que `KycRoutesOptions`. */
  diditClient?: DiditClient;
  /** `null` fuerza el listado desde la base (lo que pasa sin ninguna key de Didit). */
  diditReader?: DiditSessionReader | null;
  pushProvider?: PushNotificationProvider;
}

/**
 * Lock por sesión mientras se decide. Más largo que el timeout del pedido a Didit (10 s) más la escritura local, así no
 * vence en medio de una decisión.
 */
export const KYC_DECISION_LOCK_TTL_MS = 30_000;
export const kycDecisionLockKey = (sessionId: string) => `kyc:decision-lock:${sessionId}`;
/** Borra el lock solo si sigue siendo el nuestro (no el de otro pedido que lo tomó después de que venció). */
const RELEASE_LOCK = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end`;

const nullableString = { type: ["string", "null"] } as const;
const verificationType = { type: "string", enum: ["identity", "license"] } as const;

const errorResponse = {
  type: "object",
  required: ["error"],
  properties: {
    error: {
      type: "object",
      required: ["code", "message", "statusCode"],
      properties: {
        code: { type: "string" },
        message: { type: "string" },
        statusCode: { type: "integer" },
        // Sin declararlo, Fastify recorta `details` (el 409 de una sesión que Didit ya tenía resuelta trae `status`).
        details: { type: "object", additionalProperties: true },
      },
    },
    requestId: { type: "string" },
  },
} as const;
const errors = { 400: errorResponse, 404: errorResponse, 409: errorResponse, 502: errorResponse } as const;

const rowProperties = {
  sessionId: { type: "string" },
  userId: { type: "string" },
  fullName: { type: "string" },
  photoUrl: nullableString,
  verificationType,
  reason: nullableString,
  requestedAt: { type: "string" },
  inReviewSince: nullableString,
  status: { type: "string" },
} as const;
const rowRequired = ["sessionId", "userId", "fullName", "photoUrl", "verificationType", "reason", "requestedAt", "inReviewSince"];

const userParam = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", format: "uuid" } },
} as const;
const personStatusResponse = {
  type: "object",
  required: ["userId", "personStatus"],
  properties: {
    userId: { type: "string" },
    personStatus: { type: ["string", "null"], enum: ["active", "in_review", "blocked", null] },
  },
} as const;

const sessionParam = {
  type: "object",
  required: ["sessionId"],
  properties: { sessionId: { type: "string", minLength: 1, maxLength: 128 } },
} as const;

const nStr = { type: ["string", "null"] } as const;
const nNum = { type: ["number", "null"] } as const;
const nBool = { type: ["boolean", "null"] } as const;
const obj = (properties: Record<string, unknown>, nullable = false) =>
  ({
    type: nullable ? ["object", "null"] : "object",
    required: Object.keys(properties),
    properties,
  }) as const;
const contact = { status: nStr, value: nStr, country: nStr, isDisposable: nBool, isVirtual: nBool };

const evidenceResponse = obj({
  fetchedAt: { type: "string" },
  imagesExpireAt: { type: "string" },
  sessionStatus: nStr,
  images: obj({ selfie: nStr, documentPortrait: nStr, documentFront: nStr, documentBack: nStr, livenessVideo: nStr }),
  document: obj(
    {
      status: nStr,
      type: nStr,
      number: nStr,
      personalNumber: nStr,
      firstName: nStr,
      lastName: nStr,
      fullName: nStr,
      dateOfBirth: nStr,
      age: nNum,
      gender: nStr,
      nationality: nStr,
      issuingCountry: nStr,
      issueDate: nStr,
      expirationDate: nStr,
      address: nStr,
      placeOfBirth: nStr,
      maritalStatus: nStr,
    },
    true
  ),
  faceMatch: obj({ status: nStr, score: nNum }, true),
  liveness: obj({ status: nStr, method: nStr, score: nNum }, true),
  ip: obj(
    {
      status: nStr,
      address: nStr,
      country: nStr,
      region: nStr,
      city: nStr,
      isVpnOrTor: nBool,
      isDataCenter: nBool,
      platform: nStr,
      browser: nStr,
      os: nStr,
      device: nStr,
    },
    true
  ),
  aml: obj({ status: nStr, totalHits: nNum, score: nNum }, true),
  phone: obj(contact, true),
  email: obj(contact, true),
  warnings: {
    type: "array",
    items: obj({ feature: { type: "string" }, risk: { type: "string" }, description: { type: "string" } }),
  },
  reviews: { type: "array", items: obj({ status: nStr, comment: nStr, createdAt: nStr }) },
});

const schemas = {
  list: {
    hide: true,
    querystring: {
      type: "object",
      properties: {
        type: verificationType,
        status: { type: "string", enum: ["manual_review", "approved", "rejected", "unfinished"] },
        q: { type: "string", maxLength: 100, default: "" },
        page: { type: "integer", minimum: 1, default: 1 },
        pageSize: {
          type: "integer",
          minimum: 1,
          maximum: ADMIN_KYC_REVIEW_MAX_PAGE_SIZE,
          default: ADMIN_KYC_REVIEW_DEFAULT_PAGE_SIZE,
        },
      },
    },
    response: {
      200: {
        type: "object",
        required: ["items", "page", "pageSize", "total"],
        properties: {
          statusCounts: {
            type: "object",
            required: ["manual_review", "approved", "rejected", "unfinished"],
            properties: {
              manual_review: { type: "integer" },
              approved: { type: "integer" },
              rejected: { type: "integer" },
              unfinished: { type: "integer" },
            },
          },
          items: { type: "array", items: { type: "object", required: rowRequired, properties: rowProperties } },
          page: { type: "integer" },
          pageSize: { type: "integer" },
          total: { type: "integer" },
        },
      },
      400: errorResponse,
    },
  },
  detail: {
    hide: true,
    params: sessionParam,
    response: {
      200: {
        type: "object",
        required: [...rowRequired, "status", "resolvedAt", "email", "phone", "firstName", "lastName", "expirationDate", "decidable", "history"],
        properties: {
          ...rowProperties,
          status: { type: "string" },
          resolvedAt: nullableString,
          email: { type: "string" },
          phone: { type: "string" },
          firstName: { type: "string" },
          lastName: { type: "string" },
          expirationDate: nullableString,
          decidable: { type: "boolean" },
          history: {
            type: "array",
            items: {
              type: "object",
              required: ["sessionId", "status", "requestedAt", "resolvedAt", "reason"],
              properties: {
                sessionId: { type: "string" },
                status: { type: "string" },
                requestedAt: { type: "string" },
                resolvedAt: nullableString,
                reason: nullableString,
              },
            },
          },
        },
      },
      404: errorResponse,
    },
  },
  evidence: {
    hide: true,
    params: sessionParam,
    response: { 200: evidenceResponse, 404: errorResponse, 422: errorResponse, 502: errorResponse },
  },
  personStatus: {
    hide: true,
    params: userParam,
    response: { 200: personStatusResponse, ...errors },
  },
  setPersonStatus: {
    hide: true,
    params: userParam,
    body: {
      type: "object",
      required: ["status", "reason"],
      additionalProperties: false,
      properties: {
        status: { type: "string", enum: ["active", "blocked"] },
        reason: {
          type: "string",
          minLength: ADMIN_KYC_DECISION_REASON_MIN_LENGTH,
          maxLength: ADMIN_KYC_DECISION_REASON_MAX_LENGTH,
        },
      },
    },
    response: { 200: personStatusResponse, ...errors },
  },

  decision: {
    hide: true,
    params: sessionParam,
    body: {
      type: "object",
      required: ["decision", "reason"],
      ...KYC_DECISION_NAME_RULES,
      additionalProperties: false,
      properties: {
        decision: { type: "string", enum: ["approved", "rejected"] },
        // Nombre y apellido corregidos al aprobar una identidad: los dos o ninguno, y solo al aprobar (`KYC_DECISION_NAME_RULES`).
        firstName: { type: "string", minLength: 1, maxLength: ADMIN_KYC_NAME_MAX_LENGTH, pattern: PERSON_NAME_FIELD_PATTERN },
        lastName: { type: "string", minLength: 1, maxLength: ADMIN_KYC_NAME_MAX_LENGTH, pattern: PERSON_NAME_FIELD_PATTERN },
        reason: {
          type: "string",
          minLength: ADMIN_KYC_DECISION_REASON_MIN_LENGTH,
          maxLength: ADMIN_KYC_DECISION_REASON_MAX_LENGTH,
        },
      },
    },
    response: {
      200: {
        type: "object",
        required: ["sessionId", "userId", "verificationType", "status"],
        properties: {
          sessionId: { type: "string" },
          userId: { type: "string" },
          verificationType,
          status: { type: "string", enum: ["approved", "rejected"] },
        },
      },
      ...errors,
    },
  },
} as const;

/**
 * Cola de revisión manual de KYC del panel. Interno (no se declara en el gateway): lo llama
 * `svc-admin`, que exige el rol admin, escribe la bitácora y aplica la idempotencia. En la
 * decisión `x-user-id` es el admin que la pidió: acá solo se loguea.
 */
export default async function kycReviewInternalRoutes(app: FastifyInstance, opts: KycReviewInternalRoutesOptions) {
  const diditClient = opts.diditClient ?? createDiditClient(app.config);
  const pushProvider = opts.pushProvider ?? createPushNotificationProvider(app.config);
  const notifications = createNotificationsService(app.db, pushProvider, app.log);
  const kycService = createKycService(app.db, diditClient, diditWebhookSecrets(app.config), app.log, notifications);
  const diditReader = opts.diditReader !== undefined ? opts.diditReader : createDiditSessionReader(app.config);
  const reviews = createKycReviewService(app.db, diditClient, diditReader);

  const sessionIdOf = (request: FastifyRequest) => (request.params as { sessionId: string }).sessionId;

  app.get("/admin/kyc/reviews", { schema: schemas.list }, async (request: FastifyRequest) => {
    const { type, status, q, page, pageSize } = request.query as {
      type?: AdminKycVerificationType;
      status?: AdminKycReviewStatusFilter;
      q: string;
      page: number;
      pageSize: number;
    };
    return reviews.list({ type, status, q, page, pageSize });
  });

  app.get("/admin/kyc/reviews/:sessionId", { schema: schemas.detail }, async (request: FastifyRequest) =>
    reviews.detail(sessionIdOf(request))
  );

  // Datos del documento e imágenes de Didit: nunca en caché (los links de imagen son credenciales temporales).
  app.get("/admin/kyc/reviews/:sessionId/evidence", { schema: schemas.evidence }, async (request: FastifyRequest, reply) => {
    void reply.header("Cache-Control", "no-store");
    return reviews.evidence(sessionIdOf(request));
  });

  // Estado de la persona en Didit, por usuario (la ficha del panel): la persona es la cuenta de Movo (`vendor_data`).
  const userIdOf = (request: FastifyRequest) => (request.params as { id: string }).id;
  app.get(
    "/admin/users/:id/didit-status",
    { schema: schemas.personStatus },
    async (request: FastifyRequest): Promise<AdminKycPersonStatusResponse> => reviews.personStatus(userIdOf(request))
  );

  app.post(
    "/admin/users/:id/didit-status",
    { schema: schemas.setPersonStatus },
    async (request: FastifyRequest): Promise<AdminKycPersonStatusResponse> => {
      const adminId = requireUserIdFromHeader(request);
      const { status, reason } = request.body as AdminKycPersonStatusRequest;
      const userId = userIdOf(request);
      const result = await reviews.setPersonStatus(userId, status, reason.trim());
      app.log.info(
        { userId, adminId, personStatus: result.personStatus, event: "kyc_person_status_changed" },
        "estado de la persona en Didit cambiado desde el panel"
      );
      return result;
    }
  );

  app.post(
    "/admin/kyc/reviews/:sessionId/decision",
    { schema: schemas.decision },
    async (request: FastifyRequest): Promise<AdminKycDecisionResponse> => {
      const adminId = requireUserIdFromHeader(request);
      const { decision, reason, firstName, lastName } = request.body as {
        decision: "approved" | "rejected";
        reason: string;
        firstName?: string;
        lastName?: string;
      };
      const sessionId = sessionIdOf(request);

      // Dos admins decidiendo a la vez el mismo caso pasarían los dos el chequeo de `manual_review` y los dos le pedirían el
      // cambio a Didit (gana la última llamada allá y la primera escritura acá). Con el lock, el segundo recibe 409 sin
      // llamar a Didit.
      const lockKey = kycDecisionLockKey(sessionId);
      const token = randomUUID();
      const acquired = await app.redis.set(lockKey, token, "PX", KYC_DECISION_LOCK_TTL_MS, "NX");
      if (acquired !== "OK") {
        throw new ApiError(409, "KYC_REVIEW_IN_PROGRESS", "Otro admin está decidiendo este caso en este momento.");
      }
      let keepLock = false;
      let resolved;
      try {
        // Con el lector de Didit (`DIDIT_LIVE_API_KEY`) la decisión se le pide a esa aplicación de Didit y se
        // aplica a la cuenta en el momento, sin esperar su webhook.
        if (diditReader) {
          const name = firstName !== undefined && lastName !== undefined ? { firstName, lastName } : undefined;
          const done = await reviews.decideOnDidit(sessionId, decision, reason, kycService.prepareAdminDecision, name);
          app.log.info(
            { adminId, externalSessionId: sessionId, decision, event: "kyc_review_decided_on_didit" },
            "decisión de KYC pedida a Didit desde el panel"
          );
          return done;
        }
        resolved = await kycService.decideManualReview({
          externalSessionId: sessionId,
          decision: decision === "approved" ? KycStatus.APPROVED : KycStatus.REJECTED,
          reason,
          ...(firstName !== undefined && lastName !== undefined ? { name: { firstName, lastName } } : {}),
        });
      } catch (error) {
        // Sin confirmación de Didit el cambio pudo quedar aplicado allá: el lock se deja vencer solo, así nadie manda la
        // decisión contraria enseguida. El próximo intento le pregunta primero a Didit qué tiene (`decideManualReview`).
        keepLock = error instanceof ApiError && error.code === "KYC_PROVIDER_UNCONFIRMED";
        throw error;
      } finally {
        if (!keepLock) {
          await app.redis.eval(RELEASE_LOCK, 1, lockKey, token).catch((err: unknown) => {
            app.log.warn({ err, event: "kyc_decision_lock_release_failed" }, "no se pudo liberar el lock; vence solo");
          });
        }
      }
      app.log.info(
        { adminId, externalSessionId: resolved.externalSessionId, decision, event: "kyc_review_decided_by_admin" },
        "decisión de KYC tomada desde el panel"
      );
      return {
        sessionId: resolved.externalSessionId,
        userId: resolved.userId,
        verificationType: resolved.verificationType,
        status: decision,
      };
    }
  );
}
