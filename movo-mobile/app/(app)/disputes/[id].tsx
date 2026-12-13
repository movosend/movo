import {
  DisputeStatus,
  type DisputePartyRole,
  type DisputePhoto,
  type DisputeStatement,
} from "@movo/shared/dist/types/dispute";
import { router, useLocalSearchParams, type Href } from "expo-router";
import { ChevronLeft, Scale } from "lucide-react-native";
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { PrimaryButton } from "../../../components/auth/primary-button";
import { ReportPhotoGrid } from "../../../components/profile/report-photos";
import { useDispute } from "../../../src/hooks/use-disputes";
import { useShipment } from "../../../src/hooks/use-shipments";
import { useThemeColors } from "../../../src/hooks/use-theme-colors";
import { statementAction, viewerDisputeRole } from "../../../src/lib/dispute-eligibility";
import { disputeExplanation, disputeOutcomeText, disputeReasonShortLabel } from "../../../src/lib/dispute-format";
import { formatShortDate, formatShortDateTime } from "../../../src/lib/transaction-format";
import { useAuthStore } from "../../../src/store/auth-store";

const ROLE_LABEL: Record<DisputePartyRole, string> = {
  sender: "Emisor",
  receiver: "Receptor",
  carrier: "Transportista",
};

const STATUS_PILL: Record<DisputeStatus, { label: string; className: string; textClassName: string }> = {
  [DisputeStatus.OPEN]: { label: "ABIERTA", className: "bg-warning-100", textClassName: "text-warning-700" },
  [DisputeStatus.RESOLVING]: { label: "EN REVISIÓN", className: "bg-info-100", textClassName: "text-info-700" },
  [DisputeStatus.RESOLVED]: { label: "RESUELTA", className: "bg-bg-mute", textClassName: "text-fg-2" },
};

function authorLabel(role: DisputePartyRole | null, isMe: boolean): string {
  if (role === null) return isMe ? "Vos" : "Movo";
  return isMe ? `Vos (${ROLE_LABEL[role].toLowerCase()})` : ROLE_LABEL[role];
}

function EvidenceCard({
  author,
  createdAt,
  text,
  photos,
  highlighted,
  onOpenPhoto,
  testID,
}: {
  author: string;
  createdAt: string;
  text: string;
  photos: DisputePhoto[];
  highlighted?: boolean;
  onOpenPhoto: () => void;
  testID: string;
}) {
  return (
    <View
      testID={testID}
      className={`gap-2 rounded-xl border bg-bg p-3.5 ${highlighted ? "border-fg" : "border-border"}`}
    >
      <Text className="font-sans text-small text-fg-3">
        {author} · {formatShortDateTime(createdAt)}
      </Text>
      <Text className="font-sans text-body text-fg">{text}</Text>
      <ReportPhotoGrid photos={photos} onOpen={onOpenPhoto} testID={`${testID}-photos`} />
    </View>
  );
}

/**
 * MOVO-335: expediente de una disputa para las partes (`GET /disputes/:id`): qué se reclamó, los descargos en orden y el
 * estado. Con la disputa `open`, cada parte carga su versión una vez y quien la abrió puede agregar evidencia una vez.
 * Resuelta, dice a favor de quién, sin montos ni el razonamiento del admin (DD-056).
 */
