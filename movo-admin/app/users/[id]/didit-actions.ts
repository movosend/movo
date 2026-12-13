"use server"
import { revalidatePath } from "next/cache"
import { ApiError } from "@movo/shared/src/errors/api-error"
import {
  ADMIN_KYC_DECISION_REASON_MAX_LENGTH,
  ADMIN_KYC_DECISION_REASON_MIN_LENGTH,
  type AdminKycPersonDecision,
  type AdminKycPersonStatusResponse,
} from "@movo/shared/src/types/admin-kyc"
import { publicError } from "@/lib/auth/api"
import { assertOrigin, requireAdmin } from "@/lib/auth/session"
import { setDiditStatus } from "@/lib/kyc/api"
import { kycActionFailure } from "@/lib/kyc/errors"
import type { ActionResult } from "@/lib/users/action-result"

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DECISIONS: readonly string[] = ["active", "blocked"]

const invalid = (error: string): ActionResult<never> => ({
  ok: false,
  error,
  status: 400,
})

/**
 * Aprobar (activar) o bloquear a la persona en Didit desde su ficha, como el selector de estado de la consola de Didit. No
 * cambia sus verificaciones ni el KYC de la cuenta: Didit lo aplica a las que vengan. Mismas reglas de motivo que el KYC.
 */
export async function setDiditPersonStatus(
  userId: string,
  status: AdminKycPersonDecision,
  reason: string
): Promise<ActionResult<AdminKycPersonStatusResponse>> {
  await assertOrigin()
  if (!UUID.test(String(userId ?? "")) || !DECISIONS.includes(status))
    return invalid("Revisá los datos e intentá de nuevo.")
  const clean = String(reason ?? "").trim()
  if (
    clean.length < ADMIN_KYC_DECISION_REASON_MIN_LENGTH ||
    clean.length > ADMIN_KYC_DECISION_REASON_MAX_LENGTH
  )
    return invalid(
      `El motivo tiene que tener entre ${ADMIN_KYC_DECISION_REASON_MIN_LENGTH} y ${ADMIN_KYC_DECISION_REASON_MAX_LENGTH} caracteres.`
    )
  try {
    await requireAdmin(true)
  } catch (error) {
    if (error instanceof ApiError)
      return { ok: false, error: publicError(error), status: error.statusCode }
    throw error
  }
  try {
    const data = await setDiditStatus(userId, { status, reason: clean })
    revalidatePath(`/users/${userId}`)
    return { ok: true, data }
  } catch (error) {
    return kycActionFailure(error)
  }
}
