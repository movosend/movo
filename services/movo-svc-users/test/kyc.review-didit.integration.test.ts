import { randomUUID } from "node:crypto";
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import { FastifyInstance } from "fastify";
import { buildApp } from "../src/app";
import { DiditClient, DiditSessionReader, DiditSessionSummary } from "../src/adapters/didit-client";

/** Con un lector de Didit (`DIDIT_LIVE_API_KEY`), el listado y la evidencia de `/kyc` salen de Didit y no de la base. */
describe("Listado de KYC del panel leído de Didit", () => {
  let app: FastifyInstance;
  let sessions: DiditSessionSummary[] = [];
  let personStatuses = new Map<string, DiditPersonStatus>();
  let decisions: Record<string, { rawStatus: string; decision: unknown }> = {};
  const decisionCalls: string[] = [];
  const statusUpdates: Array<{ vendorData: string; status: string; reason: string }> = [];
  const sessionUpdates: Array<{ sessionId: string; newStatus: string; comment?: string }> = [];

  const reader: DiditSessionReader = {
    async listSessions() {
      return sessions;
    },
    async listPersonStatuses() {
      return personStatuses;
    },
    async updateSessionStatus(input) {
      sessionUpdates.push(input);
    },
    async updatePersonStatus(vendorData, status, reason) {
      statusUpdates.push({ vendorData, status, reason });
      return status;
    },
    async getSessionDecision(sessionId) {
      decisionCalls.push(sessionId);
      const found = decisions[sessionId];
      return found ? { sessionId, ...found } : null;
    },
  };
  const client: DiditClient = {
    async createSession() {
      throw new Error("no usado");
    },
    async getSessionDecision() {
      throw new Error("el panel no debe leer con el cliente de DIDIT_API_KEY si hay lector");
    },
    async updateSessionStatus() {
      throw new Error("no usado");
    },
  };

  const session = (over: Partial<DiditSessionSummary>): DiditSessionSummary => ({
    sessionId: randomUUID(),
    rawStatus: "Approved",
    vendorData: null,
    fullName: null,
    portraitImage: null,
    documentType: "Identity Card",
    createdAt: "2026-10-01T10:00:00.000Z",
    warnings: [],
    ...over,
  });

  beforeAll(async () => {
    process.env.JWT_SECRET = "test-secret";
    process.env.DATABASE_URL = process.env.DATABASE_URL || "postgresql://movo:movo_local_pw@localhost:5432/movo";
    process.env.REDIS_URL = process.env.REDIS_URL || "redis://localhost:6379";
    app = buildApp({ diditClient: client, diditReader: reader });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    sessions = [];
    personStatuses = new Map();
    decisions = {};
    decisionCalls.length = 0;
    statusUpdates.length = 0;
    sessionUpdates.length = 0;
    await app.db.$executeRawUnsafe("TRUNCATE TABLE users.users RESTART IDENTITY CASCADE");
  });

  const list = (query = "") => app.inject({ method: "GET", url: `/internal/admin/kyc/reviews${query}` });

  it("la bandeja de KYC de la home cuenta lo que está en revisión en Didit, no lo de la base", async () => {
    const lucas = randomUUID();
    const pedro = randomUUID();
    sessions = [
      session({ vendorData: lucas, rawStatus: "In Review", documentType: "Driver's License", createdAt: "2026-10-03T10:00:00.000Z" }),
      session({ vendorData: lucas, rawStatus: "Approved", createdAt: "2026-10-02T10:00:00.000Z" }),
      session({ vendorData: pedro, rawStatus: "In Review", createdAt: "2026-10-01T10:00:00.000Z" }),
      session({ vendorData: randomUUID(), rawStatus: "Approved" }),
    ];

    const response = await app.inject({ method: "GET", url: "/internal/admin/overview/kyc" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      count: 2,
      carriers: 1,
      senders: 1,
      oldestAt: "2026-10-01T10:00:00.000Z",
      yesterdayCount: null,
      breakdown: [
        { key: "identity", count: 1 },
        { key: "license", count: 1 },
      ],
    });
  });

  it("muestra la última sesión de cada persona y tipo con su estado, sin depender de la base", async () => {
    const lucas = randomUUID();
    sessions = [
      session({
        vendorData: lucas,
        fullName: "Lucas Dalmagro",
        documentType: "Driver's License",
        createdAt: "2026-11-19T10:00:00.000Z",
      }),
      session({
        vendorData: lucas,
        fullName: "Lucas Dalmagro",
        createdAt: "2026-10-14T10:00:00.000Z",
      }),
      session({
        vendorData: randomUUID(),
        rawStatus: "Expired",
        createdAt: "2026-10-01T10:00:00.000Z",
      }),
      session({
        vendorData: randomUUID(),
        fullName: "Paulina Yorlano",
        rawStatus: "In Review",
        warnings: ["Posible fraude"],
      }),
    ];

    const res = await list();
    expect(res.statusCode).toBe(200);
    const body = res.json();
    // Lucas tiene licencia e identidad: una fila por cada una.
    expect(body.total).toBe(4);
    expect(body.items[0]).toMatchObject({
      sessionId: sessions[0]!.sessionId,
      userId: lucas,
      fullName: "Lucas Dalmagro",
      verificationType: "license",
      status: "approved",
      inReviewSince: null,
    });
    expect(body.items[1]).toMatchObject({ sessionId: sessions[1]!.sessionId, verificationType: "identity" });
    expect(body.items[2]).toMatchObject({
      status: "expired",
      fullName: sessions[2]!.vendorData,
    });
    expect(body.items[3]).toMatchObject({
      status: "manual_review",
      reason: "Posible fraude",
      inReviewSince: sessions[3]!.createdAt,
    });
  });

  it("una última sesión sin datos (abierta y vencida) toma el nombre y la foto de otra sesión de la misma persona", async () => {
    const guille = randomUUID();
    sessions = [
      session({
        vendorData: guille,
        rawStatus: "Expired",
        createdAt: "2026-08-24T20:05:54.000Z",
      }),
      session({
        vendorData: guille,
        fullName: "Guillermo Santiago Gomez Ingaramo",
        portraitImage: "https://didit.test/portrait.jpg",
        createdAt: "2026-08-24T20:01:59.000Z",
      }),
    ];

    const res = await list();
    expect(res.json().total).toBe(1);
    expect(res.json().items[0]).toMatchObject({
      sessionId: sessions[0]!.sessionId,
      status: "expired",
      fullName: "Guillermo Santiago Gomez Ingaramo",
      photoUrl: "https://didit.test/portrait.jpg",
    });

    decisions[sessions[0]!.sessionId] = {
      rawStatus: "Expired",
      decision: { status: "Expired", vendor_data: guille },
    };
    const detail = await app.inject({
      method: "GET",
      url: `/internal/admin/kyc/reviews/${sessions[0]!.sessionId}`,
    });
    expect(detail.json()).toMatchObject({
      fullName: "Guillermo Santiago Gomez Ingaramo",
      status: "expired",
    });
  });

  it("filtra por el estado de la verificación; las que no llegaron a decidirse van juntas", async () => {
    sessions = [
      session({ vendorData: randomUUID(), fullName: "Pablo", rawStatus: "In Review" }),
      session({ vendorData: randomUUID(), fullName: "Lucas", rawStatus: "Declined" }),
      session({ vendorData: randomUUID(), fullName: "Alena", rawStatus: "Approved" }),
      session({ vendorData: randomUUID(), fullName: "Pedro", rawStatus: "Expired" }),
      session({ vendorData: randomUUID(), fullName: "Tomás", rawStatus: "Not Started" }),
    ];
    const names = async (status: string) =>
      (await list(`?status=${status}`)).json().items.map((row: { fullName: string }) => row.fullName);

    // Una rechazada se muestra en revisión: todavía se puede aprobar desde el panel.
    expect(await names("manual_review")).toEqual(["Pablo", "Lucas"]);
    expect(await names("rejected")).toEqual([]);
    expect(await names("approved")).toEqual(["Alena"]);
    expect(await names("unfinished")).toEqual(["Pedro", "Tomás"]);
    // Los contadores de las pestañas no dependen del filtro de estado.
    expect((await list("?status=approved")).json().statusCounts).toEqual({
      manual_review: 2,
      approved: 1,
      rejected: 0,
      unfinished: 2,
    });
    expect((await list("?status=otro")).statusCode).toBe(400);
  });

  it("usa el nombre de la cuenta de Movo si Didit no leyó el documento, y busca sin acentos", async () => {
    const user = await app.db.user.create({
      data: {
        email: `${randomUUID()}@example.com`,
        phone: `+549351${Math.floor(1000000 + Math.random() * 8999999)}`,
        firstName: "Tomás",
        lastName: "Vergara",
        passwordHash: "hash",
        phoneVerified: true,
      },
    });
    sessions = [session({ vendorData: user.id }), session({ vendorData: randomUUID(), fullName: "Pedro Yorlano" })];

    const res = await list("?q=tomas");
    expect(res.json().items).toHaveLength(1);
    expect(res.json().items[0]).toMatchObject({
      userId: user.id,
      fullName: "Tomás Vergara",
    });
  });

  it("filtra por tipo y pagina", async () => {
    sessions = [
      session({ vendorData: randomUUID(), documentType: "Driver's License" }),
      session({ vendorData: randomUUID() }),
      session({ vendorData: randomUUID() }),
    ];
    const licenses = await list("?type=license");
    expect(licenses.json().total).toBe(1);
    const page2 = await list("?type=identity&pageSize=1&page=2");
    expect(page2.json()).toMatchObject({ total: 2, page: 2 });
    expect(page2.json().items[0].sessionId).toBe(sessions[2]!.sessionId);
  });

  it("abre el detalle y la evidencia de una sesión que Movo no tiene en su base", async () => {
    const sessionId = randomUUID();
    decisions[sessionId] = {
      rawStatus: "Approved",
      decision: {
        session_id: sessionId,
        status: "Approved",
        vendor_data: "consola",
        created_at: "2026-10-14T10:00:00.000Z",
        id_verifications: [
          {
            first_name: "LUCAS",
            last_name: "DALMAGRO",
            document_type: "Identity Card",
            expiration_date: "2031-01-01",
            front_image: "https://didit.test/front.jpg",
          },
        ],
      },
    };

    const detail = await app.inject({
      method: "GET",
      url: `/internal/admin/kyc/reviews/${sessionId}`,
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json()).toMatchObject({
      sessionId,
      fullName: "LUCAS DALMAGRO",
      status: "approved",
      decidable: true,
      expirationDate: "2031-01-01",
      history: [],
    });

    const evidence = await app.inject({
      method: "GET",
      url: `/internal/admin/kyc/reviews/${sessionId}/evidence`,
    });
    expect(evidence.statusCode).toBe(200);
    expect(evidence.json().images.documentFront).toBe("https://didit.test/front.jpg");
    expect(decisionCalls).toEqual([sessionId, sessionId]);
  });

  it("lee, aprueba o bloquea en Didit a la persona por el id de su cuenta (vendor_data)", async () => {
    const pablo = randomUUID();
    personStatuses = new Map([[pablo, "in_review"]]);
    const url = (id: string) => `/internal/admin/users/${id}/didit-status`;

    expect((await app.inject({ method: "GET", url: url(pablo) })).json()).toEqual({ userId: pablo, personStatus: "in_review" });
    // Una persona que Didit no conoce.
    const other = randomUUID();
    expect((await app.inject({ method: "GET", url: url(other) })).json()).toEqual({ userId: other, personStatus: null });

    const set = (payload: Record<string, unknown>) =>
      app.inject({ method: "POST", url: url(pablo), headers: { "x-user-id": randomUUID() }, payload });
    const res = await set({ status: "active", reason: "  Revisado a mano  " });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ userId: pablo, personStatus: "active" });
    expect(statusUpdates).toEqual([{ vendorData: pablo, status: "active", reason: "Revisado a mano" }]);
    expect((await set({ status: "in_review", reason: "Revisado a mano" })).statusCode).toBe(400);
    expect((await set({ status: "blocked", reason: "corto" })).statusCode).toBe(400);
    expect(statusUpdates).toHaveLength(1);
  });

  it("aprueba una rechazada o rechaza una aprobada pidiéndoselo a Didit; lo que ya está así es 409", async () => {
    const lucia = randomUUID();
    const sessionId = randomUUID();
    decisions = { [sessionId]: { rawStatus: "Declined", decision: { vendor_data: lucia, created_at: "2026-10-01T10:00:00.000Z" } } };
    const decide = (decision: string) =>
      app.inject({
        method: "POST",
        url: `/internal/admin/kyc/reviews/${sessionId}/decision`,
        headers: { "x-user-id": randomUUID() },
        payload: { decision, reason: "Revisado a mano en el panel" },
      });

    expect((await app.inject({ method: "GET", url: `/internal/admin/kyc/reviews/${sessionId}` })).json()).toMatchObject({
      status: "manual_review",
      decidable: true,
    });
    const res = await decide("approved");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ sessionId, userId: lucia, status: "approved" });
    expect(sessionUpdates).toEqual([{ sessionId, newStatus: "Approved", comment: "Revisado a mano en el panel" }]);

    // Didit ya la tiene rechazada: rechazarla de nuevo no se pide.
    const again = await decide("rejected");
    expect(again.statusCode).toBe(409);
    expect(again.json().error.code).toBe("KYC_REVIEW_STATUS_CHANGED");
    expect(sessionUpdates).toHaveLength(1);
  });

  it("404 si Didit tampoco conoce la sesión", async () => {
    const res = await app.inject({
      method: "GET",
      url: `/internal/admin/kyc/reviews/${randomUUID()}`,
    });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe("KYC_SESSION_NOT_FOUND");
  });
});
