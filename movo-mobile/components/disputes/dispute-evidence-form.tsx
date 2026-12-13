import { DISPUTE_TEXT_MAX_LENGTH } from "@movo/shared/dist/types/dispute";
import { ImagePlus } from "lucide-react-native";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useDisputePhotos } from "../../src/hooks/use-disputes";
import { useThemeColors } from "../../src/hooks/use-theme-colors";
import { PrimaryButton } from "../auth/primary-button";
import { DRAFT_THUMB_SIZE, ReportDraftPhotoRow } from "../profile/report-photos";
import { ErrorBanner } from "../ui/error-banner";
import { TextField } from "../ui/text-field";

export interface DisputeEvidenceInput {
  text: string;
  photoKeys?: string[];
}

export interface DisputeEvidenceFormProps {
  /** Envío de la disputa: las fotos se firman contra él. */
  shipmentId: string;
  label: string;
  placeholder: string;
  submitLabel: string;
  submitting: boolean;
  errorMessage: string | null;
  onSubmit: (input: DisputeEvidenceInput) => void;
  testID?: string;
}

/**
 * MOVO-335: texto obligatorio (hasta `DISPUTE_TEXT_MAX_LENGTH`, con contador) y fotos opcionales. Lo comparten el paso
 * de descripción del wizard de apertura y la pantalla del descargo. Las fotos suben al elegirlas, como en los reportes
 * (MOVO-256); "enviar" espera a que terminen.
 */
export function DisputeEvidenceForm({
  shipmentId,
  label,
  placeholder,
  submitLabel,
  submitting,
  errorMessage,
  onSubmit,
  testID = "dispute-evidence-form",
}: DisputeEvidenceFormProps) {
  const colors = useThemeColors();
  const [text, setText] = useState("");
  const photos = useDisputePhotos(shipmentId);
  const trimmed = text.trim();
  const canSubmit = trimmed.length > 0 && !photos.hasPending && !submitting;

  return (
    <View testID={testID} className="gap-5">
      <View className="gap-1.5">
        <TextField
          testID={`${testID}-text`}
          label={label}
          placeholder={placeholder}
          value={text}
          onChangeText={setText}
          multiline
          maxLength={DISPUTE_TEXT_MAX_LENGTH}
        />
        <Text testID={`${testID}-counter`} className="self-end font-sans text-small text-fg-3">
          {text.length} / {DISPUTE_TEXT_MAX_LENGTH}
        </Text>
      </View>

      <View className="gap-2" testID={`${testID}-photos`}>
        <Text className="font-sans-semibold text-caption uppercase text-fg-3">Fotos (opcional)</Text>
        <ReportDraftPhotoRow
          testID={`${testID}-draft-photos`}
          photos={photos.photos}
          max={photos.max}
          onRemove={photos.remove}
          onRetry={photos.retry}
          addTile={
            photos.canAddMore ? (
              <Pressable
                testID={`${testID}-add-photo`}
                onPress={photos.add}
                accessibilityRole="button"
                accessibilityLabel="Agregar foto"
                style={{ width: DRAFT_THUMB_SIZE, height: DRAFT_THUMB_SIZE }}
                className="items-center justify-center rounded-[10px] bg-bg-mute active:bg-ink-150"
              >
                <ImagePlus size={20} color={colors.fg1} strokeWidth={1.9} />
              </Pressable>
            ) : null
          }
        />
        <Text className="font-sans text-small text-fg-3">
          Hasta {photos.max} fotos. Solo las ven las partes del envío y el equipo de Movo.
        </Text>
      </View>

      <ErrorBanner testID={`${testID}-error`} message={errorMessage} />

      <PrimaryButton
        testID={`${testID}-submit`}
        label={submitLabel}
        onPress={() =>
          onSubmit({
            text: trimmed,
            ...(photos.uploadedKeys.length > 0 ? { photoKeys: photos.uploadedKeys } : {}),
          })
        }
        disabled={!canSubmit}
        loading={submitting}
      />
    </View>
  );
}
