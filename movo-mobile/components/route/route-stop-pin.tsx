import { Text, View } from "react-native";

/**
 * Pin numerado de una parada (Claude Design mapPinStyle, MOVO-207): fondo negro y número blanco,
 * cuadrado redondeado para un retiro y círculo para una entrega. Seleccionada: más grande, con
 * borde y halo lima (AC4). Fuera de su ventana horaria: fondo rojo. Lo usan "Mi ruta"
 * (`route-map.tsx`) y la preview del recorrido en el detalle del viaje (MOVO-366).
 */
export function RouteStopPin({
  stopOrder,
  isPickup,
  isSelected = false,
  isLate = false,
  testID,
}: {
  testID?: string;
  stopOrder: number;
  isPickup: boolean;
  isSelected?: boolean;
  isLate?: boolean;
}) {
  const pinBg = isLate ? "#E5484D" : "#0A0A0B";
  const pinBorderColor = isSelected ? "#C6F24A" : "#FFFFFF";
  const pinSize = isSelected ? 34 : 28;
  const pinRadius = isPickup ? (isSelected ? 10 : 8) : 999;
  const pinBorderWidth = isSelected ? 3.5 : 2.5;

  return (
    <View
      testID={testID}
      style={{
        width: pinSize,
        height: pinSize,
        borderRadius: pinRadius,
        backgroundColor: pinBg,
        borderColor: pinBorderColor,
        borderWidth: pinBorderWidth,
        alignItems: "center",
        justifyContent: "center",
        ...(isSelected
          ? {
              shadowColor: "#C6F24A",
              shadowOffset: { width: 0, height: 2 },
              shadowOpacity: 0.4,
              shadowRadius: 6,
              elevation: 5,
            }
          : {}),
      }}
    >
      <Text style={{ color: "#FFFFFF", fontSize: isSelected ? 13 : 12 }} className="font-sans-bold">
        {stopOrder}
      </Text>
    </View>
  );
}
