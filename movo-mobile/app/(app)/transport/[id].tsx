import { ApiError } from "@movo/shared/dist/errors/api-error";
import { computeNetFromGross } from "@movo/shared/dist/config/commission";
import { OfferStatus } from "@movo/shared/dist/types/offer";
import { ShipmentStatus } from "@movo/shared/dist/types/shipment";
import { router, useIsFocused, useLocalSearchParams } from "expo-router";
import { LinearGradient } from "expo-linear-gradient";
import { useColorScheme } from "nativewind";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  MapPin,
  Route,
} from "lucide-react-native";
import { type ReactNode } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import type { PublicProfile } from "@movo/shared/dist/types/user-profile";
import { SuspendedActionNotice } from "../../../components/account/suspended-action-notice";
import { EvidencePhotosSection } from "../../../components/shipments/evidence-photos-section";
import { PackageCard } from "../../../components/shipments/package-card";
import { ShipmentDetailBodySkeleton } from "../../../components/shipments/shipment-detail-skeleton";
import { RouteMapCard } from "../../../components/send/route-map-card";
import { AccountStatusChip } from "../../../components/profile/account-status-chip";
import { ProfileVerifiedBadge } from "../../../components/profile/profile-verified-badge";
import { AvatarImage } from "../../../components/ui/avatar-image";
import { ErrorBanner } from "../../../components/ui/error-banner";
import { GridPattern } from "../../../components/ui/grid-pattern";
import { DebtDiscount } from "../../../components/payments/debt-discount";
import { SkeletonBlock } from "../../../components/ui/skeleton-block";
import { useActiveSuspension } from "../../../src/hooks/use-account-restriction";
import { useMyOffers } from "../../../src/hooks/use-offers";
import { usePublicProfile } from "../../../src/hooks/use-profile";
import { disputeExplanation } from "../../../src/lib/dispute-format";
import { isClosedByDispute } from "../../../src/lib/dispute-eligibility";
import { DisputeEntryButton } from "../../../components/disputes/dispute-entry-button";
import { useThemeColors } from "../../../src/hooks/use-theme-colors";
import { useAuthStore } from "../../../src/store/auth-store";
import {
  estimateReceivedArs,
  getClientCommissionRate,
} from "../../../src/lib/commission-config";
import {
  useShipment,
  useShipmentEvents,
  useShipmentRoute,
} from "../../../src/hooks/use-shipments";
import {
  formatPickupDateLabel,
  formatPickupDistanceFromMeKm,
  formatPriceArs,
  formatRouteDistanceKm,
  formatTripDistanceKm,
  haversineDistanceKm,
  shortAddressLabel,
  zoneLabelFromAddress,
} from "../../../src/lib/shipment-format";
import { formatDurationSeconds, formatTimeRange } from "../../../src/lib/time-format";
import { carrierPriceBreakdown, isCashShipment } from "../../../src/lib/payment-method";

function Eyebrow({ children }: { children: ReactNode }) {
  return (
    <Text className="mb-1.5 font-sans-medium text-caption uppercase text-fg-3">
      {children}
    </Text>
  );
}

function reputationSuffix(profile: PublicProfile): string | undefined {
  if (profile.reputationScore === null) return undefined;
  const scoreLabel = profile.reputationScore.toFixed(1).replace(".", ",");
  return `${scoreLabel} en ${profile.ratingCount} ${profile.ratingCount === 1 ? "envío" : "envíos"}`;
}

/**
 * Una fila de la card "Con quién tratás" (MOVO-177): avatar + nombre + rol inline, y debajo la
 * identidad verificada con la reputación (nunca inventada si `profile.reputationScore` es `null`).
 * Emisor y receptor se ven igual (feedback de TestFlight build 18): antes el receptor mostraba
 * "Ya aceptó recibir el paquete" en lugar del badge, redundante para un envío publicado y que
 * hacía parecer que no estaba verificado.
 */
function PartyRow({
  userId,
  roleLabel,
  onPress,
  testID,
}: {
  userId: string;
  roleLabel: string;
  onPress?: () => void;
  testID?: string;
}) {
  const { data: profile, isLoading, isError } = usePublicProfile(userId);

  if (isLoading) {
    return (
      <View testID={testID} className="flex-row items-center gap-3 px-4 py-3.5">
        <SkeletonBlock className="h-10 w-10 rounded-full" />
        <View className="flex-1 gap-1.5">
          <SkeletonBlock className="h-3.5 w-32 rounded-md" />
          <SkeletonBlock className="h-3 w-24 rounded-md" />
        </View>
      </View>
    );
  }

  if (isError || !profile) {
    return (
      <View testID={testID} className="px-4 py-3.5">
        <Text className="font-sans text-small text-fg-3">
          No pudimos cargar este perfil.
        </Text>
      </View>
    );
  }

  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      disabled={!onPress}
      className="flex-row gap-3 px-4 py-3.5"
    >
      <AvatarImage
        fullName={profile.fullName}
        photoUrl={profile.photoUrl}
        size={40}
      />
      <View className="flex-1">
        <Text className="font-sans-semibold text-[15px] text-fg">
          {profile.fullName}{" "}
          <Text className="font-sans text-small text-fg-3">· {roleLabel}</Text>
        </Text>
        {profile.isVerified ? (
          <ProfileVerifiedBadge suffix={reputationSuffix(profile)} />
        ) : null}
        <AccountStatusChip
          className="mt-1"
          testID={testID ? `${testID}-account-status` : undefined}
          status={profile.accountStatus}
        />
      </View>
    </Pressable>
  );
}

