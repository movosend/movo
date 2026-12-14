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
 */
const TTL_MS = 50 * 60 * 1000
const MAX_PHOTOS = 150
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
  original: Promise<Buffer>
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
    original: download(src),
    sizes: new Map(),
    expiresAt: now + TTL_MS,
  }
  // Una bajada fallida (link vencido, Didit caído) no queda cacheada: el próximo pedido reintenta.
  entry.original.catch(() => {
    if (cache.get(key) === entry) cache.delete(key)
  })
  cache.set(key, entry)
  return entry
}

function sizeOf(src: string, width: number): Promise<Uint8Array> {
  const entry = entryOf(src)
  let pending = entry.sizes.get(width)
  if (!pending) {
    pending = entry.original.then((original) => resize(original, width))
    pending.catch(() => entry.sizes.delete(width))
    entry.sizes.set(width, pending)
  }
  return pending
}

/** La foto en ese ancho. Tira si el link venció o Didit no responde. */
export async function kycPhotoBytes(
  src: string,
  width: number
): Promise<Uint8Array> {
  if (!Object.values(KYC_PHOTO_WIDTHS).includes(width as never))
    throw new Error("ancho no soportado")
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
