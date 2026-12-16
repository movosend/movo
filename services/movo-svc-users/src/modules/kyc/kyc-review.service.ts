import {
  AdminKycDecisionResponse,
  AdminKycEvidence,
  AdminKycPersonDecision,
  AdminKycPersonStatusResponse,
  AdminKycReviewDetail,
  AdminKycReviewStatusCounts,
  AdminKycReviewStatusFilter,
  AdminKycReviewHistoryItem,
  AdminKycReviewPage,
  AdminKycReviewRow,
  AdminKycVerificationType,
  ApiError,
  KycStatus,
} from "@movo/shared";
import { KycStatus as PrismaKycStatus, Prisma, PrismaClient } from "../../generated/prisma/client";
import {
  DiditClient,
  DiditSessionReader,
  DiditSessionSummary,
  mapDiditStatusToKycStatus,
} from "../../adapters/didit-client";
import { fullName } from "../../models/user";
import { buildMatchExpression } from "../admin-users/admin-users.service";
import { buildKycEvidence } from "./kyc-evidence";
import { createKycService, describeDecisionWarnings, extractDecisionWarnings } from "./kyc.service";

type PrepareAdminDecision = ReturnType<typeof createKycService>["prepareAdminDecision"];

interface ListInput {
  type?: AdminKycVerificationType | undefined;
  /** Solo con lector de Didit: la cola de la base son todas `manual_review`. */
  status?: AdminKycReviewStatusFilter | undefined;
  q: string;
  page: number;
  pageSize: number;
}

/**
 * Lo que Didit deja cambiar desde el panel: una sesión en revisión, aprobada o rechazada (`PATCH update-status` admite
 * pasar entre Aprobada y Rechazada). Las que no llegaron a decidirse no.
 */
const DECIDABLE_ON_DIDIT: ReadonlySet<AttemptStatus> = new Set(["manual_review", "approved", "rejected"]);

const noReader = () => new ApiError(409, "KYC_PROVIDER_ERROR", "No hay una aplicación de Didit configurada para el panel.");

/** La pestaña del listado a la que va cada estado de verificación. */
const statusFilterOf = (status: AttemptStatus): AdminKycReviewStatusFilter =>
  status === "manual_review" || status === "approved" || status === "rejected" ? status : "unfinished";

const notFound = () => new ApiError(404, "KYC_SESSION_NOT_FOUND", "No existe esa verificación.");

function expirationDateOf(rawDecision: unknown): string | null {
  const value = (rawDecision as { expiration_date?: unknown } | null | undefined)?.expiration_date;
  return typeof value === "string" ? value : null;
}

type AttemptStatus = AdminKycReviewHistoryItem["status"];

/** Estado de Didit al vocabulario del panel. Los intermedios (`Not Started`, `In Progress`, …) son `not_started`/`pending`. */
/**
 * Estado que muestra el panel para una sesión de Didit: una rechazada se muestra en revisión, porque un admin todavía la
 * puede aprobar desde el panel (decisión del equipo para la cola de KYC). El estado real de Didit es `attemptStatusOf`.
 */
function panelStatusOf(rawStatus: string): AttemptStatus {
  const status = attemptStatusOf(rawStatus);
  return status === "rejected" ? "manual_review" : status;
}

function attemptStatusOf(rawStatus: string): AttemptStatus {
  const mapped = mapDiditStatusToKycStatus(rawStatus);
  if (mapped) return mapped as AttemptStatus;
  return rawStatus === "Not Started" ? "not_started" : "pending";
}

/** Didit no informa el workflow en el listado: la licencia se reconoce por el tipo de documento. */
function verificationTypeOf(documentType: string | null): AdminKycVerificationType {
  return documentType && /licen|driv|conduc/i.test(documentType) ? "license" : "identity";
}

/** Para buscar sin acentos ni mayúsculas. */
const normalize = (value: string) =>
  value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface AccountInfo {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  photoUrl: string | null;
}

/** Primer elemento de `id_verifications` de la decisión completa de Didit. */
function idVerificationOf(decision: unknown): Record<string, unknown> | null {
  const list = (decision as { id_verifications?: unknown } | null | undefined)?.id_verifications;
  const first: unknown = Array.isArray(list) ? list[0] : null;
  return first && typeof first === "object" ? (first as Record<string, unknown>) : null;
}
const textOf = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value.trim() : null);

type KnownPerson = { fullName: string | null; portraitImage: string | null };

