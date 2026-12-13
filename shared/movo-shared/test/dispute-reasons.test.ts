import { describe, expect, it } from "vitest";
import {
  DisputeReason,
  USER_SELECTABLE_DISPUTE_REASONS,
  disputeReasonsFor,
} from "../src/types/dispute";
import { ShipmentStatus } from "../src/types/shipment";

describe("disputeReasonsFor", () => {
  it("en camino solo ofrece lo que puede pasar antes de la entrega", () => {
    expect(disputeReasonsFor(ShipmentStatus.IN_TRANSIT)).toEqual([
      DisputeReason.NOT_DELIVERED,
      DisputeReason.OTHER,
    ]);
  });

  it.each([ShipmentStatus.DELIVERED, ShipmentStatus.COMPLETED])(
    "%s ofrece los cuatro motivos",
    (status) => {
      expect(disputeReasonsFor(status)).toEqual(
        USER_SELECTABLE_DISPUTE_REASONS,
      );
    },
  );

  it.each(
    Object.values(ShipmentStatus).filter(
      (status) =>
        ![
          ShipmentStatus.IN_TRANSIT,
          ShipmentStatus.DELIVERED,
          ShipmentStatus.COMPLETED,
        ].includes(status),
    ),
  )("%s no ofrece ninguno", (status) => {
    expect(disputeReasonsFor(status)).toEqual([]);
  });
});
