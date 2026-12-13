"use client"
import { useEffect, useRef, useState, useTransition } from "react"
import { usePathname, useRouter } from "next/navigation"
import { Search, X } from "lucide-react"
import type {
  AdminKycReviewStatusCounts,
  AdminKycReviewStatusFilter,
  AdminKycVerificationType,
} from "@movo/shared/src/types/admin-kyc"
import { KYC_TYPE_LABEL } from "@/lib/kyc/format"
import { cn } from "@/lib/utils"
import { Skeleton, SkeletonGroup } from "@/components/ui/skeleton"
import { KYC_COLUMNS, KycHeader } from "./review-table"

const DEBOUNCE_MS = 250
const TYPES: { value: AdminKycVerificationType | undefined; label: string }[] =
  [
    { value: undefined, label: "Todas" },
    { value: "identity", label: KYC_TYPE_LABEL.identity },
    { value: "license", label: KYC_TYPE_LABEL.license },
  ]
/** Estado de la verificación; "Sin terminar" junta las que no llegaron a una decisión (sin iniciar, en curso o vencidas). */
const STATUS_TABS: {
  value: AdminKycReviewStatusFilter | undefined
  label: string
  dot?: string
}[] = [
  { value: undefined, label: "Todas" },
  { value: "manual_review", label: "En revisión", dot: "bg-dot-warning" },
  { value: "approved", label: "Aprobadas", dot: "bg-dot-success" },
  { value: "unfinished", label: "Sin terminar" },
]

type Filters = {
  type: AdminKycVerificationType | undefined
  status: AdminKycReviewStatusFilter | undefined
}

/**
 * Búsqueda (nombre, email, DNI, teléfono o id de sesión) y filtro por tipo de la cola de KYC. Escriben `q` y `type` en la URL
 * (la página del servidor devuelve los resultados) y vuelven a la primera página. Los resultados llegan como children.
 */