/**
 * Nombre y foto de cada persona (`vendor_data`) según Didit: los de su sesión más reciente que los tenga. Una sesión abierta y
 * no terminada (vencida, sin iniciar) no trae ninguno de los dos, y la consola de Didit igual muestra a la persona por su nombre.
 */
function knownPeopleOf(sessions: DiditSessionSummary[]): Map<string, KnownPerson> {
  const people = new Map<string, KnownPerson>();
  // Del más nuevo al más viejo: el primero que aparece de cada dato es el más reciente.
  for (const session of sessions) {
    if (!session.vendorData) continue;
    const person = people.get(session.vendorData) ?? { fullName: null, portraitImage: null };
    person.fullName ??= session.fullName;
    person.portraitImage ??= session.portraitImage;
    people.set(session.vendorData, person);
  }
  return people;
}

interface QueueRow {
  external_session_id: string;
  user_id: string;
  verification_type: string;
  requested_at: Date;
  resolved_at: Date | null;
  raw_decision: unknown;
  first_name: string;
  last_name: string;
  email: string;
  photo_url: string | null;
}

/**
 * Lecturas de la cola de revisión manual de KYC del panel. La cola lista solo intentos en `manual_review` que todavía se
 * pueden decidir: el último de su usuario y tipo (si el usuario abrió una sesión más nueva, el viejo queda superado, ver
 * `kyc.service.ts#decideManualReview`) y de una cuenta que no se dio de baja. La decisión en sí vive en el servicio de KYC.
 */
