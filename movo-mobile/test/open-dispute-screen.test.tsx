import { Alert, type AlertButton } from "react-native";
import { act, fireEvent, render } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ApiError } from "@movo/shared/dist/errors/api-error";
import { DisputeReason } from "@movo/shared/dist/types/dispute";
import { ShipmentStatus } from "@movo/shared/dist/types/shipment";
import OpenDisputeScreen from "../app/(app)/shipments/[id]/dispute";

const mockReplace = jest.fn();
const mockDismissTo = jest.fn();
const mockBack = jest.fn();
const mockOpen = jest.fn();
const mockPresign = jest.fn();
const mockUpload = jest.fn();
const mockPickGallery = jest.fn();
let mockShipment: Record<string, unknown> | undefined;
let mockUserId = "sender-1";
let mockUuid = 0;

jest.mock("expo-router", () => ({
  useLocalSearchParams: () => ({ id: "shp_1" }),
  router: {
    back: () => mockBack(),
    canGoBack: () => true,
    replace: (...args: unknown[]) => mockReplace(...args),
    dismissTo: (...args: unknown[]) => mockDismissTo(...args),
    push: jest.fn(),
  },
}));
jest.mock("expo-crypto", () => ({ randomUUID: () => `local-${++mockUuid}` }));
jest.mock("../src/store/auth-store", () => ({
  useAuthStore: (selector: (state: unknown) => unknown) => selector({ user: { userId: mockUserId } }),
}));
jest.mock("../src/hooks/use-shipments", () => ({
  useShipment: () => ({ data: mockShipment, isLoading: false, refetch: jest.fn() }),
}));
jest.mock("../src/api/disputes-client", () => ({
  disputesClient: {
    open: (...args: unknown[]) => mockOpen(...args),
    presignPhoto: (...args: unknown[]) => mockPresign(...args),
  },
}));
jest.mock("../src/lib/s3-upload", () => ({
  uploadBlobToPresignedUrl: (...args: unknown[]) => mockUpload(...args),
}));
jest.mock("../src/lib/photo-utils", () => ({
  takePhotoWithCamera: jest.fn(),
  pickPhotoFromGallery: (...args: unknown[]) => mockPickGallery(...args),
  prepareImageForUpload: (uri: string) =>
    Promise.resolve({ uri: `${uri}-compressed`, contentType: "image/jpeg", contentLength: 1024, blob: { size: 1024 } }),
  uriToBlob: jest.fn(),
}));

const NOW = Date.now();

function shipment(overrides: Record<string, unknown> = {}) {
  return {
    id: "shp_1",
    senderId: "sender-1",
    receiverId: "receiver-1",
    carrierId: "carrier-1",
    status: ShipmentStatus.COMPLETED,
    deliveredAt: new Date(NOW - 2 * 24 * 60 * 60 * 1000).toISOString(),
    dispute: null,
    resolvedDisputes: [],
    ...overrides,
  };
}

const clients: QueryClient[] = [];

afterEach(() => {
  // Sin esto, los timers de recolección de react-query dejan a Jest esperando al terminar.
  for (const client of clients.splice(0)) client.clear();
});

async function renderScreen() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false, gcTime: Infinity } },
  });
  clients.push(client);
  return render(
    <QueryClientProvider client={client}>
      <OpenDisputeScreen />
    </QueryClientProvider>,
  );
}

async function press(element: Parameters<typeof fireEvent.press>[0]) {
  await act(async () => {
    fireEvent.press(element);
  });
}

async function fillReasonAndText(getByTestId: (id: string) => Parameters<typeof fireEvent.press>[0]) {
  await press(getByTestId(`open-dispute-reason-${DisputeReason.DAMAGED}`));
  await press(getByTestId("open-dispute-continue"));
  await act(async () => {
    fireEvent.changeText(getByTestId("open-dispute-form-text"), "  La caja llegó aplastada  ");
  });
}