export function KycFilters({
  initialQuery,
  initialType,
  initialStatus,
  counts,
  label,
  children,
}: {
  /** Verificaciones por estado; sin ellos (cola de la base, todas en revisión) no hay pestañas. */
  counts: AdminKycReviewStatusCounts | null
  initialQuery: string
  initialType: AdminKycVerificationType | undefined
  initialStatus: AdminKycReviewStatusFilter | undefined
  label: string
  children: React.ReactNode
}) {
  const router = useRouter()
  const pathname = usePathname()
  const [value, setValue] = useState(initialQuery)
  const [pending, start] = useTransition()
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  // Últimos filtros pedidos: el debounce de la búsqueda no puede pisarlos con unos viejos.
  const filtersRef = useRef<Filters>({
    type: initialType,
    status: initialStatus,
  })

  useEffect(() => () => clearTimeout(timer.current), [])
  useEffect(() => {
    filtersRef.current = {
      type: initialType,
      status: initialStatus,
    }
  }, [initialType, initialStatus])

  const [seen, setSeen] = useState(initialQuery)
  const [pushed, setPushed] = useState(initialQuery)
  if (seen !== initialQuery) {
    setSeen(initialQuery)
    if (initialQuery !== pushed) setValue(initialQuery)
  }

  const push = (q: string, filters: Filters) => {
    setPushed(q)
    filtersRef.current = filters
    const params = new URLSearchParams({
      ...(q ? { q } : {}),
      ...(filters.type ? { type: filters.type } : {}),
      ...(filters.status ? { estado: filters.status } : {}),
    })
    start(() =>
      router.replace(params.size ? `${pathname}?${params}` : pathname, {
        scroll: false,
      })
    )
  }

  const change = (next: string) => {
    setValue(next)
    clearTimeout(timer.current)
    timer.current = setTimeout(
      () => push(next.trim(), filtersRef.current),
      DEBOUNCE_MS
    )
  }

  const clear = () => {
    clearTimeout(timer.current)
    setValue("")
    push("", filtersRef.current)
  }

  const countOf = (status: AdminKycReviewStatusFilter | undefined) =>
    counts
      ? status
        ? counts[status]
        : counts.manual_review +
          counts.approved +
          counts.rejected +
          counts.unfinished
      : null

  return (
    <>
      {counts && (
        <div
          role="tablist"
          aria-label="Estado de la verificación"
          className="flex min-w-0 overflow-x-auto border-b"
        >
          {STATUS_TABS.map((tab) => {
            const on = initialStatus === tab.value
            return (
              <button
                key={tab.label}
                type="button"
                role="tab"
                aria-selected={on}
                onClick={() => {
                  clearTimeout(timer.current)
                  push(value.trim(), {
                    ...filtersRef.current,
                    status: tab.value,
                  })
                }}
                className={cn(
                  "-mb-px flex h-10 flex-none items-center gap-1.5 border-b-2 px-2.5 text-[13px] font-medium whitespace-nowrap outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                  on
                    ? "border-foreground text-foreground"
                    : "border-transparent text-fg2"
                )}
              >
                {tab.dot && (
                  <span
                    aria-hidden
                    className={cn("size-1.5 rounded-full", tab.dot)}
                  />
                )}
                {tab.label}
                <span className="text-xs text-muted-foreground tabular-nums">
                  {countOf(tab.value)}
                </span>
              </button>
            )
          })}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-4">
        <label className="flex h-11 max-w-[460px] min-w-[260px] flex-1 items-center gap-2.5 rounded-lg border border-border-strong bg-card px-3.5 text-muted-foreground focus-within:border-foreground">
          <Search aria-hidden className="size-[18px]" />
          <input
            type="search"
            aria-label="Buscar verificaciones"
            placeholder="Nombre, email, DNI o id de sesión"
            value={value}
            onChange={(e) => change(e.target.value)}
            maxLength={100}
            className="h-full min-w-0 flex-1 appearance-none border-none bg-transparent text-[15px] text-foreground outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden"
          />
          {value && (
            <button
              type="button"
              onClick={clear}
              aria-label="Borrar búsqueda"
              className="flex size-[26px] items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X aria-hidden className="size-3.5" />
            </button>
          )}
        </label>
        <div
          role="group"
          aria-label="Tipo de verificación"
          className="inline-flex rounded-lg border border-border-strong bg-card p-0.5"
        >
          {TYPES.map((t) => {
            const active = initialType === t.value
            return (
              <button
                key={t.label}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  clearTimeout(timer.current)
                  push(value.trim(), { ...filtersRef.current, type: t.value })
                }}
                className={cn(
                  "h-9 rounded-md px-3.5 text-[13px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  active
                    ? "bg-foreground text-background"
                    : "text-fg2 hover:bg-muted"
                )}
              >
                {t.label}
              </button>
            )
          })}
        </div>
        <span className="text-[13px] text-muted-foreground" aria-live="polite">
          {pending ? "Buscando…" : label}
        </span>
      </div>
      <div className="overflow-hidden rounded-[10px] border bg-card">
        <KycHeader />
        {pending ? <RowsSkeleton /> : children}
      </div>
    </>
  )
}

function RowsSkeleton() {
  return (
    <SkeletonGroup label="Buscando…">
      {[0, 1, 2, 3, 4].map((i) => (
        <div
          key={i}
          className={`grid items-center gap-4 border-b px-[18px] py-4 ${KYC_COLUMNS}`}
        >
          <span className="flex items-center gap-2.5">
            <Skeleton className="size-8 rounded-full" />
            <Skeleton className="h-3 w-3/5" />
          </span>
          <Skeleton className="hidden h-5 w-[70px] rounded-full min-[900px]:block" />
          <Skeleton className="hidden h-3 w-[70%] min-[900px]:block" />
          <Skeleton className="ml-auto h-3 w-[80px]" />
        </div>
      ))}
    </SkeletonGroup>
  )
}
