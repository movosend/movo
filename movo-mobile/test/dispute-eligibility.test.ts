import { DisputeReason, DisputeStatus, type DisputeDetail } from "@movo/shared/dist/types/dispute";
import { ShipmentStatus } from "@movo/shared/dist/types/shipment";
import {
  disputeEntry,
  isClosedByDispute,
  statementAction,
  viewerDisputeRole,
} from "../src/lib/dispute-eligibility";

const NOW = new Date("2026-12-10T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY).toISOString();

const base = { status: ShipmentStatus.IN_TRANSIT, deliveredAt: null, dispute: null, resolvedDisputes: [] };

describe("disputeEntry (MOVO-335)", () => {
  it("en camino se puede abrir, sin plazo", () => {
    expect(disputeEntry(base, NOW)).toEqual({ kind: "open", deadline: null });
  });

  it.each([
    ShipmentStatus.ASSIGNED,
    ShipmentStatus.PUBLISHED,
    ShipmentStatus.CANCELLED,
    ShipmentStatus.AWAITING_RECEIVER_CONFIRMATION,
  ])("nunca en %s", (status) => {
    expect(disputeEntry({ ...base, status }, NOW)).toEqual({ kind: "none" });
  });

  it.each([ShipmentStatus.DELIVERED, ShipmentStatus.COMPLETED])(
    "%s: se puede abrir dentro de los 7 días de la entrega, con el plazo",
    (status) => {
      const deliveredAt = daysAgo(6);
      expect(disputeEntry({ ...base, status, deliveredAt }, NOW)).toEqual({
        kind: "open",
        deadline: new Date(new Date(deliveredAt).getTime() + 7 * DAY),
      });
    },
  );

  it.each([ShipmentStatus.DELIVERED, ShipmentStatus.COMPLETED])("%s: fuera de los 7 días ya no", (status) => {
    expect(disputeEntry({ ...base, status, deliveredAt: daysAgo(7) }, NOW)).toEqual({ kind: "none" });
    expect(disputeEntry({ ...base, status, deliveredAt: daysAgo(10) }, NOW)).toEqual({ kind: "none" });
  });

  it("completed sin deliveredAt no ofrece reclamar", () => {
    expect(disputeEntry({ ...base, status: ShipmentStatus.COMPLETED }, NOW)).toEqual({ kind: "none" });
  });

  it("con una disputa sin resolver: 'Ver disputa', en cualquier estado", () => {
    const dispute = { id: "dsp_1", reason: DisputeReason.DAMAGED, openedByRole: "sender" as const, openedAt: daysAgo(1) };
    expect(disputeEntry({ ...base, status: ShipmentStatus.DISPUTED, dispute }, NOW)).toEqual({
      kind: "view",
      disputeId: "dsp_1",
    });
  });

  it("un envío que ya tuvo una disputa resuelta no ofrece abrir otra", () => {
    const resolved = {
      id: "dsp_1",
      reason: DisputeReason.PICKUP_NO_SHOW,
      openedByRole: null,
      openedAt: daysAgo(3),
      outcome: "carrier" as const,
      resolvedAt: daysAgo(1),
    };
    expect(
      disputeEntry({ ...base, status: ShipmentStatus.COMPLETED, deliveredAt: daysAgo(1), resolvedDisputes: [resolved] }, NOW),
    ).toEqual({ kind: "none" });
  });
});

describe("statementAction (MOVO-335)", () => {
  const dispute = (overrides: Partial<DisputeDetail> = {}): Pick<DisputeDetail, "status" | "openedBy" | "statements"> => ({
    status: DisputeStatus.OPEN,
    openedBy: "sender",
    statements: [],
    ...overrides,
  });
  const statement = (authorId: string, kind: "statement" | "amendment") => ({
    id: `${authorId}-${kind}`,
    authorId,
    authorRole: "carrier" as const,
    kind,
    text: "x",
    photos: [],
    createdAt: daysAgo(0),
  });

  it("la contraparte cuenta su versión; quien la abrió agrega evidencia", () => {
    expect(statementAction(dispute(), "carrier")).toBe("statement");
    expect(statementAction(dispute(), "receiver")).toBe("statement");
    expect(statementAction(dispute(), "sender")).toBe("amendment");
  });

  it("una sola vez cada uno", () => {
    const used = dispute({ statements: [statement("carrier", "statement"), statement("sender", "amendment")] });
    expect(statementAction(used, "carrier")).toBeNull();
    expect(statementAction(used, "sender")).toBeNull();
    expect(statementAction(used, "receiver")).toBe("statement");
  });

  it("en una disputa de sistema las tres partes cargan un descargo y nadie amplía", () => {
    const system = dispute({ openedBy: null });
    expect(statementAction(system, "sender")).toBe("statement");
    expect(statementAction(system, "carrier")).toBe("statement");
    expect(statementAction(system, "receiver")).toBe("statement");
  });

  it.each([DisputeStatus.RESOLVING, DisputeStatus.RESOLVED])("%s: sin acciones", (status) => {
    expect(statementAction(dispute({ status }), "carrier")).toBeNull();
  });

  it("sin usuario, nada", () => {
    expect(statementAction(dispute(), undefined)).toBeNull();
  });
});

describe("viewerDisputeRole", () => {
  const shipment = { senderId: "s", receiverId: "r", carrierId: "c" };
  it("devuelve el rol de quien mira", () => {
    expect(viewerDisputeRole(shipment, "s")).toBe("sender");
    expect(viewerDisputeRole(shipment, "r")).toBe("receiver");
    expect(viewerDisputeRole(shipment, "c")).toBe("carrier");
    expect(viewerDisputeRole(shipment, "x")).toBeNull();
  });
});

describe("isClosedByDispute (MOVO-365)", () => {
  const event = (fromStatus: ShipmentStatus | null, toStatus: ShipmentStatus) => ({ fromStatus, toStatus });

  it("completed por una disputa sin pasar por la entrega: cerrado por disputa", () => {
    expect(
      isClosedByDispute(ShipmentStatus.COMPLETED, [
        event(ShipmentStatus.ASSIGNED, ShipmentStatus.DISPUTED),
        event(ShipmentStatus.DISPUTED, ShipmentStatus.COMPLETED),
      ]),
    ).toBe(true);
  });

  it("entregado y cerrado normalmente, o disputado después de la entrega: no", () => {
    const delivered = [
      event(ShipmentStatus.IN_TRANSIT, ShipmentStatus.DELIVERED),
      event(ShipmentStatus.DELIVERED, ShipmentStatus.COMPLETED),
    ];
    expect(isClosedByDispute(ShipmentStatus.COMPLETED, delivered)).toBe(false);
    expect(
      isClosedByDispute(ShipmentStatus.COMPLETED, [
        ...delivered,
        event(ShipmentStatus.COMPLETED, ShipmentStatus.DISPUTED),
        event(ShipmentStatus.DISPUTED, ShipmentStatus.COMPLETED),
      ]),
    ).toBe(false);
  });

  it("otro estado o sin eventos: no", () => {
    expect(isClosedByDispute(ShipmentStatus.CANCELLED, [event(ShipmentStatus.DISPUTED, ShipmentStatus.CANCELLED)])).toBe(false);
    expect(isClosedByDispute(ShipmentStatus.COMPLETED, undefined)).toBe(false);
  });
});
