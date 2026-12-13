import { router } from "expo-router";
import { ArrowDown, ArrowUp, Package } from "lucide-react-native";
import { Pressable, Text, View } from "react-native";
import type { ShipmentSummary } from "../../src/api/shipments-client";
import { usePublicProfile } from "../../src/hooks/use-profile";
import { useThemeColors } from "../../src/hooks/use-theme-colors";
import { getFirstName } from "../../src/lib/profile-format";
import { formatShipmentRowTime, shipmentStatusLabel } from "../../src/lib/shipment-format";
import { useAuthStore } from "../../src/store/auth-store";

/**
 * Fila de envío usada por `RecentShipmentsSection` (preview de Home, formato lista, MOVO-113).
 *
 * Icono de caja con mini-flecha direccional superpuesta (↑ emisor / ↓ receptor), fondo
 * oscuro para saliente y claro para entrante, título en semibold, timestamp secundario
 * debajo del nombre, y estado como texto plano alineado a la derecha (sin pill) — mismo
 * lenguaje que la fila de una lista nativa, no una card por ítem.
 */
export function ShipmentRow({
  shipment,
  isFirst,
  testID,
}: {
  shipment: ShipmentSummary;
  isFirst: boolean;
  testID?: string;
}) {
  const colors = useThemeColors();
  const currentUserId = useAuthStore((s) => s.user?.userId);
  // MOVO-275: quien transfirió la recepción sigue viéndolo como envío recibido.
  const isReceiver = currentUserId === shipment.receiverId || !!shipment.transferredByMe;
  const counterpartId = isReceiver ? shipment.senderId : shipment.receiverId;
  const { data: counterpartProfile } = usePublicProfile(counterpartId);
  const counterpartName = getFirstName(counterpartProfile?.fullName);

  const title = isReceiver
    ? counterpartName
      ? `Envío de ${counterpartName}`
      : "Envío recibido"
    : counterpartName
      ? `Envío a ${counterpartName}`
      : "Envío realizado";

  // MOVO-275: le pasó la recepción a otra persona; la fila lo dice en vez del estado.
  const transferred = shipment.transferredByMe ?? null;
  const transferredTo = getFirstName(transferred?.newReceiverName) || "otra persona";
  const relativeTime = transferred ? `Ahora lo recibe ${transferredTo}` : formatShipmentRowTime(shipment);

  // Emisor → fondo oscuro, ícono caja blanco nítido, flecha lima con contorno oscuro.
  // Receptor → fondo claro con borde sutil, ícono caja negro/fg1, flecha negra/fg1 con contorno claro.
  const iconBg = isReceiver
    ? "bg-bg-mute border border-border"
    : "bg-ink-950 dark:bg-ink-900";
  const packageColor = isReceiver ? colors.fg1 : "#FFFFFF";
  const arrowColor = isReceiver ? colors.fg1 : "#C6F24A";
  const outlineColor = isReceiver ? colors.bg : "#0A0A0B";
  const ArrowIcon = isReceiver ? ArrowDown : ArrowUp;

  return (
    <Pressable
      testID={testID}
      onPress={() => router.push(`/shipments/${shipment.id}`)}
      className={`flex-row items-center gap-3 py-3 ${isFirst ? "" : "border-t border-border"}`}
    >
      {/* Icono de caja con flecha direccional con contorno (sin círculo de fondo) */}
      <View className={`relative h-11 w-11 items-center justify-center rounded-full ${iconBg}`}>
        <Package size={20} strokeWidth={1.9} color={packageColor} />
        <View
          style={{
            position: "absolute",
            bottom: -2,
            right: -2,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          {/* Contorno exterior de la flecha */}
          <ArrowIcon
            size={15}
            strokeWidth={4.2}
            color={outlineColor}
            style={{ position: "absolute" }}
          />
          {/* Flecha principal */}
          <ArrowIcon
            size={15}
            strokeWidth={2.4}
            color={arrowColor}
          />
        </View>
      </View>

      {/* Título + timestamp secundario */}
      <View className="flex-1">
        <Text numberOfLines={1} className="font-sans-semibold text-small text-fg">
          {title}
        </Text>
        {relativeTime ? (
          <Text className="mt-0.5 font-sans text-caption text-fg-3">
            {relativeTime}
          </Text>
        ) : null}
      </View>

      {/* Estado como texto plano, sin pill; "Transferido" lleva su propia pill neutra. */}
      {transferred ? (
        <View testID={testID ? `${testID}-transferred` : undefined} className="ml-2 rounded-full bg-bg-mute px-2.5 py-1">
          <Text className="font-sans-semibold text-[12px] text-fg-2">Transferido</Text>
        </View>
      ) : (
        <Text className="ml-2 font-sans text-small text-fg-2">
          {/* MOVO-365: un `completed` por la resolución de una disputa, sin entrega, no dice "Completado". */}
          {shipment.closedByDispute ? "Cerrado por disputa" : shipmentStatusLabel(shipment.status, { isReceiver })}
        </Text>
      )}
    </Pressable>
  );
}