function TransportDetailError({
  error,
  onRetry,
}: {
  error: unknown;
  onRetry: () => void;
}) {
  // A diferencia de `shipments/[id].tsx` (vista del emisor/receptor, donde un 403
  // significa "no te pertenece"), acá el caller nunca es dueño del envío — un 403 en
  // este contexto significa que dejó de estar `published` entre que se listó y se
  // tocó la card (otro transportista ya se lo llevó, o el emisor lo canceló).
  const message =
    error instanceof ApiError && error.statusCode === 403
      ? "Este envío ya no está disponible."
      : error instanceof ApiError && error.statusCode === 404
        ? "Este envío no existe."
        : "No pudimos cargar este envío.";

  return (
    <View className="px-5 pt-2">
      <ErrorBanner testID="transport-detail-error" message={message} />
      <Text
        onPress={onRetry}
        className="mt-3 font-sans-medium text-small text-fg"
      >
        Reintentar
      </Text>
    </View>
  );
}

/**
 * Detalle de un envío disponible para el transportista (MOVO-166) con la acción de
 * ofertar y retirar oferta (MOVO-149, frontend de MOVO-23).
 *
 * Muestra ruta en mapa, paquete, fotos, ventana horaria, precio sugerido, y una única
 * card "Con quién tratás" con emisor y receptor (`PartyRow`, MOVO-177) — sin datos de
 * contacto.
 *
 * Si el transportista aún no ofertó:
 * - Acción principal "Hacer una oferta" que navega a la pantalla completa de creación
 *   de oferta (`transport/[id]/offer.tsx`, MOVO-177 -- reemplaza el bottom sheet de
 *   MOVO-149).
 *
 * Si el transportista ya tiene una oferta activa:
 * - Muestra la card "Tu oferta activa" (único punto de entrada al detalle de la
 *   oferta, `carrier/offers/[id].tsx`) -- sin barra inferior duplicada.
 *
 * Si el envío ya se asignó a este transportista (`shipment.carrierId` propio --
 * la oferta pasó de `pending` a `accepted`, ya no aparece en `myActiveOffer`):
 * - Card "Te eligieron para este envío" en vez de "Tu oferta activa".
 * - Sin card de "cuánto te queda si ofertás el sugerido" ni CTA de ofertar --
 *   el envío ya no acepta ofertas nuevas.
 */
