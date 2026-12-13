import { ApiError } from "@movo/shared/dist/errors/api-error";
import { router, useLocalSearchParams, type Href } from "expo-router";
import { ChevronLeft } from "lucide-react-native";
import { useState } from "react";
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { DisputeEvidenceForm, type DisputeEvidenceInput } from "../../../../components/disputes/dispute-evidence-form";
import { useDispute, useSubmitDisputeStatement } from "../../../../src/hooks/use-disputes";
import { useThemeColors } from "../../../../src/hooks/use-theme-colors";
import { statementAction } from "../../../../src/lib/dispute-eligibility";
import { friendlyErrorMessage } from "../../../../src/lib/error-messages";
import { useAuthStore } from "../../../../src/store/auth-store";

/** La disputa cambió mientras se escribía (otra carga, o un admin la empezó a resolver): se vuelve al expediente, que
 * se refresca y muestra el estado real. */
const STALE_CODES: readonly string[] = ["DISPUTE_STATEMENT_ALREADY_SUBMITTED", "DISPUTE_NOT_OPEN"];

/**
 * MOVO-335: descargo de una contraparte ("Contar mi versión") o ampliación de quien abrió la disputa ("Agregar
 * evidencia"). El tipo lo decide el backend según quién llama; acá solo cambian los textos.
 */
export default function DisputeStatementScreen() {
  const colors = useThemeColors();
  const { id } = useLocalSearchParams<{ id: string }>();
  const currentUserId = useAuthStore((s) => s.user?.userId);
  const { data: dispute, isLoading, refetch } = useDispute(id);
  const submit = useSubmitDisputeStatement(id ?? "");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const backToDispute = () => {
    if (router.canGoBack()) router.back();
    else router.replace(`/disputes/${id}` as Href);
  };

  const handleSubmit = async (input: DisputeEvidenceInput) => {
    setErrorMessage(null);
    try {
      await submit.mutateAsync(input);
      backToDispute();
    } catch (err) {
      if (err instanceof ApiError && STALE_CODES.includes(err.code)) {
        void refetch();
        backToDispute();
        return;
      }
      setErrorMessage(friendlyErrorMessage(err, "No pudimos guardar tu versión. Probá de nuevo."));
    }
  };

  const action = dispute ? statementAction(dispute, currentUserId) : null;
  const title = action === "amendment" ? "Agregar evidencia" : "Contar mi versión";

  return (
    <SafeAreaView className="flex-1 bg-bg" edges={["top", "bottom"]}>
      <View className="flex-row items-center gap-3 px-5 pb-3.5 pt-1.5">
        <Pressable
          testID="dispute-statement-back"
          onPress={backToDispute}
          accessibilityRole="button"
          accessibilityLabel="Volver"
          className="h-8 w-8 items-center justify-center rounded-full bg-bg-mute"
        >
          <ChevronLeft size={18} color={colors.fg1} strokeWidth={2} />
        </Pressable>
        <Text className="font-sans-semibold text-h3 text-fg">{title}</Text>
      </View>

      {isLoading || !dispute ? (
        <View className="flex-1 items-center justify-center">
          <ActivityIndicator testID="dispute-statement-loading" color={colors.fg3} />
        </View>
      ) : action === null ? (
        <View testID="dispute-statement-unavailable" className="flex-1 gap-2 px-5 pt-4">
          <Text className="font-sans-semibold text-title text-fg">Ya no podés cargar nada en esta disputa</Text>
          <Text className="font-sans text-body text-fg-2">
            Ya cargaste lo tuyo, o un administrador la está resolviendo.
          </Text>
        </View>
      ) : (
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
            <Text className="font-sans text-body text-fg-2">
              {action === "amendment"
                ? "Sumá lo que no dijiste al abrir la disputa. Lo podés hacer una sola vez."
                : "Contá qué pasó desde tu lado. Lo ven las otras partes y el equipo de Movo, y lo podés hacer una sola vez."}
            </Text>
            <DisputeEvidenceForm
              testID="dispute-statement-form"
              shipmentId={dispute.shipmentId}
              label={action === "amendment" ? "Qué querés agregar" : "Tu versión"}
              placeholder={
                action === "amendment" ? "Lo que te faltó contar, o lo que pasó después." : "Contá qué pasó con el envío."
              }
              submitLabel={action === "amendment" ? "Agregar evidencia" : "Enviar mi versión"}
              submitting={submit.isPending}
              errorMessage={errorMessage}
              onSubmit={(input) => void handleSubmit(input)}
            />
          </ScrollView>
        </KeyboardAvoidingView>
      )}
    </SafeAreaView>
  );
}
