"use client"
import { useEffect, useState, useTransition } from "react"
import Link from "next/link"
import { Check, X } from "lucide-react"
import {
  ADMIN_KYC_DECISION_REASON_MAX_LENGTH,
  ADMIN_KYC_DECISION_REASON_MIN_LENGTH,
  ADMIN_KYC_NAME_MAX_LENGTH,
  type AdminKycDecision,
} from "@movo/shared/src/types/admin-kyc"
import { decideKyc } from "@/app/kyc/actions"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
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
import { KYC_TYPE_LABEL } from "@/lib/kyc/format"
import { StatusPill } from "@/components/users/ui"

type Props = {
  sessionId: string
  fullName: string
  /** Nombre y apellido que la cuenta tiene hoy (los que leyó Didit); vacíos si Didit no los leyó. */
  firstName?: string
  lastName?: string
  verificationType: "identity" | "license"
  /**
   * La decisión llega a la cuenta por el webhook de Didit, no al instante (la ficha del usuario): el aviso de éxito lo
   * dice, para que nadie la repita creyendo que falló.
   */
  accountSyncNote?: boolean
}

/** Atajo de teclado en el botón, como en Didit. */
function Kbd({ children }: { children: string }) {
  return (
    <kbd className="ml-1 inline-flex h-5 min-w-5 items-center justify-center rounded-[5px] border border-current/25 px-1 font-sans text-[11px] leading-none font-medium opacity-70">
      {children}
    </kbd>
  )
}

/** Un atajo no vale mientras se escribe ni con otro diálogo abierto (por ejemplo, el visor de fotos). */
function shortcutBlocked(event: KeyboardEvent): boolean {
  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.repeat) return true
  const target = event.target instanceof Element ? event.target : null
  if (target?.closest("input, textarea, select, [contenteditable='true']")) return true
  return document.querySelector("[data-slot='dialog-content']") !== null
}

/**
 * Aprobar y rechazar un caso en revisión: cada botón (o su atajo) abre un diálogo que pide el motivo.
 *
 * Se monta siempre, también con el caso ya resuelto (`decidable: false`). Al decidir, la action revalida la página y
 * `decidable` pasa a `false`: si este componente se reemplazara por otro, el diálogo con la confirmación se desmontaría
 * en la cara del admin. Montado, el diálogo sigue abierto con "Quedó aprobada" hasta que lo cierra, y después se ve que
 * la decisión fue suya (no "lo resolvió otra persona").
 */