export default function DisputeScreen() {
  const colors = useThemeColors();
  const { id } = useLocalSearchParams<{ id: string }>();
  const currentUserId = useAuthStore((s) => s.user?.userId);
  const { data: dispute, isLoading, isError, refetch, isRefetching } = useDispute(id);
  const { data: shipment } = useShipment(dispute?.shipmentId);

  const handleBack = () => {
    if (router.canGoBack()) router.back();
    else if (dispute) router.replace(`/shipments/${dispute.shipmentId}` as Href);
    else router.replace("/home");
  };

  const header = (
    <View className="flex-row items-center gap-3 px-5 pb-3.5 pt-1.5">
      <Pressable
        testID="dispute-back"
        onPress={handleBack}
        accessibilityRole="button"
        accessibilityLabel="Volver"
        className="h-8 w-8 items-center justify-center rounded-full bg-bg-mute"
      >
        <ChevronLeft size={18} color={colors.fg1} strokeWidth={2} />
      </Pressable>
      <Text className="flex-1 font-sans-semibold text-h3 text-fg">Disputa</Text>
      {dispute ? (
        <View testID="dispute-status-pill" className={`rounded-full px-2.5 py-1 ${STATUS_PILL[dispute.status].className}`}>
          <Text className={`font-sans-semibold text-[11px] ${STATUS_PILL[dispute.status].textClassName}`}>
            {STATUS_PILL[dispute.status].label}
          </Text>
        </View>
      ) : null}
    </View>
  );

  if (isLoading) {
    return (
      <SafeAreaView className="flex-1 bg-bg" edges={["top", "bottom"]}>
        {header}
        <View className="flex-1 items-center justify-center">
          <ActivityIndicator testID="dispute-loading" color={colors.fg3} />
        </View>
      </SafeAreaView>
    );
  }

  if (isError || !dispute) {
    return (
      <SafeAreaView className="flex-1 bg-bg" edges={["top", "bottom"]}>
        {header}
        <View testID="dispute-error" className="flex-1 gap-4 px-5 pt-4">
          <Text className="font-sans-semibold text-title text-fg">No pudimos cargar la disputa</Text>
          <Text className="font-sans text-body text-fg-2">Revisá tu conexión y probá de nuevo.</Text>
          <PrimaryButton testID="dispute-retry" label="Reintentar" onPress={() => void refetch()} />
        </View>
      </SafeAreaView>
    );
  }

  const role = shipment ? viewerDisputeRole(shipment, currentUserId) : null;
  const action = statementAction(dispute, currentUserId);
  const outcome = shipment?.resolvedDisputes?.find((resolved) => resolved.id === dispute.id)?.outcome ?? null;
  const isSystem = dispute.openedBy === null;
  const myStatementDone =
    dispute.status === DisputeStatus.OPEN &&
    action === null &&
    dispute.statements.some((statement) => statement.authorId === currentUserId);
  // Las URLs de las fotos vencen: se piden de nuevo al abrir una.
  const refreshPhotos = () => void refetch();

  return (
    <SafeAreaView className="flex-1 bg-bg" edges={["top", "bottom"]}>
      {header}
      <ScrollView
        testID="dispute-screen"
        className="flex-1 px-5"
        contentContainerClassName="gap-4 pb-8"
        refreshControl={<RefreshControl refreshing={isRefetching} onRefresh={() => void refetch()} />}
      >
        <View className="gap-0.5">
          <Text testID="dispute-reason" className="font-sans-semibold text-title text-fg">
            {disputeReasonShortLabel(dispute.reason)}
          </Text>
          <Text className="font-sans text-small text-fg-3">Abierta el {formatShortDate(dispute.openedAt)}</Text>
        </View>

        {dispute.status === DisputeStatus.RESOLVING ? (
          <View testID="dispute-resolving" className="gap-1 rounded-xl bg-info-100 px-3.5 py-3">
            <Text className="font-sans-semibold text-small text-info-700">Un administrador ya la está resolviendo.</Text>
            <Text className="font-sans text-small text-info-700">No se pueden cargar más descargos.</Text>
          </View>
        ) : null}

        {dispute.status === DisputeStatus.RESOLVED ? (
          <View testID="dispute-resolved" className="flex-row items-start gap-3 rounded-xl border border-border p-3.5">
            <View className="h-9 w-9 items-center justify-center rounded-full bg-bg-mute">
              <Scale size={18} color={colors.fg2} strokeWidth={2} />
            </View>
            <View className="flex-1 gap-0.5">
              <Text testID="dispute-resolved-outcome" className="font-sans-semibold text-body text-fg">
                {disputeOutcomeText(outcome, role)}
              </Text>
              <Text className="font-sans text-small text-fg-3">
                Movo revisó el reclamo y los descargos y cerró la disputa.
              </Text>
            </View>
          </View>
        ) : null}

        <Text className="font-sans-semibold text-caption uppercase text-fg-3">Reclamo</Text>
        {isSystem ? (
          <View testID="dispute-system-claim" className="rounded-xl bg-bg-sub px-3.5 py-3">
            <Text className="font-sans text-body text-fg-2">{disputeExplanation(dispute, role)}</Text>
          </View>
        ) : (
          <EvidenceCard
            testID="dispute-claim"
            author={authorLabel(dispute.openedByRole, dispute.openedBy === currentUserId)}
            createdAt={dispute.openedAt}
            text={dispute.description}
            photos={dispute.photos}
            onOpenPhoto={refreshPhotos}
          />
        )}

        <Text className="font-sans-semibold text-caption uppercase text-fg-3">Descargos</Text>
        {dispute.statements.length === 0 ? (
          <Text testID="dispute-no-statements" className="font-sans text-small text-fg-3">
            Todavía nadie cargó su versión.
          </Text>
        ) : (
          dispute.statements.map((statement: DisputeStatement, index) => (
            <EvidenceCard
              key={statement.id}
              testID={`dispute-statement-${index}`}
              author={`${authorLabel(statement.authorRole, statement.authorId === currentUserId)}${
                statement.kind === "amendment" ? " · evidencia agregada" : ""
              }`}
              createdAt={statement.createdAt}
              text={statement.text}
              photos={statement.photos}
              highlighted={statement.authorId === currentUserId}
              onOpenPhoto={refreshPhotos}
            />
          ))
        )}

        {action ? (
          <View testID="dispute-action" className="gap-3">
            <View className="rounded-xl bg-bg-sub px-3.5 py-3">
              <Text className="font-sans text-small text-fg-2">
                {action === "statement"
                  ? "Contá tu versión antes de que un administrador lo resuelva. Lo podés hacer una sola vez."
                  : "Si tenés algo más para sumar al reclamo, agregalo antes de que un administrador lo resuelva. Lo podés hacer una sola vez."}
              </Text>
            </View>
            <PrimaryButton
              testID="dispute-action-button"
              label={action === "statement" ? "Contar mi versión" : "Agregar evidencia"}
              onPress={() => router.push(`/disputes/${dispute.id}/statement` as Href)}
            />
          </View>
        ) : myStatementDone ? (
          <Text testID="dispute-statement-done" className="font-sans text-small text-fg-3">
            {dispute.openedBy === currentUserId
              ? "Ya agregaste evidencia. Te avisamos cuando se resuelva."
              : "Ya cargaste tu versión. Te avisamos cuando se resuelva."}
          </Text>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

