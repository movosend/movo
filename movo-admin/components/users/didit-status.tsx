"use client"
import { useState, useTransition } from "react"
import { Ban, UserCheck } from "lucide-react"
import {
  ADMIN_KYC_DECISION_REASON_MAX_LENGTH,
  ADMIN_KYC_DECISION_REASON_MIN_LENGTH,
  type AdminKycPersonDecision,
  type AdminKycPersonStatus,
} from "@movo/shared/src/types/admin-kyc"
import { setDiditPersonStatus } from "@/app/users/[id]/didit-actions"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  ActionError,
  Consequences,
  DoneState,
  ReasonField,
} from "@/components/users/actions/fields"

type Props = {
  userId: string
  fullName: string
  personStatus: AdminKycPersonStatus
}

const COPY: Record<
  AdminKycPersonDecision,
  { verb: string; doing: string; done: string; consequences: string[] }
> = {
  active: {
    verb: "Permitir verificaciones",
    doing: "Permitiendo…",
    done: "Sus verificaciones vuelven al flujo normal",
    consequences: [
      "Didit la marca como activa: sus próximas verificaciones siguen el flujo normal.",
      "Si estaba bloqueada, sale de la lista de bloqueo de Didit.",
      "No la habilita en Movo: para eso, aprobá su verificación en la tarjeta de Identidad.",
    ],
  },
  blocked: {
    verb: "Bloquear verificaciones",
    doing: "Bloqueando…",
    done: "Sus verificaciones nuevas quedan bloqueadas",
    consequences: [
      "Didit la marca como bloqueada y rechaza solo cualquier verificación nueva que haga.",
      "No cambia lo que ya se aprobó: para sacarle la habilitación, rechazá su verificación en la tarjeta de Identidad.",
    ],
  },
}

/**
 * Aprobar (activar) o bloquear a la persona en Didit, como el selector de estado de su consola. Se ofrece lo que no es su estado
 * actual: en revisión, las dos; activa, bloquear; bloqueada, aprobar.
 */
export function DiditStatusControls({ personStatus, ...props }: Props) {
  const [open, setOpen] = useState<AdminKycPersonDecision | null>(null)
  return (
    <>
      <div className="flex flex-wrap gap-2">
        {personStatus !== "blocked" && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setOpen("blocked")}
          >
            <Ban aria-hidden data-icon="inline-start" /> Bloquear verificaciones
          </Button>
        )}
        {personStatus !== "active" && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setOpen("active")}
          >
            <UserCheck aria-hidden data-icon="inline-start" /> Permitir
            verificaciones
          </Button>
        )}
      </div>
      <Dialog
        open={open !== null}
        onOpenChange={(next) => !next && setOpen(null)}
      >
        <DialogContent aria-describedby={undefined}>
          {open && (
            <PersonStatusForm
              key={open}
              {...props}
              status={open}
              onClose={() => setOpen(null)}
            />
          )}
        </DialogContent>
      </Dialog>
    </>
  )
}

function PersonStatusForm({
  userId,
  fullName,
  status,
  onClose,
}: Omit<Props, "personStatus"> & {
  status: AdminKycPersonDecision
  onClose: () => void
}) {
  const copy = COPY[status]
  const [reason, setReason] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)
  const [pending, start] = useTransition()
  const valid = reason.trim().length >= ADMIN_KYC_DECISION_REASON_MIN_LENGTH

  const submit = () =>
    start(async () => {
      setError(null)
      const result = await setDiditPersonStatus(userId, status, reason)
      if (!result.ok) return setError(result.error)
      setDone(true)
    })

  if (done)
    return (
      <>
        <DialogHeader>
          <DialogTitle>{copy.done}</DialogTitle>
        </DialogHeader>
        <DoneState
          title={copy.done}
          lines={[
            `${fullName} ya figura así en la consola de Didit.`,
            "Quedó en la bitácora con tu nombre.",
          ]}
          onClose={onClose}
        />
      </>
    )

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {copy.verb} de {fullName} en Didit
        </DialogTitle>
      </DialogHeader>
      <DialogBody>
        <Consequences items={copy.consequences} />
        <ReasonField
          id="kyc-person-reason"
          value={reason}
          onChange={setReason}
          disabled={pending}
          autoFocus
          max={ADMIN_KYC_DECISION_REASON_MAX_LENGTH}
          min={ADMIN_KYC_DECISION_REASON_MIN_LENGTH}
          hint="Queda en el historial de la persona en Didit y en la bitácora."
          placeholder={
            status === "active"
              ? "Por qué se permite (ej. el bloqueo fue un error)"
              : "Por qué se bloquea (ej. el documento está adulterado)"
          }
        />
        <ActionError message={error} />
      </DialogBody>
      <DialogFooter>
        {!valid && !pending && (
          <span className="mr-auto self-center text-xs text-muted-foreground">
            Escribí el motivo para {copy.verb.toLowerCase()}
          </span>
        )}
        <Button type="button" variant="outline" onClick={onClose}>
          Cancelar
        </Button>
        <Button
          type="button"
          variant={status === "active" ? "default" : "destructive"}
          disabled={pending || !valid}
          onClick={submit}
        >
          {pending ? copy.doing : copy.verb}
        </Button>
      </DialogFooter>
    </>
  )
}
