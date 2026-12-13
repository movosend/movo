import { ApiError } from "@movo/shared/dist/errors/api-error";
import { disputeReasonsFor, type DisputeReason } from "@movo/shared/dist/types/dispute";
import { router, useLocalSearchParams, type Href } from "expo-router";
import { ChevronLeft, Scale } from "lucide-react-native";
import { useEffect, useState } from "react";
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { PrimaryButton } from "../../../../components/auth/primary-button";
import { DisputeEvidenceForm, type DisputeEvidenceInput } from "../../../../components/disputes/dispute-evidence-form";
import { WizardStepHeader } from "../../../../components/shipments/wizard-step-header";
import { useOpenDispute } from "../../../../src/hooks/use-disputes";
import { useShipment } from "../../../../src/hooks/use-shipments";
import { useThemeColors } from "../../../../src/hooks/use-theme-colors";
import { disputeEntry, viewerDisputeRole } from "../../../../src/lib/dispute-eligibility";
import { disputeReasonShortLabel } from "../../../../src/lib/dispute-format";
import { friendlyErrorMessage } from "../../../../src/lib/error-messages";
import { useAuthStore } from "../../../../src/store/auth-store";

const TOTAL_STEPS = 2;

/** Errores con los que ya no tiene sentido seguir en el wizard: el envío no admite la disputa. */
const TERMINAL_CODES: readonly string[] = ["DISPUTE_WINDOW_EXPIRED", "DISPUTE_NOT_ALLOWED"];

/**
 * MOVO-335: apertura de una disputa por una de las partes. Dos pasos (motivo, y descripción con fotos) y una pantalla
 * de confirmación. El borrador vive en esta pantalla: salir lo descarta (las fotos ya subidas las borra el sweep de
 * huérfanas del backend). Volver al paso 1 no: el formulario queda montado y oculto, con su texto y sus fotos.
 */
