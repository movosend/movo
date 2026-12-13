/**
 * Las fotos de Didit llegan en el tamaño original de la cámara (~2250×3000 px, ~300 KB) y desde un bucket lento: una grilla de
 * avatares tardaba segundos. Se piden achicadas a `/api/kyc/photo`, que las baja, las reduce al ancho en que se muestran y
 * guarda la versión chica un rato en memoria.
 */

/** Anchos que sirve `/api/kyc/photo` (px de pantalla × 2 para pantallas retina). */
export const KYC_PHOTO_WIDTHS = {
  /** Avatares y miniaturas. */
  thumb: 96,
  /** Foto de la cabecera del caso. */
  avatar: 160,
  /** Fotos de las secciones del caso. */
  card: 480,
  /** Foto ampliada. */
  full: 1400,
} as const
export type KycPhotoSize = keyof typeof KYC_PHOTO_WIDTHS

/** Solo los buckets de Didit (`service-didit-verification-*.s3[.region].amazonaws.com`): la ruta no es un proxy abierto. */
const DIDIT_HOST =
  /^service-didit-verification-[a-z0-9-]+\.s3(\.[a-z0-9-]+)?\.amazonaws\.com$/

export function isDiditPhoto(url: string): boolean {
  try {
    const parsed = new URL(url)
    return parsed.protocol === "https:" && DIDIT_HOST.test(parsed.hostname)
  } catch {
    return false
  }
}

/** La URL achicada de una foto de Didit; cualquier otra (la foto de perfil de Movo) se devuelve tal cual. */
export function kycPhoto(url: string, size: KycPhotoSize): string
export function kycPhoto(url: string | null, size: KycPhotoSize): string | null
export function kycPhoto(
  url: string | null,
  size: KycPhotoSize
): string | null {
  if (!url || !isDiditPhoto(url)) return url
  return `/api/kyc/photo?${new URLSearchParams({ w: String(KYC_PHOTO_WIDTHS[size]), src: url })}`
}