export function DecisionPanel({
  decidable,
  status,
  quiet = false,
  ...props
}: Props & {
  decidable: boolean
  /** Estado actual de la verificación: una aprobada solo se puede rechazar y una rechazada solo aprobar. */
  status?: string
  /** Sin el aviso de "ya no se puede decidir": el caso muestra otras acciones en su lugar. */
  quiet?: boolean
}) {
  const [open, setOpen] = useState<AdminKycDecision | null>(null)
  const [decided, setDecided] = useState<AdminKycDecision | null>(null)
  const canApprove = status !== "approved"
  const canReject = status !== "rejected"

  useEffect(() => {
    if (!decidable || decided) return
    const onKey = (event: KeyboardEvent) => {
      if (open || shortcutBlocked(event)) return
      const key = event.key.toLowerCase()
      if (key === "a" && canApprove) {
        event.preventDefault()
        setOpen("approved")
      } else if (key === "d" && canReject) {
        event.preventDefault()
        setOpen("rejected")
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [open, decidable, decided, canApprove, canReject])

  return (
    <>
      {/* Ya decidido acá no se vuelve a ofrecer, aunque la página todavía no refleje el cambio (la ficha espera el webhook). */}
      {decidable && !decided ? (
        <div className="flex flex-wrap gap-2.5">
          {canReject && (
            <Button
              type="button"
              variant="outline"
              size="lg"
              onClick={() => setOpen("rejected")}
              aria-keyshortcuts="D"
            >
              <X aria-hidden data-icon="inline-start" /> Rechazar <Kbd>D</Kbd>
            </Button>
          )}
          {canApprove && (
            <Button type="button" size="lg" onClick={() => setOpen("approved")} aria-keyshortcuts="A">
              <Check aria-hidden data-icon="inline-start" /> Aprobar <Kbd>A</Kbd>
            </Button>
          )}
        </div>
      ) : decided ? (
        <div role="status" className="flex max-w-[320px] flex-col items-start gap-1.5">
          <StatusPill
            pill={
              decided === "approved"
                ? { label: "La aprobaste vos", tone: "success" }
                : { label: "La rechazaste vos", tone: "danger" }
            }
            dot
            className="h-[26px] gap-[7px] px-[11px] text-[13px]"
          />
          <Link href="/kyc" className="text-[13px] font-medium underline underline-offset-4">
            Volver al listado
          </Link>
        </div>
      ) : quiet ? null : (
        <p className="max-w-[300px] text-[13px] text-fg2">
          Este caso ya no se puede decidir: ya se resolvió o la persona abrió una verificación más nueva. En la bitácora se
          ve quién lo decidió.
        </p>
      )}
      <Dialog open={open !== null} onOpenChange={(next) => !next && setOpen(null)}>
        <DialogContent aria-describedby={undefined}>
          {open && (
            <DecisionForm
              key={open}
              {...props}
              decision={open}
              onDecided={setDecided}
              onClose={() => setOpen(null)}
            />
          )}
        </DialogContent>
      </Dialog>
    </>
  )
}

function DecisionForm({
  sessionId,
  fullName,
  firstName: initialFirstName = "",
  lastName: initialLastName = "",
  verificationType,
  accountSyncNote = false,
  decision,
  onDecided,
  onClose,
}: Props & {
  decision: AdminKycDecision
  onDecided: (decision: AdminKycDecision) => void
  onClose: () => void
}) {
  const approve = decision === "approved"
  const what = KYC_TYPE_LABEL[verificationType].toLowerCase()
  const [reason, setReason] = useState("")
  const [firstName, setFirstName] = useState(initialFirstName)
  const [lastName, setLastName] = useState(initialLastName)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)
  const [pending, start] = useTransition()
  // El nombre de la cuenta sale del documento: al aprobar una identidad el admin lo confirma o lo corrige.
  const editsName = approve && verificationType === "identity"
  const nameMissing = initialFirstName.trim() === "" || initialLastName.trim() === ""
  const cleanFirst = firstName.trim().replace(/\s+/g, " ")
  const cleanLast = lastName.trim().replace(/\s+/g, " ")
  const nameValid = !editsName || (cleanFirst !== "" && cleanLast !== "")
  const nameChanged =
    editsName &&
    (cleanFirst !== initialFirstName.trim() || cleanLast !== initialLastName.trim())
  const valid =
    reason.trim().length >= ADMIN_KYC_DECISION_REASON_MIN_LENGTH && nameValid

  const submit = () =>
    start(async () => {
      setError(null)
      const result = nameChanged
        ? await decideKyc(sessionId, decision, reason, {
            firstName: cleanFirst,
            lastName: cleanLast,
          })
        : await decideKyc(sessionId, decision, reason)
      if (!result.ok) return setError(result.error)
      setDone(true)
      onDecided(decision)
    })

  if (done)
    return (
      <>
        <DialogHeader>
          <DialogTitle>
            {approve ? "Verificación aprobada" : "Verificación rechazada"}
          </DialogTitle>
        </DialogHeader>
        <DoneState
          title={approve ? "Quedó aprobada" : "Quedó rechazada"}
          lines={[
            `${fullName} recibe el aviso en la app.`,
            "Quedó en la bitácora con tu nombre.",
            ...(accountSyncNote
              ? ["La cuenta se actualiza cuando Didit confirma la decisión: puede demorar unos segundos en verse en la ficha."]
              : []),
          ]}
          onClose={onClose}
        />
        <div className="px-5 pb-4">
          <Link
            href="/kyc"
            className="text-sm font-medium underline underline-offset-4"
          >
            Volver al listado
          </Link>
        </div>
      </>
    )

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {approve ? "Aprobar" : "Rechazar"} {what} de {fullName}
        </DialogTitle>
      </DialogHeader>
      <DialogBody>
        <Consequences
          items={
            approve
              ? [
                  `Didit marca la sesión como aprobada y ${fullName} queda con ${what} verificada.`,
                  "Recibe un aviso en la app.",
                  ...(verificationType === "license"
                    ? ["Se registra su licencia como vigente."]
                    : []),
                ]
              : [
                  "Didit marca la sesión como rechazada.",
                  "Recibe un aviso en la app y puede volver a intentarlo con una verificación nueva.",
                ]
          }
        />
        {editsName && (
          <fieldset className="flex flex-col gap-2" disabled={pending}>
            <legend className="text-[13px] font-medium">Nombre en la cuenta</legend>
            <p className="text-xs text-muted-foreground">
              {nameMissing
                ? "Didit no pudo leerlo del documento. Escribilo como figura en el DNI."
                : "Lo leyó Didit del documento. Corregilo si hace falta: después la persona no puede cambiarlo."}
            </p>
            <div className="grid grid-cols-2 gap-2.5">
              <div className="flex flex-col gap-1.5">
                <label htmlFor="kyc-first-name" className="text-xs text-fg2">
                  Nombre
                </label>
                <Input
                  id="kyc-first-name"
                  value={firstName}
                  maxLength={ADMIN_KYC_NAME_MAX_LENGTH}
                  autoComplete="off"
                  aria-invalid={cleanFirst === ""}
                  onChange={(event) => setFirstName(event.target.value)}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <label htmlFor="kyc-last-name" className="text-xs text-fg2">
                  Apellido
                </label>
                <Input
                  id="kyc-last-name"
                  value={lastName}
                  maxLength={ADMIN_KYC_NAME_MAX_LENGTH}
                  autoComplete="off"
                  aria-invalid={cleanLast === ""}
                  onChange={(event) => setLastName(event.target.value)}
                />
              </div>
            </div>
          </fieldset>
        )}
        <ReasonField
          id="kyc-reason"
          value={reason}
          onChange={setReason}
          disabled={pending}
          autoFocus
          max={ADMIN_KYC_DECISION_REASON_MAX_LENGTH}
          min={ADMIN_KYC_DECISION_REASON_MIN_LENGTH}
          hint="Queda en Didit y en la bitácora. No pegues datos del documento."
          placeholder={
            approve
              ? "Por qué se aprueba (ej. el documento es legible y coincide con la selfie)"
              : "Por qué se rechaza (ej. el documento está vencido)"
          }
        />
        <ActionError message={error} />
      </DialogBody>
      <DialogFooter>
        {!valid && !pending && (
          // Por qué el botón está apagado, a la vista y no solo en un tooltip.
          <span className="mr-auto self-center text-xs text-muted-foreground">
            {!nameValid
              ? "Completá el nombre y el apellido para aprobar"
              : `Escribí el motivo para ${approve ? "aprobar" : "rechazar"}`}
          </span>
        )}
        <Button type="button" variant="outline" onClick={onClose}>
          Cancelar
        </Button>
        <Button
          type="button"
          variant={approve ? "default" : "destructive"}
          disabled={pending || !valid}
          onClick={submit}
        >
          {pending
            ? approve
              ? "Aprobando…"
              : "Rechazando…"
            : approve
              ? "Aprobar"
              : "Rechazar"}
        </Button>
      </DialogFooter>
    </>
  )
}
