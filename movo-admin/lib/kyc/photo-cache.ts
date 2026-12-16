import "server-only"
import sharp from "sharp"
import { isDiditPhoto, KYC_PHOTO_WIDTHS, type KycPhotoSize } from "@/lib/kyc/photo"

/**
 * Versiones achicadas de las fotos de Didit (ver `lib/kyc/photo.ts`). Quedan **solo en memoria de este proceso** y menos de lo
 * que dura el link firmado (60 min): no se escriben en disco ni salen del panel, mismo criterio que el resto de la evidencia
 * (AC9 de MOVO-72). La clave es el objeto (host + ruta) sin la firma: Didit firma de nuevo el link en cada pedido.
 *
 * Didit no ofrece miniaturas ni un parámetro de tamaño: solo el original (~2250×3000 px, ~300 KB) desde un bucket lento. Se
 * baja una vez y se guarda el original; cada ancho se genera recién cuando se pide y queda cacheado. Así una miniatura no
 * espera a que se codifique la versión de 1400 px (la más cara), que solo se arma si alguien amplía la foto.
 *
 * Memoria: el original (~300 KB) solo se retiene unos minutos, lo que dura revisar un caso; los anchos ya generados (unos
 * KB cada uno) quedan hasta el TTL. Si después se pide un ancho nuevo, se vuelve a bajar el original. En Vercel cada
 * instancia tiene su caché, así que el tope se mantiene bajo.
 */
const TTL_MS = 50 * 60 * 1000
const ORIGINAL_TTL_MS = 10 * 60 * 1000
const MAX_PHOTOS = 60
const FETCH_TIMEOUT_MS = 15_000

/**
 * Calidad y esfuerzo de webp por ancho: las chicas priorizan velocidad (a ese tamaño no se nota la diferencia), la ampliada
 * conserva el detalle para leer el documento.
 */
const ENCODE: Record<number, { quality: number; effort: number }> = {
  [KYC_PHOTO_WIDTHS.thumb]: { quality: 70, effort: 1 },
  [KYC_PHOTO_WIDTHS.avatar]: { quality: 72, effort: 1 },
  [KYC_PHOTO_WIDTHS.card]: { quality: 76, effort: 2 },
  [KYC_PHOTO_WIDTHS.full]: { quality: 80, effort: 3 },
}

type Entry = {
  /** `null` una vez descartado (ver `ORIGINAL_TTL_MS`). */
  original: Promise<Buffer> | null
  originalExpiresAt: number
  sizes: Map<number, Promise<Uint8Array>>
  expiresAt: number
}
const store = globalThis as unknown as { __movoKycPhotoCache?: Map<string, Entry> }
const cache = (store.__movoKycPhotoCache ??= new Map())

const keyOf = (src: string) => {
  const { hostname, pathname } = new URL(src)
  return `${hostname}${pathname}`
}

async function download(src: string): Promise<Buffer> {
  const response = await fetch(src, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    cache: "no-store",
  })
  if (!response.ok) throw new Error(`didit ${response.status}`)
  return Buffer.from(await response.arrayBuffer())
}

async function resize(original: Buffer, width: number): Promise<Uint8Array> {
  const { quality, effort } = ENCODE[width] ?? { quality: 78, effort: 2 }
  // `rotate()` respeta la orientación EXIF de la cámara. Con `resize` en el mismo pipeline, sharp decodifica el JPEG ya
  // reducido (shrink-on-load), que es lo que hace rápidos los anchos chicos.
  const out = await sharp(original)
    .rotate()
    .resize({ width, withoutEnlargement: true })
    .webp({ quality, effort })
    .toBuffer()
  return new Uint8Array(out)
}

/** La entrada de la foto, con la bajada del original en curso o terminada. La misma foto pedida varias veces se baja una vez. */
function entryOf(src: string): Entry {
  const key = keyOf(src)
  const now = Date.now()
  const hit = cache.get(key)
  if (hit && hit.expiresAt > now) return hit
  for (const [k, entry] of cache) if (entry.expiresAt <= now) cache.delete(k)
  // Map conserva el orden de inserción: se descarta la más vieja.
  while (cache.size >= MAX_PHOTOS)
    cache.delete(cache.keys().next().value as string)
  const entry: Entry = {
    original: null,
    originalExpiresAt: 0,
    sizes: new Map(),
    expiresAt: now + TTL_MS,
  }
  cache.set(key, entry)
  return entry
}

/** El original de la entrada: el retenido si sigue vigente, o una bajada nueva. */
function originalOf(src: string, entry: Entry): Promise<Buffer> {
  const now = Date.now()
  if (entry.original && entry.originalExpiresAt > now) return entry.original
  const original = download(src)
  entry.original = original
  entry.originalExpiresAt = now + ORIGINAL_TTL_MS
  // Una bajada fallida (link vencido, Didit caído) no queda guardada: el próximo pedido reintenta.
  original.catch(() => {
    if (entry.original === original) entry.original = null
  })
  return original
}

function sizeOf(src: string, width: number): Promise<Uint8Array> {
  const entry = entryOf(src)
  let pending = entry.sizes.get(width)
  if (!pending) {
    const created = originalOf(src, entry).then((original) => resize(original, width))
    // Solo se borra si sigue siendo la misma promesa: un reintento concurrente ya pudo reemplazarla.
    created.catch(() => {
      if (entry.sizes.get(width) === created) entry.sizes.delete(width)
    })
    entry.sizes.set(width, created)
    pending = created
  }
  return pending
}

/** Descarta los originales vencidos, que son lo que más memoria ocupa. */
function dropStaleOriginals(): void {
  const now = Date.now()
  for (const entry of cache.values())
    if (entry.original && entry.originalExpiresAt <= now) entry.original = null
}

/** La foto en ese ancho. Tira si el link venció o Didit no responde. */
export async function kycPhotoBytes(
  src: string,
  width: number
): Promise<Uint8Array> {
  if (!Object.values(KYC_PHOTO_WIDTHS).includes(width as never))
    throw new Error("ancho no soportado")
  dropStaleOriginals()
  return sizeOf(src, width)
}

/**
 * Empieza a bajar estas fotos (y a generar el tamaño en que se van a mostrar) sin esperarlas: cuando el navegador las pida,
 * ya están o están en camino.
 */
export function warmKycPhotos(
  urls: (string | null | undefined)[],
  size: KycPhotoSize = "thumb"
): void {
  for (const url of urls)
    if (url && isDiditPhoto(url))
      sizeOf(url, KYC_PHOTO_WIDTHS[size]).catch(() => {})
}