describe("OpenDisputeScreen (MOVO-335)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockShipment = shipment();
    mockUserId = "sender-1";
    mockUuid = 0;
    mockOpen.mockResolvedValue({ id: "dsp_1", shipmentId: "shp_1" });
    mockPickGallery.mockResolvedValue({ cancelled: false, uri: "file:///gallery.jpg" });
    mockPresign.mockImplementation(() =>
      Promise.resolve({ uploadUrl: "https://s3.test/put", s3Key: `disputes/shp_1/${mockUuid}.jpg`, expiresIn: 300 }),
    );
    mockUpload.mockResolvedValue(undefined);
    jest.spyOn(Alert, "alert").mockImplementation(() => {});
  });

  it("paso 1: los cuatro motivos elegibles, y Continuar recién con uno elegido", async () => {
    const { getByTestId, getByText } = await renderScreen();

    for (const label of ["Llegó dañado", "No llegó a destino", "Entrega equivocada", "Otro motivo"]) {
      expect(getByText(label)).toBeTruthy();
    }
    expect(getByTestId("open-dispute-continue").props.accessibilityState).toMatchObject({ disabled: true });
    await press(getByTestId(`open-dispute-reason-${DisputeReason.OTHER}`));
    expect(getByTestId("open-dispute-continue").props.accessibilityState?.disabled).toBeFalsy();
  });

  it("en camino: solo No llegó a destino y Otro motivo", async () => {
    mockShipment = shipment({ status: ShipmentStatus.IN_TRANSIT, deliveredAt: null });
    const { getByText, queryByText } = await renderScreen();

    expect(getByText("No llegó a destino")).toBeTruthy();
    expect(getByText("Otro motivo")).toBeTruthy();
    expect(queryByText("Llegó dañado")).toBeNull();
    expect(queryByText("Entrega equivocada")).toBeNull();
  });

  it("sin fotos: abre la disputa con el texto recortado y muestra la confirmación", async () => {
    const { getByTestId, getByText } = await renderScreen();

    await press(getByTestId(`open-dispute-reason-${DisputeReason.DAMAGED}`));
    await press(getByTestId("open-dispute-continue"));
    expect(getByTestId("open-dispute-form-submit").props.accessibilityState).toMatchObject({ disabled: true });
    await act(async () => {
      fireEvent.changeText(getByTestId("open-dispute-form-text"), "  La caja llegó aplastada  ");
    });
    expect(getByTestId("open-dispute-form-counter").props.children).toEqual([27, " / ", 2000]);
    await press(getByTestId("open-dispute-form-submit"));

    expect(mockOpen).toHaveBeenCalledWith("shp_1", { reason: DisputeReason.DAMAGED, description: "La caja llegó aplastada" });
    expect(getByTestId("open-dispute-done")).toBeTruthy();
    expect(getByText("Mientras siga abierta, el transportista no puede ofertar ni iniciar viajes.")).toBeTruthy();
    await press(getByTestId("open-dispute-view"));
    expect(mockReplace).toHaveBeenCalledWith("/disputes/dsp_1");
  });

  it("con fotos: las sube al elegirlas y manda sus keys", async () => {
    const { getByTestId } = await renderScreen();

    await fillReasonAndText(getByTestId);
    await press(getByTestId("open-dispute-form-add-photo"));
    const buttons = (Alert.alert as jest.Mock).mock.calls.at(-1)?.[2] as AlertButton[];
    await act(async () => {
      buttons.find((b) => b.text === "Elegir de la galería")?.onPress?.();
    });
    await press(getByTestId("open-dispute-form-submit"));

    expect(mockPresign).toHaveBeenCalledWith("shp_1", 1024);
    expect(mockOpen).toHaveBeenCalledWith("shp_1", {
      reason: DisputeReason.DAMAGED,
      description: "La caja llegó aplastada",
      photoKeys: ["disputes/shp_1/1.jpg"],
    });
  });

  it("volver al paso 1 para cambiar el motivo conserva la descripción y las fotos", async () => {
    const { getByTestId } = await renderScreen();

    await fillReasonAndText(getByTestId);
    await press(getByTestId("open-dispute-form-add-photo"));
    const buttons = (Alert.alert as jest.Mock).mock.calls.at(-1)?.[2] as AlertButton[];
    await act(async () => {
      buttons.find((b) => b.text === "Elegir de la galería")?.onPress?.();
    });
    await press(getByTestId("open-dispute-back"));
    await press(getByTestId(`open-dispute-reason-${DisputeReason.OTHER}`));
    await press(getByTestId("open-dispute-continue"));

    expect(getByTestId("open-dispute-form-text").props.value).toBe("  La caja llegó aplastada  ");
    await press(getByTestId("open-dispute-form-submit"));
    expect(mockOpen).toHaveBeenCalledWith("shp_1", {
      reason: DisputeReason.OTHER,
      description: "La caja llegó aplastada",
      photoKeys: ["disputes/shp_1/1.jpg"],
    });
  });

  it("si la abre el transportista, la confirmación le habla a él", async () => {
    mockUserId = "carrier-1";
    const { getByTestId, getByText } = await renderScreen();

    await fillReasonAndText(getByTestId);
    await press(getByTestId("open-dispute-form-submit"));

    expect(getByText("Mientras siga abierta, no podés ofertar ni iniciar viajes.")).toBeTruthy();
  });

  it("409 DISPUTE_ALREADY_OPEN lleva a la disputa existente", async () => {
    mockOpen.mockRejectedValue(new ApiError(409, "DISPUTE_ALREADY_OPEN", "x", { disputeId: "dsp_other" }));
    const { getByTestId } = await renderScreen();

    await fillReasonAndText(getByTestId);
    await press(getByTestId("open-dispute-form-submit"));

    expect(mockReplace).toHaveBeenCalledWith("/disputes/dsp_other");
  });

  it.each([
    ["DISPUTE_WINDOW_EXPIRED", "Ya no se puede abrir una disputa: pasaron más de 7 días desde la entrega."],
    ["DISPUTE_NOT_ALLOWED", "Este envío no admite una disputa en su estado actual."],
  ] as const)("422 %s muestra el motivo y deja solo volver", async (code, message) => {
    mockOpen.mockRejectedValue(new ApiError(422, code, "x"));
    const { getByTestId, getByText, queryByTestId } = await renderScreen();

    await fillReasonAndText(getByTestId);
    await press(getByTestId("open-dispute-form-submit"));

    expect(getByTestId("open-dispute-unavailable")).toBeTruthy();
    expect(getByText(message)).toBeTruthy();
    expect(queryByTestId("open-dispute-form")).toBeNull();
  });

  it("un 403 muestra un mensaje genérico y conserva el formulario", async () => {
    mockOpen.mockRejectedValue(new ApiError(403, "AUTH_FORBIDDEN", "x"));
    const { getByTestId, getByText } = await renderScreen();

    await fillReasonAndText(getByTestId);
    await press(getByTestId("open-dispute-form-submit"));

    expect(getByText("No pudimos abrir la disputa. Probá de nuevo más tarde.")).toBeTruthy();
    expect(getByTestId("open-dispute-form")).toBeTruthy();
  });

  it("con una disputa ya abierta va directo al expediente", async () => {
    mockShipment = shipment({
      status: ShipmentStatus.DISPUTED,
      dispute: { id: "dsp_open", reason: DisputeReason.DAMAGED, openedByRole: "receiver", openedAt: new Date().toISOString() },
    });
    await renderScreen();

    expect(mockReplace).toHaveBeenCalledWith("/disputes/dsp_open");
  });

  it("fuera de la ventana no deja abrirla", async () => {
    mockShipment = shipment({ deliveredAt: new Date(NOW - 8 * 24 * 60 * 60 * 1000).toISOString() });
    const { getByTestId } = await renderScreen();

    expect(getByTestId("open-dispute-unavailable")).toBeTruthy();
  });
});
