import { NextRequest, NextResponse } from "next/server"
import { isDiditPhoto, KYC_PHOTO_WIDTHS } from "@/lib/kyc/photo"
import { kycPhotoBytes } from "@/lib/kyc/photo-cache"
import { adminForApi, noStore } from "@/lib/support/session-api"

const WIDTHS = new Set<number>(Object.values(KYC_PHOTO_WIDTHS))

/** Una foto de Didit achicada al ancho en que se muestra (`lib/kyc/photo-cache.ts`). Solo admin y solo buckets de Didit. */
export async function GET(request: NextRequest) {
  const session = await adminForApi(request)
  if (session instanceof NextResponse) return session

  const src = request.nextUrl.searchParams.get("src") ?? ""
  const width = Number(request.nextUrl.searchParams.get("w"))
  if (!isDiditPhoto(src) || !WIDTHS.has(width))
    return NextResponse.json(
      { error: "invalid_photo" },
      { status: 400, headers: noStore }
    )

  let body: Uint8Array
  try {
    body = await kycPhotoBytes(src, width)
  } catch {
    // Link vencido o Didit caído: el `<img>` muestra su estado de "no se pudo cargar".
    return NextResponse.json(
      { error: "unavailable" },
      { status: 502, headers: noStore }
    )
  }
  return new NextResponse(Buffer.from(body), {
    headers: {
      "Content-Type": "image/webp",
      // Solo en el navegador del admin y por menos de lo que vale el link.
      "Cache-Control": "private, max-age=3000",
      "X-Content-Type-Options": "nosniff",
    },
  })
}