export function createKycReviewService(db: PrismaClient, diditClient: DiditClient, reader: DiditSessionReader | null = null) {
  /** Las cuentas de Movo de esos `vendor_data` (el `userId` con el que se abrió cada sesión). */
  async function accountsOf(vendorData: (string | null)[]): Promise<Map<string, AccountInfo>> {
    const ids = [...new Set(vendorData.filter((v): v is string => v !== null && UUID.test(v)))];
    if (ids.length === 0) return new Map();
    const users = await db.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, firstName: true, lastName: true, email: true, phone: true, photoUrl: true },
    });
    return new Map(users.map((user) => [user.id, user]));
  }

  /**
   * El listado de `/kyc` leído de Didit: la última sesión de cada persona (como la vista "Usuarios" de la consola de Didit),
   * con todos los estados y no solo los de revisión. Filtra y pagina en memoria: es una sola cuenta de Didit, con pocas
   * sesiones. El nombre es el que leyó Didit del documento, o si no el de la cuenta de Movo.
   */
  async function listFromDidit(
    source: DiditSessionReader,
    input: ListInput
  ): Promise<AdminKycReviewPage> {
    const sessions = await source.listSessions();
    const accounts = await accountsOf(sessions.map((s) => s.vendorData));
    const known = knownPeopleOf(sessions);
    const nameOf = (session: DiditSessionSummary) => {
      const account = session.vendorData ? accounts.get(session.vendorData) : undefined;
      return (
        session.fullName ??
        (session.vendorData ? known.get(session.vendorData)?.fullName : null) ??
        (account ? fullName(account) || account.email : null) ??
        session.vendorData ??
        session.sessionId
      );
    };

    const term = normalize(input.q.trim());
    const latest = new Map<string, AdminKycReviewRow>();
    // Una sesión sin documento (sin iniciar o abandonada) no dice si era de identidad o de licencia: solo se lista si es lo
    // único que hay de esa persona, si no aparecería como una verificación de identidad que no hizo.
    const typed = new Set(sessions.filter((s) => s.documentType && s.vendorData).map((s) => s.vendorData));
    // Didit los devuelve del más nuevo al más viejo: la primera sesión de cada persona y tipo es la última que hizo. Una
    // persona con identidad y licencia aparece en dos filas.
    for (const session of sessions) {
      if (!session.documentType && session.vendorData && typed.has(session.vendorData)) continue;
      const verificationType = verificationTypeOf(session.documentType);
      if (input.type && verificationType !== input.type) continue;
      const key = `${session.vendorData ?? session.sessionId}:${verificationType}`;
      if (latest.has(key)) continue;
      const account = session.vendorData ? accounts.get(session.vendorData) : undefined;
      const name = nameOf(session);
      if (term) {
        const haystack = normalize(
          [name, account?.email, account?.phone, session.vendorData, session.sessionId].filter(Boolean).join(" ")
        );
        if (!haystack.includes(term)) continue;
      }
      const status = panelStatusOf(session.rawStatus);
      latest.set(key, {
        sessionId: session.sessionId,
        userId: session.vendorData ?? "",
        fullName: name,
        photoUrl:
          session.portraitImage ??
          (session.vendorData ? known.get(session.vendorData)?.portraitImage : null) ??
          account?.photoUrl ??
          null,
        verificationType,
        reason: session.warnings.length > 0 ? session.warnings.join("; ") : null,
        requestedAt: session.createdAt,
        inReviewSince: status === "manual_review" ? session.createdAt : null,
        status,
      });
    }

    // Los contadores son con la búsqueda y el tipo, sin el filtro de estado: son los de las pestañas.
    const all = [...latest.values()];
    const statusCounts: AdminKycReviewStatusCounts = { manual_review: 0, approved: 0, rejected: 0, unfinished: 0 };
    for (const row of all) statusCounts[statusFilterOf(row.status ?? "manual_review")] += 1;
    const rows = input.status ? all.filter((row) => statusFilterOf(row.status ?? "manual_review") === input.status) : all;
    const start = (input.page - 1) * input.pageSize;
    return {
      items: rows.slice(start, start + input.pageSize),
      page: input.page,
      pageSize: input.pageSize,
      total: rows.length,
      statusCounts,
    };
  }

  /** El detalle de una sesión que Movo no tiene en su base: todo sale de Didit y no se puede decidir desde el panel. */
  async function detailFromDidit(source: DiditSessionReader, sessionId: string): Promise<AdminKycReviewDetail> {
    const decision = await source.getSessionDecision(sessionId);
    if (!decision) throw notFound();
    const body = (decision.decision ?? {}) as Record<string, unknown>;
    const vendorData = textOf(body.vendor_data);
    const account = vendorData ? (await accountsOf([vendorData])).get(vendorData) : undefined;
    const doc = idVerificationOf(body);
    const docFirst = textOf(doc?.first_name);
    const docLast = textOf(doc?.last_name);
    const docName = textOf(doc?.full_name) ?? ([docFirst, docLast].filter(Boolean).join(" ") || null);
    // Una sesión que la persona abrió y no terminó no trae nombre: se usa el de otra sesión suya, como en el listado.
    const known = !docName && vendorData ? knownPeopleOf(await source.listSessions()).get(vendorData) : undefined;
    const status = panelStatusOf(decision.rawStatus);
    const createdAt = textOf(body.created_at) ?? new Date(0).toISOString();
    const warnings = extractDecisionWarnings(body).map((w) => w.description);

    return {
      sessionId,
      userId: vendorData ?? "",
      fullName: docName ?? known?.fullName ?? (account ? fullName(account) || account.email : null) ?? vendorData ?? sessionId,
      photoUrl: known?.portraitImage ?? account?.photoUrl ?? null,
      verificationType: verificationTypeOf(textOf(doc?.document_type)),
      reason: warnings.length > 0 ? [...new Set(warnings)].join("; ") : null,
      requestedAt: createdAt,
      inReviewSince: status === "manual_review" ? createdAt : null,
      status,
      resolvedAt: null,
      email: account?.email ?? "",
      phone: account?.phone ?? "",
      firstName: docFirst ?? account?.firstName ?? "",
      lastName: docLast ?? account?.lastName ?? "",
      expirationDate: textOf(doc?.expiration_date),
      decidable: DECIDABLE_ON_DIDIT.has(status),
      history: [],
    };
  }

  return {
    /**
     * `GET /internal/admin/kyc/reviews`: el que más espera primero, contando desde que pasó a revisión (`resolved_at`, que
     * la transición a `manual_review` graba) y no desde que se abrió la sesión. Filtra, pagina y cuenta en SQL: el último
     * intento por usuario y tipo sale de un `DISTINCT ON`, como la bandeja de KYC de la home. La búsqueda reutiliza la del
     * buscador de usuarios (sin acentos, nombre completo en cualquier orden, email, DNI y teléfono) y suma el id de sesión.
     */
    async list(input: ListInput): Promise<AdminKycReviewPage> {
      if (reader) return listFromDidit(reader, input);
      const term = input.q.trim();
      const match = buildMatchExpression(term);
      const filters = [
        Prisma.sql`l.status::text = 'manual_review'`,
        Prisma.sql`u.deleted_at IS NULL`,
        ...(input.type ? [Prisma.sql`l.verification_type::text = ${input.type}`] : []),
        ...(match ? [Prisma.sql`((${match}) IS NOT NULL OR l.external_session_id = ${term})`] : []),
      ];
      const queue = Prisma.sql`
        WITH latest AS (
          SELECT DISTINCT ON (v.user_id, v.verification_type)
                 v.id, v.user_id, v.verification_type, v.external_session_id, v.status,
                 v.requested_at, v.resolved_at, v.raw_decision
          FROM users.kyc_verification v
          ORDER BY v.user_id, v.verification_type, v.requested_at DESC, v.id DESC
        )
        SELECT l.id, l.external_session_id, l.user_id, l.verification_type::text AS verification_type,
               l.requested_at, l.resolved_at, l.raw_decision, u.first_name, u.last_name, u.email, u.photo_url
        FROM latest l
        JOIN users.users u ON u.id = l.user_id
        WHERE ${Prisma.join(filters, " AND ")}`;

      const [rows, [counted]] = await Promise.all([
        db.$queryRaw<QueueRow[]>`
          SELECT * FROM (${queue}) q
          ORDER BY COALESCE(q.resolved_at, q.requested_at) ASC, q.id ASC
          LIMIT ${input.pageSize} OFFSET ${(input.page - 1) * input.pageSize}`,
        db.$queryRaw<{ total: bigint }[]>`SELECT COUNT(*) AS total FROM (${queue}) q`,
      ]);

      const items: AdminKycReviewRow[] = rows.map((row) => ({
        sessionId: row.external_session_id,
        userId: row.user_id,
        // Una cuenta que todavía no tiene el nombre del documento (justo lo que esta cola revisa) se muestra por su email.
        fullName: fullName({ firstName: row.first_name, lastName: row.last_name }) || row.email,
        photoUrl: row.photo_url,
        verificationType: row.verification_type as AdminKycVerificationType,
        reason: describeDecisionWarnings(row.raw_decision),
        requestedAt: row.requested_at.toISOString(),
        inReviewSince: (row.resolved_at ?? row.requested_at).toISOString(),
        status: "manual_review",
      }));
      return { items, page: input.page, pageSize: input.pageSize, total: Number(counted?.total ?? 0) };
    },

    /** `GET /internal/admin/kyc/reviews/:sessionId`. También sirve un intento ya resuelto (con `decidable: false`). */
    async detail(sessionId: string): Promise<AdminKycReviewDetail> {
      const row = await db.kycVerification.findUnique({
        where: { externalSessionId: sessionId },
        include: {
          user: { select: { id: true, firstName: true, lastName: true, email: true, phone: true, photoUrl: true } },
        },
      });
      // Con el lector de Didit el estado que vale es el de Didit (el listado sale de ahí y la decisión se le pide a Didit).
      if (reader) return detailFromDidit(reader, sessionId);
      if (!row) {
        throw notFound();
      }

      const attempts = await db.kycVerification.findMany({
        where: { userId: row.userId, verificationType: row.verificationType },
        orderBy: [{ requestedAt: "desc" }, { id: "desc" }],
      });
      const isLatest = attempts[0]?.id === row.id;
      const inReview = row.status === (KycStatus.MANUAL_REVIEW as PrismaKycStatus);
      const history: AdminKycReviewHistoryItem[] = attempts
        .filter((attempt) => attempt.id !== row.id)
        .map((attempt) => ({
          sessionId: attempt.externalSessionId,
          status: attempt.status,
          requestedAt: attempt.requestedAt.toISOString(),
          resolvedAt: attempt.resolvedAt?.toISOString() ?? null,
          reason: describeDecisionWarnings(attempt.rawDecision),
        }));

      return {
        sessionId: row.externalSessionId,
        userId: row.userId,
        fullName: fullName(row.user) || row.user.email,
        photoUrl: row.user.photoUrl,
        verificationType: row.verificationType as AdminKycVerificationType,
        reason: describeDecisionWarnings(row.rawDecision),
        requestedAt: row.requestedAt.toISOString(),
        // En revisión, `resolvedAt` es cuándo entró a revisión; resuelto, es cuándo se decidió.
        inReviewSince: inReview ? (row.resolvedAt ?? row.requestedAt).toISOString() : null,
        status: row.status,
        resolvedAt: inReview ? null : (row.resolvedAt?.toISOString() ?? null),
        email: row.user.email,
        firstName: row.user.firstName,
        lastName: row.user.lastName,
        phone: row.user.phone,
        expirationDate: expirationDateOf(row.rawDecision),
        decidable: inReview && isLatest,
        history,
      };
    },

    /**
     * `GET /internal/admin/kyc/reviews/:sessionId/evidence`: el detalle completo que tiene Didit (datos del documento,
     * puntuaciones, IP, alertas y las imágenes como links temporales). Se pide a Didit cada vez y **no se guarda ni se
     * loguea nada** (AC9). 404 `KYC_SESSION_NOT_FOUND` si Movo no conoce el intento, 422 `KYC_EVIDENCE_NOT_FOUND` si Didit
     * no conoce la sesión y 502 `KYC_PROVIDER_ERROR` si Didit no responde.
     */
    /**
     * Estado de la persona en Didit (`GET /internal/admin/users/:id/didit-status`). La persona es la cuenta de Movo: su
     * `vendor_data` es el id. `null` si Didit no la conoce; sin lector de Didit, 409 (no hay contra qué leer).
     */
    async personStatus(userId: string): Promise<AdminKycPersonStatusResponse> {
      if (!reader) throw noReader();
      const statuses = await reader.listPersonStatuses();
      return { userId, personStatus: statuses.get(userId) ?? null };
    },

    /** Aprueba (activa) o bloquea a la persona en Didit. No cambia sus verificaciones ni el KYC de la cuenta en Movo. */
    async setPersonStatus(userId: string, status: AdminKycPersonDecision, reason: string): Promise<AdminKycPersonStatusResponse> {
      if (!reader) throw noReader();
      const personStatus = await reader.updatePersonStatus(userId, status, reason);
      return { userId, personStatus };
    },

    /**
     * Aprueba o rechaza una sesión en Didit con la key del panel (`DIDIT_LIVE_API_KEY`) y, si Movo tiene esa sesión, aplica la
     * decisión a la cuenta en el momento (`prepareAdminDecision`): es lo que habilita o no a usar Movo, y no puede quedar
     * esperando un webhook que quizás no llega. Si Didit ya tiene ese estado pero la cuenta no, solo se actualiza la cuenta.
     */
    async decideOnDidit(
      sessionId: string,
      decision: "approved" | "rejected",
      reason: string,
      prepareAdminDecision: PrepareAdminDecision,
      name?: { firstName: string; lastName: string }
    ): Promise<AdminKycDecisionResponse> {
      if (!reader) throw noReader();
      const current = await detailFromDidit(reader, sessionId);
      // El estado real de Didit (el panel muestra las rechazadas como en revisión): pedir lo que ya tiene no hace nada allá.
      const didit = await reader.getSessionDecision(sessionId);
      const actual = attemptStatusOf(didit?.rawStatus ?? "");
      const account =
        current.decidable && didit
          ? await prepareAdminDecision({
              didit,
              decision: decision === "approved" ? KycStatus.APPROVED : KycStatus.REJECTED,
              ...(name ? { name } : {}),
            })
          : null;
      if (!current.decidable || (actual === decision && (!account || account.alreadyApplied))) {
        throw new ApiError(409, "KYC_REVIEW_STATUS_CHANGED", "La verificación ya no admite esa decisión.", {
          status: actual,
        });
      }
      if (actual !== decision) {
        await reader.updateSessionStatus({
          sessionId,
          newStatus: decision === "approved" ? "Approved" : "Declined",
          comment: reason,
        });
      }
      if (account) {
        await account.apply();
      } else if (name && current.userId && UUID.test(current.userId)) {
        await db.user.updateMany({
          where: { id: current.userId, deletedAt: null },
          data: { firstName: name.firstName.trim(), lastName: name.lastName.trim() },
        });
      }
      return { sessionId, userId: current.userId, verificationType: current.verificationType, status: decision };
    },

    async evidence(sessionId: string): Promise<AdminKycEvidence> {
      // Con el lector de Didit el listado ya no sale de la base: cualquier sesión de esa aplicación se puede abrir.
      if (!reader) {
        const attempt = await db.kycVerification.findUnique({ where: { externalSessionId: sessionId }, select: { id: true } });
        if (!attempt) throw notFound();
      }
      const decision = await (reader ?? diditClient).getSessionDecision(sessionId);
      if (!decision) throw new ApiError(422, "KYC_EVIDENCE_NOT_FOUND", "Didit no tiene detalle de esta sesión.");
      return buildKycEvidence(decision.decision);
    },
  };
}
