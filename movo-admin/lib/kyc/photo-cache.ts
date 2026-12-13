import "server-only"
import sharp from "sharp"
import { isDiditPhoto, KYC_PHOTO_WIDTHS } from "@/lib/kyc/photo"

/**
 * Versiones achicadas de las fotos de Didit (ver `lib/kyc/photo.ts`). Quedan **solo en memoria de este proceso** y menos de lo
 * que dura el link firmado (60 min): no se escriben en disco ni salen del panel, mismo criterio que el resto de la evidencia
 * (AC9 de MOVO-72). La clave es el objeto (host + ruta) sin la firma: Didit firma de nuevo el link en cada pedido.
 *
 * Bajar el original es lo lento (~300 KB desde el bucket de Didit, varios segundos): se baja una vez y se generan todos los
 * anchos juntos, así la foto del listado ya sirve para la cabecera y las secciones del caso.
 */
const TTL_MS = 50 * 60 * 1000
const MAX_PHOTOS = 150
const FETCH_TIMEOUT_MS = 15_000
const WIDTHS = Object.values(KYC_PHOTO_WIDTHS)

type Sizes = Map<number, Uint8Array>
type Entry = { sizes: Sizes; expiresAt: number }
const store = globalThis as unknown as {
  __movoKycPhotos?: Map<string, Entry>
  __movoKycPhotosInflight?: Map<string, Promise<Sizes>>
}
const cache = (store.__movoKycPhotos ??= new Map())
/** Bajadas en curso: el mismo objeto pedido varias veces a la vez se baja una sola. */
const inflight = (store.__movoKycPhotosInflight ??= new Map())

const keyOf = (src: string) => {
  const { hostname, pathname } = new URL(src)
  return `${hostname}${pathname}`
}

function remember(key: string, sizes: Sizes) {
  const now = Date.now()
  for (const [k, entry] of cache) if (entry.expiresAt <= now) cache.delete(k)
  // Map conserva el orden de inserción: se descarta la más vieja.
  while (cache.size >= MAX_PHOTOS)
    cache.delete(cache.keys().next().value as string)
  cache.set(key, { sizes, expiresAt: now + TTL_MS })
}

async function download(src: string): Promise<Sizes> {
  const response = await fetch(src, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    cache: "no-store",
  })
  if (!response.ok) throw new Error(`didit ${response.status}`)
  // `rotate()` respeta la orientación EXIF de la cámara.
  const original = sharp(Buffer.from(await response.arrayBuffer())).rotate()
  const outputs = await Promise.all(
    WIDTHS.map((width) =>
      original
        .clone()
        .resize({ width, withoutEnlargement: true })
        .webp({ quality: 78 })
        .toBuffer()
    )
  )
  return new Map(WIDTHS.map((width, i) => [width, new Uint8Array(outputs[i]!)]))
}

function load(src: string): Promise<Sizes> {
  const key = keyOf(src)
  const hit = cache.get(key)
  if (hit && hit.expiresAt > Date.now()) return Promise.resolve(hit.sizes)
  let pending = inflight.get(key)
  if (!pending) {
    pending = download(src)
      .then((sizes) => {
        remember(key, sizes)
        return sizes
      })
      .finally(() => inflight.delete(key))
    inflight.set(key, pending)
  }
  return pending
}

/** La foto en ese ancho. Tira si el link venció o Didit no responde. */
export async function kycPhotoBytes(
  src: string,
  width: number
): Promise<Uint8Array> {
  const sizes = await load(src)
  const bytes = sizes.get(width)
  if (!bytes) throw new Error("ancho no soportado")
  return bytes
}

/** Empieza a bajar estas fotos sin esperarlas: cuando el navegador las pida, ya están (o están en camino). */
export function warmKycPhotos(urls: (string | null | undefined)[]): void {
  for (const url of urls)
    if (url && isDiditPhoto(url)) load(url).catch(() => {})
}