export default function TransportShipmentDetailScreen() {
  const { id, pickupDistanceKm: pickupDistanceKmParam } = useLocalSearchParams<{
    id: string;
    pickupDistanceKm?: string;
  }>();
  const colors = useThemeColors();
  const isFocused = useIsFocused();
  const { colorScheme } = useColorScheme();
  // lime-600 (light) / lime-400 (dark, `tailwind.config.js`) -- mismos tonos de lime
  // que ya usa el resto del repo como acento de texto/ícono sobre fondo claro
  // (`profile-license-status-banner.tsx`, "#9FC72E") y sobre fondo oscuro
  // (`bg-lime-400` en estados activos) — `lime-500` (el brand puro, muy claro) no
  // tiene contraste suficiente para un ícono fino en ninguno de los dos temas.
  const activeOfferAccentColor = colorScheme === "dark" ? "#D6F771" : "#9FC72E";
  const {
    data: shipment,
    isLoading,
    isError,
    error,
    refetch,
  } = useShipment(id);
  // `limit: 50` es el máximo que acepta el backend (`offers.schema.ts`, default 20) —
  // sin un filtro por `shipmentId` del lado del servidor, esto es lo más que se puede
  // acotar el riesgo de no encontrar una oferta pendiente/aceptada existente si el
  // transportista tiene más ofertas activas que el límite de una sola página.
  // Dos queries, una por `status`, en vez de una sola sin filtro (feedback de
  // review, PR #164): sin filtro, las 50 posiciones compiten contra TODO el
  // historial del transportista (rechazadas/retiradas/vencidas/superadas), no solo
  // contra lo que a esta pantalla le interesa -- para un transportista muy activo
  // eso aumentaba el riesgo real de que la oferta de este envío quedara fuera de la
  // página. La `accepted` hace falta además de la `pending` (para "Tu oferta
  // activa") porque es la única fuente de la fecha/franja de retiro REALMENTE
  // confirmada una vez que el envío ya se asignó (`shipment.pickupDate` nunca se
  // actualiza al aceptar, ver `offer-repository.ts`).
  const { data: myPendingOffers } = useMyOffers({ status: OfferStatus.PENDING, limit: 50 });
  const { data: myAcceptedOffers } = useMyOffers({ status: OfferStatus.ACCEPTED, limit: 50 });
  const currentUser = useAuthStore((state) => state.user);

  const myActiveOffer = myPendingOffers?.items.find((offer) => offer.shipmentId === id);
  const myAcceptedOffer = myAcceptedOffers?.items.find((offer) => offer.shipmentId === id);
  const suspension = useActiveSuspension();

  // Punto de entrada real al wizard de retiro (MOVO-198) desde el detalle: mismas
  // dos condiciones que el gate del wizard ("ready"), para no ofrecer un CTA que el
  // propio wizard va a rechazar igual. La entrega (`in_transit`) todavía no tiene
  // wizard (MOVO-199), así que se muestra deshabilitada en vez de omitirse.
  const isMyShipment = !!shipment && shipment.carrierId === currentUser?.userId;
  const canStartPickup = isMyShipment && shipment.status === ShipmentStatus.ASSIGNED;
  const showDeliveryComingSoon = isMyShipment && shipment.status === ShipmentStatus.IN_TRANSIT;

  // El emisor ya eligió mi oferta y el envío se confirmó con `carrierId` seteado a
  // mí -- ofertar de nuevo ya no es posible (el envío dejó de estar `published`) ni
  // tiene sentido mostrar "cuánto te queda si ofertás el sugerido", así que tanto
  // esa card como el CTA de ofertar se ocultan. Distinto de `myActiveOffer` (que solo
  // mira ofertas `pending` propias): esta condición cubre el momento en que la mía
  // ya pasó a `accepted` y dejó de aparecer ahí.
  const isAssignedToMe =
    !!currentUser?.userId && shipment?.carrierId === currentUser.userId;
  // Un envío ya terminado no es "te eligieron, el viaje arranca el…" (feedback de TestFlight, build 17).
  // Uno en disputa tampoco: no hay nada que retirar. Sin afirmar retención: desde `completed` el cobro ya se acreditó (DD-054).
  const assignedOutcome =
    shipment?.status === ShipmentStatus.DELIVERED || shipment?.status === ShipmentStatus.COMPLETED
      ? "completed"
      : shipment?.status === ShipmentStatus.CANCELLED
        ? "cancelled"
        : shipment?.status === ShipmentStatus.DISPUTED
          ? "disputed"
          : null;
  // MOVO-365: un no-retiro o una demora resueltos a su favor también terminan `completed`, pero sin entrega. Misma
  // derivación que el detalle del envío: solo con una disputa resuelta se pide la línea de tiempo.
  const mayBeClosedByDispute =
    isAssignedToMe && shipment?.status === ShipmentStatus.COMPLETED && (shipment.resolvedDisputes?.length ?? 0) > 0;
  const { data: closureEvents } = useShipmentEvents(mayBeClosedByDispute ? shipment?.id : undefined);
  const closedByDispute = mayBeClosedByDispute && isClosedByDispute(ShipmentStatus.COMPLETED, closureEvents);

  const openProfile = (userId: string) => router.push(`/profile/${userId}`);

  const pickupDateLabel = shipment
    ? (formatPickupDateLabel(shipment.pickupDate) ?? shipment.pickupDate)
    : null;
  // Si ya existe una oferta propia (pendiente o, tras la asignación, la aceptada),
  // "Retirás" muestra lo que esa oferta confirmó (`offeredDate`/
  // `offeredPickupTimeWindow*`), no lo que pidió originalmente el emisor -- son
  // distintos apenas el transportista propuso otro día/horario (`dateMode ===
  // "other"` de `offer.tsx`). La franja queda `null` en la oferta cuando el
  // transportista aceptó la del emisor tal cual, así que cae al valor del envío en
  // ese caso.
  const myConfirmedOffer = myActiveOffer ?? myAcceptedOffer;
  const effectivePickupDateLabel = myConfirmedOffer
    ? (formatPickupDateLabel(myConfirmedOffer.offeredDate) ??
      myConfirmedOffer.offeredDate)
    : pickupDateLabel;
  const effectivePickupTimeWindowStart =
    myConfirmedOffer?.offeredPickupTimeWindowStart ??
    shipment?.pickupTimeWindowStart ??
    null;
  const effectivePickupTimeWindowEnd =
    myConfirmedOffer?.offeredPickupTimeWindowEnd ??
    shipment?.pickupTimeWindowEnd ??
    null;
  const tripDistanceKm = shipment
    ? haversineDistanceKm(
        shipment.pickupLat,
        shipment.pickupLng,
        shipment.deliveryLat,
        shipment.deliveryLng,
      )
    : null;
  // Solo llega cuando se entra desde la card del listado de "Transportar" (MOVO-148) —
  // el backend ya la calculó ahí contra el origen elegido en ese momento
  // (`AvailableShipment.pickupDistanceKm`, GET /shipments/available). Sin ese origen a
  // mano acá (deep link desde una push notification, por ejemplo), el badge
  // simplemente no se muestra en vez de volver a pedir GPS en una pantalla de solo
  // lectura (MOVO-166).
  const pickupDistanceKm = pickupDistanceKmParam
    ? Number(pickupDistanceKmParam)
    : null;
  // MOVO-177 (fix de negocio, mismo bug que se corrigió en `transport/[id]/offer.tsx`):
  // `shipment.suggestedPriceArs` es BRUTO (el precio que vio el emisor al crear el
  // envío, MOVO-82) -- pasarlo tal cual a `computeOfferGrossPrice` (que espera un
  // NETO de entrada) le sumaba una segunda comisión encima y mostraba el bruto crudo
  // como si fuera "lo que te queda". La conversión correcta es la inversa: neto =
  // bruto / (1 + tasa).
  const commissionRate = getClientCommissionRate();
  const suggestedNetIfOffered = shipment
    ? computeNetFromGross(shipment.suggestedPriceArs, commissionRate)
    : null;
  // MOVO-225: la card principal muestra lo que recibís aprox. (neto menos el estimado
  // de MP), el mismo monto que crear oferta y el detalle de la oferta.
  // MOVO-37: en efectivo cobra el bruto en mano al retirar y la comisión le queda como deuda (sin fee de MP).
  const isCash = isCashShipment(shipment);
  const suggestedBreakdown =
    shipment && suggestedNetIfOffered !== null
      ? carrierPriceBreakdown({
          grossArs: shipment.suggestedPriceArs,
          netArs: suggestedNetIfOffered,
          cash: isCash,
          debtDiscountArs: shipment.debtDiscount?.amountArs,
        })
      : null;
  // `RouteMapCard` de abajo ya pide esta misma ruta (mismos pickup/delivery) para
  // dibujar el mapa — TanStack Query dedupea por query key, así que pedirla acá de
  // nuevo no dispara un segundo request a la Google Routes API, solo comparte la
  // cache. Con la ruta real disponible, mostramos su `distanceMeters` en vez de la
  // aproximación en línea recta; mientras carga o si falla, cae a `tripDistanceKm`.
  const { data: route } = useShipmentRoute(
    shipment ? { lat: shipment.pickupLat, lng: shipment.pickupLng } : null,
    shipment ? { lat: shipment.deliveryLat, lng: shipment.deliveryLng } : null,
  );

  const handleBack = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace("/(app)/(tabs)/transport");
    }
  };

  const openOfferDetail = () => {
    if (!myActiveOffer) return;
    router.push(`/(app)/carrier/offers/${myActiveOffer.id}`);
  };

  // MOVO-168: el header (volver + título) se ve de entrada; el cuerpo espera su skeleton.
  return (
    <SafeAreaView className="flex-1 bg-bg" edges={["top", "bottom"]}>
      <View className="flex-row items-center gap-3 px-5 pb-3.5 pt-1.5">
        <Pressable
          testID="transport-detail-back"
          onPress={handleBack}
          className="h-8 w-8 items-center justify-center rounded-full bg-bg-mute"
        >
          <ChevronLeft size={18} color={colors.fg1} strokeWidth={2} />
        </Pressable>
        <View className="flex-1">
          <Text className="font-sans-semibold text-h3 text-fg">
            Detalle del envío
          </Text>
          {isLoading ? (
            <SkeletonBlock className="mt-1 h-2.5 w-16 rounded-md" />
          ) : shipment ? (
            <Text className="mt-0.5 font-sans text-[10px] uppercase tracking-wide text-fg-3">
              {shipment.id.slice(0, 8)}
            </Text>
          ) : null}
        </View>
      </View>

      {isLoading ? (
        <ShipmentDetailBodySkeleton testID="transport-detail-skeleton" tabs={false} />
      ) : isError || !shipment ? (
        <TransportDetailError error={error} onRetry={() => refetch()} />
      ) : (
        <View className="flex-1">
          <ScrollView
            className="flex-1"
            contentContainerClassName="gap-5 px-5 pb-6 pt-4"
          >
            {myActiveOffer ? (
              <Pressable
                testID="transport-active-offer-card"
                onPress={openOfferDetail}
                style={{
                  shadowColor: colors.chromeShadow,
                  shadowOffset: { width: 0, height: 2 },
                  shadowOpacity: 1,
                  shadowRadius: 6,
                  elevation: 3,
                }}
                className="rounded-[14px] border border-lime-500/50 bg-lime-100 p-4 dark:border-lime-500/30 dark:bg-lime-500/[0.14]"
              >
                <View className="mb-2 flex-row items-center justify-between">
                  <View className="flex-row items-center gap-1.5">
                    <Clock size={14} color={activeOfferAccentColor} />
                    <Text className="font-sans-semibold text-small text-lime-800 dark:text-lime-300">
                      Tu oferta activa
                    </Text>
                  </View>
                  <View className="rounded-md bg-lime-200 px-2 py-0.5 dark:bg-lime-500/25">
                    <Text className="font-sans-medium text-[11px] text-lime-800 dark:text-lime-200">
                      Pendiente
                    </Text>
                  </View>
                </View>
                <View className="mt-1 gap-1.5">
                  <View className="flex-row items-baseline justify-between">
                    <Text className="font-sans text-small text-fg-2">
                      Monto total (emisor)
                    </Text>
                    <Text
                      testID="transport-active-offer-price"
                      className="font-sans-semibold text-body text-fg"
                    >
                      {formatPriceArs(myActiveOffer.priceOffered)}
                    </Text>
                  </View>
                  <View className="flex-row items-baseline justify-between">
                    <Text className="font-sans text-small text-fg-2">
                      Fecha del viaje
                    </Text>
                    <Text
                      testID="transport-active-offer-date"
                      className="font-sans-medium text-small text-fg"
                    >
                      {formatPickupDateLabel(myActiveOffer.offeredDate) ??
                        myActiveOffer.offeredDate}
                    </Text>
                  </View>
                </View>
                <View className="mt-2.5 flex-row items-center justify-between border-t border-lime-300/60 pt-2.5 dark:border-lime-400/20">
                  <Text className="font-sans-medium text-small text-lime-800 dark:text-lime-300">
                    Ver detalle
                  </Text>
                  <ChevronRight size={16} color={activeOfferAccentColor} />
                </View>
              </Pressable>
            ) : isAssignedToMe ? (
              <Pressable
                testID="transport-assigned-to-me-card"
                onPress={() => router.push(`/(app)/shipments/${shipment.id}`)}
                accessibilityRole="button"
                accessibilityLabel="Ver el detalle del envío"
                className={`rounded-[14px] border p-4 active:opacity-80 ${
                  assignedOutcome === "disputed"
                    ? "border-warning-500/40 bg-warning-100"
                    : "border-lime-500/50 bg-lime-100 dark:border-lime-500/30 dark:bg-lime-500/[0.14]"
                }`}
              >
                <View className="flex-row items-center justify-between gap-2">
                  <Text
                    className={`font-sans-semibold text-small ${
                      assignedOutcome === "disputed" ? "text-warning-700" : "text-lime-800 dark:text-lime-300"
                    }`}
                  >
                    {assignedOutcome === "completed"
                      ? closedByDispute
                        ? "Envío cerrado por disputa"
                        : "Entregaste este envío"
                      : assignedOutcome === "cancelled"
                        ? "Este envío se canceló"
                        : assignedOutcome === "disputed"
                          ? "Este envío está en disputa"
                          : "Te eligieron para este envío"}
                  </Text>
                  <ChevronRight size={16} strokeWidth={2} color={activeOfferAccentColor} />
                </View>
                {/* No reusa `ShipmentStatusBadge`/`shipmentStatusLabel` (pensado para
                    el punto de vista del emisor/receptor) -- "Sin asignar" es el label
                    de `assignment_pending`, y acá el envío YA está asignado a mí, así
                    que ese pill contradecía al título de arriba. En su lugar, un texto
                    explicando el próximo paso concreto: cuándo arranca el viaje. */}
                <Text
                  testID="transport-assigned-to-me-detail"
                  className={`mt-1.5 font-sans text-[13px] leading-[19px] ${
                    assignedOutcome === "disputed" ? "text-warning-700" : "text-lime-800/80 dark:text-lime-200/80"
                  }`}
                >
                  {assignedOutcome === "disputed" ? (
                    `${shipment.dispute ? `${disputeExplanation(shipment.dispute, "carrier")} ` : ""}Movo lo está revisando y te va a avisar cuando se resuelva.`
                  ) : assignedOutcome === "completed" && closedByDispute ? (
                    "No llegó a entregarse: Movo resolvió la disputa y cerró el envío. El resultado está en el detalle del envío."
                  ) : assignedOutcome === "completed" ? (
                    "Lo que cobraste y la calificación están en el detalle del envío."
                  ) : assignedOutcome === "cancelled" ? (
                    "Ya no tenés que retirarlo. El motivo está en el detalle del envío."
                  ) : (
                    <>
                      El viaje arranca el {effectivePickupDateLabel}, de{" "}
                      {formatTimeRange(effectivePickupTimeWindowStart, effectivePickupTimeWindowEnd)}. Ese día retirás el
                      paquete y arrancás el viaje hasta la entrega.
                    </>
                  )}
                </Text>
                <Text
                  className={`mt-2.5 font-sans-semibold text-[13px] ${
                    assignedOutcome === "disputed" ? "text-warning-700" : "text-lime-800 dark:text-lime-300"
                  }`}
                >
                  Ver detalle del envío
                </Text>
              </Pressable>
            ) : null}

            {/* MOVO-335: el transportista asignado también puede reclamar (o ver la disputa abierta). */}
            {isAssignedToMe ? <DisputeEntryButton shipment={shipment} testID="transport-detail-dispute-entry" /> : null}

            <View>
              <Eyebrow>Ruta</Eyebrow>
              <RouteMapCard
                paused={!isFocused}
                testID="transport-detail-route-map"
                pickup={{
                  address: shipment.pickupAddress,
                  lat: shipment.pickupLat,
                  lng: shipment.pickupLng,
                }}
                delivery={{
                  address: shipment.deliveryAddress,
                  lat: shipment.deliveryLat,
                  lng: shipment.deliveryLng,
                }}
              />
              <View className="mt-2 flex-row flex-wrap gap-2">
                <View className="flex-row items-center gap-1.5 rounded-full bg-bg-mute px-3 py-1.5">
                  <Route size={13} strokeWidth={1.8} color={colors.fg2} />
                  <Text
                    testID="transport-detail-trip-distance"
                    className="font-sans-medium text-[12px] text-fg-2"
                  >
                    {route
                      ? `${formatRouteDistanceKm(route.distanceMeters)} · ${formatDurationSeconds(route.durationSeconds)} de viaje`
                      : `${formatTripDistanceKm(tripDistanceKm!)} de viaje (aprox.)`}
                  </Text>
                </View>
                {pickupDistanceKm !== null ? (
                  <View className="flex-row items-center gap-1.5 rounded-full bg-bg-mute px-3 py-1.5">
                    <MapPin size={13} strokeWidth={1.8} color={colors.fg2} />
                    <Text
                      testID="transport-detail-pickup-distance"
                      className="font-sans-medium text-[12px] text-fg-2"
                    >
                      {formatPickupDistanceFromMeKm(pickupDistanceKm)}
                    </Text>
                  </View>
                ) : null}
              </View>
            </View>

            {/* Oculta si ya hay una oferta activa: "cuánto te queda si ofertás el
                sugerido" deja de tener sentido una vez que ya se hizo una oferta
                (con un monto propio, no necesariamente el sugerido) — mostrar las
                dos cards a la vez es contradictorio, la card de arriba ("Tu oferta
                activa") ya cubre ese lugar. También oculta si ya me asignaron este
                envío (mi oferta fue la elegida) — no tiene sentido simular "si
                ofertás" sobre un envío que ya no acepta ofertas. */}
            {myActiveOffer || isAssignedToMe ? null : (
            /* Card "chrome": siempre oscura, sin importar el tema (mismo criterio que el
                texto oscuro fijo de PrimaryButton variant="lime" — usa la escala `ink`/
                `paper`, fija, nunca los tokens semánticos `fg`/`bg` que se invierten en
                dark mode). `GridPattern` con líneas claras porque el fondo es oscuro por
                construcción, no `bg-fg` (que en dark mode es blanco). */
            <View className="relative overflow-hidden rounded-[16px] bg-ink-950 px-5 py-5">
              <GridPattern color="#FFFFFF" opacity={0.06} />
              <Text className="font-sans-medium text-[11px] uppercase tracking-wide text-ink-300">
                {isCash ? "Cobrás en mano si ofertás el sugerido" : "Recibís aprox. si ofertás el sugerido"}
              </Text>
              <View className="mt-2 flex-row items-end gap-2">
                <Text
                  testID="transport-detail-received"
                  className="font-sans-semibold text-[40px] leading-[42px] text-lime-500"
                >
                  {formatPriceArs(suggestedBreakdown?.receivedArs ?? null)}
                </Text>
              </View>
              {!isCash && shipment.debtDiscount?.amountArs && suggestedNetIfOffered !== null ? <View className="mt-3"><DebtDiscount dark beforeArs={suggestedBreakdown?.beforeDebtArs ?? 0} amountArs={shipment.debtDiscount.amountArs} /></View> : null}
              {isCash ? (
                <Text
                  testID="transport-detail-cash-note"
                  className="mt-2.5 font-sans text-[13px] leading-[19px] text-ink-300"
                >
                  El emisor te paga en efectivo cuando te entrega el paquete. La comisión de Movo (
                  <Text className="font-sans-semibold text-paper">
                    {formatPriceArs(suggestedBreakdown?.commissionArs ?? null)}
                  </Text>
                  ) queda como saldo en tu cuenta de Movo al entregar.
                </Text>
              ) : (
              <Text className="mt-2.5 font-sans text-[13px] leading-[19px] text-ink-300">
                Sobre una oferta de{" "}
                <Text className="font-sans-semibold text-paper">
                  {formatPriceArs(shipment.suggestedPriceArs)}
                </Text>
                , ya descontadas la comisión de Movo y el procesamiento del pago (estimado).
              </Text>
              )}
              <View className="mt-4 flex-row gap-2">
                <View className="flex-1 rounded-md border border-white/10 bg-white/[0.06] px-3 py-2.5">
                  <Text className="font-sans text-[11px] text-ink-400">
                    Ofertas actuales
                  </Text>
                  <Text className="mt-0.5 font-sans-semibold text-[14px] text-paper">
                    {shipment.offersSummary
                      ? `${shipment.offersSummary.count} · desde ${formatPriceArs(shipment.offersSummary.minPriceNetArs)}`
                      : "Sin ofertas todavía"}
                  </Text>
                </View>
                {tripDistanceKm != null && suggestedNetIfOffered !== null ? (
                  <View className="flex-1 rounded-md border border-white/10 bg-white/[0.06] px-3 py-2.5">
                    <Text className="font-sans text-[11px] text-ink-400">
                      $ por km
                    </Text>
                    <Text className="mt-0.5 font-sans-semibold text-[14px] text-paper">
                      {formatPriceArs(
                        tripDistanceKm > 0
                          ? Math.round(suggestedNetIfOffered / tripDistanceKm)
                          : 0,
                      )}
                      /km
                    </Text>
                  </View>
                ) : null}
              </View>
            </View>
            )}

            <View>
              <Eyebrow>Recorrido</Eyebrow>
              <View className="rounded-[14px] border border-border px-4 py-5">
                {/* Dos filas independientes (cada ícono alinea con su propio bloque de
                    texto, no con el de la otra parada) — pero el espacio ENTRE ellas es
                    `pb-5` del bloque de texto de "Retirás", no un gap del contenedor. Al
                    ser padding (no margin) suma al alto renderizado de esa columna, así
                    que la fila entera (y por `alignItems: stretch`, también su columna de
                    ícono) se estira exactamente esos 20px de más — la línea punteada
                    (`flex-1`) los rellena y termina justo donde arranca la fila de
                    "Entregás", sin ningún hueco. */}
                <View className="flex-row gap-4">
                  <View className="items-center" style={{ width: 11 }}>
                    <View className="h-[11px] w-[11px] rounded-[3px] bg-fg" />
                    <View className="mt-1.5 w-0 flex-1 border-l border-dashed border-border-strong" />
                  </View>
                  <View className="flex-1 gap-1 pb-5">
                    <Text className="font-sans-medium text-[11px] uppercase tracking-wide text-fg-3">
                      Retirás
                    </Text>
                    <Text className="font-sans-semibold text-[15px] text-fg">
                      {shortAddressLabel(shipment.pickupAddress)}
                    </Text>
                    <Text className="font-sans text-small text-fg-2">
                      {zoneLabelFromAddress(shipment.pickupAddress)}
                    </Text>
                    <View className="mt-2 flex-row items-center gap-1.5 self-start rounded-full bg-bg-mute px-3 py-2">
                      <Clock size={13} color={colors.fg1} strokeWidth={2} />
                      <Text className="font-sans-medium text-[12px] text-fg">
                        {effectivePickupDateLabel} ·{" "}
                        {formatTimeRange(effectivePickupTimeWindowStart, effectivePickupTimeWindowEnd)}
                      </Text>
                    </View>
                  </View>
                </View>
                <View className="flex-row gap-4">
                  <View className="items-center" style={{ width: 11 }}>
                    <ChevronDown
                      size={13}
                      color={colors.fg3}
                      strokeWidth={2.5}
                      style={{ marginBottom: -2 }}
                    />
                    <View className="h-[11px] w-[11px] rounded-full bg-fg" />
                  </View>
                  <View className="flex-1 gap-1">
                    <Text className="font-sans-medium text-[11px] uppercase tracking-wide text-fg-3">
                      Entregás
                    </Text>
                    <Text className="font-sans-semibold text-[15px] text-fg">
                      {shortAddressLabel(shipment.deliveryAddress)}
                    </Text>
                    <Text className="font-sans text-small text-fg-2">
                      {zoneLabelFromAddress(shipment.deliveryAddress)}
                    </Text>
                    <View className="mt-2 self-start rounded-full bg-bg-mute px-3 py-2">
                      <Text className="font-sans-medium text-[12px] text-fg">
                        {/* Ya asignado, la oferta está hecha: "lo definís vos en la oferta" ya no aplica. */}
                        {isAssignedToMe ? "Sin horario fijo" : "Sin horario fijo · lo definís vos en la oferta"}
                      </Text>
                    </View>
                  </View>
                </View>
              </View>
            </View>

            <View>
              <Eyebrow>Paquete</Eyebrow>
              <PackageCard
                shipment={shipment}
                testID="transport-detail-package"
              />
            </View>

            {/* Solo el transportista asignado puede pedir las fotos: para el resto (descubrimiento
                de un envío publicado) el backend responde 403. */}
            {isAssignedToMe ? (
              <EvidencePhotosSection shipmentId={shipment.id} testID="transport-detail-evidence" />
            ) : null}

            <View>
              <Eyebrow>Con quién tratás</Eyebrow>
              <View className="overflow-hidden rounded-[14px] border border-border">
                <PartyRow
                  userId={shipment.senderId}
                  roleLabel="emisor"
                  onPress={() => openProfile(shipment.senderId)}
                  testID="transport-detail-sender"
                />
                <View className="h-px bg-border" />
                <PartyRow
                  userId={shipment.receiverId}
                  roleLabel="recibe"
                  onPress={() => openProfile(shipment.receiverId)}
                  testID="transport-detail-receiver"
                />
              </View>
            </View>
          </ScrollView>

          {/* Sin oferta activa: barra fija con la acción principal de ofertar. Con
              oferta activa, la card "Tu oferta activa" de arriba ya es el único
              punto de entrada al detalle -- una barra inferior duplicaría esa
              navegación (pedido explícito de no tener dos entradas al mismo lugar).
              Asignado a mí: no hay ninguna acción de ofertar posible, el CTA
              desaparece sin reemplazo -- mismo criterio que la card de arriba. El
              botón de dev (MOVO-198) es la excepción: tiene que poder mostrarse
              incluso con `isAssignedToMe` (es justo el caso al que apunta), así que
              la barra entera se muestra si hay algo que renderizar adentro. */}
          {canStartPickup || showDeliveryComingSoon || !(myActiveOffer || isAssignedToMe) ? (
            <View style={{ position: "relative" }}>
              {/* Sombra SOLO en el borde superior -- la barra vive fuera del
                  `ScrollView`, sin esto se pierde contra el contenido al hacer scroll
                  detrás. Degradado en vez de `shadowOffset`/`elevation`: `elevation`
                  de Android proyecta sombra en todo el contorno de la vista (se veía
                  también abajo, feedback de diseño), y esto queda arriba de la barra,
                  nunca adentro de ella. */}
              <LinearGradient
                pointerEvents="none"
                colors={["transparent", colors.chromeShadow]}
                locations={[0, 1]}
                style={{
                  position: "absolute",
                  left: 0,
                  right: 0,
                  top: -24,
                  height: 24,
                  opacity: 0.5,
                }}
              />
              <View className="border-t border-border bg-bg px-5 pb-6 pt-3.5 gap-2.5">
                {canStartPickup ? (
                  <Pressable
                    testID="transport-pickup-wizard-cta"
                    onPress={() =>
                      router.push(`/(app)/shipments/${shipment.id}/pickup`)
                    }
                    className="w-full flex-row items-center justify-center gap-2 rounded-lg bg-lime-500 py-3.5 active:bg-lime-400"
                  >
                    <Text className="font-sans-semibold text-body text-ink-950">
                      Iniciar retiro
                    </Text>
                  </Pressable>
                ) : null}
                {showDeliveryComingSoon ? (
                  <Pressable
                    testID="transport-delivery-cta-disabled"
                    disabled
                    accessibilityState={{ disabled: true }}
                    className="w-full flex-row items-center justify-center gap-2 rounded-lg bg-bg-mute py-3.5"
                  >
                    <Text className="font-sans-semibold text-body text-fg-3">
                      Entrega próximamente
                    </Text>
                  </Pressable>
                ) : null}
                {myActiveOffer || isAssignedToMe ? null : suspension ? (
                  // MOVO-300 AC2: el gateway rechaza ofertar con la cuenta suspendida.
                  <SuspendedActionNotice
                    testID="transport-create-offer-suspended"
                    action="offer"
                    suspension={suspension}
                  />
                ) : (
                  <Pressable
                    testID="transport-create-offer-cta"
                    onPress={() =>
                      router.push(`/(app)/transport/${shipment.id}/offer`)
                    }
                    className="w-full flex-row items-center justify-center gap-2 rounded-lg bg-fg py-3.5"
                  >
                    <Text className="font-sans-semibold text-body text-bg">
                      Hacer una oferta
                    </Text>
                  </Pressable>
                )}
              </View>
            </View>
          ) : null}
        </View>
      )}
    </SafeAreaView>
  );
}
