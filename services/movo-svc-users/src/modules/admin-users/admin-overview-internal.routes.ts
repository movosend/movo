import { FastifyInstance, FastifyPluginOptions, FastifyRequest } from "fastify";
import {
  argentinaDayBounds,
  OverviewBreakdownRow,
  OverviewInboxSource,
  OverviewKycExtra,
  OverviewUserReportsExtra,
  toArgentinaCalendarDateString,
} from "@movo/shared";
import { createDiditClient, createDiditSessionReader, DiditSessionReader } from "../../adapters/didit-client";
import { createKycReviewService } from "../kyc/kyc-review.service";

const DAY_MS = 24 * 60 * 60 * 1000;

type KycReviewService = ReturnType<typeof createKycReviewService>;

const isoOf = (date: Date | null | undefined): string | null => date?.toISOString() ?? null;

const reportedBody = {
  type: "object",
  additionalProperties: false,
  required: ["ids"],
  properties: { ids: { type: "array", maxItems: 100, items: { type: "string", format: "uuid" } } },
} as const;

/**
 * MOVO-342 (ADR-025, DD-058): bandejas de la home del panel que viven en este servicio y el reportado de un reporte para
 * la bitácora. Internas (no se declaran en el gateway), las consume `svc-admin`. El plazo lo agrega `svc-admin`.
 */
export interface AdminOverviewInternalRoutesOptions extends FastifyPluginOptions {
  /** Override solo para tests, mismo criterio que `KycReviewInternalRoutesOptions`. `null` fuerza la cuenta desde la base. */
  diditReader?: DiditSessionReader | null;
  /** Cuánto se guarda la bandeja de KYC leída de Didit. Override solo para tests. */
  kycOverviewCacheMs?: number;
  /** Cuánto se espera a Didit antes de contar desde la base. Override solo para tests. */
  kycOverviewTimeoutMs?: number;
}

/** Tope del listado de Didit para la bandeja: se pagina en memoria, así que alcanza con un número que no se llegue a tocar. */
const DIDIT_OVERVIEW_PAGE_SIZE = 10_000;
/** La bandeja leída de Didit se guarda 2 minutos: una decisión tarda eso, como mucho, en reflejarse en el número. */
const KYC_OVERVIEW_CACHE_MS = 2 * 60 * 1000;
/** Más que esto esperando a Didit y la bandeja se cuenta desde la base, para no demorar la home. */
const KYC_OVERVIEW_TIMEOUT_MS = 4000;

