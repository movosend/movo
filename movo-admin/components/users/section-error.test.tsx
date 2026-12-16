import { afterEach, describe, expect, it, vi } from "vitest"
import { cleanup, fireEvent, render, screen } from "@testing-library/react"

const nav = vi.hoisted(() => ({ refresh: vi.fn() }))
vi.mock("next/navigation", () => ({ useRouter: () => nav }))
vi.mock("server-only", () => ({}))
const load = vi.hoisted(() => ({ loadSection: vi.fn() }))
vi.mock("@/lib/users/load", () => ({
  loadSection: load.loadSection,
  loadModeration: load.loadSection,
}))

vi.mock("@/lib/kyc/api", () => ({
  getDiditStatus: async (userId: string) => ({
    userId,
    personStatus: "in_review",
  }),
}))
vi.mock("@/app/users/[id]/didit-actions", () => ({
  setDiditPersonStatus: vi.fn(),
}))
vi.mock("@/app/kyc/actions", () => ({ decideKyc: vi.fn() }))

import { FichaProvider } from "./ficha-status"
import { KycSection } from "./sections/kyc-section"
import { VehicleSection } from "./sections/vehicle-section"

const ID = "7f3c9a10-1b2c-4d3e-8f90-a1b2c3d4e5f6"

afterEach(() => {
  cleanup()
  nav.refresh.mockClear()
})

describe("una sección con error", () => {
  it("muestra el error en su lugar y el resto de la ficha se ve igual", async () => {
    load.loadSection.mockImplementation(async (_id: string, key: string) =>
      key === "kyc"
        ? { ok: false, status: 502 }
        : {
            ok: true,
            data: {
              vehicle: {
                brand: "Fiat",
                model: "Cronos",
                licensePlate: "AF 412 KD",
                cargoCapacityLabel: "Baúl mediano",
              },
            },
          }
    )
    const kyc = await KycSection({
      id: ID,
      isCarrier: true,
      fullName: "Pablo",
      isSelf: false,
    })
    const vehicle = await VehicleSection({ id: ID, isCarrier: true })
    render(
      <FichaProvider>
        {kyc}
        {vehicle}
      </FichaProvider>
    )
    const alert = screen.getByRole("alert")
    expect(alert).toHaveTextContent("No pudimos cargar el KYC.")
    expect(alert).toHaveTextContent("El resto de la ficha no se ve afectado.")
    expect(alert).toHaveTextContent(
      "GET /admin/users/7f3c9a10…/kyc · 502 Bad Gateway"
    )
    // La sección de al lado cargó normalmente.
    expect(screen.getByText("Fiat Cronos")).toBeInTheDocument()
    expect(screen.getByText("AF 412 KD")).toBeInTheDocument()
  })

  it("Reintentar vuelve a pedir la página", async () => {
    load.loadSection.mockResolvedValue({ ok: false, status: 503 })
    const kyc = await KycSection({
      id: ID,
      isCarrier: false,
      fullName: "Pablo",
      isSelf: false,
    })
    render(<FichaProvider>{kyc}</FichaProvider>)
    fireEvent.click(screen.getByRole("button", { name: /Reintentar/ }))
    expect(nav.refresh).toHaveBeenCalledTimes(1)
  })

  it("muestra los estados vacíos de cada caso", async () => {
    load.loadSection.mockResolvedValue({ ok: true, data: { vehicle: null } })
    const noCarrier = await VehicleSection({ id: ID, isCarrier: false })
    const carrier = await VehicleSection({ id: ID, isCarrier: true })
    const { rerender } = render(<FichaProvider>{noCarrier}</FichaProvider>)
    expect(screen.getByText("No es transportista.")).toBeInTheDocument()
    rerender(<FichaProvider>{carrier}</FichaProvider>)
    expect(screen.getByText(/no cargó la ficha/)).toBeInTheDocument()
  })

  it("la verificación de identidad en revisión se aprueba o rechaza desde la ficha, como en /kyc", async () => {
    load.loadSection.mockResolvedValue({
      ok: true,
      data: {
        identity: {
          status: "manual_review",
          lastSessionId: "0bf071dd-4755-460e-96e5-f1a5ae133f2f",
          attempts: [
            {
              status: "manual_review",
              requestedAt: "2026-08-21T19:09:03.712Z",
              reason: null,
            },
          ],
        },
        license: { status: "not_started", lastSessionId: null, attempts: [] },
        mercadoPago: null,
      },
    })
    const other = await KycSection({
      id: ID,
      isCarrier: true,
      fullName: "Pauli Yorlano",
      isSelf: false,
    })
    const { rerender } = render(<FichaProvider>{other}</FichaProvider>)
    // En revisión: se aprueba o se rechaza. La licencia sin iniciar no tiene nada que decidir.
    expect(screen.getAllByRole("button", { name: /^Aprobar/ })).toHaveLength(1)
    expect(screen.getAllByRole("button", { name: /^Rechazar/ })).toHaveLength(1)
    expect(
      screen.getByRole("button", { name: /Bloquear verificaciones/ })
    ).toBeInTheDocument()

    const self = await KycSection({
      id: ID,
      isCarrier: true,
      fullName: "Pauli Yorlano",
      isSelf: true,
    })
    rerender(<FichaProvider>{self}</FichaProvider>)
    expect(screen.queryByRole("button", { name: /^Aprobar/ })).toBeNull()
  })

  it("una rechazada solo se puede aprobar y una aprobada solo rechazar", async () => {
    for (const [status, offered, hidden] of [
      ["rejected", /^Aprobar/, /^Rechazar/],
      ["approved", /^Rechazar/, /^Aprobar/],
    ] as const) {
      load.loadSection.mockResolvedValue({
        ok: true,
        data: {
          identity: {
            status,
            lastSessionId: "0bf071dd-4755-460e-96e5-f1a5ae133f2f",
            attempts: [{ status, requestedAt: "2026-08-21T19:09:03.712Z", reason: null }],
          },
          license: { status: "not_started", lastSessionId: null, attempts: [] },
          mercadoPago: null,
        },
      })
      const section = await KycSection({ id: ID, isCarrier: true, fullName: "Pauli Yorlano", isSelf: false })
      const { unmount } = render(<FichaProvider>{section}</FichaProvider>)
      expect(screen.getAllByRole("button", { name: offered })).toHaveLength(1)
      expect(screen.queryByRole("button", { name: hidden })).toBeNull()
      unmount()
    }
  })

  it("con identidad y licencia en revisión, el atajo abre un solo diálogo", async () => {
    const card = (lastSessionId: string) => ({
      status: "manual_review",
      lastSessionId,
      attempts: [{ status: "manual_review", requestedAt: "2026-08-21T19:09:03.712Z", reason: null }],
    })
    load.loadSection.mockResolvedValue({
      ok: true,
      data: { identity: card("sesion-identidad"), license: card("sesion-licencia"), mercadoPago: null },
    })
    const section = await KycSection({ id: ID, isCarrier: true, fullName: "Pauli Yorlano", isSelf: false })
    render(<FichaProvider>{section}</FichaProvider>)
    fireEvent.keyDown(window, { key: "a" })
    expect(screen.getAllByRole("dialog", { hidden: true })).toHaveLength(1)
  })
})
