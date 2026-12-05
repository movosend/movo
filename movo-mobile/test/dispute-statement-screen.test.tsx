import { act, fireEvent, render } from "@testing-library/react-native";
import { ApiError } from "@movo/shared/dist/errors/api-error";
import { DisputeReason, DisputeStatus, type DisputeDetail } from "@movo/shared/dist/types/dispute";
import DisputeStatementScreen from "../app/(app)/disputes/[id]/statement";

const mockBack = jest.fn();
const mockSubmit = jest.fn();
const mockRefetch = jest.fn();
let mockDispute: DisputeDetail;
let mockUserId = "carrier-1";

jest.mock("expo-router", () => ({
  useLocalSearchParams: () => ({ id: "dsp_1" }),
  router: { back: () => mockBack(), canGoBack: () => true, replace: jest.fn() },
}));
jest.mock("expo-crypto", () => ({ randomUUID: () => "local-1" }));
jest.mock("../src/store/auth-store", () => ({
  useAuthStore: (selector: (state: unknown) => unknown) => selector({ user: { userId: mockUserId } }),
}));
jest.mock("../src/hooks/use-disputes", () => ({
  useDispute: () => ({ data: mockDispute, isLoading: false, refetch: mockRefetch }),
  useSubmitDisputeStatement: () => ({ mutateAsync: (input: unknown) => mockSubmit(input), isPending: false }),
  useDisputePhotos: () => ({
    photos: [],
    add: jest.fn(),
    retry: jest.fn(),
    remove: jest.fn(),
    reset: jest.fn(),
    uploadedKeys: [],
    canAddMore: true,
    hasPending: false,
    max: 4,
  }),
}));

const DISPUTE: DisputeDetail = {
  id: "dsp_1",
  shipmentId: "shp_1",
  openedBy: "sender-1",
  openedByRole: "sender",
  reason: DisputeReason.DAMAGED,
  description: "x",
  status: DisputeStatus.OPEN,
  openedAt: "2026-12-04T13:12:00.000Z",
  photos: [],
  statements: [],
};

async function writeAndSend(getByTestId: (id: string) => Parameters<typeof fireEvent.press>[0]) {
  await act(async () => {
    fireEvent.changeText(getByTestId("dispute-statement-form-text"), "Lo entregué bien");
  });
  await act(async () => {
    fireEvent.press(getByTestId("dispute-statement-form-submit"));
  });
}

describe("DisputeStatementScreen (MOVO-335)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockDispute = DISPUTE;
    mockUserId = "carrier-1";
    mockSubmit.mockResolvedValue(DISPUTE);
  });

  it("la contraparte manda su versión y vuelve al expediente", async () => {
    const { getByTestId, getAllByText } = await render(<DisputeStatementScreen />);

    expect(getAllByText("Contar mi versión").length).toBeGreaterThan(0);
    await writeAndSend(getByTestId);

    expect(mockSubmit).toHaveBeenCalledWith({ text: "Lo entregué bien" });
    expect(mockBack).toHaveBeenCalled();
  });

  it("quien abrió la disputa agrega evidencia", async () => {
    mockUserId = "sender-1";
    const { getAllByText } = await render(<DisputeStatementScreen />);

    expect(getAllByText("Agregar evidencia").length).toBeGreaterThan(0);
  });

  it.each(["DISPUTE_STATEMENT_ALREADY_SUBMITTED", "DISPUTE_NOT_OPEN"] as const)(
    "409 %s refresca y vuelve al expediente",
    async (code) => {
      mockSubmit.mockRejectedValue(new ApiError(409, code, "x"));
      const { getByTestId } = await render(<DisputeStatementScreen />);

      await writeAndSend(getByTestId);

      expect(mockRefetch).toHaveBeenCalled();
      expect(mockBack).toHaveBeenCalled();
    },
  );

  it("con lo suyo ya cargado no muestra el formulario", async () => {
    mockDispute = {
      ...DISPUTE,
      statements: [
        { id: "s1", authorId: "carrier-1", authorRole: "carrier", kind: "statement", text: "x", photos: [], createdAt: DISPUTE.openedAt },
      ],
    };
    const { getByTestId, queryByTestId } = await render(<DisputeStatementScreen />);

    expect(getByTestId("dispute-statement-unavailable")).toBeTruthy();
    expect(queryByTestId("dispute-statement-form")).toBeNull();
  });
});
