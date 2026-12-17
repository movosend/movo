// DIAGNÓSTICO TEMPORAL (rama debug/teclado-airplay, no mergear).
// Muestra en pantalla lo que iOS informa del teclado y lo que calcula el
// KeyboardAvoidingView, para comparar por cable vs. duplicando pantalla por AirPlay.
import { useEffect, useState } from "react";
import {
  Dimensions,
  Keyboard,
  type KeyboardEvent,
  type LayoutRectangle,
  PixelRatio,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

type Entry = { name: string; e: KeyboardEvent["endCoordinates"]; t: number };

export function useKeyboardDebug() {
  const [frame, setFrame] = useState<LayoutRectangle | null>(null);
  const [events, setEvents] = useState<Entry[]>([]);

  useEffect(() => {
    const names = [
      "keyboardWillShow",
      "keyboardDidShow",
      "keyboardWillChangeFrame",
      "keyboardWillHide",
    ] as const;
    const subs = names.map((name) =>
      Keyboard.addListener(name, (ev) => {
        const entry = { name, e: ev.endCoordinates, t: Date.now() };
        console.log("[KBDEBUG]", name, JSON.stringify(ev.endCoordinates));
        setEvents((prev) => [entry, ...prev].slice(0, 4));
      }),
    );
    return () => subs.forEach((s) => s.remove());
  }, []);

  return { frame, setFrame, events };
}

export function KeyboardDebugOverlay({
  frame,
  events,
  verticalOffset,
}: {
  frame: LayoutRectangle | null;
  events: Entry[];
  verticalOffset: number;
}) {
  const insets = useSafeAreaInsets();
  const win = Dimensions.get("window");
  const scr = Dimensions.get("screen");
  const last = events[0]?.e;
  // Misma cuenta que KeyboardAvoidingView (behavior="padding") de RN 0.86.
  const kavPadding =
    frame && last ? Math.max(frame.y + frame.height - (last.screenY - verticalOffset), 0) : null;
  const byHeight = last ? Math.max(last.height - insets.bottom, 0) : null;

  const lines = [
    `win ${win.width}x${win.height}  scr ${scr.width}x${scr.height}  px ${PixelRatio.get()}`,
    `insets t${insets.top} b${insets.bottom}`,
    `KAV frame y${frame?.y?.toFixed(0)} h${frame?.height?.toFixed(0)}`,
    ...events.map(
      (x) =>
        `${x.name.replace("keyboard", "")}: y${x.e.screenY} h${x.e.height} w${x.e.width} x${x.e.screenX}`,
    ),
    `padding KAV=${kavPadding?.toFixed(0)}  por alto=${byHeight?.toFixed(0)}`,
  ];
  console.log("[KBDEBUG]", lines.join(" | "));

  return (
    <View
      pointerEvents="none"
      style={{
        position: "absolute",
        top: insets.top + 60,
        left: 8,
        right: 8,
        backgroundColor: "rgba(255,0,0,0.85)",
        padding: 6,
        borderRadius: 6,
        zIndex: 9999,
      }}
    >
      {lines.map((l) => (
        <Text key={l} style={{ color: "white", fontSize: 11, fontFamily: "Menlo" }}>
          {l}
        </Text>
      ))}
    </View>
  );
}
