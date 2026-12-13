import { router, type Href } from "expo-router";
import { AlertTriangle, Scale } from "lucide-react-native";
import { Pressable, Text, View } from "react-native";
import type { ShipmentSummary } from "../../src/api/shipments-client";
import { useThemeColors } from "../../src/hooks/use-theme-colors";
import { disputeEntry } from "../../src/lib/dispute-eligibility";
import { formatShortDate } from "../../src/lib/transaction-format";

export interface DisputeEntryButtonProps {
  shipment: Pick<ShipmentSummary, "id" | "status" | "deliveredAt" | "dispute" | "resolvedDisputes">;
  /** Para los tests: el "ahora" contra el que se mide la ventana. */
  now?: Date;
  testID?: string;
}

/**
 * MOVO-335: entrada a la disputa desde el detalle del envío (emisor, receptor y transportista). Con una disputa sin
 * resolver es "Ver disputa"; si se puede abrir una, "Tengo un problema con este envío" (con el plazo, si lo hay); si no,
 * nada. Quien llama decide si quien mira es parte del envío.
 */
export function DisputeEntryButton({ shipment, now, testID = "dispute-entry" }: DisputeEntryButtonProps) {
  const colors = useThemeColors();
  const entry = disputeEntry(shipment, now);
  if (entry.kind === "none") return null;

  const isView = entry.kind === "view";
  const href = (isView ? `/disputes/${entry.disputeId}` : `/shipments/${shipment.id}/dispute`) as Href;
  const Icon = isView ? Scale : AlertTriangle;

  return (
    <View testID={testID} className="gap-2">
      <Pressable
        testID={`${testID}-button`}
        accessibilityRole="button"
        onPress={() => router.push(href)}
        className="w-full flex-row items-center justify-center gap-2 rounded-lg border border-border-strong bg-bg py-3.5 active:opacity-85"
      >
        <Icon size={18} color={colors.fg1} strokeWidth={2} />
        <Text className="font-sans-semibold text-body text-fg">
          {isView ? "Ver disputa" : "Tengo un problema con este envío"}
        </Text>
      </Pressable>
      {entry.kind === "open" && entry.deadline ? (
        <Text testID={`${testID}-deadline`} className="text-center font-sans text-small text-fg-3">
          Podés reclamar hasta el {formatShortDate(entry.deadline.toISOString())}.
        </Text>
      ) : null}
    </View>
  );
}