export default function OpenDisputeScreen() {
  const colors = useThemeColors();
  const { id } = useLocalSearchParams<{ id: string }>();
  const currentUserId = useAuthStore((s) => s.user?.userId);
  const { data: shipment, isLoading, refetch } = useShipment(id);
  const openDispute = useOpenDispute(id ?? "");
  const [step, setStep] = useState<1 | 2 | "done">(1);
  const [reason, setReason] = useState<DisputeReason | null>(null);
  const [openedDisputeId, setOpenedDisputeId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [blockedMessage, setBlockedMessage] = useState<string | null>(null);

  const role = shipment ? viewerDisputeRole(shipment, currentUserId) : null;
  const entry = shipment ? disputeEntry(shipment) : null;
  // En camino no se ofrece "Llegó dañado" ni "Entrega equivocada": el paquete todavía no se entregó.
  const reasons = shipment ? disputeReasonsFor(shipment.status) : [];

  // Ya hay una disputa sin resolver (otra parte la abrió mientras tanto): directo al expediente.
  useEffect(() => {
    if (step !== "done" && entry?.kind === "view") router.replace(`/disputes/${entry.disputeId}` as Href);
  }, [entry, step]);

  const leave = () => {
    if (router.canGoBack()) router.back();
    else router.replace(`/shipments/${id}` as Href);
  };

  const handleBack = () => {
    if (step === 2) {
      setErrorMessage(null);
      setStep(1);
    } else {
      leave();
    }
  };

  const handleSubmit = async (input: DisputeEvidenceInput) => {
    if (!reason) return;
    setErrorMessage(null);
    try {
      const dispute = await openDispute.mutateAsync({ reason, description: input.text, photoKeys: input.photoKeys });
      setOpenedDisputeId(dispute.id);
      setStep("done");
    } catch (err) {
      if (err instanceof ApiError && err.code === "DISPUTE_ALREADY_OPEN") {
        const existing = (err.details as { disputeId?: unknown } | undefined)?.disputeId;
        if (typeof existing === "string") {
          router.replace(`/disputes/${existing}` as Href);
          return;
        }
      }
      if (err instanceof ApiError && TERMINAL_CODES.includes(err.code)) {
        setBlockedMessage(friendlyErrorMessage(err, "Este envío no admite una disputa."));
        void refetch();
        return;
      }
      setErrorMessage(
        friendlyErrorMessage(err, "No pudimos abrir la disputa. Probá de nuevo más tarde.", {
          // El botón ya filtra por parte: un 403 no debería verse, y si se ve no hay nada que la persona pueda hacer.
          AUTH_FORBIDDEN: "No pudimos abrir la disputa. Probá de nuevo más tarde.",
          PHOTO_FORBIDDEN_KEY: "Una de las fotos no se pudo adjuntar. Sacala y subila de nuevo.",
          DISPUTE_REASON_NOT_ALLOWED: "Ese motivo no corresponde al estado del envío. Volvé y elegí otro.",
        }),
      );
    }
  };

  if (isLoading || !shipment) {
    return (
      <SafeAreaView className="flex-1 items-center justify-center bg-bg">
        <ActivityIndicator testID="open-dispute-loading" color={colors.fg3} />
      </SafeAreaView>
    );
  }

  if (step === "done") {
    return (
      <SafeAreaView testID="open-dispute-done" className="flex-1 bg-bg px-5" edges={["top", "bottom"]}>
        <View className="flex-1 items-center justify-center gap-4">
          <View className="h-16 w-16 items-center justify-center rounded-full bg-warning-100">
            <Scale size={28} color="#A97714" strokeWidth={2} />
          </View>
          <Text className="text-center font-sans-semibold text-title text-fg">Abriste una disputa</Text>
          <Text className="text-center font-sans text-body text-fg-2">
            El envío queda en disputa y un administrador de Movo lo va a revisar. Las otras partes pueden contar su
            versión.
          </Text>
          <Text testID="open-dispute-done-carrier-note" className="text-center font-sans text-body text-fg-2">
            {role === "carrier"
              ? "Mientras siga abierta, no podés ofertar ni iniciar viajes."
              : "Mientras siga abierta, el transportista no puede ofertar ni iniciar viajes."}
          </Text>
        </View>
        <View className="gap-3 pb-4">
          <PrimaryButton
            testID="open-dispute-view"
            label="Ver la disputa"
            onPress={() => openedDisputeId && router.replace(`/disputes/${openedDisputeId}` as Href)}
          />
          <Pressable
            testID="open-dispute-back-to-shipment"
            accessibilityRole="button"
            onPress={() => router.dismissTo(`/shipments/${shipment.id}` as Href)}
            className="items-center rounded-lg border border-border-strong py-3.5 active:opacity-85"
          >
            <Text className="font-sans-semibold text-body text-fg">Volver al envío</Text>
          </Pressable>
        </View>
      </SafeAreaView>
    );
  }

  const unavailable = blockedMessage ?? (role === null || entry?.kind !== "open" ? "Este envío no admite una disputa en este momento." : null);
  if (unavailable) {
    return (
      <SafeAreaView className="flex-1 bg-bg" edges={["top", "bottom"]}>
        <View className="flex-row items-center gap-3 px-5 pb-3.5 pt-1.5">
          <Pressable
            testID="open-dispute-close"
            onPress={leave}
            accessibilityRole="button"
            accessibilityLabel="Volver"
            className="h-8 w-8 items-center justify-center rounded-full bg-bg-mute"
          >
            <ChevronLeft size={18} color={colors.fg1} strokeWidth={2} />
          </Pressable>
        </View>
        <View testID="open-dispute-unavailable" className="flex-1 gap-4 px-5 pt-4">
          <Text className="font-sans-semibold text-title text-fg">No se puede abrir una disputa</Text>
          <Text className="font-sans text-body text-fg-2">{unavailable}</Text>
          <PrimaryButton testID="open-dispute-unavailable-back" label="Volver al envío" onPress={leave} />
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView className="flex-1 bg-bg" edges={["top", "bottom"]}>
      <WizardStepHeader
        title={step === 1 ? "¿Qué pasó con el envío?" : "Contanos qué pasó"}
        step={step}
        totalSteps={TOTAL_STEPS}
        onBack={handleBack}
        testIDPrefix="open-dispute"
      />
      <KeyboardAvoidingView
        className="flex-1"
        behavior={Platform.OS === "ios" ? "padding" : "height"}
        keyboardVerticalOffset={Platform.OS === "ios" ? 16 : 0}
      >
        <ScrollView
          className="flex-1 px-5"
          contentContainerClassName="gap-5 pb-8 pt-2"
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {step === 1 ? (
            <View testID="open-dispute-step-reason" className="gap-5">
              <Text className="font-sans text-body text-fg-2">Elegí el motivo que mejor lo describe.</Text>
              <View className="gap-2">
                {reasons.map((option) => (
                  <Pressable
                    key={option}
                    testID={`open-dispute-reason-${option}`}
                    onPress={() => setReason(option)}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: reason === option }}
                    className={`flex-row items-center gap-2.5 rounded-lg border px-3.5 py-3.5 ${
                      reason === option ? "border-fg bg-bg-mute" : "border-border"
                    }`}
                  >
                    <View
                      className={`h-4 w-4 items-center justify-center rounded-full border-[1.5px] ${
                        reason === option ? "border-fg" : "border-border-strong"
                      }`}
                    >
                      {reason === option ? <View className="h-2 w-2 rounded-full bg-fg" /> : null}
                    </View>
                    <Text className="font-sans text-[15px] text-fg">{disputeReasonShortLabel(option)}</Text>
                  </Pressable>
                ))}
              </View>
              <PrimaryButton
                testID="open-dispute-continue"
                label="Continuar"
                onPress={() => setStep(2)}
                disabled={reason === null}
              />
            </View>
          ) : null}
          <View style={{ display: step === 2 ? "flex" : "none" }}>
            <DisputeEvidenceForm
              testID="open-dispute-form"
              shipmentId={shipment.id}
              label="Descripción"
              placeholder="Contá qué pasó con el paquete, con el mayor detalle posible."
              submitLabel="Abrir disputa"
              submitting={openDispute.isPending}
              errorMessage={errorMessage}
              onSubmit={(input) => void handleSubmit(input)}
            />
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