export default async function adminOverviewInternalRoutes(app: FastifyInstance, opts: AdminOverviewInternalRoutesOptions) {
  const diditReader = opts.diditReader !== undefined ? opts.diditReader : createDiditSessionReader(app.config);
  const kycReviews = diditReader ? createKycReviewService(app.db, createDiditClient(app.config), diditReader) : null;

  /** Bandeja contada desde la base: sin lector de Didit, o si Didit falla o tarda. */
  const kycFromDb = async (): Promise<OverviewInboxSource<OverviewKycExtra>> => {
    const yesterday = new Date(Date.now() - DAY_MS);
    // El último intento de cada verificación de cada cuenta viva: un reintento reemplaza al anterior, así una sesión
    // abandonada no se cuenta dos veces. "Ayer" toma los que ya estaban pedidos y sin resolver a esa hora.
    const rows = await app.db.$queryRaw<Array<{ type: string; count: number; oldest: Date | null; yesterday: number }>>`
      WITH latest AS (
        SELECT DISTINCT ON (v.user_id, v.verification_type)
               v.verification_type::text AS type, v.status::text AS status, v.requested_at, v.resolved_at
        FROM users.kyc_verification v
        JOIN users.users u ON u.id = v.user_id
        WHERE u.deleted_at IS NULL
        ORDER BY v.user_id, v.verification_type, v.requested_at DESC
      )
      SELECT type,
             (COUNT(*) FILTER (WHERE status IN ('pending', 'manual_review')))::int AS count,
             MIN(requested_at) FILTER (WHERE status IN ('pending', 'manual_review')) AS oldest,
             (COUNT(*) FILTER (WHERE requested_at <= ${yesterday} AND (resolved_at IS NULL OR resolved_at > ${yesterday})))::int AS yesterday
      FROM latest
      GROUP BY type`;
    const oldest = rows.reduce<Date | null>((min, row) => (row.oldest && (!min || row.oldest < min) ? row.oldest : min), null);
    const countOf = (type: string) => rows.find((row) => row.type === type)?.count ?? 0;
    return {
      count: rows.reduce((sum, row) => sum + row.count, 0),
      // La licencia solo la pide quien va a transportar; la identidad, todos.
      carriers: countOf("license"),
      senders: countOf("identity"),
      oldestAt: isoOf(oldest),
      yesterdayCount: rows.reduce((sum, row) => sum + row.yesterday, 0),
      breakdown: rows
        .filter((row) => row.count > 0)
        .map((row): OverviewBreakdownRow => ({ key: row.type, count: row.count }))
        .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key)),
    };
  };

  /**
   * Con una aplicación de Didit para el panel (`DIDIT_LIVE_API_KEY`), `/kyc` lista de Didit y no de la base: la bandeja
   * cuenta lo mismo que su pestaña "En revisión", así el número y la pantalla a la que lleva coinciden. Didit no deja
   * reconstruir "ayer", así que va `null`. Listar Didit es caro (pagina todo el historial por la red), así que el resultado
   * se guarda unos minutos y los pedidos simultáneos comparten la misma llamada.
   */
  const kycFromDidit = async (reviews: KycReviewService): Promise<OverviewInboxSource<OverviewKycExtra>> => {
    const { items } = await reviews.list({ q: "", status: "manual_review", page: 1, pageSize: DIDIT_OVERVIEW_PAGE_SIZE });
    const countOf = (type: string) => items.filter((row) => row.verificationType === type).length;
    const oldest = items.reduce<string | null>(
      (min, row) => (!min || new Date(row.requestedAt) < new Date(min) ? row.requestedAt : min),
      null
    );
    return {
      count: items.length,
      carriers: countOf("license"),
      senders: countOf("identity"),
      oldestAt: oldest ? new Date(oldest).toISOString() : null,
      yesterdayCount: null,
      breakdown: (["identity", "license"] as const)
        .map((key): OverviewBreakdownRow => ({ key, count: countOf(key) }))
        .filter((row) => row.count > 0)
        .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key)),
    };
  };

  const cacheMs = opts.kycOverviewCacheMs ?? KYC_OVERVIEW_CACHE_MS;
  const timeoutMs = opts.kycOverviewTimeoutMs ?? KYC_OVERVIEW_TIMEOUT_MS;
  let cached: { value: OverviewInboxSource<OverviewKycExtra>; expiresAt: number } | null = null;
  let inFlight: Promise<OverviewInboxSource<OverviewKycExtra>> | null = null;

  const kycFromDiditCached = (reviews: KycReviewService): Promise<OverviewInboxSource<OverviewKycExtra>> => {
    if (cached && cached.expiresAt > Date.now()) return Promise.resolve(cached.value);
    if (!inFlight) {
      inFlight = kycFromDidit(reviews)
        .then((value) => {
          cached = { value, expiresAt: Date.now() + cacheMs };
          return value;
        })
        .finally(() => {
          inFlight = null;
        });
    }
    return inFlight;
  };

  app.get("/admin/overview/kyc", { schema: { hide: true } }, async (): Promise<OverviewInboxSource<OverviewKycExtra>> => {
    if (!kycReviews) return kycFromDb();
    // Si Didit falla o tarda, la home no se rompe: degrada a la cuenta de la base (con "ayer"), que es la cola de la app.
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Didit no respondió en ${timeoutMs} ms`)), timeoutMs);
    });
    try {
      return await Promise.race([kycFromDiditCached(kycReviews), timeout]);
    } catch (err) {
      app.log.warn({ err }, "bandeja de KYC: Didit no disponible, se cuenta desde la base");
      return kycFromDb();
    } finally {
      clearTimeout(timer);
    }
  });

  app.get("/admin/overview/user-reports", { schema: { hide: true } }, async (): Promise<OverviewInboxSource<OverviewUserReportsExtra>> => {
    // Sin "ayer": `UserReport` no guarda cuándo se revisó. `blockRequested`: quien reportó además bloqueó al reportado.
    const [totals, breakdown] = await Promise.all([
      app.db.$queryRaw<Array<{ count: number; blocked: number; oldest: Date | null }>>`
        SELECT COUNT(*)::int AS count,
               (COUNT(*) FILTER (WHERE EXISTS (
                 SELECT 1 FROM users.user_blocks b WHERE b.blocker_id = r.reporter_id AND b.blocked_id = r.reported_id
               )))::int AS blocked,
               MIN(r.created_at) AS oldest
        FROM users.user_reports r
        WHERE r.status::text = 'pending'`,
      app.db.$queryRaw<Array<{ key: string; count: number }>>`
        SELECT r.reason::text AS key, COUNT(*)::int AS count
        FROM users.user_reports r
        WHERE r.status::text = 'pending'
        GROUP BY r.reason
        ORDER BY count DESC, key ASC`,
    ]);
    const row = totals[0];
    return {
      count: row?.count ?? 0,
      blockRequested: row?.blocked ?? 0,
      oldestAt: isoOf(row?.oldest),
      yesterdayCount: null,
      breakdown: breakdown.map((entry) => ({ key: entry.key, count: entry.count })),
    };
  });

  app.get("/admin/overview/sanctions-ending-today", { schema: { hide: true } }, async (): Promise<OverviewInboxSource> => {
    const now = new Date();
    const today = argentinaDayBounds(toArgentinaCalendarDateString(now));
    const yesterday = new Date(now.getTime() - DAY_MS);
    const yesterdayDay = argentinaDayBounds(toArgentinaCalendarDateString(yesterday));
    // "Ayer": las que vencían ese día, ya aplicadas y sin levantar a esta misma hora.
    const [rows, previous] = await Promise.all([
      app.db.$queryRaw<Array<{ key: string; count: number; oldest: Date | null }>>`
        SELECT s.type::text AS key, COUNT(*)::int AS count, MIN(s.ends_at) AS oldest
        FROM users.account_sanctions s
        WHERE s.ends_at >= ${today.start} AND s.ends_at < ${today.end} AND s.lifted_at IS NULL
        GROUP BY s.type
        ORDER BY count DESC, key ASC`,
      app.db.$queryRaw<Array<{ count: number }>>`
        SELECT COUNT(*)::int AS count
        FROM users.account_sanctions s
        WHERE s.ends_at >= ${yesterdayDay.start} AND s.ends_at < ${yesterdayDay.end}
          AND s.started_at <= ${yesterday} AND (s.lifted_at IS NULL OR s.lifted_at > ${yesterday})`,
    ]);
    const oldest = rows.reduce<Date | null>((min, row) => (row.oldest && (!min || row.oldest < min) ? row.oldest : min), null);
    return {
      count: rows.reduce((sum, row) => sum + row.count, 0),
      oldestAt: isoOf(oldest),
      yesterdayCount: previous[0]?.count ?? 0,
      breakdown: rows.map((row) => ({ key: row.key, count: row.count })),
    };
  });

  // La bitácora linkea un reporte de usuario a la ficha de la persona reportada. Un id inexistente no vuelve.
  app.post("/admin/user-reports/reported", { schema: { hide: true, body: reportedBody } }, async (request: FastifyRequest) => {
    const { ids } = request.body as { ids: string[] };
    const rows = await app.db.userReport.findMany({ where: { id: { in: ids } }, select: { id: true, reportedId: true } });
    return { reports: rows };
  });
}
