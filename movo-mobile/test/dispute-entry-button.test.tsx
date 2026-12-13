import { act, fireEvent, render } from "@testing-library/react-native";
import { DisputeReason } from "@movo/shared/dist/types/dispute";
import { ShipmentStatus } from "@movo/shared/dist/types/shipment";
import { DisputeEntryButton } from "../components/disputes/dispute-entry-button";
import { ShipmentStatusBadge } from "../components/shipments/status-badge";

const mockPush = jest.fn();
jest.mock("expo-router", () => ({ router: { push: (...args: unknown[]) => mockPush(...args) } }));

const NOW = new Date("2026-12-10T15:00:00.000Z");
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000).toISOString();

const base = { id: "shp_1", status: ShipmentStatus.IN_TRANSIT, deliveredAt: null, dispute: null, resolvedDisputes: [] };

describe("DisputeEntryButton (MOVO-335)", () => {
  beforeEach(() => jest.clearAllMocks());

  it("en camino: 'Tengo un problema' sin plazo, y abre el wizard", async () => {
    const { getByText, queryByTestId, getByTestId } = await render(
      <DisputeEntryButton shipment={base} now={NOW} testID="entry" />,
    );

    expect(getByText("Tengo un problema con este envío")).toBeTruthy();
    expect(queryByTestId("entry-deadline")).toBeNull();
    await act(async () => {
      fireEvent.press(getByTestId("entry-button"));
    });
    expect(mockPush).toHaveBeenCalledWith("/shipments/shp_1/dispute");
  });

  it("completed dentro de los 7 días: botón con el plazo", async () => {
    const { getByTestId } = await render(
      <DisputeEntryButton
        shipment={{ ...base, status: ShipmentStatus.COMPLETED, deliveredAt: "2026-12-08T15:00:00.000Z" }}
        now={NOW}
        testID="entry"
      />,
    );

    expect(getByTestId("entry-deadline").props.children).toEqual(["Podés reclamar hasta el ", "15 dic", "."]);
  });

  it("completed fuera de los 7 días o asignado: nada", async () => {
    const late = await render(
      <DisputeEntryButton shipment={{ ...base, status: ShipmentStatus.COMPLETED, deliveredAt: daysAgo(8) }} now={NOW} testID="entry" />,
    );
    expect(late.queryByTestId("entry")).toBeNull();
    await late.unmount();

    const assigned = await render(
      <DisputeEntryButton shipment={{ ...base, status: ShipmentStatus.ASSIGNED }} now={NOW} testID="entry" />,
    );
    expect(assigned.queryByTestId("entry")).toBeNull();
  });

  it("con una disputa abierta: 'Ver disputa' abre el expediente", async () => {
    const dispute = { id: "dsp_1", reason: DisputeReason.DAMAGED, openedByRole: "sender" as const, openedAt: daysAgo(1) };
    const { getByText, getByTestId } = await render(
      <DisputeEntryButton shipment={{ ...base, status: ShipmentStatus.DISPUTED, dispute }} now={NOW} testID="entry" />,
    );

    expect(getByText("Ver disputa")).toBeTruthy();
    await act(async () => {
      fireEvent.press(getByTestId("entry-button"));
    });
    expect(mockPush).toHaveBeenCalledWith("/disputes/dsp_1");
  });
});

describe("ShipmentStatusBadge: Cerrado por disputa (MOVO-365)", () => {
  it("un completed cerrado por disputa dice 'Cerrado por disputa'; uno normal, 'Completado'", async () => {
    const closed = await render(<ShipmentStatusBadge status={ShipmentStatus.COMPLETED} closedByDispute testID="b" />);
    expect(closed.getByText("Cerrado por disputa")).toBeTruthy();
    await closed.unmount();

    const normal = await render(<ShipmentStatusBadge status={ShipmentStatus.COMPLETED} testID="b" />);
    expect(normal.queryByText("Cerrado por disputa")).toBeNull();
    expect(normal.getByText("Completado")).toBeTruthy();
  });
});
