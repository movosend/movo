import { act, fireEvent, render } from "@testing-library/react-native";
import { DisputeReason, DisputeStatus, type DisputeDetail } from "@movo/shared/dist/types/dispute";
import { ShipmentStatus } from "@movo/shared/dist/types/shipment";
import DisputeScreen from "../app/(app)/disputes/[id]";

const mockPush = jest.fn();
let mockDispute: DisputeDetail | undefined;
let mockShipment: Record<string, unknown> | undefined;
let mockUserId = "carrier-1";

jest.mock("expo-router", () => ({
  useLocalSearchParams: () => ({ id: "dsp_1" }),
  router: { back: jest.fn(), canGoBack: () => true, replace: jest.fn(), push: (...args: unknown[]) => mockPush(...args) },
}));
jest.mock("../src/store/auth-store", () => ({
  useAuthStore: (selector: (state: unknown) => unknown) => selector({ user: { userId: mockUserId } }),
}));
jest.mock("../src/hooks/use-disputes", () => ({
  useDispute: () => ({ data: mockDispute, isLoading: false, isError: false, refetch: jest.fn(), isRefetching: false }),
}));
jest.mock("../src/hooks/use-shipments", () => ({
  useShipment: () => ({ data: mockShipment }),
}));

const OPENED_AT = "2026-12-04T13:12:00.000Z";

function dispute(overrides: Partial<DisputeDetail> = {}): DisputeDetail {
  return {
    id: "dsp_1",
    shipmentId: "shp_1",
    openedBy: "sender-1",
    openedByRole: "sender",
    reason: DisputeReason.DAMAGED,
    description: "La caja llegó aplastada",
    status: DisputeStatus.OPEN,
    openedAt: OPENED_AT,
    photos: [],
    statements: [],
    ...overrides,
  };
}

function statement(authorId: string, authorRole: "sender" | "receiver" | "carrier", kind: "statement" | "amendment", text: string) {
  return { id: `${authorId}-${kind}`, authorId, authorRole, kind, text, photos: [], createdAt: OPENED_AT };
}

const SHIPMENT = {
  id: "shp_1",
  senderId: "sender-1",
  receiverId: "receiver-1",
  carrierId: "carrier-1",
  status: ShipmentStatus.DISPUTED,
  resolvedDisputes: [],
};

describe("DisputeScreen (MOVO-335)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockDispute = dispute();
    mockShipment = SHIPMENT;
    mockUserId = "carrier-1";
  });

  it("abierta, vista por la contraparte: reclamo con autor, sin descargos y 'Contar mi versión'", async () => {
    const { getByTestId, getByText } = await render(<DisputeScreen />);

    expect(getByText("ABIERTA")).toBeTruthy();
    expect(getByTestId("dispute-reason").props.children).toBe("Llegó dañado");
    expect(getByText("La caja llegó aplastada")).toBeTruthy();
    expect(getByTestId("dispute-no-statements")).toBeTruthy();
    expect(getByText("Contar mi versión")).toBeTruthy();
    await act(async () => {
      fireEvent.press(getByTestId("dispute-action-button"));
    });
    expect(mockPush).toHaveBeenCalledWith("/disputes/dsp_1/statement");
  });

  it("quien la abrió ve 'Agregar evidencia' una sola vez", async () => {
    mockUserId = "sender-1";
    const first = await render(<DisputeScreen />);
    expect(first.getByText("Agregar evidencia")).toBeTruthy();
    await first.unmount();

    mockDispute = dispute({ statements: [statement("sender-1", "sender", "amendment", "Más fotos")] });
    const { queryByTestId, getByTestId } = await render(<DisputeScreen />);
    expect(queryByTestId("dispute-action")).toBeNull();
    expect(getByTestId("dispute-statement-done")).toBeTruthy();
  });

  it("después de cargar su versión, la contraparte ya no tiene el botón y ve los descargos en orden", async () => {
    mockDispute = dispute({
      statements: [
        statement("receiver-1", "receiver", "statement", "Lo recibí así"),
        statement("carrier-1", "carrier", "statement", "Lo entregué bien"),
      ],
    });
    const { queryByTestId, getByTestId } = await render(<DisputeScreen />);

    expect(queryByTestId("dispute-action")).toBeNull();
    expect(getByTestId("dispute-statement-0")).toBeTruthy();
    expect(getByTestId("dispute-statement-1")).toBeTruthy();
    expect(getByTestId("dispute-statement-done").props.children).toBe(
      "Ya cargaste tu versión. Te avisamos cuando se resuelva.",
    );
  });

  it("disputa de sistema: sin autor, con el texto de Movo, y cualquier parte cuenta su versión", async () => {
    mockUserId = "sender-1";
    mockDispute = dispute({ openedBy: null, openedByRole: null, reason: DisputeReason.PICKUP_NO_SHOW });
    const { getByTestId, getByText, queryByTestId } = await render(<DisputeScreen />);

    expect(getByTestId("dispute-system-claim")).toBeTruthy();
    expect(getByText("La abrió Movo porque el retiro no se concretó en el horario acordado.")).toBeTruthy();
    expect(queryByTestId("dispute-claim")).toBeNull();
    expect(getByText("Contar mi versión")).toBeTruthy();
  });

  it("resolviéndose: aviso y sin acciones", async () => {
    mockDispute = dispute({ status: DisputeStatus.RESOLVING });
    const { getByTestId, getByText, queryByTestId } = await render(<DisputeScreen />);

    expect(getByText("EN REVISIÓN")).toBeTruthy();
    expect(getByTestId("dispute-resolving")).toBeTruthy();
    expect(queryByTestId("dispute-action")).toBeNull();
  });

  it("resuelta: a favor de quién, según quien mira, sin montos", async () => {
    mockDispute = dispute({ status: DisputeStatus.RESOLVED });
    mockShipment = {
      ...SHIPMENT,
      status: ShipmentStatus.COMPLETED,
      resolvedDisputes: [
        { id: "dsp_1", reason: DisputeReason.DAMAGED, openedByRole: "sender", openedAt: OPENED_AT, outcome: "carrier", resolvedAt: OPENED_AT },
      ],
    };
    const asCarrier = await render(<DisputeScreen />);
    expect(asCarrier.getByText("RESUELTA")).toBeTruthy();
    expect(asCarrier.getByTestId("dispute-resolved-outcome").props.children).toBe("Se resolvió a tu favor.");
    expect(asCarrier.queryByTestId("dispute-action")).toBeNull();
    expect(asCarrier.queryByText(/\$/)).toBeNull();
    await asCarrier.unmount();

    mockUserId = "sender-1";
    const asSender = await render(<DisputeScreen />);
    expect(asSender.getByTestId("dispute-resolved-outcome").props.children).toBe(
      "Se resolvió a favor del transportista.",
    );
  });
});
