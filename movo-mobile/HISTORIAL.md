# Historial de implementación — movo-mobile

Entrada corta por US: qué se hizo, en qué archivos, decisiones no obvias, qué queda pendiente. Reglas para mantenerlo en el `CLAUDE.md` de la raíz.

## Estado actual de la implementación

### MOVO-73 — Onboarding en `movo-mobile`: registro, OTP, mapa, KYC embebido, dark mode

Wizard de 7 pasos (`app/(auth)/register.tsx`): datos básicos → DNI → dirección → mapa
(geocoding) → OTP → contraseña → revisión. KYC vía SDK nativo de Didit — import
diferido con `require()` dentro del handler, nunca `import` estático (el SDK rompe
Expo Go si se evalúa al arrancar, porque expo-router evalúa todas las rutas al abrir
la app). Dark mode automático (`darkMode:"class"` en NativeWind — sigue el tema del
SO, sin toggle manual). Tabla `users.address` nueva (una por registro, lat/long vía
`GeocodingProvider` mock/google, ADR-014); endpoint público `POST /geocode` que proxea
la Geocoding API server-side. Keys de Google Maps van en `app.config.js`/EAS env vars,
nunca en `app.json`/`eas.json` (se trackean en git).

Fixes de esta misma US que dejaron el flujo realmente utilizable:
- Resume del onboarding: el redirect a `/kyc` desde `/` no se disparaba porque nadie
  consumía `hasPendingRegistration` — corregido en `app/index.tsx`.
- KYC en `pending` era un pozo sin salida: `createSession` ahora reconcilia contra
  Didit (`getSessionDecision`, pull) antes de expirar el intento previo — evita
  perder un `approved`/`rejected` real por reintentar demasiado rápido.
- `phoneVerificationToken` se libera ante cualquier falla de `create()` (nested write
  atómico de Prisma, seguro liberar siempre), no solo en conflicto de datos.
- `Expired`/`Abandoned`/`Kyc Expired` de Didit mapean a `KycStatus.EXPIRED`
  (reintentable) — sin validar contra sandbox real.

### MOVO-76 — Login, secure storage, refresh automático, guard de navegación (mobile)

`http-client.ts`: interceptor adjunta `Authorization`, refresh single-flight ante 401
(no reintenta si el 401 viene de un `Authorization` explícito del caller — evita
competir con el refresh proactivo y disparar la detección de reuso de MOVO-75).
`auth-store.ts` (Zustand + `expo-secure-store`). El guard de `(app)/_layout.tsx`
reacciona al store solo, sin `router.replace` explícito en logout. `app/index.tsx`
redirige sesión restaurada a `/home` (KYC aprobado) o `/kyc` (resto).

### MOVO-78 — Perfil propio, insignias, logout (mobile)

Tab bar de 3 pestañas. Tipos de wire contract (`PublicProfile`/`PrivateProfile`/
`ProfileBadge`) movidos a `@movo/shared`. Formateo de contadores con guard explícito
contra `null`/`NaN` (nunca `?? 0` ciego — `NaN ?? 0` sigue siendo `NaN`). Separación
pública/privada resuelta por tipos de componente (`ProfilePrivateSection` no acepta
campos de `PublicProfile`), no por flag visual sobre un componente genérico.

### MOVO-83 (parcial) — Rediseño de Inicio y punto de entrada al wizard de envío (`movo-mobile`)

Solo el punto de entrada (AC1): el wizard de creación de envío en sí es un ticket
aparte, todavía sin arrancar. `home.tsx` deja de ser el placeholder de MOVO-76
(saludo + logout) y pasa a `ScrollView` con: saludo + banner KYC (sin cambios),
`HomeSendCta` (CTA primaria con el acento lime de marca, bloqueada hasta KYC de
identidad aprobado) y `RecentShipmentsSection` (vista previa de los últimos 3 envíos
propios vía `GET /shipments/mine`, MOVO-80 backend — ya Done). El botón de logout se
sacó de Inicio (ya vive en Perfil, `ProfileLogoutButton`, MOVO-78).

- **`GradientBorderCard` extraído** de `profile-stats-row.tsx` a
  `components/ui/gradient-border-card.tsx` — mismo lenguaje visual "chrome" reusado
  por `RecentShipmentsSection`, evita duplicar el truco de doble `LinearGradient`.
- **`app/(app)/send.tsx`**: placeholder, sibling de `license-kyc.tsx` (fuera de
  `(tabs)/`, con su propio header — no otro ítem de la tab bar flotante, según AC1).
  Deja la navegación real cableada (`router.push('/send')` desde la CTA) sin inventar
  un destino falso — el wizard real reemplaza este archivo cuando arranque su ticket.
- **`src/api/shipments-client.ts`** (`listMine`) y **`src/hooks/use-shipments.ts`**
  (`useRecentShipments`, TanStack Query, `limit: 3`) nuevos — primer consumo del
  mobile de `GET /shipments/mine`.
- **`src/lib/shipment-format.ts`**: traducción de `ShipmentStatus` a español + tono
  semántico por estado, y formateo de precio (prioriza `agreedPriceArs`, cae a
  `suggestedPriceArs` si todavía no hay acuerdo — nunca "$0").

Pendiente / fuera de alcance: el wizard de creación en sí (pasos de
paquete/direcciones/receptor/confirmación), listado completo de envíos (la home solo
muestra una vista previa de 3), y cross-sell a Transportar desde Inicio (evaluado,
descartado por ahora para no duplicar el tab).

### MOVO-107 — Push notifications: permisos y registro de token (mobile)

Implementado contra el contrato de MOVO-106 (backend, todavía sin implementar).
`device-id.ts` (UUID persistido en secure-store, sobrevive a logout — identifica el
dispositivo, no la sesión). `expo-crypto` en vez del paquete `uuid` (evita el
polyfill de `crypto.getRandomValues` en Hermes). Des-registro en logout, tolera
fallos sin bloquear el logout. `eas.projectId` repuesto en `app.config.js` (se había
perdido al migrar de `app.json` en MOVO-73).

Tests nuevos: `test/device-id.test.ts`, `test/notifications-client.test.ts`,
`test/push-registration.test.ts` (permiso denegado no registra — AC1; permiso
concedido registra — AC2/AC3; `getExpoPushTokenAsync` fallando no rompe — AC7;
de-registro tolera fallos), `test/use-push-notifications.test.tsx` (registro único por
transición a autenticado, re-registro tras logout/login en el mismo dispositivo, tap
de notificación de envío no crashea, cleanup del listener al desmontar), más dos casos
agregados a `test/auth-store.test.tsx` (logout des-registra el dispositivo, y tolera
que falle). 111/111 en `movo-mobile` (subieron de 93). `tsc --noEmit` sin errores. No
hay `eslint.config.js` en `movo-mobile` todavía (paquete sin lint configurado, a
diferencia del resto del monorepo) — no es parte de esta US.

Pendiente / fuera de alcance de MOVO-107: backend real de MOVO-106 (código escrito
contra su contrato, sin poder integrar hasta que exista — con `projectId` ya
configurado, este es ahora el único bloqueo real para probar push de punta a punta),
pantalla de destino real para AC6 (depende de MOVO-83+), y el DoD manual del ticket
(development build en dispositivo físico, casos de prueba con push real) — no
verificable en este entorno.

### MOVO-98 — Paso de foto de perfil al cerrar el onboarding y edición desde el perfil (`movo-mobile`)

Implementado el último paso del onboarding para cargar la foto de perfil (cámara o galería) con recorte 1:1, compresión en cliente y subida directa a S3 vía presigned URL (ADR-007, MOVO-97), reutilizado también desde la pantalla de perfil propio (`app/(app)/(tabs)/profile.tsx`) para cambiar o eliminar la foto.

Archivos nuevos:
- `app/(auth)/profile-photo.tsx`: pantalla de cierre de onboarding con copy explicativo sobre confianza y handshake en Movo (AC2), botón "Continuar", "Más tarde" (AC8) y activación de sesión persistida (AC9).
- `components/profile/photo-picker.tsx`: componente autónomo y reutilizable de selección, vista previa, subida directa, edición y borrado de foto (AC10).
- `src/lib/photo-utils.ts`: utilidades para conversión de URIs locales a `Blob` (`uriToBlob` vía `XMLHttpRequest`), compresión y redimensión en cliente (`prepareProfilePhoto` a máx 1024px, JPEG 0.8 con `expo-image-manipulator` — AC5), y pickers nativos con `expo-image-picker` (`allowsEditing: true`, `aspect: [1, 1]` — AC4).
- `src/api/users-client.ts`: cliente para `getPhotoUploadUrl` (`POST /users/me/photo/upload-url`), `confirmPhoto` (`PUT /users/me/photo`), `deletePhoto` (`DELETE /users/me/photo`) y `uploadPhotoToS3` (PUT directo a S3 sin header Authorization).

Decisiones clave:
- **Subida binaria a S3 en React Native**: `fetch(file://)` en iOS/Hermes falla con URLs locales o multipart. Se implementó `uriToBlob` con `XMLHttpRequest` (`responseType = 'blob'`) y upload directo a S3 con `XMLHttpRequest` PUT pasando el `Blob` y el `Content-Type` exacto de la presigned URL (ADR-007 / AC6).
- **`httpClient` seguro para requests sin body**: se corrigió `doFetch` para que solo adjunte `Content-Type: application/json` si `body !== undefined`. Esto previene el error `400 FST_ERR_CTP_EMPTY_JSON_BODY` de Fastify en peticiones `DELETE` o `GET` con 0 bytes de cuerpo.
- **Transición de KYC y sincronización de estado**: `kyc.tsx` navega a `/profile-photo` únicamente con KYC `approved`; en `manual_review` u otros estados el botón "Ir al inicio" ejecuta `goHome()`. Al montar `profile-photo.tsx`, se activa la sesión persistida en `useAuthStore` para que las peticiones de `PhotoPicker` viajen con el Bearer token válido.
- **Sincronización de KYC aprobado al reabrir la app**: `auth-store.ts` expone `updateKycStatus`, `home.tsx` y `useRegistration` consumen `useMyProfile` para reflejar el estado fresco del backend, y `app/index.tsx` revalida contra `getMyProfile()` antes de mandar a `/kyc` para evitar bucles cuando un usuario es aprobado mientras la app está cerrada.
- `app.config.js`: agregados `NSPhotoLibraryUsageDescription` y `NSCameraUsageDescription` en `infoPlist`, más el plugin `expo-image-picker`.

Tests nuevos y actualizados: `test/photo-utils.test.ts`, `test/users-client.test.ts`, `test/photo-picker.test.tsx`, `test/profile-photo-screen.test.tsx`, `test/kyc.test.tsx`, `test/profile.test.tsx`, `test/http-client.test.tsx`. Total de 19 suites pasadas / 137 tests exitosos en `movo-mobile`. `tsc --noEmit` sin errores.

### MOVO-121 — Pantalla de gestión de direcciones guardadas (Perfil)

Reemplaza el placeholder "Direcciones guardadas" de Perfil → Configuración
(`profile-settings-section.tsx`, MOVO-78) por `app/(app)/addresses.tsx`: listar
(estrella lima para la default), agregar, editar `label`/`isDefault` y borrar (con
confirmación `Alert.alert`, mismo criterio que "¿Descartar este envío?" de `send.tsx`).
Bloqueado por MOVO-119 (backend) y por el wizard de MOVO-83 (de donde se reusa
código) — el ticket arrancó recién cuando el PR de MOVO-83 se mergeó a `develop`.

Decisiones clave:
- **`Address`/`CreateAddressInput`/`UpdateAddressInput` migrados a `@movo/shared`**
  (`src/types/address.ts`, ver `shared/movo-shared/HISTORIAL.md`) — antes duplicados a
  mano en `addresses-client.ts` contra un contrato "propuesto" (MOVO-83, escrito
  antes de que MOVO-119 backend existiera) que ya no coincidía del todo con el real
  (`label`/`isDefault` opcionales en el alta, `isDefault` solo acepta `true` en el
  update). Mismo criterio que `PrivateProfile`/`PublicProfile` (MOVO-78).
- **`AddressSearchSheet` desacoplado del wizard para poder reusarlo (AC3)**: tenía dos
  imports directos al dominio del wizard. `AddressSelection`/`AddressSource` se
  movieron de `shipment-wizard-store.ts` a `src/types/address-selection.ts` (tipo
  neutral); `useShipmentAddress()` se renombró a `useMyLocation()`
  (`src/hooks/use-my-location.ts`, método interno `resolveCurrentLocation`) — ya no
  tenía ninguna dependencia real del wizard, solo el import de tipo. Con esto el
  sheet no importa nada del store de Zustand del wizard.
- **AC4 con el alcance mínimo aceptado por el propio ticket**: `edit-address-sheet.tsx`
  solo edita `label`/`isDefault`, sin reabrir el buscador de Places. El toggle de
  default queda deshabilitado si la dirección ya lo es (nunca manda `isDefault:false`,
  el backend lo rechaza con 400).
- **Paso de confirmación entre elegir y guardar (`confirm-add-address-sheet.tsx`,
  fix de feedback post-implementación)**: guardar automáticamente apenas se elegía una
  dirección en `AddressSearchSheet` tenía dos problemas — nunca se mostraba el mapa
  para ajustar el pin, y un error de guardado quedaba oculto detrás del `Modal` del
  buscador (solo visible si el usuario lo cerraba a mano, y aparecía "en la pantalla
  principal" en vez de en el buscador). Ahora `AddressSearchSheet` solo elige
  (`AddressSelection`, sin guardar), y `ConfirmAddAddressSheet` — con
  `CollapsibleMapRow` siempre expandido (`autoExpand`) para ajustar el pin — hace el
  alta real con un botón explícito "Guardar dirección" y muestra el error ahí mismo.
- **`addressSelectionToCreateInput()` (`src/lib/address-selection-to-input.ts`, fix de
  bug) reemplaza el split a mano duplicado en `address-field.tsx` y en la pantalla de
  direcciones**: el split anterior mandaba `streetNumber`/`province`/`postalCode`
  siempre `""`, y `addresses.schema.ts` (`movo-svc-users`) exige `minLength: 1` en esos
  campos — el alta fallaba con 400 en TODOS los casos, no como excepción (bug
  reportado por el usuario). El helper separa el número de calle con una regex
  (`"Av. Colón 1000"` → calle "Av. Colón" + altura "1000") y completa lo que Places no
  puede dar con precisión (`province`/`postalCode`, a veces `city`) con un placeholder
  explícito ("S/D") en vez de string vacío.
- Marcar default también expuesto como acción rápida por fila (tocar la estrella),
  además de dentro del sheet de editar (AC5).
- `edit-address-sheet.tsx` envuelto en `KeyboardAvoidingView` (mismo criterio que
  `address-search-sheet.tsx`) — el teclado tapaba el campo de `label` al editar.
  Subtítulo agregado arriba de la lista explicando qué se puede hacer en la pantalla.
- **`ConfirmAddAddressBody` remontado con `key` derivado de la selección (fix de bug
  de feedback)**: el `Modal` de RN nunca desmonta a sus hijos entre aperturas (solo
  los oculta) — sin este `key`, `MapView#initialRegion` (que solo se lee al montar)
  quedaba congelado en la primera dirección que se había confirmado, así que el mapa
  mostraba siempre esa mientras el usuario elegía direcciones nuevas en pasadas
  posteriores del mismo sheet. Distinto del bug de campos vacíos de más arriba — este
  es sobre el `lat`/`lng` mostrados en el mapa, no sobre lo que se guarda.
- **Mapa a pantalla completa (pedido explícito de diseño)**: `MapView`/`Marker` se
  arman a mano en `ConfirmAddAddressBody` (no `CollapsibleMapRow`, pensado para una
  fila colapsable de alto fijo) — header y card inferior (dirección + "Guardar
  dirección") flotan sobre el mapa con `BlurView`, mismo lenguaje "glassy" que
  `FloatingTabBar` (MOVO-78, `intensity`/`tint`/`blurMethod` por plataforma
  idénticos). Sin `SafeAreaView`: el mapa necesita ocupar el área completa incluidos
  los insets, así que el padding de status bar/home indicator se aplica a mano
  (`insets.top`/`insets.bottom`) en el header y la card inferior respectivamente.

Tests nuevos: `test/addresses-screen.test.tsx` (loading/error/vacío/lista/borrar con
confirmación, elegir dirección abre el paso de confirmación en vez de guardar sola),
`test/edit-address-sheet.test.tsx`, `test/profile-settings-section.test.tsx`
(navegación del ítem real vs. placeholder del resto), `test/confirm-add-address-sheet.test.tsx`
(incluye regresión del mapa congelado entre selecciones),
`test/address-selection-to-input.test.ts` (regresión del bug de campos vacíos).
36/36 suites, 239/239 tests en `movo-mobile`. `tsc --noEmit` limpio.

Pendiente / fuera de alcance: no se tocó el backend (`movo-svc-users`) para que use el
tipo migrado a `@movo/shared` — su modelo local ya coincidía estructuralmente, no era
necesario para este ticket mobile-only.

### MOVO-127 — Pantalla de detalle de un envío específico (`movo-mobile`)

Reemplaza el placeholder mínimo de `app/(app)/shipments/[id].tsx` (MOVO-83) por el
detalle real: ruta, paquete (con fotos), ventana de retiro/precio, receptor y —si
tiene— transportista, línea de tiempo y banner de ofertas. Referencia visual: pantalla
"02 · Detalle del pedido" del proyecto Claude Design "Movo Mobile Main Views".

Primera versión (antes de probarla en dispositivo) recortaba tabs, banner de ofertas y
link de cancelar del mock. Tras probarla, feedback del usuario revirtió dos de esos
recortes:
- **Tabs Detalles/Línea de tiempo del mock, mantenidas** (`useState<DetailTab>`) en vez
  de un solo scroll con todas las secciones apiladas — la tab de línea de tiempo queda
  planteada aunque MOVO-128 (backend de eventos) siga sin arrancar, mostrando
  `TimelineSection` (estado vacío) en su propio tab en vez de mezclada con el resto.
- **`OffersBanner` nuevo** (`components/shipments/offers-banner.tsx`): siempre en
  estado vacío ("Aún no tenés ofertas", sin `onPress`) hasta que exista MOVO-17 —
  mismo lenguaje visual "bloqueado" que `HomeSendCta` (icono en círculo mute, sin
  acento de color). Solo se muestra si el envío sigue abierto a ofertas (`!carrierId`
  y el receptor ya confirmó, `receiverConfirmationStatus === "confirmed"`).
- **CTA "Volver a Inicio" al pie de la pantalla, eliminado** — no aportaba nada que el
  botón de volver del header no hiciera ya.
- **Badge de confirmación del receptor** en `CounterpartCard` (prop
  `receiverConfirmation`, solo para el receptor, nunca para el transportista):
  "Pend. de aceptar" / "Aceptó el envío" / "Rechazó el envío", derivado de
  `shipment.status` vía `receiverConfirmationStatus()` nueva en `shipment-format.ts`
  (no hay columna separada — `awaiting_receiver_confirmation`/`rejected_by_receiver`
  son los únicos dos estados donde todavía no confirmó, cualquier estado posterior
  implica que sí).

- **`RouteMapCard` generalizado para reuso fuera del wizard** (`components/send/
  route-map-card.tsx`): `onEdit` pasa a opcional (sin botón de lápiz si no se pasa) y
  el tipo de `pickup`/`delivery` se angosta de `AddressSelection` (con un `source` que
  el componente nunca usaba) a `{ address, lat, lng }` — desacopla el mapa del estado
  del wizard, `AddressSelection` lo sigue satisfaciendo por tipado estructural. El
  detalle de envío reusa el mismo mapa animado del paso de resumen del wizard
  (MOVO-83/123), no la card estática del mock de diseño.
- **`components/shipments/`** nuevo: `ShipmentStatusBadge` (extraído, antes duplicado
  en el placeholder y en `RecentShipmentsSection`), `PackageCard` (consume
  `GET /shipments/:id/photos`, MOVO-81, nuevo `listPhotos`/`useShipmentPhotos`),
  `CounterpartCard` (reusa `AvatarImage`/`ProfileVerifiedBadge` ya existentes de
  perfil, consume `GET /users/:id` vía nuevo `usersClient.getPublicProfile`/
  `usePublicProfile`), `TimelineSection`.
- **Timeline contra datos reales (`TimelineSection`, MOVO-128 ya mergeado a
  `develop`)**: consume `GET /shipments/:id/events` vía `listEvents`/
  `useShipmentEvents` nuevos, en el orden ascendente que devuelve el backend — el
  último evento es el estado actual y se destaca en `text-fg` (el resto en `fg-2`).
  Riel vertical dibujado dentro de cada fila (`w-px flex-1`), no como una línea
  absoluta detrás de todas: se estira solo hasta el alto real del evento, que varía
  según tenga `reason` o no.
  - **Título anclado al círculo por construcción** (caja `h-9 justify-center`, mismo
    alto que el círculo), no con un padding calculado contra el line-height: ese
    cálculo alineaba bien las filas de una sola línea pero se rompía apenas la fila
    tenía fecha/actor debajo (feedback post-QA en device).
  - **Ritmo fijo (`min-h-[56px]` + `pb-5`), no reparto del alto de pantalla**: una
    iteración intermedia estiraba las filas con `flex-1` para llenar la vista, y con
    los 5-6 pasos típicos de un envío dejaba huecos enormes entre eventos. Sigue valiendo el criterio original: si el historial
  viene vacío se muestra un estado vacío explícito, nunca se sintetizan eventos a
  partir de `status`/`lastStatusChangedAt` (perdería los pasos intermedios).
  - `shipmentEventTitle()` (narrativa en pasado, "El paquete salió en camino")
    separada de `shipmentStatusLabel()` (nombra el estado actual) — el evento con
    `fromStatus === null` se lee como "Envío creado", no como "Esperando confirmación".
  - **La aceptación del receptor no tiene estado propio**: es exactamente la
    transición `awaiting_receiver_confirmation → published` (un solo `updateStatus` en
    `acceptShipment`, MOVO-129), así que el backend registra un único evento. Titularlo
    por su `toStatus` lo mostraba como "Publicado para transportistas" y escondía el
    paso que el emisor está esperando — se titula por la acción de la persona ("El
    receptor aceptó el envío") con la publicación como consecuencia debajo
    (`shipmentEventDetail()`, hoy el único caso). Por lo mismo, el paso pendiente de
    `published` se llama "Aceptación del receptor", no "Publicación".
  - `shipmentActorLabel()` resuelve `actorId` contra `senderId`/`receiverId`/
    `carrierId` que el detalle ya tiene cargados, en vez de pedir `GET /users/:id` por
    evento: el rol ("Vos"/"El receptor"/"El transportista") es lo informativo en una
    línea de tiempo, y el nombre de la contraparte ya lo muestra `CounterpartCard`.
    `actorId: null` (transición sin persona detrás) no muestra actor; un id ajeno a
    las tres partes (admin resolviendo una disputa) cae a "Equipo Movo".
  - **Pasos futuros proyectados en gris apagado** debajo del último evento
    (`remainingLifecycleSteps()` + `shipmentPendingStepLabel()`): recorren el camino
    feliz de `shipment-state-machine.ts` (`svc-shipments`, MOVO-105) desde el estado
    actual hasta `delivered`, con círculo vacío de borde punteado (el relleno de color
    se gana al ocurrir de verdad), texto `fg-3`, y sin fecha ni actor. Un envío fuera
    del camino feliz (`cancelled`/`rejected_by_receiver`/`disputed`) no proyecta nada
    — prometer "Entrega al receptor" debajo de un envío cancelado sería mentir.
    Etiquetas en sustantivo ("Retiro del paquete"), nunca el pasado de
    `shipmentEventTitle` — un paso futuro descrito en pasado se lee como ya ocurrido.
    La proyección sale del `toStatus` del último evento, no de `shipment.status`: toda
    la línea se lee contra una sola fuente, sin poder desincronizarse entre queries.
  - `formatEventTimestamp()` sí usa `new Date` y la zona horaria del dispositivo (a
    diferencia de `formatPickupDateLabel`, ver MOVO-80): `createdAt` viaja como ISO
    datetime completo con offset, y "cuándo pasó esto" se lee en hora local.
- **Errores 403/404 de `useShipment` distinguidos** vía `ApiError.statusCode`
  (`@movo/shared/dist/errors/api-error`) — "no te pertenece" vs. "no existe" en vez
  del banner genérico único que tenía el placeholder.
- Wiring de navegación: `ShipmentRow` de `RecentShipmentsSection` (antes sin
  `onPress`) navega a `/shipments/${id}`.
- **Botón de volver del header corregido**: usaba `router.replace(home)`, que
  reemplaza la entrada actual de la pila en vez de sacarla — Expo Router lo animaba
  como una pantalla nueva entrando, no como la actual saliendo hacia atrás (reportado
  por el usuario probando en dispositivo). Ahora `router.back()` si
  `router.canGoBack()`, con `replace(home)` solo como fallback para una futura entrada
  directa sin historial (push notification, MOVO-107 AC6 todavía sin destino real).
- **Visor de fotos de evidencia a pantalla completa** (`components/shipments/
  photo-viewer-modal.tsx`, feedback post-QA: antes las fotos de `PackageCard` eran
  solo un conteo en texto, sin forma de verlas). `PackageCard` ahora muestra una tira
  de miniaturas reales (`Image`, 56×56); tocar una abre `PhotoViewerModal` en esa
  foto — `FlatList` horizontal paginado (`initialScrollIndex` + `getItemLayout`, sin
  el salto/flash de animar el scroll después del primer render), contador "N / M" y
  cierre. Mismo patrón de `Modal` nativo que `AddressSearchSheet`/`select-field` (el
  repo no usa presentación modal de expo-router en ningún lado todavía) — no una ruta
  nueva, a propósito.
  - **Centrado vertical corregido**: la primera versión restaba un alto de header fijo
    a mano (`Dimensions().height - 80`) para el contenedor de la imagen — no coincidía
    con el alto real del header (safe area + fila), dejando la foto visualmente
    descentrada (reportado por el usuario probando en dispositivo). Ahora el
    contenedor de cada foto usa `flex: 1` dentro del layout de `SafeAreaView`, sin
    ningún cálculo manual — el sistema de layout resuelve el alto disponible real.
  - **Pinch-to-zoom + pan + doble tap** (`ZoomableImage`, componente local del mismo
    archivo): primer uso real de la API de gestos de `react-native-gesture-handler`
    en el repo (ya era dependencia transitiva, pero ningún componente la usaba) —
    requirió agregar `GestureHandlerRootView` en la raíz (`app/_layout.tsx`, tiene que
    envolver todo el árbol de navegación para que los gestos nativos se registren,
    sobre todo en Android) y `react-native-gesture-handler/jestSetup.js` a
    `setupFiles` de `jest.config.js`. El `FlatList` del visor es el de
    `react-native-gesture-handler` (no el de React Native) para que su scroll
    conviva con los gestos de pinch/pan sin pelearse por el mismo puntero;
    `scrollEnabled` del `FlatList` se desactiva mientras una foto está agrandada
    (`onZoomChange`), si no arrastrar dentro de una foto zoomeada competiría con el
    paginado horizontal entre fotos. Doble tap alterna entre escala 1 y 2.5x.
    - **Bug encontrado en device tras el primer merge**: el swipe entre fotos no
      andaba nunca, con o sin zoom. Causa: `Gesture.Pan()` (un dedo) quedaba
      *siempre* activo — el `if (savedScale.value <= 1) return` de adentro solo
      evitaba mover la imagen, pero el gesto igual "reclamaba" el touch antes que el
      scroll nativo del `FlatList` pudiera recibirlo. Fix: `pan.enabled(isZoomed)`,
      con `isZoomed` como estado de React espejado desde los shared values (gatea el
      gesto en sí, no solo su efecto) — sin zoom, `Gesture.Pan()` queda excluido de
      `Gesture.Simultaneous(pinch, pan)` y el touch de un dedo cae directo al scroll
      del `FlatList`.
- **Skeletons animados en vez de `ActivityIndicator`** (feedback post-QA): el header
  del skeleton replica el layout real (volver + título + badge), evita el doble
  header renderizando `ShipmentDetailSkeleton` completo en vez del `ActivityIndicator`
  centrado de antes. El pulso (opacidad 0.5↔1 en loop, Reanimated) se agregó al
  `SkeletonBlock` **compartido** (`components/ui/skeleton-block.tsx`), no como algo
  aislado de esta pantalla — se propaga gratis a `ProfileSkeleton` y a cualquier
  consumidor futuro, decisión tomada con el usuario para no terminar con dos sistemas
  de skeleton distintos conviviendo en la app. `components/shipments/
  shipment-detail-skeleton.tsx` nuevo (mismo alto que `RouteMapCard` en el
  placeholder del mapa, sin salto de layout al terminar de cargar);
  `PackageCard`/`CounterpartCard` también cambiaron sus spinners chicos por bloques
  con la forma real del contenido (miniaturas/avatar+nombre).

Pendiente / fuera de alcance: cancelar envío (MOVO-29, resuelto después, ver su propia
entrada más abajo), detalle/lista de ofertas (MOVO-17), handshake/tracking en vivo
(MOVO-6/MOVO-11) — igual que documenta el propio ticket.

### Pantalla "Mis Envíos" (listado completo, punto de acceso desde Inicio)

`useRecentShipments` (preview de 3 en Inicio) documentaba desde MOVO-83 que el listado
completo quedaba "fuera de este ticket" — se implementó como parte del pulido de
MOVO-127: `app/(app)/shipments/index.tsx` nueva, listado paginado con scroll infinito
(`useMyShipments`, `useInfiniteQuery` de TanStack Query — primer uso en el repo, query
key `["shipments","mine","list"]` separada de la del preview) y pull-to-refresh (primer
uso de `RefreshControl` en el repo).

- **`ShipmentCard` nueva** (`components/shipments/shipment-card.tsx`), no la fila de una
  sola línea (`ShipmentRow`) reusada del preview de Home — feedback post-QA: esa fila
  "quedaba horrible" repetida en un listado largo. Reinterpretación de una card de
  referencia (viaje/transportista con foto+nombre, badge de estado, mini-ruta con dos
  puntos y hora) sin la foto/nombre — acá no hay contraparte asignada todavía, el
  precio ocupa ese lugar. `shortAddressLabel`/`formatPickupWindowLabel` nuevas en
  `shipment-format.ts` para el segmento corto de dirección (antes de la primera coma,
  no hay campo de barrio separado) y el rango horario. `ShipmentRow` (fila compacta de
  una línea) se mantiene sin cambios, sigue siendo la correcta para el preview de 3 de
  Home — cada pantalla su propia densidad de información.
- **Punto de acceso, a propósito deliberadamente discreto y en su propia sección**: dos
  iteraciones previas de este cambio lo pusieron como botón/card secundario en Inicio
  (mismo peso visual que `HomeSendCta`) y después como link al pie de la card de
  Actividad Reciente — el usuario rechazó ambas explícitamente. Quedó como
  `ViewAllShipmentsLink` (`components/home/view-all-shipments-link.tsx`), sección propia
  debajo de `RecentShipmentsSection` en `home.tsx`: botón outline chico y centrado
  (borde `border-border`, texto `text-fg-2`), reusa `useRecentShipments()` (mismo query
  key, TanStack Query dedupe la request) para decidir si mostrarse — solo con al menos
  un envío.
- `useCreateShipment` ahora invalida también `["shipments","mine","list"]` (antes solo
  invalidaba el preview) para que un envío nuevo aparezca en el listado completo sin
  esperar un refetch manual.

Tests nuevos: `test/shipment-row.test.tsx`, `test/shipment-card.test.tsx`,
`test/view-all-shipments-link.test.tsx`, `test/shipments-list-screen.test.tsx`.

**Iteración siguiente (mismo día, feedback post-QA con referencia visual de Uber
"Activity"):** título grande ("Mis envíos", `text-title`, reemplaza el `text-h3` chico
junto al botón volver) + tabs "En curso"/"Completados" + botón de filtro circular
(`SlidersHorizontal`) que abre una hoja inferior con chips de estado — mismo patrón de
`Modal` que ya usa `SelectField` (overlay + hoja `rounded-t-2xl` + `SafeAreaView
edges={['bottom']}`), nunca un componente de sheet nuevo.

- **`shipmentLifecycleStage` nueva** en `shipment-format.ts`: agrupa el `ShipmentStatus`
  en `"ongoing" | "past"` — `DELIVERED`/`CANCELLED`/`REJECTED_BY_RECEIVER` son los
  únicos "pasados", `DISPUTED` cuenta como en curso (todavía espera resolución, no es un
  estado final desde la perspectiva del usuario).
- **Tab + filtro de estado, 100% client-side** sobre las páginas ya cargadas de
  `useMyShipments` — `GET /shipments/mine` no tiene un parámetro de estado en el backend
  todavía (MOVO-80). El scroll infinito sigue pidiendo la próxima página según
  `hasNextPage` de la query completa, sin depender de cuántos items sobrevivan al
  filtro visible en pantalla — aceptable para el volumen de envíos de un usuario real,
  pero si el filtrado server-side se vuelve necesario (usuarios con cientos de envíos)
  es un ticket de backend aparte.
- Las opciones de chip de la hoja de filtro dependen de la tab activa (en "En curso" no
  tiene sentido ofrecer "Entregado" como filtro) — cambiar de tab resetea el filtro a
  "Todos".
- **Tres iteraciones de diseño del punto de acceso desde Home documentadas en la
  entrada de arriba** — quedó como link de ancho completo en su propia sección, nunca
  como botón/card que compita con `HomeSendCta`.

**Segunda iteración de los filtros (mismo día, feedback post-QA sobre la primera):**
los chips de "Estado" (6 opciones abiertas de una) "no funcionaban, son demasiados" y
el botón "Aplicar" quedaba pegado contra el último renglón en pantallas chicas. Se
reemplazó por `FilterDropdown` — mismo patrón que `SelectField` (trigger cerrado +
`Modal` inferior con lista y check), generalizado a `{ id, label }` en vez de solo
`string` — necesario para el filtro nuevo de "Destinatario", donde el label (nombre)
solo no alcanza para identificar sin ambigüedad a la persona si dos comparten nombre.
Cada dropdown aplica al elegir una opción (sin botón "Aplicar" separado); un link
"Limpiar" en el header de la hoja resetea ambos filtros a la vez.

- **`usePublicProfiles` nueva** en `use-profile.ts` (`useQueries` de TanStack Query,
  mismo query key por id que `usePublicProfile` — comparte cache, no duplica requests
  si `CounterpartCard` ya trajo alguno de esos perfiles) — resuelve los nombres reales
  de los destinatarios únicos de la tab activa antes de listarlos como opciones del
  filtro.
- Cambiar de tab ("En curso"/"Completados") resetea ambos filtros — el set de
  destinatarios/estados disponibles es distinto por tab, un filtro que sobrevive al
  cambio podría apuntar a una opción que ya no existe en la tab nueva.

### MOVO-131 — Vista de receptor en el detalle del envío: perfil del emisor y acciones de aceptar/rechazar (`movo-mobile`)

Perspectiva del receptor sobre la pantalla de detalle de envío (`app/(app)/shipments/[id].tsx`, MOVO-127), resolviendo el frontend de MOVO-16 (AC3, AC4, AC7) sin bifurcar la pantalla en vistas separadas por rol.

- **Detección dinámica de rol en `shipments/[id].tsx`**: compara `useAuthStore().user?.userId` con `shipment.receiverId` / `shipment.senderId`. Mirando como receptor, la sección de contraparte titula "Emisor" y muestra el perfil público de `shipment.senderId` (foto, nombre, insignia de verificado, reputación) mediante `CounterpartCard` + `usePublicProfile`, omitiendo el badge de confirmación (solo aplica cuando la contraparte es el receptor).
- **`ReceiverActionsBar` nueva (`components/shipments/receiver-actions-bar.tsx`)**: barra de acciones fija al pie, mostrada únicamente cuando el usuario es el receptor y el envío está en `AWAITING_RECEIVER_CONFIRMATION`.
  - **Aceptar envío**: CTA primaria con acento Signal Lime (`bg-lime-500`, texto oscuro), pide confirmación mediante un modal propio in-app (mismo diseño que el de rechazo) y ejecuta `POST /shipments/:id/accept`.
  - **Rechazar**: botón secundario/destructivo que abre modal in-app de confirmación con advertencia de irreversibilidad y campo opcional para motivo (`reason`, máx 500 caracteres, `POST /shipments/:id/reject`).
  - **Deadline de confirmación**: calcula y muestra el tiempo restante en horas ("Te quedan 36 h para confirmar", "Te queda 1 h para confirmar") con formateo puro (`formatReceiverConfirmationDeadline` en `src/lib/shipment-format.ts`), degradando silenciosamente si no viene o ya expiró.
  - **Bloqueo de doble tap y feedback de errores**: deshabilita ambos botones con spinners durante mutación en vuelo. Mapea `ApiError.statusCode` a mensajes específicos (409 → "Este envío ya no se puede confirmar" + refetch del detalle; 403 → "No sos el destinatario de este envío"; banner genérico para el resto).
- **Mutaciones en `use-shipments.ts`**: `useAcceptShipment` y `useRejectShipment` (`POST /shipments/:id/accept` y `/reject` en `shipments-client.ts`) invalidan queries `["shipments", "mine"]`, `["shipments", "mine", "recent"]`, `["shipments", "mine", "list"]` y `["shipments", "detail", id]` actualizando la cache para reflejar el estado sin salir de la pantalla.

### MOVO-135 — Pantalla "Editar perfil" con cambio verificado de teléfono y email

Frontend de MOVO-31 sobre los endpoints de MOVO-133. Ruta nueva `app/(app)/profile/edit.tsx`
más dos sub-flujos hermanos (`change-phone.tsx`, `change-email.tsx`), con entrada desde un
botón de lápiz en el header de la tab de perfil (no desde Configuración — ahí vive "Cuenta y
seguridad", MOVO-136).

Decisiones clave:
- **Nada de botón Guardar: todo se persiste solo.** La foto al elegirla (`PhotoPicker` de
  MOVO-98, reusado tal cual), y nombre/apellido **al salir del campo** (`onBlur`, no por
  tecla — sería un PATCH por carácter). Solo sale la request si el valor cambió de verdad
  contra el perfil cargado, así entrar y salir de un campo sin tocarlo no genera tráfico ni
  arriesga el 409 `PROFILE_NAME_LOCKED_BY_KYC`. Si el guardado falla, el campo se revierte
  al valor persistido: dejar en pantalla un texto que el backend rechazó haría creer que
  quedó guardado.
- **Teléfono y email no son inputs**: son filas navegables con chevron hacia su sub-flujo
  de OTP. Un input que parece editable y después no guarda sería mentirle al usuario —
  cambiarlos exige probar posesión.
- **El paso de OTP se extrajo del wizard de registro en vez de duplicarse**:
  `components/ui/otp-input.tsx` (6 casillas, paste de iOS, backspace, foco),
  `src/hooks/use-otp-cooldown.ts` y `components/ui/otp-step.tsx` (la sección visual
  completa). `app/(auth)/register.tsx` los consume — perdió ~100 líneas netas y quedó una
  sola implementación en el repo. Los `testID` `register-otp-*` se preservaron vía
  `testIDPrefix`, así `use-registration.test.tsx` siguió pasando sin tocarse (fue la red de
  seguridad de la migración). De paso se corrigió el contador, que estaba hardcodeado como
  `00:${padStart(2)}` y mostraba "00:120" con cualquier cooldown de más de 99 segundos;
  `formatCooldown` ahora saca los minutos del valor real.
- **`SuccessBanner` nuevo** (`components/ui/success-banner.tsx`), espejo de `ErrorBanner`:
  el AC2 pide "confirmación visual" y el repo no tenía ningún patrón para el éxito (las
  mutaciones se confirmaban solas cerrando la pantalla, y `Alert.alert` nunca se usó para
  eso). A diferencia de `ErrorBanner` —persistente a propósito— este se auto-oculta a los
  3s: una confirmación fija se lee como estado permanente de la pantalla. Sin librería de
  toast, que era una dependencia nueva injustificable por un banner.
- **`setQueryData` en vez de `invalidateQueries`** en las mutaciones de `use-profile.ts`:
  los tres endpoints de escritura devuelven el `PrivateProfile` completo, así que refetchear
  sería una request de más y dejaría la tab de perfil con el dato viejo durante ese viaje.
  Sincronizan además `fullName` en el store de sesión (`auth-store.ts#updateFullName`, nuevo,
  hermano de `updateKycStatus`) — vive persistido en secure-store y `home.tsx` lo usa como
  fallback del saludo, así que sin eso el nombre viejo sobrevivía hasta el próximo login.
- **El OTP de cambio de email va al teléfono actual, no al email nuevo** (no hay
  `EmailProvider` en el proyecto, ver MOVO-133). La pantalla lo dice dos veces —en un aviso
  antes de pedirlo y en el copy del paso del código— porque recibir un SMS al cambiar el
  email, sin explicación, es desconcertante.
- **`422 AUTH_OTP_EXPIRED` se trata distinto de `401 AUTH_OTP_INVALID`**: el código
  incorrecto se reintenta en el mismo paso (se limpia el input y se vuelve a enfocar); el
  vencido devuelve al paso 1, porque tipear de nuevo no lo arregla, hace falta pedir uno
  nuevo. El ticket solo mencionaba el 401.
- **`TextField` ganó `disabled`**: hasta ahora `editable={false}` no cambiaba nada
  visualmente. Necesario para el bloqueo por KYC (AC3) — el usuario tiene que ver que no se
  puede editar antes de intentarlo, no chocarse con un 409 `PROFILE_NAME_LOCKED_BY_KYC`.

Ajustes pedidos durante la implementación (feedback del usuario, ya aplicados):
- **La tab de perfil dejó de tener el lápiz de editar foto y la sección "Tus datos
  personales"**: ambas cosas viven ahora solo en "Editar perfil". `profile.tsx` usa
  `ProfileAvatar` (solo lectura) en vez de `PhotoPicker`, y ya no monta
  `ProfilePrivateSection` — tenerlo en las dos pantallas duplicaba la misma información y
  dos puntos de entrada para la misma acción.
- **DNI visible y de solo lectura** en el formulario, junto al nombre. Requirió agregarlo a
  `PrivateProfile` (ver `shared/movo-shared/HISTORIAL.md` y el de `svc-users`): estaba excluido
  a propósito desde MOVO-77 "hasta confirmar con quien implemente MOVO-31 si hace falta", y
  esta US es esa confirmación. Nunca editable, con candado y copy explicando por qué.
- **Se eliminó el botón Guardar** a pedido del usuario, con razón: gobernaba solo dos campos
  (la foto ya se guardaba sola y teléfono/email tienen su propio flujo) y con KYC aprobado
  quedaba deshabilitado de forma permanente. Pasó a guardado al blur, descripto arriba.
  **Esto deja sin efecto el AC8 del ticket** ("salir con cambios sin guardar pide
  confirmación"): sin botón no existe un estado "sin guardar", así que se sacaron el
  `Alert.alert` de descarte y el listener de `beforeRemove` que lo cubría. AC a actualizar
  en Linear.
- **Insignia de verificado en lugar del texto "Verificar para cambiar"**: chip lime
  `Verificado`, originalmente **solo en la fila del teléfono** — en el momento de esta
  US no existía ningún concepto de verificación de email en el sistema (sin columna
  `email_verified` ni `EmailProvider`; por eso el OTP del cambio de email iba al
  teléfono), así que un chip verde ahí habría sido falso. Cerrado por MOVO-139, ver
  abajo. Obligó a exponer `phoneVerified` en `PrivateProfile`, mismo movimiento que el
  DNI.

Tests: `edit-profile-screen.test.tsx`, `change-phone-screen.test.tsx`,
`change-email-screen.test.tsx`, `otp-input.test.tsx`, `use-otp-cooldown.test.ts`,
`success-banner.test.tsx`, más casos en `users-client.test.ts` y `profile.test.tsx`.
57 suites / 396 tests en `movo-mobile`, `tsc --noEmit` limpio.

Gotcha del entorno de tests (no de la implementación): `render`/`renderHook` de RNTL son
**asíncronos** en este setup (React 19 concurrente) — sin `await` devuelven una promesa y
`getByTestId` "no es una función". Y un `fireEvent.press` sin envolver en
`await act(async () => ...)` deja trabajo de React pendiente que rompe el render del test
**siguiente**, no el propio: un test que pasa aislado y falla en la suite completa es casi
siempre eso.

**Cierre del email (MOVO-139, backend ya en `develop`): insignia y CTA de verificar
email.** Con `EmailProvider`/`emailVerified` ya reales (ver `services/
movo-svc-users/CLAUDE.md` y `shared/movo-shared/HISTORIAL.md`), la fila de email en
`edit.tsx` deja de estar coja: muestra el mismo chip lime `Verificado` que el teléfono
cuando `profile.emailVerified` es `true`, y un chip outline `Verificar` cuando no —
para las cuentas creadas antes de este ticket, que quedaron todas en `false` por
backfill natural.

- **`onVerifyPress` en `ContactRow`, no otro componente**: el chip `Verificar` vive
  adentro de la misma fila que ya navega a `change-email` al tocarla — nested
  `Pressable`s (RN resuelve el touch al componente más específico, sin bubbling tipo
  DOM) evita que tocar el chip también dispare la navegación a cambiar email.
- **`app/(app)/profile/verify-email.tsx` nueva, hermana de `change-email.tsx` pero
  sin paso de input**: el target del OTP es el email que la cuenta ya tiene (AC1/AC2
  de MOVO-139 del lado backend), así que el paso 1 es directo "Enviar código" en vez
  de pedir una dirección — dos etapas (`"intro" | "otp"`) en vez de tres. Reusa
  `OtpStep`/`useOtpCooldown`/`otpRef` con el mismo criterio que `change-phone.tsx`/
  `change-email.tsx` (422 vencido vuelve al paso 1, 401 se reintenta en el mismo paso).
- **`change-email.tsx` corregido para MOVO-139**: el OTP del cambio de email ahora
  va al email **nuevo** (ya no al teléfono actual) — se sacó el aviso `change-email-
  sms-notice` y el copy de ambos pasos pasó a nombrar la dirección nueva, no el
  teléfono.
- **`useRequestEmailVerification`/`useVerifyEmailVerification` nuevos** en
  `use-profile.ts`, mismo criterio que sus pares de teléfono/cambio de email (`setQueryData`
  con el `PrivateProfile` completo que devuelve el backend, no `invalidateQueries`).

Tests nuevos: `verify-email-screen.test.tsx`; casos agregados a
`edit-profile-screen.test.tsx` (insignia/CTA de email en ambos estados, tocar el CTA
navega a `verify-email` sin disparar `change-email`), `change-email-screen.test.tsx`
(copy actualizado al email nuevo) y `users-client.test.ts`.

### MOVO-132 — Envíos que recibo: distinción de rol en el listado y entrada desde la notificación push (`movo-mobile`)

Completa el camino por el que el receptor llega a la pantalla de confirmación (AC1, AC2 y AC4 de MOVO-16), resolviendo la distinción de rol en tarjetas y la navegación desde notificaciones push.

- **Distinción de rol en tarjetas y filas (`ShipmentCard` y `ShipmentRow`)**:
  - Resuelve `isReceiver` comparando síncronamente `useAuthStore().user?.userId === shipment.receiverId`.
  - Muestra un tag visual de rol: *"Recibís"* (`bg-info-100 text-info-700`) y *"Enviás"* (`bg-bg-mute text-fg-2`).
  - **Badge contextual según rol (`ShipmentStatusBadge`)**: en `AWAITING_RECEIVER_CONFIRMATION`, muestra *"Requiere tu confirmación"* para el receptor (con deadline restante `formatReceiverConfirmationDeadline` si aplica) y *"Esperando al receptor"* para el emisor.
- **Filtro de Rol en "Mis Envíos" (`app/(app)/shipments/index.tsx`)**:
  - Suma la sección **"Rol"** a `ShipmentsFilterSheet` con pills: `Todos` / `Enviados` / `Recibidos` (100% client-side).
  - **Prioridad en la cima**: en la pestaña "En curso", los envíos recibidos en `AWAITING_RECEIVER_CONFIRMATION` se ordenan primero para destacar la acción pendiente requerida.
- **Navegación desde Push Notifications (`use-push-notifications.ts`)**:
  - Tocar una notificación con `data.type === "shipment"` navega directo a `/shipments/:id` (cierra el pendiente que MOVO-107 dejó documentado).
  - Soporta **cold start**: `Notifications.getLastNotificationResponseAsync()` resuelve la notificación inicial una vez restaurada la sesión autenticada.
  
### MOVO-136 — Pantalla "Cuenta y seguridad": cambio de contraseña y baja de cuenta

Convierte el primer ítem de Perfil → Configuración (`profile-settings-section.tsx`,
MOVO-78) en ruta real, igual que hizo MOVO-121 con "Direcciones guardadas". Consume el
backend de MOVO-134, ya mergeado a `develop`; absorbe además la parte mobile de
MOVO-39 (derecho de supresión).

Se implementó en dos pasadas: primero el hub + cambio de contraseña, y la baja de
cuenta después, cuando MOVO-133/MOVO-134 entraron a `develop` — sus códigos de error
(`ACCOUNT_HAS_ACTIVE_SHIPMENTS`, `ACCOUNT_HAS_ACTIVE_DISPUTES`,
`ACCOUNT_DELETION_IN_PROGRESS`, `SHIPMENTS_SERVICE_UNAVAILABLE`) viven en
`@movo/shared`, y el mobile importa `@movo/shared/dist/`, o sea el build: hasta ese
merge `error-messages.ts` no podía tiparlos.

- **`app/(app)/profile/security.tsx` es un hub, no un formulario único**: cada acción
  vive en su propia ruta. No es estética — la baja de cuenta (irreversible) no puede
  compartir contenedor de scroll con el formulario de contraseña. No expone "última
  vez que cambiaste la contraseña" ni "sesiones activas": el backend no publica
  `passwordUpdatedAt` ni un listado de sesiones.
- **La persistencia de la sesión nueva es parte de la operación, no un `onSuccess`**
  (`changePasswordAndPersistSession()` en `src/hooks/use-account-security.ts`).
  `POST /users/me/password` revoca todas las sesiones y devuelve un par de tokens
  nuevo; si no se persiste, el access token en memoria sigue andando (JWT stateless,
  ADR-004) y la app recién muere cuando expira — hasta 60 min después, con el refresh
  ya revocado. Fallo diferido e invisible en QA manual, así que no puede depender de
  que un caller encadene un callback. De paso fija el orden: el `onSuccess` de la
  pantalla corre siempre después de que los tokens quedaron en secure-store.
- **`friendlyErrorMessage()` acepta `overrides` por pantalla**:
  `AUTH_INVALID_CREDENTIALS` está redactado para el login ("El teléfono o la
  contraseña no son correctos"), pero acá no hay ningún teléfono en juego — significa
  "la contraseña actual no es correcta". Es un override local, no un cambio del mapa
  global.
- **`isPasswordValid` extraído** de `use-registration.tsx` (módulo del `Context` del
  wizard entero) a `src/lib/password-policy.ts`, re-exportado desde el original —
  mismo criterio que MOVO-121 con `AddressSelection`.
- Detalles de UI: un toggle de ojo **por campo** (no el `showPassword` compartido del
  registro — revelar la nueva no debería exponer la actual); validación en `onBlur`,
  nunca por tecla, salvo el medidor de fuerza que es feedback positivo; el aviso de
  cierre de sesión en otros dispositivos va **antes** de enviar, no después; el éxito
  es un estado de pantalla (mismo criterio que `kyc.tsx`) y no un `Alert`, porque el
  repo evitó a propósito traer una librería de toast; el 401 se ancla bajo el campo de
  contraseña actual (con foco), el resto va al `ErrorBanner`.
- **Baja de cuenta con tres barreras, no un `Alert` solo** (`app/(app)/profile/
  delete-account.tsx`, AC5): entrar a la ruta desde el hub → marcar el reconocimiento
  explícito y escribir la contraseña → confirmar en el `Alert` nativo con el botón
  destructivo. El diálogo es el último paso y no el único: es el patrón que la
  plataforma ya enseñó a leer como "sin vuelta atrás", pero no es lugar para explicar
  cuatro consecuencias, y enterarte de lo que perdés después de haber escrito la
  contraseña no es consentimiento informado. En el hub va bajo "Zona de riesgo", en
  tarjeta aparte con borde `danger` — nunca compartiendo tarjeta con "Contraseña".
- **`deleteAccountAndClearSession()` limpia con `clearSession()`, nunca `logout()`**:
  `logout()` pega contra `POST /auth/logout` y `DELETE /notifications/push-tokens` con
  el token de una cuenta que el backend ya anonimizó y cuyas sesiones ya revocó — dos
  requests condenados a fallar contra recursos que ya no existen, y la baja ya hace
  del lado del servidor todo lo que `logout()` haría. Antes de eso, `queryClient.clear()`:
  sin eso el perfil/envíos/direcciones de la cuenta borrada sobreviven en memoria y se
  pintan por un frame en el próximo login de OTRO usuario del mismo dispositivo (AC6
  pide "sin sesión guardada ni caché de perfil"). No hay pantalla de éxito — el guard
  de `app/(app)/_layout.tsx` redirige solo a `/login` al caer `status`.
- **Los dos 409 de la baja no son "error, reintentá"**: el backend no cancela en
  cascada a propósito, son estados que el usuario tiene que resolver. El de envíos
  activos ofrece "Ver mis envíos" accionable; el de disputas no, porque ahí no hay
  nada que el usuario pueda hacer más que esperar a un administrador — un atajo que no
  lleva a ningún lado es peor que ninguno.
- **AC6 del ticket corregido en Linear**: pedía que el login post-baja fallara "con el
  mensaje de cuenta dada de baja". No es satisfacible — `anonymizeAndDelete()` de
  MOVO-134 reescribe el teléfono, así que el login devuelve `401
  AUTH_INVALID_CREDENTIALS` y no `403 ACCOUNT_SUSPENDED` (el propio PR del backend lo
  documenta en su test "AC9 (regresión)"). Es el derecho de supresión de MOVO-39
  funcionando; además un mensaje explícito sería un oráculo de enumeración.

**Nota de testing (para el próximo que escriba un test de hook acá):** montar
`useMutation` de TanStack Query bajo `jest-expo` deja el proceso de Jest sin terminar
("A worker process has failed to exit gracefully"), incluso con `queryClient.clear()`
+ `unmount()` y sin handles abiertos según `--detectOpenHandles`. `renderHook` solo y
`QueryClientProvider` solo andan bien; es `useMutation` el que cuelga. Por eso la
lógica testeable se extrajo a una función async pura y el test no monta React.

Tests nuevos: `test/password-policy.test.ts`, `test/use-account-security.test.ts`
(AC2/AC6), `test/change-password-screen.test.tsx` (AC3/AC4/AC7),
`test/delete-account-screen.test.tsx` (AC5/AC7), `test/security-screen.test.tsx`
(AC1), más casos agregados a `test/profile-settings-section.test.tsx` y
`test/users-client.test.ts`. El interceptor que garantiza AC3 a nivel de red ya estaba
cubierto desde MOVO-76 (`http-client.test.tsx`: "no dispara refresh ante
AUTH_INVALID_CREDENTIALS"). El callback del `Alert` nativo se ejecuta dentro de
`act()` en el test de la baja: no pasa por ningún evento de RNTL, así que sin eso los
`setState` del `onError` no se flushean antes del assert. 55/55 suites, 390/390 tests.
`tsc --noEmit` limpio.

Pendiente / fuera de alcance: AC6 solo se verifica hasta donde llega el mobile (la
sesión y la caché quedan limpias y la app cae al login) — que el login posterior con
las credenciales viejas falle es comportamiento del backend, cubierto por el test
"AC9 (regresión)" de MOVO-134, no se duplica acá.

### MOVO-29 — Cancelar envío, lado emisor (`movo-mobile`)

Resuelve la parte de MOVO-29 que había quedado explícitamente afuera de MOVO-127
("Sin link de cancelar (MOVO-29 aparte)"). El backend (`POST /shipments/:id/cancel`)
ya existía, mergeado a `develop` como parte de MOVO-108 (ver
`services/movo-svc-shipments/HISTORIAL.md`) — este ticket es 100% mobile.

- **`SenderActionsBar` nueva (`components/shipments/sender-actions-bar.tsx`)**: un
  ícono de tres puntos en el header (junto a `ShipmentStatusBadge`, no una barra fija
  al pie) que abre directo un modal con motivo opcional (`reason`, máx 500 caracteres,
  persistido en el historial vía `GET /shipments/:id/events`, AC5) y advertencia de
  irreversibilidad — reusa el mismo armado de modal que el "Rechazar" del receptor en
  vez de `Alert.alert` (que no admite input de texto). Sin menú intermedio de
  opciones: hoy es la única acción del emisor, se agrega ese paso solo si se suma una
  segunda.
  **Feedback tras probarlo (mismo día, dos rondas)**: la primera versión sí era una
  barra fija al pie, mismo patrón que `ReceiverActionsBar` — el usuario la rechazó
  ("esa franja debería estar libre, no es para un botón como cancelar") y pidió
  combinarla con el header. La segunda versión movió el ícono al header pero lo hacía
  abrir el modal de cancelación directo — el usuario también la rechazó ("tiene tres
  puntitos pero abre el modal directo, no es intuitivo") y pidió un desplegable real
  anclado debajo del ícono (mismo lenguaje que el menú "..." de WhatsApp/Telegram: una
  lista de opciones, hoy con una sola fila "Cancelar envío", pensada para sumar
  acciones futuras sin rehacer el patrón). El modal de confirmación ya no se cierra
  ante un error (antes sí): al vivir el `ErrorBanner` ahora adentro del propio modal,
  cerrarlo escondería el mensaje — el usuario ve el error sin perder el motivo ya
  escrito y reintenta desde ahí.
  - **Ancla del menú con offset fijo, no `measureInWindow`**: se evaluó medir la
    posición real del ícono en runtime (patrón ya usado en
    `publish-shipment-button.tsx`), pero su callback nunca se dispara en el entorno de
    test de RNTL (`jest-expo` no lo simula) — el menú jamás habría abierto en los
    tests. Como el ícono siempre vive en la misma fila del header, alcanza con un
    offset constante (`insets.top + 64` / `right: 20`) vía `useSafeAreaInsets()`, sin
    depender de medición nativa.
  - **Tercera ronda de feedback (mismo día)**: la primera versión del desplegable era
    una card plana (`bg-bg` + `border-border` + `shadow-lg` de NativeWind) — "se ve
    berreta", pidió "algo más pulido o nativo". Se probó primero el mismo lenguaje
    "glassy" de `FloatingTabBar` (MOVO-78, `BlurView` + sombra nativa) para no sumar
    una dependencia nativa nueva sin dev client — pero para entonces el proyecto ya
    tenía uno andando (ver abajo), así que se terminó reemplazando por completo.
  - **Cuarta ronda (mismo día): `@react-native-menu/menu` reemplaza todo el
    desplegable casero.** Con dev client disponible, se instaló `MenuView`
    (`UIMenu` nativo de iOS 14+ / `PopupMenu` de Android, sin config plugin de Expo —
    autolinking puro) en vez de seguir afinando CSS de un `Modal` a mano. Resuelve
    gratis el problema de anclaje que antes forzó el offset fijo
    (`isAnchoredToRight`, sin `measureInWindow` ni `insets.top` a mano) y el estilo
    "destructivo" de "Cancelar envío" (`attributes: { destructive: true }`, rojo
    automático en iOS; `titleColor`/`imageColor` explícitos para Android, que no
    tiene ese atributo nativo). El modal de confirmación (con el campo de motivo)
    sigue siendo un `Modal` de RN propio — un menú nativo no admite un input de
    texto libre adentro.
    - **`MenuView` no expone `disabled`**: el ícono se deshabilita envolviéndolo en
      un `View` con `pointerEvents="none"` + opacidad 0.5 durante la mutación, en vez
      de una prop nativa que no existe.
    - **Requiere reconstruir el dev client** (no alcanza con `npm install`): es un
      módulo nativo con código Swift/Kotlin, autolinkeado recién en el próximo
      `expo prebuild`/build nativo — la instalación de JS por sí sola no lo activa
      en un dev client ya instalado en el dispositivo.
    - **Tests: mismo criterio que `time-window-picker.test.tsx` (`DateTimePicker`,
      MOVO-83)**: el menú nativo no tiene representación en el árbol de React (lo
      dibuja SwiftUI/Android, no JS) — `jest.mock("@react-native-menu/menu")`
      reemplaza `MenuView` por un mock liviano que renderiza cada `action` como una
      fila tocable y dispara `onPressAction` con el mismo `nativeEvent.event` que el
      componente real, en vez de intentar simular la apertura del menú nativo.
- **`isSender`/`showSenderActions` en `shipments/[id].tsx`**: análogo a
  `isReceiver`/`showReceiverActions`, mutuamente excluyente por construcción (un
  usuario no puede ser emisor y receptor del mismo envío). Visible solo cuando
  `canCancelShipment(shipment.status)` (nueva en `shipment-format.ts`) es `true` —
  los 3 estados sin fondos confirmados (`awaiting_receiver_confirmation`,
  `published`, `assignment_pending`). No se muestra ningún botón en `assigned` ni en
  estados terminales: exponer una acción que el backend siempre va a rechazar con 409
  no aporta nada.
- **Mapeo de errores con dos 409 distintos**: `SHIPMENT_CANCELLATION_PENALTY_NOT_SUPPORTED`
  (mensaje específico, "ya tiene un transportista asignado") vs.
  `SHIPMENT_INVALID_TRANSITION` (genérico, "ya no se puede cancelar") — el primero no
  debería alcanzarse desde el botón visible, pero puede darse por una carrera real (el
  envío pasa a `assigned` entre que se cargó la pantalla y se toca cancelar); ambos
  disparan `onRefetch?.()`, mismo criterio que el 409 de `ReceiverActionsBar`.
- **`useCancelShipment` en `use-shipments.ts`**, mismas 4 invalidaciones de query que
  `useAcceptShipment`/`useRejectShipment`.
- **Fuera de alcance, ya documentado como limitación aceptada del lado backend**:
  cancelar desde `assigned` con penalización y la liberación del hold de MercadoPago
  siguen bloqueados por `svc-payments` (hoy un stub sin holds/capture reales) — no se
  tocó nada de eso acá, el botón simplemente no se ofrece para ese estado.

### Ajuste post-feedback: labels y tonos de `ShipmentStatusBadge`

Mismo día que el punto anterior — el usuario notó que algunos labels de
`shipmentStatusLabel` eran largos para una pill (`"Rechazado por el receptor"`, 26
caracteres) y que los tonos de `shipmentStatusTone` (`src/lib/shipment-format.ts`) no
comunicaban nada consistente: dos etapas bien distintas del ciclo de vida —
`awaiting_receiver_confirmation` (esperando al receptor) y `assignment_pending`
(buscando transportista, ya confirmado) — compartían el mismo amarillo, y `disputed`
(todavía resoluble) compartía el rojo de los dos únicos estados terminales fallidos
(`cancelled`/`rejected_by_receiver`).

- Labels acortados sin perder claridad: `"Esperando receptor"`, `"Rechazado"`,
  `"Sin asignar"`, `"Asignado"` (antes 22-26 caracteres, ahora máx. 19).
- Tonos reagrupados por lo que debe transmitirle al usuario, no por severidad
  genérica: `warning` queda solo para los dos estados que esperan una acción de
  alguien (`awaiting_receiver_confirmation` del receptor, `disputed` en revisión);
  `assignment_pending` pasa a compartir `info` con `assigned`/`in_transit` como
  progreso automático del camino feliz; `danger` queda reservado a los dos terminales
  fallidos de verdad.
- Sin tono nuevo en `tailwind.config.js` — se reordenó dentro de la misma paleta de 5
  tonos que ya existía (`success`/`warning`/`danger`/`info`/`neutral`), evitando el
  costo de una escala de color nueva (7 pasos, luz+oscuro) para un solo estado.

### `useSheetAnimation` (`src/hooks/use-sheet-animation.ts`) — fix transversal de animación en todos los sheets del pie de pantalla

Bug reportado por el usuario, presente en **todos** los sheets con overlay oscuro +
hoja inferior del repo (no solo MOVO-29): `animationType="slide"` de RN `Modal` anima
TODO el contenido del modal como una sola pieza, así que el overlay se deslizaba desde
abajo pegado a la hoja en vez de solo aparecer — no es el comportamiento de ningún
bottom sheet real (iOS/Android/Material: el overlay hace fade, solo la hoja se
desliza).

- **Alcance**: se aplicó a los 5 sheets que de verdad tienen ese patrón (overlay +
  hoja parcial) — `sender-actions-bar.tsx`/`receiver-actions-bar.tsx` (modales de
  cancelar/rechazar), `select-field.tsx`, `edit-address-sheet.tsx`, el sheet de
  filtros de `app/(app)/shipments/index.tsx`. **No** se tocaron
  `address-search-sheet.tsx` ni `confirm-add-address-sheet.tsx`: son pantallas
  completas sin overlay (`transparent` ausente), el bug no aplica ahí — deslizar todo
  de una pieza ahí sí es lo correcto.
- **`Modal` en sí no anima nada** (`animationType="none"`) — el fade del overlay y el
  slide de la hoja se manejan a mano con Reanimated, un único progreso compartido (0
  cerrado, 1 abierto) para que abrir/cerrar se sienta como una animación coordinada,
  no dos independientes. `isMounted` (no el `visible` del caller) es lo que se le pasa
  al `Modal`, para demorar el desmontaje real hasta que termina la animación de
  cierre.
- **El open se demora un frame (`requestAnimationFrame`) antes de arrancar
  `withTiming`** (fix de feedback: la primera versión sin este delay se veía menos
  fluida en dispositivo — montar el `Modal` nativo de RN no es instantáneo, así que el
  progreso ya iba adelantado para cuando el `Modal` terminaba de presentarse, y la
  hoja "saltaba" a mitad de camino en vez de deslizarse fluida desde abajo). El cierre
  no lo necesita, arranca con el `Modal` ya montado.
- **Estructura por archivo**: un `Animated.View` (`StyleSheet.absoluteFill` +
  `backdropStyle`, opacity-only) para el overlay, envolviendo el `Pressable` de cerrar
  (mismo testID que antes); un `View pointerEvents="box-none"` posicionando la hoja
  al pie (para que el espacio vacío arriba de la hoja no tape el overlay) con un
  `Animated.View` interno (`sheetStyle`, solo `translateY`) para el contenido. En
  `select-field.tsx` esto además permitió sacar el truco de `onPress={(e) =>
  e.stopPropagation()}` que tenía el `Pressable` de contenido (ya no anidado dentro
  del `Pressable` del backdrop, son hermanos).
- **Tests sin cambios de comportamiento**: `isMounted` sigue reflejando el `visible`
  real de forma síncrona en el mismo ciclo de test (el mock oficial de
  `react-native-reanimated`, `test/mocks/reanimated-setup.js`, resuelve `withTiming`
  sincrónicamente) — ningún test depende de los valores animados en sí (`opacity`/
  `translateY`), solo de qué contenido está montado.

### MOVO-141 — Wizard "¿Olvidaste tu contraseña?" (mobile, backend MOVO-140)

Activa el link inerte de `login.tsx` ("Recuperar contraseña (próximamente)") y agrega
`app/(auth)/forgot-password.tsx`: wizard de 3 pasos (identificador → OTP → contraseña
nueva) sobre el contrato de `POST /auth/forgot-password`/`verify-reset-otp`/
`reset-password` (MOVO-140, `PR #108`, ya en `develop`).

- **El AC3 del ticket (extraer la grilla de OTP de `register.tsx`) ya no aplicaba**:
  esa extracción se hizo en MOVO-135 (`components/ui/otp-input.tsx`/`otp-step.tsx` +
  `src/hooks/use-otp-cooldown.ts`). Esta US solo reusa esos componentes compartidos,
  igual que `change-phone.tsx`/`change-email.tsx`/`verify-email.tsx`.
- **`src/hooks/use-password-reset.tsx` es un hook plano, no un `Context`** como
  `use-registration.tsx`: el flujo entero vive y muere en una sola pantalla, sin
  resumibilidad entre sesiones que justifique un Provider. Mismo *shape* de acciones
  (`async () => {ok, ...}` + `errorBanner` compartido) para no repetir `try/catch` en
  el screen.
- **`OtpInput`/`OtpStep` ganaron `firstBoxAutoComplete`** (default `"sms-otp"`,
  compatible con todos los callers existentes): el AC4 pide que el canal `"email"` no
  dispare el autofill de SMS en la primera casilla — antes estaba hardcodeado.
- **Un código vencido (`422 AUTH_OTP_EXPIRED`) vuelve al paso 0**, uno incorrecto
  (`401 AUTH_OTP_INVALID`) se reintenta en el mismo paso — mismo criterio que
  `change-phone.tsx`/`change-email.tsx` (MOVO-135).
- **AC7 (token de reset vencido/usado)**: en vez de una segunda `PrimaryButton`
  secundaria (patrón inexistente en el repo), el botón único del paso 3 cambia su
  label/acción a "Volver a empezar" cuando `resetPassword` devuelve `401
  AUTH_OTP_INVALID` sobre el `passwordResetToken` — reinicia el hook y vuelve al
  paso 0.
- **`login.tsx` gana su primer aviso de éxito post-navegación**: `router.replace`
  manda `{ passwordReset: "1" }` como param, y `login.tsx` lo lee con
  `useLocalSearchParams` para mostrar `SuccessBanner` (MOVO-136, ya existente) — no
  había ningún mecanismo de éxito post-navegación en esa pantalla todavía.
- Sin selector de canal en el paso 1 (AC2) y copy que nunca afirma que la cuenta
  existe (AC5): la misma frase "si el dato corresponde a una cuenta de Movo" para los
  dos canales, solo cambia "por SMS"/"a tu email".

Tests nuevos: `test/forgot-password-screen.test.tsx` (los 3 pasos, copy/autofill por
canal, código incorrecto vs. vencido, reinicio ante token vencido, navegación final
sin sesión), `test/login-screen.test.tsx` (nuevo — no existía ningún test de esta
pantalla; cubre el link y el `SuccessBanner`), casos agregados a
`test/otp-input.test.tsx` (`firstBoxAutoComplete`). 67 suites / 511 tests en
`movo-mobile`, `tsc --noEmit` limpio (aparte del ruido preexistente y no relacionado
de `.expo/types/router.d.ts`, gitignoreado — se regenera al levantar el dev server).

Pendiente / fuera de alcance: `.env.example` sin cambios (no hay env vars nuevas del
lado mobile); probado contra `svc-users` real de punta a punta con
`SMS_PROVIDER=console`/`EMAIL_PROVIDER=console` queda para QA manual, no verificable
en este entorno.

### MOVO-177 — Rediseño de creación de oferta del transportista: pantalla completa, desglose en tiempo real, fecha/horario alternativo (`movo-mobile`)

Implementación sobre un mockup de Claude Design ("Transportista - Envío y Oferta")
que resuelve los 3 puntos que dejó abiertos el ticket de planificación homónimo
(surgido de probar MOVO-149 en dispositivo).

- **`CreateOfferSheet` (bottom sheet) reemplazada por pantalla completa**
  (`app/(app)/transport/[id]/offer.tsx`, ruta hermana de `transport/[id].tsx` — mismo
  patrón de convivencia `[id].tsx` + `[id]/algo.tsx` que ya usa `shipments/[id]`):
  ofertar es una transacción de plata real entre dos partes, no una confirmación
  puntual como cancelar/rechazar. Monto ingresado con un numpad propio (no el teclado
  nativo), chips rápidos (Sugerido/−10%/+10%) y comparación visual contra el precio
  sugerido.
- **Desglose neto/comisión/bruto en tiempo real mientras se tipea**, importando
  `computeOfferGrossPrice`/`getCommissionConfig` directo de
  `@movo/shared/dist/config/commission` — la propuesta que evaluó el propio ticket de
  planificación (bruto = neto de una función pura, misma tasa que ya usa el backend)
  en vez de duplicar `MOVO_COMMISSION_RATE` a mano en mobile. El monto final que
  persiste sigue siendo el que devuelve la respuesta del servidor, este es solo un
  preview.
- **Línea de "Procesamiento del pago" mostrada como estimado**: MOVO-225 la pasó a
  restar del desglose, porque MP sí descuenta su comisión de lo que le acredita al
  transportista. Todo monto que se le presenta como cobro (crear oferta, detalle y
  edición de oferta, "Mis ofertas", detalle del envío, card del sugerido) es "Recibís
  aprox." = neto menos el estimado de MP sobre el bruto (`estimateReceivedArs`,
  fórmula en `@movo/shared`, tasa `EXPO_PUBLIC_MP_TRANSACTION_FEE_RATE` con fallback
  si es inválida). Una oferta que ya no se concreta dice "Habrías recibido aprox."
  (`receivedAmountLabel`). El estimado es a validar con pagos reales.
- **Fecha/horario de retiro alternativo** (bloqueado hasta el cambio de backend del
  mismo ticket, ver `services/movo-svc-shipments/HISTORIAL.md` MOVO-177): "Como lo pidió
  el emisor" (default) vs. "Proponer otro día u horario" — day chips (0 a +3 días) +
  4 franjas fijas (`08:00–12:00`/`12:00–15:00`/`15:00–19:00`/`19:00–22:00`), enviados
  como `offeredPickupTimeWindowStart/End` solo en el segundo modo.
- **Entrega estimada (día/franja) construida solo en el cliente, sin backend
  todavía**: sección completa e interactiva ("A qué hora entregás (estimado)"), pero
  los valores NO viajan en el body de `POST /shipments/:id/offers` — el schema del
  backend (`additionalProperties: false`) los rechazaría con 400 si se mandaran. El
  contrato propuesto para dejar de ser un preview local quedó documentado en
  **MOVO-180** (Urgent, mismo ciclo que MOVO-177).
- **`transport/[id].tsx` (detalle del envío, vista transportista)**: la card lima de
  "Costo aproximado" se reemplazó por la card oscura del mockup ("Te queda si ofertás
  el sugerido", mismo `computeOfferGrossPrice` que la pantalla de oferta) + `$/km`
  sobre la distancia real de la ruta. El CTA "Hacer una oferta" pasa de abrir un sheet
  a `router.push` a la pantalla nueva.
- **"Ofertas actuales" (conteo + mínimo) del mockup, omitida a propósito**: requiere
  un endpoint nuevo (`GET /shipments/:id/offers` hoy está restringido al emisor) —
  documentado en MOVO-180 en vez de inventar un número falso o exponer datos que el
  backend no entrega hoy.

Tests nuevos: `test/create-offer-screen.test.tsx` (preview en tiempo real, chips
rápidos, numpad, envío con fecha pedida, envío con fecha/franja alternativa —
bloqueado sin franja elegida, error de KYC, error genérico). `test/create-offer-sheet.test.tsx`
eliminado junto con el componente que reemplaza. Ajustes en
`test/transport-detail-screen.test.tsx` (navegación en vez de sheet). 639/639 tests
en verde, `tsc --noEmit` limpio.

**Ajuste post-feedback (mismo día): la card de precio sugerido no coincidía con el
mockup.** Tres bugs reales de la primera versión, no solo gusto estético:
- **`GridPattern` invisible**: el color fijo del componente (`#0A0A0B`, pensado para
  las OTRAS cards claras del repo) quedaba negro-sobre-negro en esta card, que
  siempre es oscura. `GridPattern` ganó props opcionales `color`/`opacity`
  (default sin cambios, retrocompatible) — acá se usa con líneas blancas.
- **Bajo contraste de verdad, no solo percibido**: la card usaba `bg-fg`/`text-fg-2`/
  `text-fg-3` (tokens semánticos que se INVIERTEN en dark mode — `bg-fg` es blanco en
  dark). Sobre una card que el mockup diseñó siempre oscura, eso significaba texto
  gris oscuro sobre negro (ilegible) y, en dark mode, la card entera se habría vuelto
  blanca. Reemplazado por la escala fija `ink`/`paper` (`bg-ink-950`, `text-ink-300`/
  `text-ink-400`, `text-paper`) — mismo criterio que ya usa `PrimaryButton
  variant="lime"` (`text-ink-950` fijo, nunca invertido) para un chrome que se ve
  igual sin importar el tema.
- **Subcards de "Ofertas actuales" y "$ por km" faltantes**: la primera versión las
  había omitido a propósito por falta de dato real (`GET /shipments/:id/offers` está
  restringido al emisor) — resuelto adelantando esa parte de MOVO-180 (ver
  `services/movo-svc-shipments/HISTORIAL.md`, entrada de MOVO-177): `ShipmentSummary`
  mobile suma `offersSummary?: { count, minPriceNetArs } | null`, consumido acá con
  fallback explícito ("Sin ofertas todavía") en vez de un número inventado cuando es
  `null`.
- Espaciado corregido: padding de la card `px-4 py-4` → `px-5 py-5`, tamaño del monto
  `36px` → `40px`, gaps entre secciones ajustados para que respiren más parecido al
  mockup.

Tests nuevos: 2 casos en `test/transport-detail-screen.test.tsx` (conteo/mínimo real
vs. estado vacío). 641/641 tests en verde.

**Segunda ronda de feedback (mismo día): la sección de retiro no se parecía en nada
al prototipo.** La versión original era una card suelta de `bg-bg-mute` con solo
fecha/hora de retiro — el mockup en cambio define una card "Recorrido" completa con
retiro Y entrega, iconografía de itinerario (cuadrado para el origen, círculo para el
destino, conectados por una línea punteada vertical) y un chip de horario por parada.
Reemplazada por esa card completa:
- **Cuadrado (`Retirás`) + línea punteada (`border-l border-dashed`, zero-width) +
  círculo (`Entregás`)**, mismo lenguaje visual que el riel de `TimelineSection`
  (MOVO-127) pero para un itinerario de 2 paradas fijas, no una línea de tiempo de N
  eventos.
- **Dirección + zona reales, no inventadas**: `shortAddressLabel`/
  `zoneLabelFromAddress` (ambas ya existentes en `shipment-format.ts`, MOVO-127/148)
  separan "Paul Dirac 7777" de "Argüello" a partir del único campo real
  (`pickupAddress`/`deliveryAddress`, string con comas) — el modelo no tiene un campo
  de piso/timbre separado, así que esa parte del mockup (**"4.º piso, tocar timbre
  B"**) no se replicó por no ser un dato real.
- **Chip de horario de retiro** con la fecha/franja real del envío (`pickupDateLabel`
  + `pickupTimeWindowStart/End`, ya existentes). **Chip de entrega** con el mismo
  copy honesto que ya usaba el paso de "Cuándo entregás" del wizard: "Sin horario
  fijo · lo definís vos en la oferta" — sigue siendo cierto hoy (no hay entrega
  estimada real, ver MOVO-180 sección 1).

Test nuevo: 1 caso en `test/transport-detail-screen.test.tsx` (retiro y entrega con
dirección/zona/horario). 642/642 tests en verde, `tsc --noEmit` limpio.

**Tercera ronda (mismo día): la card estaba apretada y el radio no coincidía con el
resto de la pantalla.** `rounded-md` (~6px) reemplazado por `rounded-[14px]` — mismo
radio que `RouteMapCard`/`PackageCard`/`CounterpartCard`, las otras cards de esta
misma pantalla. Padding de cada fila subido (`px-3.5`→`px-4`, `pb-3`/`pt-3.5`→
`pb-5`/`pt-5`) y el bloque de texto ganó `gap-1` propio en vez de que cada línea
pusiera su propio `mt-*` suelto — más aire entre eyebrow/dirección/zona/chip.

**Cuarta ronda (mismo día): la línea punteada tenía que terminar en una flecha
tocando el círculo de "Entregás".** Requería más que agregar un ícono — con dos
`<View>` de fila separadas (una por parada), la línea vivía dentro de la fila de
"Retirás" y se cortaba en el padding entre ambas filas, lejos del círculo de la
fila de abajo. Se colapsó a **una sola fila** con una única columna de itinerario
compartida (cuadrado → línea punteada `flex-1` → `ChevronDown` → círculo, los 4
hijos de la misma columna flex) y una columna de texto con los dos bloques
apilados (`gap-5`) al lado — al ser la columna de ítems un solo `flex` estirado
por toda la fila, la flecha queda pegada al círculo sin importar cuánto mida el
bloque de texto de "Retirás" (chip con foto adicional, mensaje más largo, etc.).

**Quinta ronda (mismo día): esa columna única se pasó de rosca** — al ser un solo
`flex-row` para las DOS paradas, la columna de ítems se estiraba (`alignItems:
stretch`) hasta el alto de TODO el bloque de texto (Retirás + gap + Entregás
completo, chip incluido), así que el punto de "Entregás" terminaba pegado al final
de la card entera, no a la altura de su propio título. Vuelta a **dos filas
independientes** (cada ícono estira solo con su propio bloque de texto, alineado
correctamente) — pero el espacio ENTRE ambas filas pasó a ser el `pb-5` del bloque
de texto de "Retirás" (padding, no un `gap` del contenedor): al sumar al alto
renderizado de esa fila, la columna de ícono de esa fila se estira esos mismos 20px
de más por el mismo `alignItems: stretch`, y la línea punteada (`flex-1`) los
rellena — termina exactamente donde arranca la fila de "Entregás", sin hueco y sin
desalinear nada.

**Sexta ronda (mismo día): "Con quién tratás" — unificar emisor y receptor en una
sola card.** Reemplaza las dos secciones separadas ("Emisor"/"Receptor", cada una su
propio `CounterpartCard` con borde propio) por una única card con dos filas
(`PartyRow`, nuevo, local a este archivo) separadas por un divisor de 1px, mismo
lenguaje que el mockup:
- **Nombre + rol inline** ("Pedro Yorlano · emisor") en vez del nombre solo con el
  rol como título de sección aparte.
- **Emisor**: si está verificado, `ProfileVerifiedBadge` (ya existente) ganó un prop
  `suffix` opcional para sumar la reputación ("Identidad verificada · 4,9 en 34
  envíos") sin duplicar el ícono/texto base en otro componente — antes ese dato no se
  mostraba en ningún lado de esta pantalla porque el comentario legado de
  `CounterpartCard` decía "reputationScore es siempre null" (cierto hasta MOVO-170/
  MOVO-147, que ya lo completan del lado de `svc-users`; el comentario había quedado
  desactualizado).
- **Receptor**: en vez del chip de color de `CounterpartCard`, texto plano bajo el
  nombre — un chip por fila iba a competir visualmente con el badge de identidad
  verificada de la fila del emisor en la misma card. Copy propio (`RECEIVER_
  CONFIRMATION_TEXT`, local) distinto al de `CounterpartCard` ("Ya aceptó recibir el
  paquete" en vez de "Aceptó el envío") — mismo criterio, pantalla distinta.
- `CounterpartCard` no se tocó ni se eliminó — sigue siendo lo que usa
  `shipments/[id].tsx` (vista emisor/receptor, MOVO-127/131), que si tiene layouts
  separados por sección tiene sentido para ese contexto.

Tests: 1 caso nuevo en `test/transport-detail-screen.test.tsx` (rol inline,
verificado+reputación, estado de confirmación del receptor) + ajuste del caso
existente que buscaba los eyebrows "Emisor"/"Receptor" (ya no existen). 643/643 tests
en verde, `tsc --noEmit` limpio.

### Fix de negocio (mismo día): el campo de monto de la oferta funcionaba al revés

El equipo aclaró que el campo "¿Cuánto pedís por el viaje?" siempre se pensó como el
**bruto** que se le cobra al emisor, no como el neto que se lleva el transportista
(al revés de como se había implementado en MOVO-149/MOVO-177 originalmente, AC6 de
MOVO-143). Esto además destapó un bug real: `shipment.suggestedPriceArs` YA es bruto
(el mismo precio sugerido que ve el emisor al crear el envío, MOVO-82/DD-018) — la
pantalla de oferta lo prefillaba y lo trataba como si fuera neto, y la card "Te queda
si ofertás el sugerido" del detalle (`transport/[id].tsx`) le sumaba una SEGUNDA
comisión encima del bruto, mostrando un número inflado y falso.

- **`app/(app)/transport/[id]/offer.tsx` gana un toggle bruto/neto** (`amountMode`,
  default `"gross"`): "Quiero cobrar" (bruto, lo que el emisor paga) vs. "Quiero que
  me paguen" (neto, lo que le queda al transportista). El cálculo es bidireccional —
  en modo neto se reusa `computeOfferGrossPrice` (`@movo/shared`) tal cual antes; en
  modo bruto se resuelve la inversa acá mismo (`neto = bruto / (1 + tasa)`), porque
  `@movo/shared` solo expone el sentido neto→bruto. El backend
  (`POST /shipments/:id/offers`) sigue esperando siempre el NETO en
  `priceOfferedArs` — sin cambios de contrato, la conversión pasa a ser 100%
  responsabilidad del cliente antes de mandar la request.
- **Cambiar de modo convierte el monto tipeado, no lo resetea a cero** — al tocar el
  toggle, el monto se recalcula al equivalente exacto en el modo nuevo (usando los
  valores ya derivados del modo anterior), para que la transacción real no cambie
  solo por reencuadrar cómo se lee el número.
- **Comparación "vs. sugerido" corregida para comparar unidades iguales**: antes
  comparaba el neto tipeado contra el bruto sugerido (manzanas con naranjas). Ahora
  `suggestedGross`/`suggestedNet` se derivan una vez y se elige cuál usar según
  `amountMode`, así la comparación siempre es bruto-contra-bruto o neto-contra-neto.
- **`transport/[id].tsx` ("Te queda si ofertás el sugerido"), mismo fix**:
  `computeOfferGrossPrice(shipment.suggestedPriceArs)` reemplazado por la conversión
  correcta bruto→neto (`suggestedNetIfOffered`). El número que se ve ahí ahora es
  más bajo que el sugerido (como corresponde a la comisión de Movo), no un bruto
  inflado con doble comisión.

Tests: 2 casos nuevos en `test/create-offer-screen.test.tsx` (default bruto con
desglose correcto, toggle preserva el valor real de la transacción al convertir) +
ajuste de 2 casos existentes que asumían neto por default. 1 caso nuevo en
`test/transport-detail-screen.test.tsx` (bruto→neto en la card del detalle, no el
bruto crudo). 645/645 tests en verde, `tsc --noEmit` limpio.

**Ajuste post-feedback (mismo día): chips "Sugerido"/"−10%"/"+10%" repartidos en todo
el ancho.** `Chip` (local a este archivo, reusado también por los chips de día/franja
horaria) ganó un prop `fill` opcional (default `false`, sin cambios para esos otros
usos que varían en cantidad/largo de label) — con `fill`, el chip pasa de `flex-none`
(ajustado al contenido) a `flex-1` y centra el texto, así los tres chips de monto se
reparten el ancho completo de la fila en partes iguales.

**Ajuste post-feedback (mismo día): formulario partido en 2 pasos.** La pantalla
completa (monto + desglose + fecha de retiro + entrega estimada + mensaje) en un solo
scroll quedaba demasiado larga. Se partió en `formStep: 1 | 2` (estado local, no un
`phase` nuevo — sigue siendo la misma fase "form" de siempre):
- **Paso 1** ("Monto de tu oferta" + toggle bruto/neto + "Cómo se reparte"): botón
  inferior "Continuar" (`canContinueToPickup = netArs > 0`), reemplaza al submit real
  mientras `formStep === 1`.
- **Paso 2** ("Cuándo retirás" + "A qué hora entregás (estimado)" + "Lo que va a ver
  el emisor" + mensaje): el banner de error/KYC se movió acá (antes vivía arriba de
  todo el formulario) — solo puede aparecer tras un submit fallido, que solo puede
  pasar en este paso.
- **El back del header retrocede un paso antes de salir de la pantalla** (mismo
  criterio que el resto de la app: nunca dos "volver" con comportamiento distinto) —
  en paso 2 vuelve al paso 1; recién en paso 1 hace `router.back()` de verdad.
- **Indicador de progreso**: 2 segmentos fijos (no una barra continua — son
  exactamente 2 pasos, nunca una cantidad variable) + "Paso N de 2" en el header.
- El `ScrollView` gana un `ref` y vuelve a scroll 0 en cada cambio de paso — sin esto,
  si el transportista había bajado bastante en el paso 1, el paso 2 arrancaría a
  mitad de camino mostrando contenido que nunca vio desde el principio.

Tests: 2 casos nuevos en `test/create-offer-screen.test.tsx` (navegación entre pasos,
"Continuar" deshabilitado sin monto) + ajuste de los 4 casos existentes que ejercitan
contenido del paso 2 (ahora primero avanzan tocando "Continuar"). 647/647 tests en
verde, `tsc --noEmit` limpio.

**Ajuste post-feedback (mismo día): más aire en el paso 1.** Con menos contenido por
pantalla (ahora un solo paso corto), los espaciados ajustados que tenían sentido en
la pantalla larga original se sentían apretados. Subidos: gap entre secciones del
`ScrollView` (`gap-6`→`gap-8`), padding del box de monto (`py-4`→`py-5`) y de las
filas de la card "Cómo se reparte" (`py-3`→`py-4`, `gap-2`→`gap-3`), y los márgenes
entre el toggle/caption/box/chips (`mb-3`/`mb-2.5`/`mt-2.5`→`mb-4`/`mt-3`/`mt-4`).

**Fix urgente (mismo día), revertido y corregido en la misma pasada**: se probó
reemplazar el teclado numérico dibujado a mano (`NumericKeypad`) por un `TextInput`
nativo (`keyboardType="number-pad"`), pero el usuario lo rechazó explícitamente
("quedó MUY mal... dejemos el teclado dibujado que quedaba bien") — el look del
teclado custom SÍ era el que se quería, el bug real era otro. Se volvió a
`NumericKeypad`/`KEYPAD_KEYS`/`padOpen`/el ícono `Delete` tal cual estaban, sin
tocar el diseño visual.

**El bug real (el único fix que sí quedó) era el prefill, no el teclado**: el
`useEffect` que completa el monto con `suggestedPriceArs` tenía `amount` en su array
de deps (`if (shipment && !amount) { setAmount(...) }`) — cada vez que el
transportista borraba el campo entero (con el numpad) para escribir un monto propio
desde cero, `amount` pasaba a `""`, el efecto se disparaba de nuevo, y lo volvía a
completar con el sugerido en el próximo render. Reemplazado por un `useRef`
(`didPrefillAmount`) que solo permite el prefill una vez, sin volver a dispararse
nunca más pase lo que pase con `amount` — este es el que se mantuvo, funciona igual
con el teclado dibujado que con cualquier otro input.

Tests: los del numpad original quedaron como estaban (`create-offer-amount-trigger`,
`create-offer-key-*`); el caso de regresión del bug de prefill se reescribió para
usarlo con el numpad (borrar los 4 dígitos de "4500" con `create-offer-key-del` y
verificar que no se auto-completa) en vez de `fireEvent.changeText`. 648/648 tests en
verde, `tsc --noEmit` limpio.

**Segundo fix urgente (mismo día): el toggle bruto/neto perdía centavos/pesos en
cada ida y vuelta.** `handleAmountModeChange` reescribía el monto tipeado con
`Math.round(...)` de la conversión al otro modo CADA VEZ que se tocaba el toggle —
ida y vuelta entre tabs (incluso sin escribir nada nuevo) iba redondeando en cadena,
así que "Te queda" en el botón "Continuar" cambiaba solo. Rediseñado con un
**ancla** (`anchor: { raw, mode }`, un solo `useState`) que separa "qué tipeó el
usuario y en qué modo" de "qué tab está mirando ahora mismo" (`amountMode`):
- **Cambiar de tab (`handleAmountModeChange`) ya NO toca el ancla** — solo cambia
  `amountMode`. Bruto y neto siempre se recalculan desde el mismo `anchor.raw`
  original (nunca desde una proyección redondeada anterior), así que ida y vuelta
  entre tabs sin editar nada es perfectamente estable, sin perder un centavo.
- **`displayedAmount`** (lo que se ve en el trigger/teclado) proyecta el ancla al tab
  activo cuando no coinciden — esa proyección SÍ es un entero redondeado (hace falta
  para poder seguir editándola con el numpad), pero es solo para mostrar: el "Te
  queda" real (`netArs`) sigue siendo el valor preciso derivado del ancla, no de esa
  proyección.
- **Editar (teclado o chips) después de mirar una proyección la "adopta" como nuevo
  ancla** en ese momento, recién ahí — no antes de que el usuario realmente toque
  algo.

**Bug extra encontrado escribiendo el test del numpad** (no reportado por el
usuario, pero real): los handlers de dígito/borrado leían `anchor` por closure en
vez de con la forma funcional de `setState` — una ráfaga de varios `fireEvent.press`
seguidos sin re-render de por medio (4 borrados + 3 dígitos en el test) perdía los
primeros toques, porque cada handler de la ráfaga leía el mismo `anchor` obsoleto
del render en que se creó. Los tres handlers (`editAmount`/`handleAmountDigit`/
`handleAmountDelete`/`scaleAmount`) pasaron a la forma funcional
(`setAnchor((prev) => ...)`), con `projectAmount` (función pura, sin estado) para
poder proyectar bruto↔neto desde DENTRO de ese callback sin depender de `netArs`/
`grossArs` del render actual.

Tests: 2 casos nuevos (ida y vuelta de tab sin editar no pierde precisión; editar
después de cambiar de tab adopta la proyección redondeada) + el caso del numpad
verifica de paso que la ráfaga de taps ya no pierde los primeros. 649/649 tests en
verde, `tsc --noEmit` limpio.

Pendiente / fuera de alcance: entrega estimada real (MOVO-180, sección 1 sigue
abierta); prueba en dispositivo físico del numpad/chips/card (no verificable en este
entorno).

### MOVO-183 — Rediseño del tab "Transportar": header, accesos, filtros y card

Implementación fiel al prototipo de Claude Design ("Transportista - Transportar")
sobre `app/(app)/(tabs)/transport.tsx` (MOVO-148/162/163) y
`components/transport/available-shipment-card.tsx`.

- **Header mínimo**: título + chip de zona (`transport-zone-chip`) que abre el mismo
  `AddressSearchSheet` que antes disparaba el link "Cambiar" (sin componente nuevo —
  ese sheet ya cubre GPS + guardadas + búsqueda, superset de lo que pedía el
  prototipo), compacto (ancho al contenido, `numberOfLines={1}`) en vez de ocupar una
  franja fija de la fila. Sin la línea "Envíos cerca de X" debajo — el prototipo no la
  tiene, y duplicaba lo que ya dice el chip (feedback de usuario tras la primera
  pasada).
- **Fila de resultados + orden** (`ResultsSortRow`, dentro de `transport.tsx`, sin
  archivo propio): entre el radio/filtros y la lista, "`N` envíos en `R` km" a la
  izquierda y un control de orden cíclico a la derecha (`transport-sort-cycle` —
  "Menos desvío" → "Mejor pago" → "Más próximo" → vuelta al primero), como en el
  prototipo (`cycleSort`/cycla `sortLabel`). Faltaba en la primera pasada del
  rediseño. "Menos desvío" ordena por `detourKm` de `computeOnTripDetour` (los sin
  match van al final); "Mejor pago" por `suggestedPriceArs` descendente; "Más
  próximo" por `pickupDate`+`pickupTimeWindowStart` ascendente (ambos ya vienen como
  string `YYYY-MM-DD`/`HH:MM`, comparables con `localeCompare`). Solo en el feed
  genérico — en modo `?tripId=` no se muestra, mismo criterio que el resto de los
  controles nuevos de esta US.
- **Dos accesos con contador** (`components/transport/transport-access-cards.tsx`):
  "Mis viajes" (activos/declarados, `useMyTrips`) y "Mis ofertas" (pendientes/
  aceptadas, `useMyOffers`, con punto lime cuando hay al menos una `accepted`) — el
  tab bar de abajo (`(tabs)/_layout.tsx`) no se tocó, sigue siendo el punto de
  navegación de Inicio/Transportar/Mi perfil únicamente.
- **Radio + botón de filtros con badge**: el resto de los controles (antes ausentes)
  viven en `components/transport/transport-filters-sheet.tsx` — tipo de paquete
  (multi), pago mínimo y peso máximo (single), y "Solo lo que me queda de paso"
  (`onlyOnTrip`, solo visible si hay al menos un viaje `active` declarado). Los 4
  son **100% client-side** sobre las páginas ya cargadas (`GET /shipments/available`/
  `GET /trips/:id/matches` no aceptan ninguno como parámetro) — mismo criterio ya
  aceptado en "Mis Envíos" (MOVO-113).
- **`computeOnTripDetour` nuevo** (`shipment-format.ts`): sin un endpoint que cruce
  el feed general de disponibles contra TODOS los viajes activos del transportista
  (a diferencia de `GET /trips/:id/matches`, que sí cruza pero contra UN viaje), la
  franja "Te queda de paso en Casa → Trabajo · +0,8 km de desvío" del prototipo se
  resuelve 100% client-side con datos que la pantalla ya tenía cargados (`useMyTrips`
  + el feed de disponibles). "Desvío" se define como km de MÁS por desviarse
  (`origen→retiro + retiro→destino − origen→destino`, siempre `>= 0`), no distancia
  perpendicular a la ruta — es la métrica que el copy le promete al usuario. Umbral
  fijo `ON_TRIP_MAX_DETOUR_KM = 2` (constante, no configurable por el usuario — en el
  prototipo era un control del propio editor de diseño, no un control de producto).
  Solo aplica en el feed genérico: en modo `?tripId=` ya está filtrado contra UN
  corredor, una segunda franja de desvío ahí sería redundante.
- **Card rediseñada** (`available-shipment-card.tsx`): ruta origen→destino apilada
  sobre un timeline vertical (antes horizontal con un separador), franja de desvío
  reemplazando la línea "~X km de viaje" cuando hay match on-trip, precio más
  prominente (`19px`, antes `14px`) con caption "precio sugerido" debajo. El badge
  "Te aceptaron" del prototipo **no se implementó**: un envío `accepted` deja de
  aparecer en `GET /shipments/available` en cuanto se asigna (dato de mock
  del prototipo, no un caso real de este feed) — mostrarlo habría sido un estado
  que nunca ocurre en producción.
- **"Mis ofertas" resumen nuevo** (`app/(app)/carrier/offers/index.tsx`): el propio
  prototipo describe esta pantalla como "el puente" hacia la pantalla completa
  (ranking/reparto/edición de precio, MOVO-151, todavía sin construir) — se
  implementó tal cual ese alcance, con datos 100% reales de `GET /offers/mine`
  (`useMyOffers`, ya existente desde MOVO-149): hero "En juego" (suma de `pending`)
  / "Confirmado" (suma de `accepted`) y una lista "Requieren algo tuyo" limitada a
  ofertas `accepted` (no hay ranking de posición real disponible acá — ese dato vive
  en `GET /shipments/:id/offers`, restringido al emisor — así que no se simuló "estás
  4to de 5" como hacía el mock). El botón "Abrir Mis ofertas completo" muestra un
  `Alert.alert` ("Muy pronto") en vez de navegar — decisión explícita del usuario
  para no adelantar MOVO-151 en este ticket.
- **Toggle "Activo/Pausado" de "Mis viajes", omitido del todo** (decisión explícita
  del usuario): hoy los viajes son de un solo uso (se declaran y se cancelan/
  completan, sin repetición) — un estado "pausado" no tiene nada que pausar todavía.
  Queda para cuando se declare la US de viajes recurrentes; `app/(app)/carrier/
  trips/index.tsx` (MOVO-162) no se tocó.

Tests: casos nuevos en `test/transport-screen.test.tsx` (accesos con contador,
navegación a `/carrier/offers`, chip de zona, filtro por tipo de paquete, merge de
detour on-trip, conteo de resultados y ciclo de orden), `test/shipment-format.test.ts`
(`computeOnTripDetour`), `test/my-offers-summary-screen.test.tsx` (nuevo).
`available-shipment-card.test.tsx` sin cambios — todos sus casos pasan tal cual contra
el layout nuevo. 102/102 suites, 784/784 tests en `movo-mobile`. `tsc --noEmit` limpio.

Pendiente / fuera de alcance: no probado en device; `ON_TRIP_MAX_DETOUR_KM` es una
aproximación geométrica sin validar contra el comportamiento real esperado por el
usuario en campo; MOVO-151 (pantalla completa de Mis ofertas) sigue sin construir.

### Fix post-release (MOVO-183): la franja "Te queda de paso" ignoraba la fecha del viaje

Bug reportado por el usuario probando en dispositivo: la franja de desvío del tab
Transportar aparecía sobre envíos de cualquier fecha, sin relación con el
`departureAt` del viaje declarado (ej. viaje el 9/9, franja mostrada sobre envíos del
19/9 y 30/9) — `computeOnTripDetour` (`shipment-format.ts`) nunca comparaba fechas,
solo geometría (`TripRoute` no tenía ni siquiera un campo de fecha). Contraste con la
otra mitad de MOVO-163 (alerta en foreground vía `GET /trips/:id/matches`): ese
endpoint sí exige mismo día calendario argentino entre `pickupDate` del envío y
`departureAt` del viaje (`toArgentinaCalendarDate`, ver
`services/movo-svc-shipments/HISTORIAL.md`) — el gap era específico de esta
aproximación 100% client-side, que corre contra TODOS los viajes activos y no pasa
por ese endpoint.

- **`TripRoute` gana `departureAt: string`** y `computeOnTripDetour` exige también
  `pickupDate` del lado del envío — un viaje se descarta de la comparación si su
  `departureAt` no cae en el mismo día calendario argentino que el `pickupDate` del
  envío, antes de calcular ninguna geometría.
- **`toArgentinaCalendarDateString` de `@movo/shared`** (no una reimplementación
  local) resuelve la conversión — el mismo día que se escribió este fix se unificó
  con el cálculo equivalente que ya existía en el backend
  (`movo-svc-shipments/src/domain/pickup-window.ts#toArgentinaCalendarDate`), extraído
  a `shared/movo-shared/src/utils/argentina-date.ts` (ver su `CLAUDE.md`) para que
  las dos mitades de MOVO-163 (esta franja y `GET /trips/:id/matches`) compartan una
  sola implementación del offset de Argentina en vez de mantener dos a mano en
  sincronía. Import por subpath, mismo criterio que el resto del archivo
  (`@movo/shared/dist/utils/argentina-date`).

Tests nuevos en `test/shipment-format.test.ts` (`computeOnTripDetour`): fecha
distinta del envío descarta un viaje con geometría de paso; un `departureAt` de
madrugada UTC que cae la noche anterior en Argentina sigue matcheando el día
correcto. `tsc --noEmit` limpio.

### MOVO-223 — Rediseño de la ficha/selector de auto y su integración con declarar viaje

Implementación fiel a un prototipo interactivo de Claude Design ("Ficha de vehículo")
sobre el atomic-form de MOVO-172 (`app/(app)/vehicle-info.tsx`), que reemplaza la
carga 100% libre de marca/modelo/capacidad por un selector con catálogo argentino y
volumen estándar por modelo, más la integración con "Declarar viaje" (MOVO-162).

- **Catálogo estático en el mobile, decisión tomada con el usuario**: no existe
  ningún catálogo de referencia en ningún servicio del monorepo hoy, y el volumen de
  datos (10 marcas, ~50 modelos) es chico y cambia poco — no justifica una
  tabla/endpoint nuevo en `movo-svc-users` para un ticket de 2 puntos. **El backend
  no necesitó ningún cambio**: `VehicleProfile` (`brand`/`model`/`cargoCapacityLabel`/
  `licensePlate`, todos `string`) ya era compatible con lo que pide MOVO-223 — el
  mobile simplemente le manda ahora valores que salen del catálogo
  (`src/data/vehicle-catalog.ts`) en vez de texto libre del usuario.
  `cargoCapacityLabel` sigue siendo el único campo persistido para el volumen (no
  hay columna de tier); al recargar una ficha, `tierFromLabel`/`draftFromVehicle`
  reconstruyen el tier/segmento matcheando contra el catálogo, con fallback a un
  tier "?" para fichas viejas de MOVO-172 con texto libre que no matchea nada.
- **Pantalla rehecha como wizard de pasos** (`empty → brand → model/manual → plate →
  view/edit`), reemplazando el formulario atómico de 4 campos — sigue siendo el mismo
  archivo (`vehicle-info.tsx`), no una ruta nueva. `PlateInput`/`TierPicker`/
  `BrandAvatar` nuevos en `components/vehicle/`; `src/lib/plate-format.ts` (puro,
  testeado aparte) para detección/máscara/validación Mercosur vs. formato anterior.
- **"Eliminar vehículo" del mockup, omitido a propósito**: no existe ningún
  `DELETE /users/me/vehicle` en `movo-svc-users` (solo `GET`/`PUT` upsert de
  MOVO-172) — mismo criterio que el resto del repo de no exponer una acción que el
  backend siempre va a rechazar o que no tiene a dónde ir. Si se necesita en el
  futuro, es un ticket de backend aparte.
- **Logos de marca reales** (`src/lib/vehicle-brand-icons.ts`, `assets/car-brands/`):
  el mockup en sí usa un círculo con iniciales (`BrandAvatar`), no logos — el usuario
  aportó los PNG (con canal alfa real) para las 19 marcas del catálogo final. Metro no
  soporta `require()` con rutas dinámicas, así que cada logo tiene su propia línea
  explícita en el mapa — sumar una marca nueva implica agregar el archivo (slug en
  minúsculas sin tildes, guiones se conservan) y esa línea; sin entrada, `BrandAvatar`
  cae sola a las iniciales, nunca rompe.
- **Catálogo ampliado post-review del usuario** (`src/data/vehicle-catalog.ts`): de 10
  a 19 marcas y de 5 a 6 tiers (`XXXL` nuevo, para furgones grandes tipo Sprinter/
  Master/Ducato) — cubre además parque usado además de 0km (ACARA) y utilitarios de
  carga. Mismo *shape* de datos, sin tocar ningún tipo/helper. El único ajuste de
  código que forzó fue de UI: los badges de tier eran cuadrados de ancho fijo (`w-*`,
  pensados para ids de 2-3 caracteres) — con `XXXL` (4 caracteres) se cortaban.
  Cambiados a `min-w-*` + padding horizontal en los 5 lugares donde aparecen
  (`TierPicker`, badge de modelo, los dos badges de "Volumen de carga" de la ficha, el
  badge de la card de "Declarar viaje").
- **Esquinas cuadradas en cards con franja de color + bloque debajo** (bug de RN, no
  del diseño): un `View` con `overflow-hidden` + esquinas redondeadas no siempre
  recorta bien el fondo sólido de un hijo interno (más frecuente en Android) — la
  esquina del bloque de arriba/abajo se ve cuadrada en vez de seguir la curva del
  contenedor. Se corrigió redondeando cada bloque interno explícitamente (radio del
  contenedor menos el grosor del borde) en los 3 lugares con esa estructura: la card
  "Seleccionado automáticamente" de Declarar viaje, la card oscura "Vehículo
  verificado" de la ficha, y el recuadro de "Volumen de carga" (con su estado
  expandido/colapsado).
- **Integración con "Declarar viaje" (`components/trips/trip-form.tsx`, AC4)**: el
  `SelectField` fijo de `vehicleType` (`["Auto","Camioneta","Moto","Camión"]`,
  MOVO-162) se reemplazó por la ficha de vehículo real vía `useMyVehicle()` — con
  auto registrado, una card "Seleccionado automáticamente" (marca+modelo+patente+
  tier); sin auto, un cartel "Necesitás una ficha de vehículo" que navega directo a
  `/vehicle-info` (mismo criterio de "no prometer una salida que no existe" ya
  documentado en MOVO-162 AC4). `vehicleType` que viaja a
  `POST/PATCH /trips` pasa a ser `"${brand} ${model}"` derivado del vehículo, ya no
  texto elegido a mano — sigue siendo un `string` libre del lado del backend, sin
  cambios de contrato. `isValid` del formulario ahora exige también `!!vehicle`.
  `TripFormInitialValues` perdió el campo `vehicleType` (ya no aplica, con un solo
  auto por usuario el valor siempre sale de la ficha, nunca del viaje que se edita).
  La card de "Seleccionado automáticamente" suma el `BrandAvatar` (logo/iniciales de
  la marca) junto al badge de tier, a pedido del usuario — antes solo mostraba texto.
- **Selector de fecha/hora de salida de `DepartureDateTimePicker`, reescrito**: la
  primera versión de este ticket seguía el patrón ya existente en el repo
  (`TimeWindowPicker`) de `display="compact"` de iOS inline junto a un label propio —
  pero acá van dos campos lado a lado a mitad de fila, y el ancho mínimo intrínseco
  del widget nativo no se achica lo suficiente ahí (quedaba superpuesto/cortado con el
  ícono+texto, "no se ven bien"). Un segundo intento lo puso invisible
  (`opacity` chico) superpuesto sobre un pill propio — mejoraba lo visual, pero el
  área que ese control nativo reconoce como toque es su propio tamaño intrínseco
  (chico, centrado), no el `100%` del `style` absoluto que lo envolvía, así que solo
  una porción chica del pill abría el selector. La versión final abandona el widget
  compacto inline: el `Pressable` de todo el pill (mismo criterio que ya usa Android)
  abre una hoja inferior (mismo patrón `Modal`+`useSheetAnimation` que
  `select-field.tsx`) con un `DateTimePicker` `display="spinner"` real, visible y
  centrado adentro, más botón "Listo". Android no se tocó en ninguna vuelta (el
  diálogo imperativo ya usaba el pill entero como área de toque, sin este problema).
- **Texto explicativo agregado en "Declarar viaje"** (`new.tsx`, pedido del usuario):
  una línea debajo del header explicando para qué sirve declarar un viaje, mismo
  estilo que ya usa "Mis viajes" para su propia explicación.

Tests nuevos: `test/plate-format.test.ts` (detección de formato, máscara posición por
posición, validación completa), casos reescritos en `test/vehicle-info-screen.test.tsx`
(flujo completo por catálogo, búsqueda de marca, carga manual, errores de patente,
ficha ya registrada, edición), en `test/trip-form.test.tsx` (auto-selección desde la
ficha, cartel de registro sin vehículo) y en `test/departure-date-time-picker.test.tsx`
(reescrito para el flujo de hoja inferior en iOS). 104/104 suites, 806/806 tests en
`movo-mobile`. `tsc --noEmit` limpio.

Pendiente / fuera de alcance: no probado en device; `DELETE /users/me/vehicle` (si se
decide ofrecer "eliminar vehículo" de verdad) queda como ticket de backend aparte.

### MOVO-221 (mini-fix) — tab Transportar sigue el rediseño de estados de viaje

Lado mobile del rediseño `declared/active/completed` de `svc-shipments` (ver su
`CLAUDE.md`) — con el límite nuevo de 1 viaje `active` por cuenta, "N activos · M
declarados" en el acceso "Mis viajes" (`transport.tsx`, MOVO-183) dejó de aportar
nada (activos es siempre 0 o 1). `tripsMeta` pasa a mostrar solo la cuenta de
`declared` (los pendientes de iniciar). `computeOnTripDetour`/`showOnlyOnTripToggle`
(franja "de paso" y su toggle de filtro) se alimentan ahora de los viajes `declared`
en vez de `active`, por el mismo motivo — son los `declared` (que siguen siendo N)
los que describen "todos los trayectos que este transportista tiene pensados".
`src/lib/trip-format.ts` (`tripStatusLabel`/`tripStatusTone`, usado en "Mis viajes")
gana el caso `DECLARED` ("Declarado", tono `neutral`) — `ACTIVE` deja de compartir el
lima de "estado principal" con `declared`, ahora significa específicamente "en curso".

Sin botón "Iniciar viaje" todavía: `POST /trips/:id/start` (backend) no tiene ningún
punto de entrada en la UI — fuera de alcance de este mini-fix, que es 100% el ajuste
de `transport.tsx` que el ticket de backend dejaba pendiente.

Tests: 2 casos nuevos en `test/transport-screen.test.tsx` (un viaje `active` no cuenta
en `tripsMeta` ni aporta la franja de desvío — fijan explícitamente el cambio de
comportamiento) + `TRIP_A` (fixture compartida del archivo) pasó a `declared` por
default. `tsc --noEmit` limpio.

### MOVO-244 (fixes de code review, PR #184) + peek circular de avatar

Sesión de review sobre la branch de MOVO-244 (batch de fixes KYC/TyC/sync — ver
entrada de arriba con el mismo número): 5 correcciones + 2 simplificaciones que
salieron de una revisión de código antes de mergear, más un pedido de UX del
usuario sobre la marcha (peek circular del avatar).

- **Swipe-back de iOS no bloqueaba el gate de TyC obligatorio**
  (`app/(app)/profile/legal/index.tsx`): `BackHandler` solo cubre el botón físico
  de Android — sin `gestureEnabled: false` (seteado ahora vía
  `useNavigation().setOptions`, `useLayoutEffect`), el swipe-back nativo de iOS
  seguía siendo una salida real mientras había Términos/Privacidad pendientes.
- **`?status=` de `/kyc` sin guardar por `__DEV__`** (`app/(auth)/kyc.tsx`): la
  ruta es alcanzable por deep link real en producción
  (`movo://kyc?status=approved`) — sin el guard, cualquiera podía spoofear un KYC
  aprobado sin pasar por Didit. El atajo de testing solo funciona ahora en dev.
- **Doble `router.replace` al aceptar una oferta**
  (`app/(app)/shipments/[id]/offers.tsx`): el efecto de redirect-si-ya-asignado y
  `handleSuccessDismiss` disparaban cada uno su propio `replace` casi a la vez si
  el refetch del envío ya traía `carrierId` para cuando se cerraba el modal de
  éxito — apilaba una copia vieja del detalle debajo de la fresca. Un
  `hasAcceptedRef` marca que el flujo de aceptar ya es dueño de la navegación, el
  efecto general se calla desde ahí en más.
- **Animación del modal de éxito se reiniciaba con cualquier re-render del padre**
  (`choose-offer-success-modal.tsx`): `onDismiss` no memoizado en `offers.tsx`
  (función inline) + `progress` (shared value) en el array de deps del efecto —
  cualquier refetch/invalidation mientras el modal estaba visible reiniciaba
  haptics + barra de progreso + el timer de auto-dismiss de 1600ms.
  **Gotcha real encontrado escribiendo el test de regresión**: el mock oficial de
  Jest de `useSharedValue` (a diferencia del real) devuelve un objeto/Proxy
  *nuevo* en cada render en vez de una referencia estable tipo `useRef` — meter un
  shared value en un array de deps de `useEffect` "parece" inocuo (es lo que hacía
  el código) pero solo se comporta mal en el mock, nunca en runtime real. Se sacó
  `progress` de las deps (mismo criterio que ya usa `use-sheet-animation.ts`, con
  el mismo comentario `eslint-disable-next-line react-hooks/exhaustive-deps`) — no
  solo arregla el mock, es además el patrón correcto para cualquier shared value.
- **`manual_review` de KYC de identidad sin ninguna salida** (`kyc.tsx`): evaluado
  con el usuario y dejado tal cual a propósito — es la política real ("un usuario
  no verificado no debe acceder a la app"), no un bug. Sí se resolvió la
  duplicación real que arrastraba (`KycManualReviewResult` nuevo en
  `components/kyc/`, compartido con `license-kyc.tsx` — este último sí pasa
  `onGoHome`, ese caso no tiene la misma restricción).
- Conditional muerto (`typeof useLocalSearchParams === "function" ? ... : {}`,
  siempre `true`) limpiado de paso.

**Pedido de UX sobre la marcha, no parte de la review**: "el long press debería
ser un poco más breve" + "que la foto se amplíe desde el punto donde está, con
máscara circular, como Instagram" — reemplaza el `PhotoViewerModal` (visor a
pantalla completa con fade, pensado para evidencia de envío) que `profile.tsx`/
`profile/[id].tsx` reusaban para este gesto de la propia foto de perfil.

- **`AvatarPeekViewer` nuevo** (`components/profile/avatar-peek-viewer.tsx`):
  `Pressable` con `delayLongPress={220}` (antes 500ms default) + `onPressOut` para
  soltar — sin `Modal`: un overlay hermano absoluto (`pointerEvents="none"`) en el
  mismo árbol, para no arriesgar que abrir una ventana nativa nueva a mitad de un
  gesto corte la secuencia de touch antes de que llegue el `onPressOut`.
- **Crece siempre como círculo, nunca anima `borderRadius`**: la foto (imagen fija
  de `PEEK_SIZE`, con `borderRadius: PEEK_SIZE/2` constante) se anima solo con
  `transform: [translateX, translateY, scale]` — arranca en el tamaño/posición
  reales del avatar (offset calculado) y crece centrada en el mismo punto,
  clampeado a los bordes de pantalla (`computePeekGeometry`, pura y testeada
  aparte, mismo criterio ya aceptado para `ZoomableImage`). Evita el bug de
  esquinas cuadradas de animar `width`/`height`/`borderRadius` a la vez
  (documentado en la entrada de MOVO-223 de este mismo archivo).
- **Geometría medida con `measureInWindow`, mecánica de abrir/cerrar sin cobertura
  de test end-to-end**: mismo gap ya documentado para `sender-actions-bar.tsx`
  (MOVO-29) — su callback nunca dispara en el entorno de test de RNTL/jest-expo.
  `computePeekGeometry` (la parte pura) sí está 100% cubierta; el ciclo real de
  abrir/cerrar queda para probar en device.

Tests nuevos: `test/avatar-peek-viewer.test.tsx`, `test/choose-offer-success-modal.test.tsx`
(nuevo, no existía ninguno dedicado para este componente); casos nuevos en
`test/offers-screen.test.tsx` (regresión del doble `replace`), `test/legal-hub-screen.test.tsx`
(`gestureEnabled`); reescritos los casos de zoom de avatar en `test/profile.test.tsx`/
`test/profile-detail-screen.test.tsx` contra el componente nuevo. 146/146 suites,
1194/1194 tests. `tsc --noEmit` limpio.

Pendiente / fuera de alcance: nada de esto se probó en device todavía (ni el gate
de TyC en iOS real, ni el peek del avatar) — pendiente de la review del usuario
probando la branch en su celular.

### Pendientes de este paquete

- **`eas init`/development build real en dispositivo**: pendiente para probar de
  punta a punta el SDK de Didit (KYC) y push notifications (MOVO-107) fuera de Expo Go.
- Backend de **MOVO-106** (registro de push token del lado servidor) no existe
  todavía — MOVO-107 está implementado contra su contrato propuesto.
- **AC5 (aviso en foreground) sin componente nuevo**: se configura
  `Notifications.setNotificationHandler({ shouldShowAlert: true, ... })` a nivel de
  módulo — usa el banner nativo del SO incluso con la app abierta. No hay ningún
  banner auto-dismiss reusable en el repo (`ErrorBanner` es persistente a propósito),
  así que construir uno hubiera sido alcance extra no pedido por el AC.
- **`httpClient` no exponía `delete`** (`HttpMethod` ya incluía `"DELETE"` pero el
  objeto exportado no lo usaba) — se agregó `httpClient.delete<T>(path, body, headers)`,
  mismo shape que `post`/`patch`, porque el contrato de MOVO-106 manda `{ deviceId }`
  en el body del `DELETE`.
- **`expo-crypto` en vez del paquete `uuid`** para generar el `deviceId`: evita el
  polyfill de `crypto.getRandomValues` que `uuid` necesita en RN/Hermes — decisión
  tomada con el usuario junto con las dos anteriores.
- **AC4 (des-registro en logout)**: `auth-store.ts#logout()` llama a
  `unregisterCurrentDevice()` **antes** de `clearSession()` (necesita el accessToken
  todavía en memoria para el header `Authorization`), envuelto en `try/catch` propio
  además del que ya trae la función internamente — mismo criterio de "un paso
  secundario nunca bloquea salir de la cuenta" que ya usa esa función con
  `authClient.logout`.
- **`eas init` ya se había corrido** (proyecto "movo-mobile", org "movosend"), pero el
  `projectId` nunca quedó commiteado — vivía en un `app.json` local de una rama
  anterior, reemplazado por `app.config.js` en MOVO-73 sin portar el valor, y se perdió
  al cambiar de rama. Repuesto acá: `owner: "movosend"` +
  `extra.eas.projectId: "077f9c8d-cb66-4772-a76c-34e4548290e7"` en `app.config.js`
  (verificado con `npx expo config --type public`, que ahora sí resuelve ambos).
- Mobile de MOVO-120 (proxy de Places en `svc-users`, ver
  `services/movo-svc-users/HISTORIAL.md`) no genera/envía todavía un `sessionToken` de
  Places — cuando exista la pantalla de búsqueda de dirección con autocomplete,
  generar un token por sesión de búsqueda y mandarlo en cada `/places/autocomplete` +
  el `/places/details` final.
- **AC7 (Expo Go, aun con `projectId` configurado)**: `Notifications.
  getExpoPushTokenAsync({ projectId })` sigue tirando en Expo Go (no soporta push
  remoto, independientemente del `projectId`) — se atrapa en `push-registration.ts`,
  se loguea y no rompe nada más.
- `app.config.js`: se agregó `"expo-notifications"` al array `plugins` (sin esto
  Android no genera el ícono/sonido de notificación en el build nativo). Sin cambios
  en `.env.example` — el push token de Expo no requiere ningún secret del lado
  cliente, a diferencia de las keys de Google Maps.

### MOVO-113 — Paquete de fixes por bugs en UI y rediseño de Actividad Reciente (`movo-mobile`)

Resuelve el paquete completo de bugs de navegación/KYC y aplica el rediseño de la sección de Actividad Reciente en Inicio (Home).

1. **Rediseño Actividad Reciente (Home)**:
   - Header del card: Label izquierdo + dot verde lima (`bg-lime-500`) con contador de pedidos activos (se oculta automáticamente cuando es 0).
   - Acceso a "Mis Envíos": Fila independiente debajo del card (`ViewAllShipmentsLink`, layout 1-a) con fondo `bg-sub`, borde y chevron.
   - Filas de envíos (`ShipmentRow`, layout 1-b): Iconos de caja con flechas direccionales superpuestas con contorno exterior limpio (↑ lima `#C6F24A` con outline oscuro para emisor, ↓ negra `colors.fg1` para receptor) + timestamp relativo secundario (`formatShipmentRowTime`).

2. **Bugs corregidos**:
   - **Bug 1 (Bucle post-KYC onboarding)**: En `profile-photo.tsx#handleFinish()`, se garantiza la actualización incondicional a `KycStatus.APPROVED` en `authStore` antes de llamar `resetRegistration()`, eliminando condiciones de carrera con los guards de navegación.
   - **Bug 2 (Reinicio de KYC desde Perfil)**: En `app/(auth)/kyc.tsx` y `auth-client.ts`, se unificó la lectura de `kycStatus` cayendo al estado de `authStore` cuando el contexto efímero de registro no está activo, permitiendo consultar el estado real y operar con la sesión autenticada.
   - **Bug 3 (Flash de interfaz de DIDIT)**: En `kyc.tsx` y `license-kyc.tsx`, `phase` y `resultKind` se derivan inmediatamente en `useState` a partir del status existente/params de ruta, eliminando el frame transitorio de la pantalla de intro.
   - **Bug 4 (GO_BACK error en login)**: En `login.tsx` (y `register.tsx`), se evalúa `router.canGoBack()` para ejecutar `router.back()` con la animación nativa estándar cuando hay historial previo, o caer a `router.replace('/')` de forma segura.
   - **Bug 5 (Aceptado en cancelados)**: En `shipment-format.ts`, `receiverConfirmationStatus()` retorna `undefined` ante estados `CANCELLED` y `DISPUTED`, evitando mostrar la pill "Aceptó el envío" en pedidos cancelados por timeout o expiración.
   - **Bug 6 (Banner de KYC en navbar de Home)**: En `home.tsx`, el banner informativo de KYC se movió fuera del `SafeAreaView` del navbar superior al inicio del `ScrollView`, manteniendo el header limpio con solo el saludo.
   - **Bug 7 (Estado residual al cerrar sesión)**: En `auth-store.ts` y `use-registration.tsx`, `clearSession` elimina las claves `pendingRegistration*` de `secureStore` y resetea el contexto en memoria al pasar a `unauthenticated`, evitando que la bienvenida muestre "Continuar verificación".
   - **Bug 8 (Unificación de insignias de verificación en Perfil)**: En `profile.tsx` y `profile-badges.tsx`, se retiró el banner redundante de KYC y se unificaron las insignias de `DNI` y `Licencia` debajo del nombre del usuario (verde `#1F9760` si verificado, rojo `#C22F35` si no verificado, sin fondo de badge).

Tests: 64 suites pasadas / 490 tests totales en verde.

**Fusión posterior con mockup de referencia (mismo ticket, pedido explícito del
usuario): Actividad Reciente pasa de card a lista.** Se saca el `GradientBorderCard`
(chrome/sombra) de `recent-shipments-section.tsx` — queda un `View` plano con label +
línea divisoria fina (`h-px bg-border`) en vez de contenedor con borde/sombra. Se
mantienen los iconos propios (`ShipmentRow`: caja + flecha direccional superpuesta),
pero el estado pasa de pill (`ShipmentStatusBadge`) a texto plano alineado a la
derecha, como en el mockup. `ViewAllShipmentsLink` deja de ser una sección aparte
debajo (con su propio borde/fondo `bg-sub`) y pasa a ser el último ítem de la misma
lista, separado por el mismo `border-t` que el resto de las filas — confirmado
explícitamente con el usuario porque contradecía una decisión ya tomada 2 veces antes
("no competir con la card de Enviar"): con la card fuera, ya no hay chrome con el que
competir, así que la objeción original ya no aplicaba.

### MOVO-150 — Ofertas recibidas: listado, comparación y elección del transportista (`movo-mobile`)

Frontend de MOVO-17 sobre los endpoints de MOVO-144: el emisor consulta las ofertas recibidas sobre su envío publicado, las compara ordenadas por precio o reputación, visualiza el perfil del transportista y confirma la elección o el rechazo de ofertas puntuales.

- **Punto de acceso en detalle de envío (`OffersBanner`, MOVO-127)**: actualizado para consumir `useShipmentOffers`, mostrando el contador visible *"Ofertas recibidas (N)"* con pill lima interactiva y navegación a `app/(app)/shipments/[id]/offers.tsx`.
- **Pantalla de ofertas (`app/(app)/shipments/[id]/offers.tsx`)**:
  - Control de ordenamiento segmentado: *"Menor precio"* (`sort=price`, default) vs. *"Mejor reputación"* (`sort=rating`).
  - Tarjeta de oferta (`components/shipments/offer-card.tsx`): precio formateado (`formatPriceArs`), fecha de viaje, mensaje opcional, nombre y reputación (`formatReputationScore`, muestra *"Sin calificaciones"* ante ausencia de ratings reales).
  - Consulta de perfil del transportista (`components/shipments/carrier-profile-sheet.tsx`): Bottom Sheet animado (`useSheetAnimation`) con `ProfileAvatar`, `ProfileBadges` y `ProfileStatsRow`.
  - Flujo de elección con confirmación (`ChooseOfferModal`): advierte que las demás ofertas quedan descartadas y el transportista queda seleccionado.
  - Modal de éxito con copy honesto (`ChooseOfferSuccessModal`): refleja que el envío quedó en `assignment_pending` a la espera de la confirmación del pago (MOVO-12), sin prometer falsamente que el envío ya está confirmado.
  - Rechazo puntual de ofertas (`RejectOfferModal`): permite rechazar una oferta puntual manteniendo el envío publicado para recibir nuevas propuestas.
  - Manejo de concurrencia 409: captura conflictos por asignación concurrente u ofertas expiradas, explicando que la propuesta ya no está disponible y disparando el refetch automático de ofertas y detalle.
- **Cliente y hooks (`src/api/offers-client.ts` / `src/hooks/use-offers.ts`)**:
  - `listShipmentOffers` (`GET /shipments/:id/offers`), `acceptOffer` (`POST /offers/:id/accept`) y `rejectOffer` (`POST /offers/:id/reject`).
  - Mutaciones con invalidación de queries de detalle de envío, ofertas y listados de inicio.

Tests: `test/offers-client.test.ts`, `test/offer-card.test.tsx`, `test/offers-banner.test.tsx`, `test/offers-screen.test.tsx`. 70 suites / 530 tests en verde.

### MOVO-162 — "Mis viajes": declarar/editar/cancelar viaje (`movo-mobile`)

Frontend del CRUD de `/trips` (`movo-svc-shipments`, MOVO-161, ya Done/mergeado):
`src/api/trips-client.ts` + `src/hooks/use-trips.ts` (mismo patrón que
`shipments-client.ts`/`use-shipments.ts` — una sola página con `limit: 50` en vez de
scroll infinito, el AC no pide paginación). `app/(app)/carrier/trips/index.tsx`
("Mis viajes", modelada sobre `addresses.tsx`), `new.tsx`/`[id]/edit.tsx` (mismo
`TripForm` compartido, `components/trips/trip-form.tsx`). Punto de entrada nuevo en
el tab "Transportar" (`app/(app)/(tabs)/transport.tsx`, hasta ahora un placeholder
puro de MOVO-78) — mismo criterio de alcance acotado que MOVO-83 con "Enviar": solo
el CTA hacia "Mis viajes", sin rediseñar el tab entero.

Decisiones clave:
- **Origen/destino reusan `AddressField`** (`components/send/address-field.tsx`,
  MOVO-83/121) tal cual — ya estaba desacoplado del store del wizard, así que no hizo
  falta tocarlo.
- **`DepartureDateTimePicker` nuevo** (`components/trips/departure-date-time-picker.tsx`):
  `TimeWindowPicker` no servía (da fecha + una de 3 franjas fijas, pensado para la
  ventana de retiro de un envío) — `departureAt` necesita un instante único real.
  Mismo patrón nativo (Android imperativo/iOS inline), pero con dos filas (fecha +
  hora) combinadas en un único `Date`, sin el gotcha de timezone que sí tiene
  `pickupDate` (acá se trabaja con instantes reales de punta a punta, el backend
  también espera `date-time` ISO completo).
- **`vehicleType` acotado a una lista fija con `SelectField`** (`["Auto", "Camioneta",
  "Moto", "Camión"]`, valor = label tal cual) aunque el backend lo acepta como string
  libre — evita pedirle al usuario texto libre para un dato que en la práctica tiene
  pocas opciones reales.
- **AC4 (bloqueo por paquetes aceptados) sin deep-link a los envíos concretos**: no
  existe ningún endpoint que liste qué envíos están ligados a un viaje (`Offer.tripId`
  sin cablear todavía, ver el fix de backend abajo) — la card bloqueada y la pantalla
  de editar muestran mensaje explicativo, sin botón que prometa una salida que no
  existe. `[id]/edit.tsx` revalida `hasAcceptedPackages` con `useTrip(id)` al cargar
  (defensa contra una carrera real: la lista ya desactualizada cuando se tocó
  "Editar").
- **Gap real encontrado y corregido en el backend en el camino** (`services/
  movo-svc-shipments`, commit separado): `trip-repository.ts` contaba cualquier
  oferta `accepted` sin mirar si el envío al que apunta seguía vivo — un viaje
  quedaba bloqueado para siempre aunque el emisor cancelara el envío asociado. Ver
  `services/movo-svc-shipments/HISTORIAL.md` (entrada de MOVO-161) para el detalle
  completo, incluido el gap más grande encontrado en el camino: **nada en el código
  escribe `Offer.tripId` todavía** (ni el body de `POST /shipments/:id/offers` lo
  acepta, ni existe ninguna pantalla mobile de "hacer una oferta") — así que
  `hasAcceptedPackages` nunca es `true` a través del producto real hoy. Documentado
  como pendiente, candidato natural para cuando se implemente la sub-issue "vista de
  paquetes compatibles con el viaje" que este mismo ticket excluye de su alcance.

Tests: `test/trips-client.test.ts`, `test/trip-form.test.tsx`,
`test/departure-date-time-picker.test.tsx`, `test/my-trips-screen.test.tsx`,
`test/new-trip-screen.test.tsx`, `test/edit-trip-screen.test.tsx`,
`test/transport-screen.test.tsx`. 84 suites / 605 tests en verde, `tsc --noEmit`
limpio (aparte del ruido preexistente y no relacionado de `test/shipment-format.test.ts`).

Pendiente / fuera de alcance: vista de paquetes compatibles con el viaje (sub-issue
hermano, explícito en el ticket); pantalla de "hacer una oferta" del lado
transportista (no existe en ningún lado del mobile todavía, ver el gap de `tripId`
arriba).

### MOVO-153 — Calificación post-entrega de la contraparte (`movo-mobile`)

Frontend de calificación y reputación sobre los endpoints de MOVO-146: permite a las partes intervinientes de un envío entregado (`DELIVERED`) calificar y editar su calificación dentro de una ventana de 72 horas.

- **Regla de negocio de interacción física (ajuste sobre el texto inicial del ticket)**:
  - A diferencia de la descripción original de la US (*"el emisor califica a transportista y receptor..."*), se determinó que solo se califica ante interacción física directa:
    - **Emisor**: Califica únicamente al transportista (quien retira el paquete).
    - **Receptor**: Califica únicamente al transportista (quien entrega el paquete).
    - **Transportista**: Califica a ambas partes (al emisor por el retiro y al receptor por la entrega).
    - Emisor y receptor no se califican entre sí al no tener contacto directo.
- **Componentes UI**:
  - **`components/ui/star-rating-input.tsx`**: Selector de 1 a 5 estrellas interactivo y de solo lectura con accesibilidad (`role="radio"` / `accessibilityLabel`), touch targets amplios con `hitSlop` y animaciones táctiles.
  - **`components/shipments/rating-sheet.tsx`**: Bottom sheet animado (`useSheetAnimation`) que muestra avatar y nombre de la contraparte, selector de estrellas, etiqueta cualitativa ("Regular", "Muy buena", "Excelente"), campo de texto para comentario opcional (máx 500 caracteres con contador), botón de envío o guardado de edición, y banner de error ante fallas del servidor.
  - **`components/shipments/shipment-ratings-card.tsx`**: Sección en la tab de detalles del envío entregado. Resuelve contrapartes según rol logueado, calcula la expiración de la ventana de 72 horas desde `deliveredAt`, muestra advertencia si el envío está en disputa (`status === DISPUTED`), y provee botones de "Calificar" o "Editar".
  - **`components/shipments/timeline-section.tsx`**: Renderiza las calificaciones recibidas y emitidas en la línea de tiempo del envío cuando está entregado.
  - **`app/(app)/shipments/[id].tsx`**: Integración en pantalla de detalle al final de la pestaña, mostrando la sección de calificaciones ante estado `DELIVERED` y banner de éxito (`SuccessBanner`) al registrar o editar calificaciones.
- **Cliente y hooks (`src/api/ratings-client.ts` / `src/hooks/use-ratings.ts`)**:
  - `createRating` (`POST /shipments/:id/ratings`), `updateRating` (`PATCH /shipments/:id/ratings/:rateeId`), `listShipmentRatings` (`GET /shipments/:id/ratings`).
  - React Query invalidation sobre `["shipments", "ratings", shipmentId]` y detalle del envío.
- **Traducciones y Push (`error-messages.ts` / `use-push-notifications.ts`)**:
  - Mapeo amigable de errores: `SHIPMENT_RATING_WINDOW_EXPIRED`, `SHIPMENT_RATING_DISPUTE_ACTIVE`, `SHIPMENT_RATING_ALREADY_EXISTS`, etc.
  - Soporte para navegación push con `rating_received`.

Tests: `test/ratings-client.test.ts`, `test/star-rating-input.test.tsx`, `test/rating-sheet.test.tsx`, `test/shipment-ratings-card.test.tsx`, actualizados `test/timeline-section.test.tsx` y `test/shipment-detail-screen.test.tsx`.

### MOVO-148 — Tab Transportar: listado de envíos disponibles cerca (`movo-mobile`)

Reemplaza el placeholder de `app/(app)/(tabs)/transport.tsx` (MOVO-78) por el listado
real de `GET /shipments/available` (MOVO-142, ya en `develop`): radio configurable
(10/25/50/100km, persistido), cascada de origen GPS → dirección default → selector
manual, gating explícito por KYC de identidad (`403 CARRIER_NOT_VERIFIED`), badge de
`hasMyOffer`, paginado con scroll infinito + pull-to-refresh (mismo patrón que "Mis
Envíos", MOVO-127).

- **`src/hooks/use-transport-origin.ts` nuevo**: resuelve el origen con la cascada del
  AC2 — GPS (`useMyLocation`, ya existente) → dirección default de `useAddresses()`
  (`Address.isDefault`) → `needsManualPick` para que la pantalla abra
  `AddressSearchSheet` (el mismo selector del wizard de envío, ya desacoplado en
  MOVO-121). Una selección manual siempre gana sobre GPS/default, así el mismo
  mecanismo sirve también para "Cambiar ubicación" en el header, sin estado aparte.
- **AC9 (abrir el detalle desde una card) resuelto con una pantalla propia, extraída a
  MOVO-166**: la primera versión reusaba `shipments/[id].tsx` (detalle de emisor/
  receptor), pero esa pantalla solo conoce esos dos roles — un transportista caía en
  la rama "no soy receptor, debo ser emisor" y veía "Receptor" en vez de "Emisor", más
  el banner de ofertas con copy del emisor. Se separó a `app/(app)/transport/[id].tsx`
  (MOVO-166, branch propia) en vez de sumar un tercer rol a la pantalla compartida.
- **Distancia total del viaje en la card** (pedido explícito del usuario tras revisar
  el resultado): `haversineDistanceKm`/`formatTripDistanceKm` nuevas en
  `shipment-format.ts` para una aproximación en línea recta client-side — evita
  pegarle a la Google Routes API por cada card de un listado (cuota/costo, ADR-015).
  La distancia real por calle en el detalle (`formatRouteDistanceKm`) queda del lado
  de MOVO-166, que sí puede reusar la ruta que `RouteMapCard` ya pide para el mapa.
- **Bug encontrado por el usuario probando en dispositivo, corregido en backend**:
  `GET /shipments/available` seguía devolviendo envíos con la ventana de retiro ya
  vencida (sin sweep de expiración para `published`, a diferencia de la confirmación
  del receptor). `isPickupWindowExpired()` nueva en `shipment-format.ts` filtra esos
  ítems client-side sobre las páginas ya cargadas (mismo criterio ya aceptado en "Mis
  Envíos" para filtros sobre datos paginados) — mitigación inmediata mientras el fix de
  fondo (barrido nuevo en `movo-svc-shipments`, ver su CLAUDE.md) hace lo mismo del
  lado del servidor.
- **`zoneLabelFromAddress()` (`shipment-format.ts`) con dos fuentes distintas según el
  origen**: para GPS/manual, hereda de un `formattedAddress` de Google (heurística
  sobre comas, best-effort — `/geocode/reverse` no devuelve componentes
  estructurados); para una dirección guardada, usa directo el campo `city` de
  `Address` (estructurado) en vez de aplicarle la misma heurística a `Address.label`
  (texto libre del usuario, a veces literalmente la calle) — bug encontrado en device,
  el label no tiene la forma de una dirección completa.
- Radio persistido con el wrapper genérico `secureStore` ya existente (`src/lib/
  secure-store.ts`, key `movo.transportRadiusKm`) — se evitó sumar una dependencia
  nueva (tipo AsyncStorage) para una sola preferencia de UI no sensible.

Tests nuevos: `test/transport-screen.test.tsx`, `test/available-shipment-card.test.tsx`,
`test/use-transport-origin.test.ts`, `test/use-transport-radius.test.ts`,
`test/is-pickup-window-expired.test.ts`. `tsc --noEmit` limpio.

Pendiente / fuera de alcance: el detalle del envío al tocar una card (AC9) y "hacer una
oferta" quedaron en MOVO-166/MOVO-149 respectivamente, branches separadas; badge
`hasMyOffer` sin poder probarse a mano de punta a punta hasta que MOVO-149 exista
(cubierto solo por test unitario contra el shape de la respuesta); no probado en
device con una cuenta sin KYC de identidad aprobado (estado de gating) ni con más de
una página de resultados (paginación/scroll infinito).

### MOVO-166 — Detalle del envío disponible para el transportista, solo lectura (`movo-mobile`)

Extraído de MOVO-149 (refinamiento: ese ticket queda enfocado solo en la acción de
ofertar) — construido sobre la branch de MOVO-148 (AC9: tocar una card del tab
Transportar necesitaba algún destino).

- **Pantalla nueva `app/(app)/transport/[id].tsx`, separada de `shipments/[id].tsx`**
  (esa es la vista de emisor/receptor, MOVO-127/131 — solo conoce esos dos roles). Un
  transportista que descubre un envío ajeno no es ninguno de los dos; reusar esa
  pantalla lo trataba como si fuera el emisor (mostraba "Receptor" en vez de "Emisor",
  y el banner de ofertas con copy "Aún no tenés ofertas" pensado para quien espera que
  le oferten). La pantalla nueva muestra siempre **Emisor y Receptor**, en ese orden
  fijo — sin cálculo de rol, a esta ruta solo se llega desde afuera del envío — y sin
  ninguna acción de escritura (ni aceptar/rechazar/cancelar/ofertar): "hacer una
  oferta" es MOVO-149, que se apoya en esta pantalla.
- **Distancia real por calle** (`formatRouteDistanceKm`, `route.distanceMeters`): la
  pantalla ya pide `GET /shipments/route` para dibujar el mapa (`RouteMapCard` usa
  `useShipmentRoute` internamente, MOVO-123) — se llama al mismo hook una segunda vez
  acá arriba con los mismos `pickup`/`delivery`, TanStack Query dedupea por query key
  así que no dispara un segundo request. Mientras la ruta no resolvió o falla, cae a
  la aproximación en línea recta de MOVO-148 (`formatTripDistanceKm`).
- **Errores con copy propio, no el de `shipments/[id].tsx`**: `403` → "Este envío ya
  no está disponible" (cambió de estado entre que se listó y se abrió la card — no
  "no te pertenece", que asume que el caller es parte del envío), `404` → "Este envío
  no existe".
- Reusa tal cual (sin cambios) `RouteMapCard`, `PackageCard`, `CounterpartCard`,
  `ShipmentStatusBadge`, `ShipmentDetailSkeleton` del detalle existente.

Tests nuevos: `test/transport-detail-screen.test.tsx` (skeleton, error 403/404 con el
copy específico, Emisor y Receptor, distancia real vs. aproximación). `tsc --noEmit`
limpio (aparte del error preexistente y no relacionado de `test/shipment-format.test.ts`
en `develop`, ver MOVO-148).

Pendiente / fuera de alcance: "hacer una oferta" (MOVO-149, que ahora depende de esta
pantalla); no probado en device (branch separada de MOVO-148, a integrar).

### MOVO-154 — Reputación visible: perfil propio, perfil público y tarjetas de oferta

Frontend de MOVO-25 sobre los campos que MOVO-152 (`svc-users`, ya Done) agregó a
`PublicProfile`: desglose por rol (`asSender`/`asCarrier`, cada uno con
`reputationScore`/`ratingCount`/`isNewProfile`) y `recentRatingComments`.
`PrivateProfile` (`GET /users/me`) sigue sin esos campos — solo el score/contadores
planos que ya tenía.

Alcance ampliado más allá de los 3 archivos que listaba el ticket: mientras se
armaba el plan surgió que **ninguna tarjeta de contraparte del detalle de envío era
tocable** — `CounterpartCard` (`shipments/[id].tsx`, `transport/[id].tsx`) era un
`View` sin `onPress`, escrita antes de que MOVO-152 diera reputación real. Se
extendió el ticket para que esas cards, y el bloque de calificaciones, abran el
mismo visor de perfil que ya usaba `offer-card.tsx`.

- **`CarrierProfileSheet` generalizado a `PublicProfileSheet`**
  (`components/shipments/carrier-profile-sheet.tsx` → `components/profile/
  public-profile-sheet.tsx`, prop `carrierId` → `userId`): ya era, de hecho, el único
  visor de perfil público de la app (avatar + badges + `ProfileStatsRow` en una
  bottom sheet), solo estaba atado al flujo de ofertas. Título del header pasa a
  **"Perfil" genérico siempre** (decisión explícita, sin condicional por rol) — se
  reusa desde 3 contextos (oferta de transportista, emisor, receptor de un envío).
- **`components/profile/reputation-detail.tsx` (nuevo)**: componente presentacional
  puro, sin fetch propio — desglose "Como emisor"/"Como transportista" (score + `n`
  de calificaciones vía `StarRatingInput readOnly` + `formatReputationScore`/
  `formatRatingCount` nuevos en `profile-format.ts`), línea explicativa fija del
  cálculo (AC8) y lista de hasta 10 `recentRatingComments` con `formatRatingDate`
  nuevo (`Intl.DateTimeFormat("es-AR", ...)`, mismo patrón que `shipment-format.ts`).
  Se renderiza siempre inline debajo de `ProfileStatsRow` — nunca detrás de una
  pantalla o sheet aparte, el AC8 solo pide que la explicación sea "accesible desde
  el perfil", no un flujo de navegación nuevo.
- **`formatReputationScore` gana un segundo parámetro opcional `isNewProfile`**
  (retrocompatible): con `true` devuelve `"Perfil nuevo"` sin importar el score,
  reemplazando el número en todos los lugares que lo pasan (`ProfileStatsRow`,
  `CounterpartCard`, `ReputationDetail`) — el umbral de 3 transacciones lo resuelve
  el backend, nunca se reimplementa acá (AC5).
- **`CounterpartCard` gana `onPress` opcional** (envuelve el contenido en
  `Pressable` con `ChevronRight` si viene, se comporta igual que antes si no) y
  muestra el score inline (`StarRatingInput readOnly` + texto) — el comentario
  viejo que decía "reputationScore siempre null hoy" ya no aplicaba desde MOVO-152.
  Los 4 render sites (`shipments/[id].tsx` ×2, `transport/[id].tsx` ×2) pasan
  `onPress` abriendo un único `PublicProfileSheet` por pantalla (mismo patrón de
  "una sheet, múltiples triggers" que ya usaba `RatingSheet` en esa misma pantalla).
- **`CounterpartyRatingRow`** (dentro de `shipment-ratings-card.tsx`) separa el tap
  de "ver perfil" (nuevo `onViewProfile`, sobre el bloque avatar+nombre) del botón
  "Calificar"/"Editar" — son acciones distintas, nunca comparten `Pressable`.
  `shipments/[id].tsx` conecta `onViewProfile` al mismo estado/sheet de arriba, sin
  instanciar una segunda sheet.
- **`offer-card.tsx` (AC7)**: el ícono de estrella estático + texto se reemplazó por
  `StarRatingInput readOnly` — mismo componente en modo lectura que pide el AC, no
  dos representaciones distintas del mismo dato. `OfferSummary.carrierRatingAtOffer`
  es un snapshot histórico sin flag de `isNewProfile` propio, así que la tarjeta de
  oferta no muestra "Perfil nuevo" — limitación aceptada, no bloquea el resto.
- **Perfil propio (`app/(app)/(tabs)/profile.tsx`)**: como `PrivateProfile` no trae
  desglose/comentarios, la pantalla suma `usePublicProfile(data.id)` en paralelo a
  `useMyProfile()` solo para alimentar `ReputationDetail` — verificado que
  `GET /users/:id` (`services/movo-svc-users/src/modules/users/users.routes.ts`) no
  distingue self-lookup de cualquier otro, así que no hizo falta tocar backend. Esa
  segunda query degrada sola (sin sección de reputación) si falla o sigue cargando,
  sin bloquear el resto del perfil.

Tests nuevos: `test/reputation-detail.test.tsx`. Casos agregados a
`test/counterpart-card.test.tsx` (tap abre sheet, score real/"Perfil nuevo"/"Sin
calificaciones"), `test/offer-card.test.tsx` (StarRatingInput en modo lectura),
`test/profile.test.tsx` (desglose por rol, degradación sin la segunda query),
`test/shipment-ratings-card.test.tsx` (`onViewProfile` separado de `onRate`),
`test/shipment-detail-screen.test.tsx` y `test/transport-detail-screen.test.tsx`
(tap en `CounterpartCard` abre la sheet). Fixtures de `PublicProfile` en
`test/offers-screen.test.tsx`/`shipment-detail-screen.test.tsx`/
`transport-detail-screen.test.tsx` actualizados con los campos nuevos de MOVO-152
(sin eso, `ReputationDetail` rompía al desestructurar `recentRatingComments`
`undefined`). 87/87 suites, 641/641 tests. `tsc --noEmit` limpio (aparte del ruido
preexistente y no relacionado de `available-shipment-card.tsx`, típed routes
gitignoreadas).

Pendiente / fuera de alcance: no probado en device; sin `title` contextual en
`PublicProfileSheet` (decisión explícita, "Perfil" genérico); DoD manual del ticket
(Sprint Review con datos reales de reputación) no verificable en este entorno.

### MOVO-176 — Rediseño de pantalla de perfil (prototipo Claude Design): sheet → pantalla completa

A partir de un prototipo armado con Claude Design ("Rediseño ficha de perfil
usuario"), reemplaza la bottom sheet chica de MOVO-154 (`PublicProfileSheet`,
borrada) por una pantalla completa (`app/(app)/profile/[id].tsx`) mucho más rica.
El prototipo traía datos que no existen en ningún lado del backend — se relevó con
el usuario qué construir y se abrieron 6 issues nuevas de Linear (MOVO-170 a
MOVO-175, sub-issues de MOVO-25) con el contrato propuesto para cada una. Esta US
deja **todo el frontend listo ya**, tipado contra esos contratos como campos
opcionales — cada sección nueva se oculta sola si el campo no llega en la
respuesta, así la pantalla no se rompe hoy y se completa sola a medida que cada
backend aterriza.

- **`PublicProfileSheet` → `app/(app)/profile/[id].tsx`**: los 3 puntos de entrada
  que abrían la sheet (`CounterpartCard` en `shipments/[id].tsx` y
  `transport/[id].tsx`, `offer-card.tsx` vía `offers.tsx`,
  `shipment-ratings-card.tsx`) pasan a `router.push('/profile/${userId}')`. El menú
  de reportar/bloquear se oculta en el perfil propio (`profile.id ===
  currentUserId`).
- **`components/profile/reputation-card.tsx` (nuevo)**: reemplaza el stacking
  siempre-visible de `ReputationDetail` (que sigue tal cual en el perfil PROPIO,
  `(tabs)/profile.tsx`) por un toggle "Como transportista"/"Como emisor" — oculto
  si la persona no tiene transacciones reales en ambos roles
  (`transactionCounts`, `PublicProfile` no expone `roles`, eso es privado). El rol
  activo se comparte con `usage-stats-grid.tsx` (ambos viven en la pantalla, no
  duplican el toggle). Barras de categoría (`breakdown.categories`, MOVO-173)
  solo se pintan si existen.
- **`components/profile/verification-chips.tsx` (nuevo)**: a propósito **no**
  desglosa identidad en "DNI"/"Selfie" por separado como sugiere el prototipo — el
  KYC es un único resultado pass/fail por tipo, mostrar sub-pasos aparentaría una
  precisión que el sistema no tiene. Teléfono/email solo aparecen si
  `PublicProfile.phoneVerified`/`emailVerified` existen (MOVO-170).
- **`components/profile/usage-stats-grid.tsx`, `vehicle-card.tsx`,
  `mutual-connections-row.tsx` (nuevos)**: cada uno oculta su sección entera si el
  campo correspondiente (`usageStats`/`vehicle`/conexiones mutuas) no viene —
  nunca rellenan con ceros ni ocultan a medias.
- **`components/profile/profile-actions-menu.tsx` (nuevo, MOVO-175)**: reusa el
  patrón exacto de `MenuView` de `sender-actions-bar.tsx` (MOVO-29) para
  "Reportar"/"Bloquear", modal de motivo con las 5 opciones de `ReportReason`
  (`@movo/shared`, nuevo) + detalle opcional, y `Alert.alert` nativo como último
  paso de la confirmación de bloqueo (mismo criterio que la baja de cuenta,
  MOVO-136). Las mutaciones (`use-moderation.ts`) pegan contra endpoints que
  todavía no existen (MOVO-175) — quedan listas, van a fallar hasta que esa issue
  aterrice.
- **`TextField` ganó soporte de `multiline`** (antes solo una línea) para la bio
  (MOVO-171) — sin componente nuevo, alcanzaba con no aplicar el centrado
  vertical de una sola línea cuando `multiline` está presente.
- **Bio y ficha de vehículo en `app/(app)/profile/edit.tsx`**: bio con el mismo
  patrón de guardado-al-`onBlur` que nombre/apellido (MOVO-171); fila navegable
  "Ficha de vehículo" (solo para `UserRole.CARRIER`) hacia `app/(app)/
  vehicle-info.tsx` (nuevo, MOVO-172) — formulario atómico con botón Guardar (a
  diferencia de `edit.tsx`, las 4 piezas del vehículo solo tienen sentido juntas).
- **Excluido a propósito: CTA "Mensajear a {nombre}"** del prototipo. Ya existe
  MOVO-26 en el backlog para chat, pero su propio AC dice que no funciona "sin una
  transacción activa en común" — el prototipo lo ofrecía desde cualquier perfil,
  contradiciendo ese alcance ya definido. No se agregó el botón.
- **`shared/movo-shared`**: todos los campos nuevos son opcionales/nullable con un
  comentario `// Pendiente: issue N` — ningún consumidor existente de
  `PublicProfile`/`PrivateProfile`/`ReputationBreakdown` se rompió.

Tests nuevos: `reputation-card`, `usage-stats-grid`, `vehicle-card`,
`verification-chips`, `mutual-connections-row`, `profile-actions-menu`,
`profile-detail-screen`, `vehicle-info-screen` (todos `.test.tsx`), más casos
agregados a `edit-profile-screen.test.tsx` (bio, fila de vehículo),
`offers-screen.test.tsx`/`shipment-detail-screen.test.tsx`/
`transport-detail-screen.test.tsx` (navegación a la pantalla nueva en vez de abrir
la sheet vieja). 95/95 suites, 681/681 tests. `tsc --noEmit` limpio (los 4 errores
de rutas tipadas nuevas eran caché de `.expo/types/router.d.ts`, gitignoreado —
se regeneran al levantar el dev server, verificado corriendo `expo start`
brevemente).

Pendiente / fuera de alcance: las 6 issues de backend (MOVO-170 a MOVO-175) en sí,
cada una en su propia rama; pantalla "Ver todas las calificaciones" paginada (el
link se omitió del todo en vez de dejarlo inerte, depende del endpoint paginado de
MOVO-170); no probado en device.

### MOVO-154 (rediseño post-feedback) — reputación y comentarios integrados a "Tu actividad" en el perfil propio

Feedback directo del usuario sobre la implementación original de MOVO-154 en el
perfil PROPIO (`app/(app)/(tabs)/profile.tsx`, distinto del perfil público de
MOVO-176): la sección quedaba "espantosa", sin integrar a la interfaz, con los
comentarios como una lista apilada con separadores que "va a crecer infinitamente"
a medida que lleguen calificaciones. Iterado primero como mockups en un canvas de
Claude Design (2 estados + la pantalla de destino) para validar el layout antes de
tocar código.

- **`ProfileStatsRow` + `ReputationDetail` (MOVO-154 original) borrados y
  reemplazados por `components/profile/profile-activity-card.tsx`**: una sola
  `GradientBorderCard` — antes eran dos cards "chrome" apiladas y visualmente
  desconectadas. Adentro: las 3 mini-cards de "Tu actividad" sin cambios, un
  divisor, y la reputación (toggle de rol si `transactionCounts.asSender>0` y
  `asCarrier>0` — mismo criterio que `ReputationCard` de MOVO-176, no el
  desglose siempre-visible de las 2 filas que tenía la versión vieja) + score
  grande y estrellas. Ninguno de los dos componentes viejos se usaba fuera de
  esta pantalla, así que el reemplazo no tocó ningún otro consumidor.
- **Comentarios: carrusel horizontal con peek (no una lista vertical)**: hasta
  10 `ReputationCommentCard` (nuevo, `components/profile/`, reusado también en
  la pantalla de destino) con el texto truncado a 3 líneas, más `dots` de
  paginación calculados en `onMomentumScrollEnd` (mismo patrón de índice por
  `contentOffset.x` que `PhotoViewerModal`, MOVO-127). El límite real contra
  "crece infinito" no es visual únicamente: `recentRatingComments` ya viene
  acotado a 10 desde el backend (MOVO-152) y el resto vive en una pantalla
  aparte, no en scroll infinito del perfil.
- **`app/(app)/profile/ratings.tsx` (nuevo)**: destino de "Ver todas" — link
  lime chico con chevron, mismo lenguaje que el resto de la app, sin el botón
  ancho "Ver todas las calificaciones (N)" que probó primero el mockup (el
  usuario pidió sacarlo por redundante: dos CTAs para la misma acción en la
  misma card). Reusa `usePublicProfile(myId)` con la MISMA query key que ya
  pobló `profile.tsx` — TanStack Query dedupea, cero requests de más. Sin
  toggle de rol acá (a diferencia del mockup): `recentRatingComments` no viene
  separado por rol en `PublicProfile` (es una lista global), así que un filtro
  ahí sería un falso affordance sobre un dato que no existe.
- Esto deja parcialmente resuelto el pendiente de MOVO-176 ("pantalla 'Ver
  todas las calificaciones' paginada, se omitió del todo") — existe la
  pantalla, pero sigue mostrando como mucho los mismos 10 que ya trae
  `PublicProfile`, no pagina de verdad hasta que el backend lo haga
  (MOVO-170). **Sigue siendo solo del perfil propio** (`usePublicProfile(myId)`
  hardcodeado) — el `app/(app)/profile/[id]/reviews.tsx` genérico que pedía el
  alcance original de MOVO-176 (para el perfil de CUALQUIER usuario, no solo el
  propio) nunca se construyó, ni siquiera oculto: no hay backend paginado real
  (confirmado, `GET /internal/users/:id/ratings/recent` en `svc-shipments` solo
  acepta `limit`, sin `page`/`cursor`) ni ningún link roto en su lugar. Pendiente
  real cuando MOVO-170 exponga paginación de verdad.

Tests: `profile-activity-card.test.tsx`, `reputation-comment-card.test.tsx`,
`profile-ratings-screen.test.tsx` (nuevos), `reputation-detail.test.tsx`
borrado, casos actualizados en `profile.test.tsx` (testIDs nuevos
`profile-activity-card`/`profile-activity-card-reputation`, más un caso para
"Ver todas"). 97/97 suites, 697/697 tests. `tsc --noEmit` limpio.

Pendiente / fuera de alcance: no probado en device (el carrusel se valida por
`onMomentumScrollEnd` en test, no por gesto real); paginación real de
`ratings.tsx` depende de MOVO-170.

### MOVO-15 (rediseño post-feedback) — banner de licencia como progreso "Perfil verificado X/2"

Feedback directo del usuario sobre `ProfileLicenseStatusBanner` (perfil propio,
CARRIER): "no me gusta lo que tenemos", con una referencia visual concreta —
card neutra con título "Perfil verificado", fracción de progreso, barra de dos
segmentos, texto y un CTA primario lime + "Después" secundario.

- **Se sacó el ícono y el tono warning/danger/neutral por estado**
  (`kyc-status-ui.ts` ya no se usa acá) — los 5 estados no-aprobados
  (`NOT_STARTED`/`PENDING`/`MANUAL_REVIEW`/`REJECTED`/`EXPIRED`) comparten
  ahora la misma card neutra (`border-border`/`bg-bg-sub`), solo cambia el
  texto y la label del CTA. `kyc-status-ui.ts` lo siguen usando el banner de
  identidad de `home.tsx`, `kyc.tsx` y el badge de perfil — no se tocó nada de
  eso.
- **Progreso fijo `1/2`**: cuando este banner se muestra, la identidad ya está
  aprobada por construcción (`roles` solo gana `CARRIER` al cerrar el
  onboarding en `profile-photo.tsx`, que exige KYC de identidad `approved`) —
  no hay ningún caso real de `0/2` que contemplar, así que no hace falta leer
  `kycStatus` acá, solo `licenseKycStatus`.
- **"Después" oculta la card con estado local (`useState`), sin persistencia**
  — decisión explícita del usuario: es un recordatorio de baja fricción, no un
  dismiss permanente. Vuelve a aparecer al reentrar a la pantalla de Perfil.

Tests: `profile-license-status-banner.test.tsx` (nuevo). 98/98 suites,
703/703 tests. `tsc --noEmit` limpio.

Pendiente / fuera de alcance: no probado en device.

### MOVO-149 — Detalle del envío disponible y creación de la oferta (`movo-mobile`)

Frontend de MOVO-23: el transportista abre un envío disponible y oferta un precio neto a cobrar, o retira una oferta activa previa. Bloqueado por MOVO-143 (backend `POST /shipments/:id/offers` y retiro) y apoyado sobre la pantalla de detalle `app/(app)/transport/[id].tsx` (MOVO-166).

- **Hoja de creación de oferta (`components/transport/create-offer-sheet.tsx`)**:
  - Prellenado del monto neto que el transportista quiere cobrar a partir del `suggestedPriceArs` del envío (editable) y fecha del viaje con la fecha de retiro.
  - Lo que se envía al servidor es el neto (`priceOfferedArs`), el backend calcula y persiste el bruto con su comisión (AC2/AC3 de la US). Desglose devuelto por la API (`priceNetArs`, `commissionAmountArs`, `priceOffered`) mostrado en pantalla de éxito sin recalcular comisiones en el cliente.
  - Validación de monto: soporte para coma `,` y punto `.`, límite estricto de hasta 2 posiciones decimales desde el ingreso, y borde rojo (`border-danger-500`) con icono X (`#E5484D`) y mensaje *"Ingresá un monto válido"* ante entradas no numéricas, múltiples comas o `<= 0`.
  - Mapeo de errores de negocio vía `src/lib/error-messages.ts`: 409 (`SHIPMENT_NOT_AVAILABLE_FOR_OFFER`), 409 (`OFFER_DUPLICATE_ACTIVE`), 422 (`OFFER_DATE_OUT_OF_RANGE`) y 403 (`CARRIER_NOT_VERIFIED`, falta KYC de identidad con CTA directo a `/kyc`).
- **Integración en detalle de transportista (`app/(app)/transport/[id].tsx`)**:
  - Detección de oferta activa vía `useMyOffers({ status: OfferStatus.PENDING })`: si ya existe, muestra la card *"Tu oferta activa"* con monto, fecha y mensaje enviado, y reemplaza la acción por *"Retirar oferta"* con confirmación modal (`Alert.alert`).
- **Listado y confirmación (`app/(app)/(tabs)/transport.tsx`)**:
  - Al ofertar exitosamente, navega al listado con `offerCreated=1` mostrando un `SuccessBanner`.
  - Actualización optimista de cache en `useCreateOffer` y `useWithdrawOffer`: marca inmediatamente `hasMyOffer: true/false` sobre la query `["shipments", "available"]`, reflejando el badge *"Ya ofertaste"* en la card sin recargar a mano.
- **Cliente de ofertas y hooks**: `src/api/offers-client.ts` (`createOffer`, `withdrawOffer`, `listMyOffers`) y `src/hooks/use-offers.ts` (`useCreateOffer`, `useWithdrawOffer`, `useMyOffers`).

Tests nuevos y actualizados: `test/create-offer-sheet.test.tsx` (apertura con prellenado, envío exitoso, desglose de respuesta, errores 409/422/403 KYC, validación con icono X y límite de 2 decimales), `test/transport-detail-screen.test.tsx` (card de oferta activa previa y flujo de retiro con confirmación), `test/transport-screen.test.tsx` (banner de éxito y actualización de badge), `test/offers-client.test.ts`. 87/87 suites pasadas, 643/643 tests en `movo-mobile`. `tsc --noEmit` limpio.

### MOVO-163 — Feed de paquetes compatibles con el viaje declarado (`movo-mobile`)

Extiende el tab Transportar (MOVO-148) con un filtro por viaje declarado, sobre el
matching geométrico de MOVO-161 (`GET /trips/:id/matches`, ya Done). **Corrección
sobre el ticket original**: el path `app/(app)/carrier/feed.tsx` que mencionaba nunca
existió — el feed real a extender es `app/(app)/(tabs)/transport.tsx` (MOVO-148/162).

- **`transport.tsx` pasa a tener dos modos según `?tripId=`** (desde "Mis viajes"):
  sin `tripId`, exactamente el comportamiento de MOVO-148 (`useAvailableShipments`,
  GPS/radio); con `tripId`, fuente `useTripMatches` nueva (`use-trips.ts`, mismo
  patrón `useInfiniteQuery` que su par), sin selector de radio ni cascada de
  origen/GPS — decisión de alcance acordada con el usuario, el AC no pedía un
  selector de radio para este modo. Header propio ("Filtrado por viaje: X → Y · Ver
  todos") reemplaza la fila de zona/radio; el resto (skeleton, gating KYC, error,
  `AvailableShipmentCard`, paginación, pull-to-refresh) se reusa sin tocar.
- **`useTransportOrigin` ganó un parámetro `enabled`**: sin esto, entrar al feed
  filtrado por viaje disparaba igual el pedido de permiso de GPS (el hook llamaba a
  `resolveCurrentLocation()` en un efecto sin condición) — el modo viaje no depende en
  absoluto de la ubicación del usuario.
- **`TripCard` (`components/trips/`) gana un `onPress`**: toda la card es pressable
  (abre el feed filtrado), editar/eliminar quedan como `Pressable`s anidados sin
  bubbling — mismo criterio que `ContactRow` (MOVO-139).
- **Reparto de tipos**: `TripMatchesParams`/`TripMatchesResponse` se declararon como
  `type` (no `interface`) en `trips-client.ts` — un `interface` sin index signature no
  es asignable al parámetro `Record<string, ...>` de `httpClient.get`, mismo gotcha
  que ya evita el resto de los métodos del archivo con tipos anónimos/`type`.

**Extensión de alcance acordada con el usuario durante el refinamiento (AC6/AC7 del
ticket, no en la redacción original)**: comportamiento "tipo Uber" — avisar de
paquetes compatibles con un viaje activo sin que el transportista tenga que abrir el
feed a mano. AC6 pasó por varias rondas de feedback viéndolo corrido en simulador
antes de asentarse; acá solo el estado final (el historial completo de iteraciones
vive en el PR, no acá).

- **AC6, foreground (100% mobile)**: `use-active-trip-match-alert.ts` (nuevo) vigila
  el primer viaje `active` de `useMyTrips()` con un polling propio (`AppState` +
  `setInterval`, no `refetchInterval` de React Query — el repo no tiene
  `focusManager` de RN configurado), pausado en background y con un refetch
  inmediato al volver a foreground. Expone **todos** los matches pendientes
  (`hasMyOffer: false`) del viaje vigilado, no uno solo (`TripMatchAlert.shipments:
  AvailableShipment[]`) — vuelve a alertar ya en la primera respuesta si hay algo
  pendiente (a propósito: no siembra en silencio), y tras un `dismiss()` el aviso
  completo queda pospuesto 5 min (un solo timestamp por viaje, no por envío) antes de
  poder reaparecer — tanto por ese snooze como por relanzar la app (el snooze vive en
  memoria, se resetea solo). Un envío deja de listarse cuando `hasMyOffer` pasa a
  `true` o deja de venir en la respuesta. **Delay de arranque de 10s** (feedback:
  "que no sea tan agresivo"): el primer aviso de cada sesión no puede mostrarse hasta
  que pasen `TRIP_MATCH_STARTUP_DELAY_MS` desde que se monta el hook (una vez por
  apertura de la app, no reinicia con cambios de viaje activo) — no retrasa el
  polling en sí ni el snooze tras un descarte.
- **`TripMatchAlertBanner`** (nuevo, `components/trips/`) es el primer overlay global
  del repo — a diferencia de `SuccessBanner`/`ErrorBanner` (embebidos en una
  pantalla), tiene que verse sin importar dónde esté el usuario: montado como
  hermano superpuesto del `<Stack>` en `app/(app)/_layout.tsx`, dentro de un `Modal`
  transparente + `useSheetAnimation` (mismo patrón que `ReceiverActionsBar`,
  MOVO-131) con un backdrop propio que blurrea y oscurece toda la pantalla de atrás
  — una v1 sin `Modal` (un `View` absoluto sin backdrop) dejaba el contenido de la
  pantalla de atrás sangrando alrededor de la card, muy amontonado. Con más de un
  match pendiente, se recorren con un carrusel horizontal swipeable (mismo patrón de
  `FlatList` paginado que `PhotoViewerModal`, MOVO-127 — `pagingEnabled` +
  `getItemLayout` + `onMomentumScrollEnd`, contador "N/M"), reusando
  `AvailableShipmentCard` tal cual (AC3) en vez de duplicar esa UI. Sin botones
  "Aceptar"/"Rechazar" (una versión intermedia los tuvo y se sacaron): decidir un
  envío sigue siendo, como en el resto de la app, entrar a su detalle y ofertar ahí
  (MOVO-149) — el botón "Ver envío" navega ahí mismo, solo hace más obvia la acción
  de tocar la card. Se oculta (sin descartar el `alert`) mientras se está viendo el
  detalle de un envío (`/transport/:id`, vía `usePathname()`) — reaparece solo al
  volver a cualquier otra pantalla, sin re-consultar el backend.
- **`AvailableShipmentCard` ganó dos props, `bare` e `interactive`** (ambos default
  igual al comportamiento previo, sin tocar su uso en `transport.tsx`/AC9 de
  MOVO-148): `bare` saca su propio borde/fondo (dentro del aviso se leía como una
  "card dentro de otra card", feedback del usuario, "la card de adentro se ve
  rara" — un separador `border-t` entre el header y el carrusel cumple ese rol una
  sola vez); `interactive={false}` hace que tocarla no navegue a ningún lado —
  pedido explícito del usuario, el detalle solo se ve apretando "Ver envío"
  (tocar la card competía con el gesto de swipe del carrusel). "Ver envío" lleva el
  mismo efecto de press que el resto de los botones "principales" del repo
  (`PrimaryButton`, `ReceiverActionsBar`): `active:opacity-80` +
  `Haptics.impactAsync(ImpactFeedbackStyle.Light)`.
- **AC7, background (deep-link mobile, contrato acordado con `MOVO-179`)**:
  `use-push-notifications.ts` generaliza `isShipmentNotificationData`/
  `NAVIGABLE_NOTIFICATION_TYPES` (que asumían que todo tipo navegable tenía
  `shipmentId` y navegaba a `/shipments/:id`) a un `resolveNotificationRoute(data)`
  por tipo, sumando `trip_match` → abre el feed filtrado por `tripId`. El mobile se
  programó contra el payload ya acordado (`{ type: "trip_match", tripId, shipmentId }`)
  sin esperar el merge de `MOVO-179` — mismo criterio que MOVO-108 permitió con
  MOVO-106. `shipmentId` viaja en el payload pero no se usa todavía (no hay forma de
  resaltar una card puntual del feed) — simplificación aceptada, no alcance no pedido.
- **`MOVO-179`** (`[svc-shipments] Push notification al publicarse un envío
  compatible con un viaje declarado`) se creó como sub-issue nuevo bajo MOVO-18,
  bloqueante de MOVO-163 — el disparo real del backend (detectar el match al
  transicionar un envío a `published` y notificar) queda pendiente ahí, no es parte de
  este ticket mobile.
- Simplificaciones aceptadas: con más de un viaje `active` simultáneo, la alerta de
  AC6 solo vigila el primero que devuelve `useMyTrips()` — sin selector de "cuál
  viaje". `?autoOffer=1` en `transport/[id].tsx` (abrir `CreateOfferSheet` sola al
  llegar) se agregó y se revirtió en el camino — quedó sin caller una vez sacados los
  botones Aceptar/Rechazar del aviso, no tenía sentido dejarlo como código muerto.

Tests: `test/use-active-trip-match-alert.test.ts` (alerta ya en la primera
respuesta, excluye `hasMyOffer: true`, desaparece si deja de estar pendiente,
`dismiss()`/snooze de 5 min, reaparece al "relanzar" — hook remontado de cero —,
reset del snooze al cambiar de viaje activo, pausa/resume con `AppState`),
`test/trip-match-alert-banner.test.tsx` (render condicional, singular/plural +
contador N/M, carrusel con una `AvailableShipmentCard` por match, X/backdrop
descartan, oculto mientras `pathname` es `/transport/:id`), casos nuevos en
`test/transport-screen.test.tsx` (modo filtrado por viaje completo),
`test/my-trips-screen.test.tsx` (tap de card navega, editar no dispara también la
navegación), `test/use-push-notifications.test.tsx` (`trip_match` con y sin
`tripId`, cold start), y del carrusel/puntos de página en el propio
`trip-match-alert-banner.test.tsx`, y un caso nuevo en
`available-shipment-card.test.tsx` (`interactive={false}` no navega). 89/89 suites,
674/674 tests en `movo-mobile`. `tsc --noEmit`
limpio (el ruido preexistente de `TRIP_NOT_ACTIVE` en `error-messages.ts` era un
`dist/` desactualizado de `@movo/shared` sin rebuildear — corregido con `npm run
build` ahí, no es parte del código de este ticket).

Pendiente / fuera de alcance: **DoD de prueba manual sin correr todavía** (un viaje
con matches y uno sin matches, el aviso de AC6 apareciendo en otra pantalla, el
deep-link de AC7 con un payload mockeado) — mismo estado que quedó documentado en
MOVO-148/166 ("no probado en device"), pendiente de una pasada en simulador/dispositivo
contra `svc-shipments` real con datos sembrados a mano (sin script de seed en el
repo). AC7 no puede probarse de punta a punta hasta que `MOVO-179` exista. Cobertura
de `useTripMatches` baja en el reporte (el módulo se mockea entero en los tests de
pantalla) — mismo patrón ya aceptado para `useAvailableShipments`/`useMyShipments`,
ninguna de esas hooks tiene tampoco un test dedicado; evaluado con el usuario y
descartado sumar uno para no romper la convención existente por una cobertura
incidental.

### MOVO-193 (fase 1) — Home operativo: envíos activos por rol y "Requiere tu atención"

Frontend de `MOVO-191`, implementado contra un mock de `MOVO-192` (backend Todo, se
dejó comentario con el contrato propuesto en Linear). `home.tsx` suma, sobre un
prototipo de Claude Design: `RoleSection`/`ActiveShipmentCard` ("Estoy enviando"/"Voy
a recibir", `use-active-shipments.ts` + `ActiveShipmentSummary` en
`shipments-client.ts`) y `AttentionSection` ("Requiere tu atención",
`use-attention-tasks.ts`, derivado 100% de `GET /shipments/mine` sin fabricar datos).

- **Sin estado "llegando"/ETA de proximidad** (el prototipo lo tenía) — requiere
  tracking en vivo (MOVO-203/MOVO-11), fuera del contrato de MOVO-192.
- **"Estoy transportando" queda para una fase 2** de esta misma US: layout distinto
  (card de viaje agregado, no una card por envío — ver prototipo "Viaje del
  transportista"), depende de MOVO-206.
- **"Requiere tu atención" solo cubre dos casos reales** (receptor con envío
  `awaiting_receiver_confirmation`, emisor con `rejected_by_receiver`) — "ofertas
  nuevas" y "calificaciones pendientes" quedaron afuera por falta de backend
  (N+1 el primero, sin endpoint el segundo — se abrió `MOVO-222` para éste).
- Los CTA de la matriz del AC5 (`activeShipmentCta` en `active-shipment-format.ts`)
  muestran un aviso "Muy pronto" en vez de navegar: `MOVO-159`/`MOVO-160` (pantallas
  de handshake) siguen en Todo, mismo criterio que MOVO-183.

Tests nuevos: `active-shipment-format.test.ts`, `active-shipment-card.test.tsx`,
`role-section.test.tsx`, `attention-section.test.tsx`, `use-attention-tasks.test.ts`,
casos agregados a `home.test.tsx`. 108/108 suites, 813/813 tests. `tsc --noEmit`
limpio.

Pendiente / fuera de alcance: fase 2 (transportista); `MOVO-222`; no probado en
device; sin mock local en runtime para desarrollar contra la app corriendo de punta a
punta mientras `MOVO-192` no exista (solo mockeado en tests).

**Ajuste de fidelidad visual (mismo día, pedido explícito del usuario: "quiero que la
UI quede exactamente igual" al prototipo).** `active-shipment-card.tsx` rehecho como
réplica 1:1 de la estructura de la live card del `.dc.html` (antes era una versión
simplificada con los tokens genéricos del repo): encabezado con precio en
`font-mono-semibold` + contraparte, pill de estado, **stepper de 4 pasos fijos**
(Retiro/En camino/Llegando/Entrega, iconos `MapPin`/`Route`/`Package`/`Flag` de
`lucide-react-native`, ya usados en otras pantallas) y franja de retiro/entrega en dos
columnas.

- **Solo 2 skins, no las 4 del prototipo**: "chrome"/"titanio"/"lime"/"ink" eran una
  exploración de tonos del propio diseño, no estados de negocio — se usa "chrome" (el
  default del prototipo) para `assigned`/`in_transit` y "papel" (`proximo` en el
  prototipo) para `assigned_unfunded`. Colores fuera de la escala de tokens del repo
  (los del `skin()` del prototipo, ej. `rgba(10,10,11,0.14)`) quedan como constantes
  locales del componente (`CHROME`), documentado en el comentario del archivo.
- **El stepper nunca marca "Llegando" como paso actual** (`activeShipmentStepIndex`,
  `active-shipment-format.ts`): sin tracking en vivo (MOVO-203/MOVO-11) no hay señal
  de proximidad — `in_transit` avanza solo hasta "En camino".
- **`activeShipmentFooterText` nueva**: la frase de la fila inferior (junto al CTA
  cuando existe) se genera con datos reales (rol, nombre de la contraparte, estado),
  nunca un horario/ETA inventado.

Tests: casos nuevos en `active-shipment-format.test.ts`
(`activeShipmentFooterText`/`activeShipmentStepIndex`); `active-shipment-card.test.tsx`
sin cambios de aserciones (sigue verificando contraparte/estado/CTA/badges, ahora
sobre el layout nuevo). 108/108 suites, 817/817 tests. `tsc --noEmit` limpio.

**Segundo ajuste (mismo día, feedback del usuario): el precio como headline "no
sirve".** El primer intento de reemplazar el `#MOVO-4821` mockeado había usado el
precio acordado (`agreedPriceArs`) como headline mono — el usuario lo rechazó y
pidió volver a algo tipo código/ID. `activeShipmentDisplayCode` (nueva,
`active-shipment-format.ts`) deriva un `#MOVO-XXXXX` determinístico de los últimos 5
caracteres alfanuméricos del `id` real del envío (UUID) — visualmente igual al mock,
sin inventar un correlativo que el backend no persiste ni mostrar precio en el lugar
del código. Solo para mostrar: nunca se usa para identificar el envío contra el
backend, eso sigue siendo `shipment.id` completo.

Tests: `activeShipmentDisplayCode` en `active-shipment-format.test.ts`
(determinístico, dos ids distintos dan códigos distintos). 108/108 suites, 820/820
tests. `tsc --noEmit` limpio.

**Galería de dev del home operativo (mismo día, pedido del usuario)**: sin MOVO-192
(backend) es imposible llegar a la mayoría de estos estados a mano. `app/
dev-home-operativo.tsx` → `components/dev/HomeOperativoGalleryScreen.tsx` (mismo
patrón que `/dev-tokens`/`/dev-connection`, sin link desde la app — se navega
escribiendo la URL en el dev client), fixtures en `src/dev/home-operativo-fixtures.ts`.

- **Reusa los componentes reales** (`RoleSection`, `HomeSendCta`,
  `AttentionTaskList`), no los reimplementa — cero riesgo de que la galería se
  desincronice del home real.
- **`AttentionSection` se partió en dos** (`AttentionTaskList`, presentacional puro +
  `AttentionSection`, wrapper que llama a `useAttentionTasks()`): la galería necesitaba
  pasarle tareas fixture sin pasar por el hook real (que pega contra
  `GET /shipments/mine`).
- **Un fixture por cada combinación relevante del AC5** (assigned_unfunded/assigned/
  in_transit × "Hoy"/"Ventana vencida"), no un solo ejemplo feliz — toggle "Con
  datos"/"Sin envíos activos" para ver también el caso vacío (AC2/AC9).
- **`RecentShipmentsSection`/`ViewAllShipmentsLink` (MOVO-83/113) no se replican**: son
  hook-driven sin forma de inyectarles fixtures y no son parte de lo que construyó
  esta US — nota explícita en la pantalla en vez de fingir datos o dejar un error de
  red silencioso.

Tests: `home-operativo-gallery-screen.test.tsx` (con datos, sin datos, CTA visible) —
primer test de un screen de `components/dev/` en el repo (los otros dos no tenían).
109/109 suites, 823/823 tests. `tsc --noEmit` limpio.

**Fixes de fidelidad visual encontrados con la galería (mismo día, feedback del
usuario mirando `/dev-home-operativo` en device):**

- **Código del encabezado no era numérico**: `activeShipmentDisplayCode` sacaba los
  últimos 5 caracteres alfanuméricos del `id` (podían salir letras, ej. `#MOVO-EDHOY`
  con un fixture sin dígitos) — el mock siempre usa `#MOVO-4821` numérico. Ahora saca
  solo dígitos (`id.replace(/\D/g, "")`) y rellena con ceros a la izquierda si el
  `id` no tiene 5. Los fixtures de la galería (`home-operativo-fixtures.ts`)
  ganaron un sufijo numérico en el `id` — sin dígitos, todos mostraban el mismo
  `#MOVO-00000`.
- **La card metálica (`assigned`/`in_transit`) no se veía elevada**: la sombra estaba
  declarada pero `GradientBorderCard` no tenía ningún `backgroundColor` propio (solo
  el gradiente) — en iOS, una vista sin fondo opaco no calcula sombra. Se agregó
  `backgroundColor` explícito (cubierto por el gradiente, invisible) al mismo style
  que ya traía la sombra.
- **La línea del stepper se superponía a los íconos**: la barra conectora vivía
  DENTRO de la columna del paso siguiente con un offset negativo (`left:-50%`, truco
  de CSS del mock) — en React Native el orden de pintado entre hermanos es por
  posición en el árbol, no por capas de "elementos posicionados" como en CSS, así que
  la barra de la columna N+1 pintaba ENCIMA del nodo de la columna N en vez de quedar
  detrás. Reestructurado para que nodo y barra sean hermanos directos en flujo normal
  (`Fragment` alternando `<bar flex:1>`/`<nodo ancho fijo>`), sin overlap posible
  estructuralmente, sin importar orden de pintado.
- **Retiro/Entrega no se veían alineados**: la fila usaba `items-end` (alinear por
  abajo) — como "Entrega" tiene una línea menos que "Retiro" (sin dato de horario de
  entrega en el contrato de MOVO-192, que solo trae ventana de retiro), alinear por
  abajo dejaba el domicilio de "Entrega" pegado contra la fila de horario de
  "Retiro" en vez de contra su propio eyebrow. Cambiado a `items-start`.

Tests: sin cambios de aserciones (los tests ya verificaban contenido, no posición
exacta) — `active-shipment-format.test.ts` sigue cubriendo `activeShipmentDisplayCode`
con el mismo caso (el UUID de ejemplo ya solo tenía dígitos coincidentes en el
sufijo). 109/109 suites, 823/823 tests. `tsc --noEmit` limpio.

**Rediseño de "Requiere tu atención" (mismo día, feedback del usuario mirando la
sección real): sin ícono/formato de card y sin acción inline.** `AttentionTaskList`
(`attention-section.tsx`) suma ícono en círculo por tipo de tarea (`Inbox`/`XCircle`
de lucide, mismo lenguaje que `HomeSendCta`) y separa `onPress` (navega al detalle,
toda la card salvo los botones) de la acción de cada botón — la tarea de
confirmación (`awaiting_receiver_confirmation`) gana botones reales
"Rechazar"/"Aceptar" que resuelven la acción sin salir de Inicio. El título usa el
nombre real del emisor (`usePublicProfiles(senderId)`, "Julia te quiere enviar un
paquete") en vez del genérico "Tenés un envío para confirmar" (fallback mientras el
perfil no cargó). `receiverConfirmationDeadlineShortLabel` nueva en
`shipment-format.ts` ("vence en N h") para el `meta` denso de la card. La tarea de
`rejected_by_receiver` sigue con un solo botón ("Ver envío"), sin cambios de
comportamiento.

**Segunda vuelta, mismo día (feedback explícito del usuario): "para el aceptar o
rechazar deberíamos usar el sheet específico que se diseñó para esa función, que se
usa desde la página de detalle"** — la primera versión resolvía la confirmación con
un `Alert.alert` genérico; se descartó por completo a favor de reusar el sheet real.

- **`ShipmentConfirmationSheets` nuevo** (`components/shipments/
  shipment-confirmation-sheets.tsx`), extraído 1:1 de `ReceiverActionsBar`
  (MOVO-131/154): los tres modales (confirmar aceptación, éxito a pantalla completa,
  motivos de rechazo) y sus animaciones, sin trigger propio — expone
  `openAccept`/`openReject` vía `ref` (`ShipmentConfirmationSheetsHandle`). Las
  mutaciones (`useAcceptShipment`/`useRejectShipment`) viajan como props en vez de
  llamarse adentro: el caller es dueño de un solo `isPending` para deshabilitar sus
  propios botones, y el error resuelto se reporta por `onError` en vez de que el
  componente pinte su propio banner (cada contexto decide dónde mostrarlo).
  `ReceiverActionsBar` quedó reducido a sus botones/deadline/`ErrorBanner` propios +
  un `ref` a este componente — mismo comportamiento exacto, mismos testIDs,
  `receiver-actions-bar.test.tsx` sigue pasando sin tocarse.
- **`AttentionConfirmCard` nuevo** (`components/home/attention-confirm-card.tsx`):
  la card de la tarea de confirmación en Inicio, con sus propias instancias de
  `useAcceptShipment`/`useRejectShipment` y un `ShipmentConfirmationSheets` propio —
  tocar Rechazar/Aceptar abre el sheet real (mismo look que el detalle), tocar el
  resto de la card navega ahí. `AttentionTask` pasó a discriminated union
  (`AttentionInfoTask | AttentionConfirmTask`, `use-attention-tasks.ts`): la tarea de
  confirmación ya no lleva `onPrimary`/`onSecondary` (el hook dejó de resolver la
  mutación, eso es responsabilidad de la card), solo los datos crudos
  (`shipmentId`, `senderFirstName`, `title`, `meta`, `onPress`) que la card necesita.
- **Galería de dev** (`home-operativo-fixtures.ts`) actualizada al nuevo shape;
  necesitó mockear `useAcceptShipment`/`useRejectShipment` en su test porque
  `AttentionConfirmCard` ahora usa mutaciones reales de TanStack Query (la galería
  vive bajo el `_layout` real con `QueryClientProvider` en la app, pero no en el
  render aislado del test).

Tests actualizados: `use-attention-tasks.test.ts`, `attention-section.test.tsx`,
`home.test.tsx`, `home-operativo-gallery-screen.test.tsx`;
`receiver-actions-bar.test.tsx` sin cambios (verificado que sigue pasando tal cual
tras la extracción). 109/109 suites, 835/835 tests. `tsc --noEmit` limpio.

### MOVO-195 — Par de claves en el dispositivo: generación, SecureStore y firma del nonce (`movo-mobile`)

Primer código de criptografía asimétrica del lado mobile — cierra el hueco que
`MOVO-157` (`svc-users`, registro de clave pública) y `MOVO-158` (`svc-shipments`,
validación de firma/GPS) habían dejado sin cubrir: ninguno de los dos implementaba
quién genera el par de claves ni quién firma. Bloqueaba a `MOVO-159`/`MOVO-160`.

- **Sigue ADR-018 tal cual, no reabre el algoritmo**: el propio ticket dejaba el
  algoritmo "a definir, recomendado Ed25519" (AC3), pero eso ya estaba resuelto al
  implementarse `MOVO-158` — ECDSA P-256/SHA-256, clave pública en formato `raw` sin
  comprimir (65 bytes), firma IEEE P1363 (raw r‖s, 64 bytes). Usar Ed25519 habría
  hecho que el backend rechazara toda firma con 422.
- **`@noble/curves` (`@noble/curves/nist.js`, export `p256`)** en vez de
  `react-native-quick-crypto` o una clave no-exportable en Keychain/Keystore nativo
  (las tres opciones evaluadas con el usuario) — JS puro, sin módulo nativo, sin dev
  client/rebuild. `p256.sign(msg, priv)` con sus defaults (`prehash: true`,
  `format: "compact"`) ya hashea con SHA-256 y devuelve directo los 64 bytes r‖s —
  no hace falta hashear a mano ni reencodear nada para que calce con
  `webcrypto.subtle.verify` del backend. Verificado con un test que reproduce
  exactamente esa llamada (`test/signing.test.ts`, corre en Jest/Node vía
  `require("node:crypto").webcrypto`) — la forma más fuerte de probar compatibilidad
  byte a byte sin levantar `svc-shipments` real.
- **`src/crypto/keypair.ts`/`signing.ts`/`bytes.ts` (nuevos)**: `getOrCreateDeviceKeyPair()`
  mismo patrón "generar una vez, persistir en `expo-secure-store`, reusar" que
  `getOrCreateDeviceId()` (MOVO-107) — cubre AC5 (dispositivo nuevo) y AC6 (clave
  perdida por reinstalación) con el mismo camino, sin distinguir los dos casos: si no
  hay nada persistido, se genera. Los 32 bytes de la privada salen de
  `Crypto.getRandomBytesAsync` (`expo-crypto`, ya instalado) en vez de
  `p256.utils.randomSecretKey()` directo — mismo motivo que ya documentó MOVO-107
  para el `deviceId` (evita depender de que `globalThis.crypto.getRandomValues` esté
  poblado en Hermes). `bytes.ts` usa `atob`/`btoa` (ya usados en `src/lib/jwt.ts`) en
  vez de sumar un polyfill de `Buffer` — el repo no tenía ninguno instalado.
- **`SECURE_STORE_KEYS.handshakeDevicePrivateKey` sobrevive a `clearSession()`/logout**,
  mismo criterio que `pushDeviceId`: identifica al dispositivo, no a la sesión — si
  otra cuenta loguea en el mismo teléfono, reusa la misma clave física y registra su
  propia pública en su propio primer login.
- **AC5 respondido sin ticket de backend nuevo**: "verificar que el modelo de MOVO-157
  soporta múltiples claves por dispositivo/usuario" — no lo soporta, a propósito
  (`MOVO-157` ya excluyó explícitamente multi-dispositivo del alcance del TFG). Login
  en un dispositivo nuevo simplemente rota la clave pública vigente vía el mismo
  `POST /users/me/device-key` — el dispositivo viejo queda con una firma que el
  backend ya no puede validar, comportamiento esperado y ya aceptado en MOVO-157.
- **`src/hooks/use-device-key-bootstrap.ts` (nuevo)**, montado en `app/_layout.tsx`
  junto a `usePushNotifications()`: mismo patrón de guard con `useRef` (dispara una
  vez por transición a `sessionStatus === "authenticated"`, se resetea al
  des-autenticar). A diferencia del registro de push (best-effort silencioso para
  siempre), el AC7 exige que un fallo sea detectable — expone
  `status: "idle"|"pending"|"ready"|"error"` + `retry()`. El consumo real de ese
  estado para bloquear la entrada a la pantalla de handshake es de `MOVO-159`
  (fuera de este ticket); acá solo queda el primitivo listo.
- **`jest.config.js`**: `@noble/curves`/`@noble/hashes` se publican como ESM puro
  (`"type": "module"`, sin build CJS) — sumados a `transformIgnorePatterns` o Jest
  fallaba al hacer `require()` de sintaxis `import`/`export` sin transformar.

Tests: `test/keypair.test.ts` (genera y persiste si no hay nada, reusa lo persistido,
formato de la pública de 65 bytes, reintenta si el candidato random no es un escalar
válido), `test/signing.test.ts` (firma válida contra la verificación exacta del
backend, 64 bytes, protección contra replay entre payloads distintos, la privada
nunca aparece en el resultado), `test/use-device-key-bootstrap.test.ts` (dispara una
vez por login, vuelve a intentar tras logout/login, expone `"error"` sin crashear,
`retry()` recupera a `"ready"`, vuelve a `"idle"` al des-autenticar),
`test/device-key-secrecy.test.ts` (DoD explícito del ticket — la privada no es
recuperable desde `AsyncStorage` ni aparece en el estado de la app: como el repo no
tiene `@react-native-async-storage/async-storage` instalado en absoluto, la prueba
más fuerte posible es confirmar que el paquete ni siquiera es una dependencia
resoluble, más que `useDeviceKeyBootstrap()` solo expone `status`/`retry()` hacia
afuera y que `expo-secure-store` es la única vía de persistencia real). 107/107 suites
(807/807 tests) en `movo-mobile`, `tsc --noEmit` limpio.

Pendiente / fuera de alcance: pantallas de QR/escaneo (`MOVO-159`/`MOVO-160`, que van
a consumir `signHandshakeNonce()` y, si hace falta, gatear su entrada con el `status`
de `useDeviceKeyBootstrap`); prueba en dispositivo físico iOS y Android (Keychain vs.
Keystore real) y el ciclo completo generar→registrar→firmar→confirmar contra
`svc-shipments` real — no verificable en este entorno; rotación periódica de claves.

### MOVO-224 — Pantallas de Legal en Perfil: Términos y Condiciones y Política de Privacidad

Reemplaza el placeholder "Legal" de Perfil → Configuración
(`profile-settings-section.tsx`, MOVO-78) por un hub real
(`app/(app)/profile/legal/index.tsx`, mismo patrón hub→detalle que
`security.tsx`, MOVO-136) con dos pantallas de solo lectura: Términos y
Condiciones y Política de Privacidad, sobre el contenido redactado en
`docs/legal/` (borradores de trabajo, ver el aviso académico dentro de cada
documento).

- **Sin librería de markdown nueva**: `components/legal/markdown-lite.tsx` es
  un parser/render acotado a la sintaxis que realmente usan esos dos
  documentos (encabezados, párrafos, listas con guión/numeradas, blockquote,
  tablas, `---`) — no un markdown genérico. Las tablas del origen (2-4
  columnas) se re-interpretan como tarjetas apiladas "columna: valor" en vez
  de una tabla ancha con scroll horizontal, ilegible en un teléfono.
- **`src/content/legal/*.ts` es una copia** del contenido de
  `docs/legal/politica-privacidad.md`/`terminos-y-condiciones.md`, empaquetada
  como `string` — Metro no soporta importar `.md` como texto sin un
  transformer custom, que no se justifica para contenido que cambia con poca
  frecuencia. **Generada por `npm run sync:legal` (`scripts/sync-legal-docs.ts`,
  raíz del repo), no a mano** — ver la entrada "Automatización de sync de
  documentos legales" más abajo (sin ticket propio, tooling agregado después
  de esta US para cerrar el pendiente de sync manual que quedaba documentado
  acá).
- El blockquote del "Aviso académico" (primer bloque de ambos documentos) se
  renderiza como un callout `warning` (mismo tono que el resto de la app usa
  para "esperando algo"/atención), no como texto plano — es la parte más
  importante de leer de todo el documento en esta etapa del proyecto.

Tests nuevos: `test/markdown-lite.test.tsx` (parser), `test/legal-hub-screen.test.tsx`,
`test/legal-document-screens.test.tsx`; caso agregado a
`test/profile-settings-section.test.tsx`. 117/117 suites, 899/899 tests.
`tsc --noEmit` limpio.

**Segunda pasada (mismo día, feedback de usuario): renderizado más rico + índice
funcional + enlaces reales.**

- **Bloque de metadata del encabezado (`**Versión**`/`**Última actualización**`/
  `**Vigencia**`) pasa a un bloque `"meta"` propio del parser**, detectado solo
  al principio del documento (para no confundirlo con una intro en negrita de
  un párrafo normal, patrón que sí se repite más abajo, ej. "**Estado
  actual**: ..."). Se renderiza como una tarjeta chica de filas
  etiqueta/valor, no como el párrafo pegoteado que salía antes (el markdown
  fuente no tiene línea en blanco entre esas 3 líneas, así que sin este caso
  especial cualquier renderer las junta en un solo párrafo — es el
  comportamiento correcto de CommonMark, no un bug del parser).
- **Índice funcional sin tocar la sintaxis del markdown fuente**: cada
  encabezado y cada ítem del índice (una lista numerada común, sin sintaxis de
  enlace) se pasan por la misma función `slugify()` — si coinciden, el ítem se
  vuelve tocable. Evita escribir anclas `#slug` a mano en el índice (que se
  desincronizarían solas si un título de sección cambia).
- **Soporte de enlaces `[texto](url)`** en `renderInline` — antes no existía,
  por eso "Ver también: [Política de Privacidad](...)" se veía como texto
  crudo con corchetes. La itálica (`*texto*`, usada solo para envolver esa
  misma línea completa) se resuelve ANTES del split genérico y de forma
  recursiva: si entrara como una alternativa más del regex de split, su
  patrón codicioso se comía el enlace anidado entero como texto plano antes
  de que el enlace pudiera matchear — ese era el bug real detrás de "el
  enlace no funciona".
- **`LegalDocumentScreen` pasa a dueño del `ScrollView` y de los offsets de
  cada encabezado** (`onHeadingLayout`, poblado por `MarkdownLite` en cada
  `View` de encabezado) — al tocar un ítem del índice, hace
  `scrollTo({ y: offset })`. También resuelve ahí las otras dos clases de
  enlace: `mailto:`/URL externa vía `Linking.openURL`, y referencia cruzada al
  otro documento (`./politica-privacidad.md`/`./terminos-y-condiciones.md`)
  vía `router.push` a la pantalla hermana — nunca un enlace muerto.
- `docs/legal/*.md` actualizados en el origen: los emails pasan de
  `` **`email`** `` a `[email](mailto:email)`, y el link de exclusión de
  Google Analytics pasa de código en línea a un link real — las copias en
  `src/content/legal/*.ts` se regeneraron desde ahí.

Tests nuevos: casos agregados a `markdown-lite.test.tsx` (bloque meta, enlaces,
itálica de línea completa sin tragarse el link anidado, índice tocable,
`onHeadingLayout`) y a `legal-document-screens.test.tsx` (navegación cruzada
entre documentos, `mailto:` real, smoke test del índice). 117/117 suites,
911/911 tests. `tsc --noEmit` limpio.

Pendiente / fuera de alcance: pantallas de `movo-institucional` (a hacer en base
a los mismos documentos, en una US aparte); checkbox de aceptación explícita en
el wizard de registro y su versionado (qué versión aceptó cada usuario y
cuándo) — el hub de Legal de esta US es de consulta libre, no un gate de
onboarding; el contenido en sí sigue siendo un borrador (ver
`[A COMPLETAR]` pendientes en `docs/legal/`, trackeados en MOVO-226/227; el de
MOVO-225 ya se cerró);
no probado en device (el scroll a ancla depende del `ScrollView` real, que en
el entorno de test no expone `scrollTo` de forma mockeable — cubierto solo
como smoke test de que no rompe, la lógica de cálculo de offset/slug sí está
100% cubierta a nivel de `MarkdownLite`).

**Tercera pasada (mismo día, feedback de usuario: contraste en dark mode +
color de los enlaces):**

- **Callout del aviso académico**: el texto pasó de `text-warning-700` a
  `text-ink-950` (fijo, no theme-aware) — mismo criterio que `ErrorBanner`/
  `SuccessBanner` (texto oscuro fijo sobre fondo pastel `warning-100`/`-300`,
  que también es fijo en los dos temas). `warning-700` sobre `warning-100`
  tenía contraste real más débil que `ink-950`, y encima el bloque quedaba
  "flotando" con un tono que no calzaba con el resto de una pantalla oscura.
- **Enlaces de negro/blanco en vez de azul**: `text-info-700` (azul fijo)
  reemplazado por `text-fg` (theme-aware: negro en claro, blanco en oscuro) +
  `underline`, tanto para `[texto](url)` como para los ítems tocables del
  índice — pedido explícito del usuario, no le gustaba el azul de link
  "genérico de internet".
- Direcciones de contacto de ambos documentos unificadas a
  `privacy@mail.movosend.app` (antes `terminos-y-condiciones.md` tenía
  `legal@movosend.app`, un dominio distinto al que ya usaba
  `politica-privacidad.md`) — pedido explícito del usuario, "dejemos privacy@
  en todos lados".

Test actualizado: `legal-document-screens.test.tsx` (el caso de `mailto:` pasa
a esperar `privacy@mail.movosend.app`). 117/117 suites, 911/911 tests.
`tsc --noEmit` limpio.

### MOVO-228 — Checkbox obligatorio de aceptación legal en el registro + "firma electrónica" en Perfil → Legal

Cierra el pendiente documentado en la entrada de MOVO-224 de más arriba: el registro
solo tenía un texto informativo ("al continuar aceptás...") sin checkbox ni
versionado. Ahora el último paso del wizard exige un tilde explícito, y el hub de
Legal muestra cuándo (y qué versión de) cada documento aceptó la cuenta.

- **`register.tsx` (paso de revisión)**: el texto pasivo se reemplazó por un checkbox
  real (`register-accept-legal`, mismo patrón visual que el "reconocimiento explícito"
  de `delete-account.tsx`, MOVO-136, pero en tono lime en vez de danger — acá no es
  una acción destructiva). El botón "Crear cuenta" queda deshabilitado sin tildarlo.
  Los links de "Términos"/"Política de Privacidad" dejaron de apuntar a
  `https://movosend.app/tyc`/`.../privacy` (un sitio externo) y ahora navegan a las
  pantallas reales de la app.
- **`app/(auth)/legal-terms.tsx`/`legal-privacy.tsx` (nuevos)**: espejos de
  `app/(app)/profile/legal/terms.tsx`/`privacy.tsx` bajo `(auth)` — el checkbox del
  registro necesita poder abrir el documento completo ANTES de que exista una sesión,
  y las rutas de `(app)/profile/legal/` están bloqueadas por el guard de sesión de
  `(app)/_layout.tsx`. Mismo componente compartido (`LegalDocumentScreen`) y mismo
  contenido — dos rutas, no dos documentos.
- **`use-registration.tsx` gana `acceptedLegal`/`setAcceptedLegal`**: `submitRegistration`
  valida `acceptedLegal` como defensa en profundidad (el botón ya lo impide, pero la
  función es parte de la API pública del contexto) y manda `termsAccepted:true`/
  `termsVersion`/`privacyAccepted:true`/`privacyVersion` al backend, con la versión
  sacada de `LEGAL_DOCUMENT_VERSIONS` (`@movo/shared`) — **gotcha real encontrado
  escribiendo el test**: el primer intento no incluía `acceptedLegal` en el array de
  dependencias del `useCallback` de `submitRegistration`, así que la función seguía
  leyendo `false` por clausura vieja aunque el estado ya fuera `true`.
- **`LEGAL_DOCUMENT_VERSION_MISMATCH` mapeado** en `error-messages.ts` — pasa solo si
  el usuario tiene una versión desactualizada de la app instalada.
- **Perfil → Legal (`app/(app)/profile/legal/index.tsx`) suma la sección "Firma
  electrónica"**: lee `termsAcceptedAt`/`termsVersion`/`privacyAcceptedAt`/
  `privacyVersion` de `useMyProfile()` (dato real persistido por el backend, no
  calculado en el cliente). Una cuenta creada antes de este ticket muestra "Sin
  registro (cuenta creada antes de este control)" en vez de inventar una fecha.

Tests nuevos: `test/auth-legal-screens.test.tsx` (las dos pantallas espejo bajo
`(auth)`); casos agregados a `use-registration.test.tsx` (no registra sin el
checkbox, y los 3 tests de registro exitoso ahora tildan `acceptedLegal` primero) y a
`legal-hub-screen.test.tsx` (firma electrónica con datos reales y con cuenta sin
registro — mockea `use-profile`, la pantalla ahora depende de `useMyProfile()`).
Fixtures de `PrivateProfile` actualizados en `change-email/phone-screen`,
`edit-profile-screen`, `profile.test.tsx`, `verify-email-screen` (campo requerido
nuevo). 118/118 suites, 916/916 tests. `tsc --noEmit` limpio.

Pendiente / fuera de alcance: sin test de UI dedicado para `register.tsx` en sí (el
repo no tenía ningún precedente de testear esa pantalla completa — solo el hook
`use-registration.tsx` — armar esa infraestructura de mocks, sobre todo de
`react-native-maps`, quedó fuera de alcance de este ticket); no probado en device.

### MOVO-229 — Gate al abrir la app + sheet de lectura/aceptación por documento en Perfil → Legal

Extiende MOVO-228 (checkbox obligatorio en el registro) al caso de una cuenta ya
autenticada cuya versión aceptada de Términos y/o Privacidad quedó vieja, o que nunca
los aceptó explícitamente (registrada antes de MOVO-228). Implementado en dos
pasadas: una primera con `Alert.alert` + navegación a rutas propias, **reemplazada
por completo el mismo día** sobre un prototipo interactivo de Claude Design
("Rediseño página Legal con estados de firma", leído vía `DesignSync`) que pedía un
sheet custom en vez del `Alert` nativo y un hub más claro con badges de estado — la
entrada de abajo describe solo el estado final.

- **`src/lib/legal-acceptance.ts`**: estado de 3 vías por documento
  (`"up_to_date" | "pending" | "update_required"`, no un booleano — "nunca se
  aceptó nada" y "se aceptó una versión que ya quedó vieja" son casos con copy
  distinto, mismo criterio que `metaFor()`/`buildDocs()` del prototipo) +
  `legalAcceptanceMeta()` (badge/firma/CTA por estado) + `legalEntrySheetCopy()`
  (título/cuerpo del sheet de entrada, distingue "Antes de empezar" de "Actualizamos
  nuestros documentos legales" según si hay algún `pending` sin ningún
  `update_required` de por medio).
- **`use-legal-document-links.ts` (nuevo)**: extraído de la primera versión de
  `legal-document-screen.tsx` — ancla del índice + `mailto:`/externo + referencia
  cruzada al otro documento, con el "a dónde va la referencia cruzada" inyectado por
  el caller (`onCrossDocument`) en vez de hardcodeado, para poder reusarlo tanto en
  pantalla completa (navega) como en el sheet (cambia de documento sin salir).
- **`components/legal/legal-document-sheet.tsx` (nuevo)** reemplaza la navegación a
  `/profile/legal/terms`/`privacy` (rutas borradas): sheet inferior con el documento
  completo + botón de aceptar al pie (`useAcceptLegalDocuments`), fiel al prototipo
  (`showDocModal`). **"Ver también" cambia de documento SIN cerrar el sheet**
  (`kind` es estado local del sheet, no la ruta) — evita reabrir el problema que ya
  resuelven las pantallas de `(auth)` (una referencia cruzada al hub autenticado
  quedaría detrás del guard de sesión) y no rompe la sensación de "sigo leyendo un
  documento legal" con una transición de navegación completa en el medio. Al
  cambiar de documento se resetea scroll y anclas del índice.
- **`components/legal/legal-entry-sheet.tsx` (nuevo)** reemplaza el `Alert.alert` —
  mismo patrón `Modal`+`useSheetAnimation` que el resto de los sheets del repo
  (`ReceiverActionsBar`, MOVO-131). Sigue siendo **no bloqueante** (decisión ya
  confirmada): "Ahora no" solo cierra el sheet.
- **`use-legal-acceptance-entry.ts`** (antes `use-legal-acceptance-guard.ts`) pasa
  de disparar un efecto imperativo (`Alert.alert` + `useRef` de "ya se mostró") a
  exponer `{ visible, copy, onReview, onDismiss }` — `visible` es 100% derivado
  (`anyPending && !dismissed`, sin `useRef`), porque ahora es un elemento de UI
  persistente controlado por estado, no un disparo puntual. Montado en
  `app/_layout.tsx` vía `LegalAcceptanceEntryMount` — mismo gotcha ya documentado
  (depende de `useMyProfile()`/React Query, tiene que vivir DENTRO del árbol de
  `QueryClientProvider`, nunca en el cuerpo de `RootLayout`, que es quien lo define).
- **Perfil → Legal (`profile/legal/index.tsx`), rediseño completo**: de una lista
  con navegación a rutas propias pasa a dos tarjetas (ícono en círculo, badge "Al
  día"/"Pendiente"/"Nueva versión", la firma electrónica real como texto, y un
  botón que abre `LegalDocumentSheet` — nunca navega). El estado del sheet
  (`openDoc: LegalDocumentKind | null`) vive en el hub, no en el sheet, para poder
  controlar su animación de cierre igual que cualquier otro sheet del repo.
- **`profile-settings-section.tsx`**: la fila "Legal" suma un punto `warning-500`
  (`hasPendingLegalAcceptance`) — mismo lenguaje que el `anyPending` del prototipo
  en su lista de Ajustes. Es el reemplazo elegido para el "volver a mostrar el
  aviso" del prototipo (un link en su pantalla de Ajustes demo): en la app real ya
  existe un camino permanente a Legal desde Perfil, así que un link para "reabrir"
  el sheet de entrada específicamente no suma nada — se descartó a propósito.

Tests: `test/legal-acceptance.test.ts` (estado de 3 vías + meta + copy del sheet de
entrada), `test/use-legal-document-links.ts` cubierto indirectamente vía
`test/legal-document-sheet.test.tsx` (aceptar con la versión correcta, error de la
mutación, "Ver también" cambia de documento sin navegar, cerrar), `test/legal-entry-
sheet.test.tsx` (componente puro), `test/use-legal-acceptance-entry.test.ts` (estado
derivado, sin sesión, sin perfil todavía) — **`onDismiss`/`onReview` viven cada uno
en su propio archivo** (`-dismiss.test.ts`/`-review.test.ts`): un
`act(async () => ...)` que dispara `setState` deja el entorno de act roto para
CUALQUIER test que corra después en el mismo módulo, sin importar cuál acción se
llame ni el orden — reproducido y no resuelto con `waitFor`/reordenar, aislarlos en
su propio archivo fue lo que efectivamente lo resolvió. Casos actualizados en
`legal-hub-screen.test.tsx`/`profile-settings-section.test.tsx`. 123/123 suites,
935/935 tests. `tsc --noEmit` limpio.

Pendiente / fuera de alcance: sin historial de aceptaciones previas (backend, ver su
CLAUDE.md); no probado en device.

### MOVO-232 — Identificadores fijos de app store (`android.package` / `ios.bundleIdentifier`)

Primer paso para habilitar EAS Build/Submit y push notifications reales de punta a
punta, ahora que el Apple Developer Program ya está pago. `android.package` pasa del
placeholder de scaffold `com.anonymous.movomobile` al identificador real y fijo
`com.movosend.movomobile`; `ios.bundleIdentifier` pasa de variar por developer
(`com.movosend.movomobile.$USER`, pensado para no chocar provisioning profiles entre
Personal Teams gratis de Apple) a ese mismo identificador fijo, con `IOS_BUNDLE_ID`
como override opcional que sigue sirviendo para development builds 100% locales
(`expo run:ios`). `eas.json` fija `IOS_BUNDLE_ID=com.movosend.movomobile` en los
perfiles `preview`/`production` para que un build de EAS Cloud no dependa de `$USER`.
Verificado con `npx expo config --type public` (`bundleIdentifier`/`package`
resuelven al valor fijo).

**Avance post-merge de este ticket (mismo hilo de trabajo): credenciales de EAS y
`ENABLE_PUSH_NOTIFICATIONS`.** `PUSH_PROVIDER=expo` ya cargado en
`movo/dev/app-secrets` (AWS Secrets Manager) — el próximo deploy de `svc-users` a dev
manda push reales. Credenciales de EAS configuradas para ambas plataformas vía
`eas credentials` (iOS: App ID + certificado + provisioning profile + APNs Push Key,
autenticado con una App Store Connect API Key — Admin — en vez de Apple ID/contraseña,
respaldada en el secret `movo/mobile/apple-asc-api-key`, MOVO-232; Android: FCM V1).
`eas.json` gana `ENABLE_PUSH_NOTIFICATIONS: "true"` en el perfil `development`
(verificado con `npx expo config` que activa el plugin `expo-notifications`).

**Gotcha real encontrado en el camino, sin relación con el código del repo**: la
versión global de `eas-cli` estaba desactualizada (`21.8.0`) y esa versión tiene un
bug conocido (`iTunes service key is empty` al generar/validar la Push Key,
[expo/eas-cli#4392](https://github.com/expo/eas-cli/issues/4392)) — se resuelve
actualizando a `eas-cli@24.6.0`+ (fix confirmado en `24.4.1`). No es nada a ajustar en
este repo, documentado acá solo para que el próximo que corra `eas credentials` no
pierda tiempo si le vuelve a pasar.

**Segundo avance (mismo hilo): `google-services.json` para push real en Android.**
Gap encontrado en el camino, sin relación con lo hecho hasta acá: desde la migración
de Expo a FCM v1, Android necesita este archivo (identifica la app ante el proyecto
de Firebase "movosend", package `com.movosend.movomobile`) además del service account
ya cargado en `eas credentials` — sin él, Android no recibe push ni en build de EAS ni
local. `app.config.js` suma `android.googleServicesFile:
process.env.GOOGLE_SERVICES_JSON ?? "./google-services.json"`. El archivo en sí
**no se trackea en git** (`.gitignore`, mismo criterio que los `.p8`/`.p12` de iOS) —
cada developer lo baja de Firebase Console y lo pega en la raíz de `movo-mobile/`
para builds locales; para EAS Cloud se subió como variable de entorno de tipo
**file** (`eas env:set development --name GOOGLE_SERVICES_JSON --type file
--visibility sensitive`, mismo mecanismo ya usado ahí para
`GOOGLE_MAPS_ANDROID_API_KEY`/`GOOGLE_MAPS_IOS_API_KEY` — no confundir con el bloque
`env` de `eas.json`, es un feature separado de EAS que se resuelve solo por
convención de nombre del build profile). Verificado con `npx expo config` y
`tsc --noEmit`.

Pendiente / fuera de alcance de este ticket (siguientes pasos del roadmap de
push/EAS): primer `eas build --profile development` (iOS y Android) + instalación en
dispositivo físico para validar push de punta a punta (cierra el DoD manual
pendiente de MOVO-107) — deliberadamente no disparado todavía. El workflow de CI para
build/submit automático ya existe (`.github/workflows/mobile-eas.yml`, ver la entrada
transversal en el `CLAUDE.md` raíz); el equipo venía generando los development builds
siempre con el CLI local (`expo run:ios`/`expo run:android`), nunca con EAS.

**Hook `eas-build-post-install` (`package.json`)**: EAS Cloud sube solo lo trackeado por
git y hace `npm install` en la raíz del monorepo, pero `@movo/shared` resuelve a
`dist/index.js` (gitignoreado) — sin este script, Metro no encuentra el paquete y el
build falla. EAS lo corre solo tras el install, con cwd en `movo-mobile/`; mismo motivo
por el que `pr-checks.yml` tiene su paso "Build @movo/shared" antes de los tests.

**Checklist: push notifications reales en development builds locales (`expo run:ios
--device` / `expo run:android`)**. Con `bundleIdentifier`/`package` fijos (MOVO-232)
y el Apple Developer Team pago ya operativo, un build local queda funcionalmente
igual a uno de EAS para push si cada dev/máquina/dispositivo tiene, una sola vez:

1. **Alta en el Apple Developer Team pago** (developer.apple.com → People, rol
   Developer alcanza) — sin esto Xcode no puede firmar contra ese team.
2. **Xcode → target → Signing & Capabilities**: elegir ese Team pago (nunca
   "Personal Team") + "Automatically manage signing". La capability de Push ya está
   habilitada a nivel de App ID (`com.movosend.movomobile`, se hizo una vez vía
   `eas credentials`) — Xcode la sincroniza sola al provisioning profile.
3. **`ENABLE_PUSH_NOTIFICATIONS=true` en el `.env.local` de cada dev** (gitignored,
   no confundir con `eas.json#build.development`, que solo aplica a builds de EAS
   Cloud). Sin esto, `app.config.js` saca el plugin `expo-notifications` y borra el
   entitlement `aps-environment` al hacer prebuild.
4. **Android: `google-services.json`** bajado de Firebase Console (proyecto
   "movosend") y pegado en la raíz de `movo-mobile/` (gitignored).

**No se repite en cada build** — es configuración persistente (archivo, cuenta,
provisioning profile). Se vuelve a hacer solo si: se borra/regenera `ios/` desde
cero (`rm -rf ios/`, `expo prebuild --clean` — ahí Xcode "olvida" el Team elegido),
se usa una máquina nueva, se prueba con un dispositivo físico nuevo (hay que
registrar su UDID en el Team), o se suma un dev nuevo al equipo.
### MOVO-160 — Escaneo de QR y confirmación con GPS (receptor de custodia)

Lado que **recibe** la custodia (transportista en el retiro, receptor en la entrega)
del handshake criptográfico (`MOVO-6`), contra el backend de `MOVO-158` (Done). El
scanner nunca firma nada — la firma que viaja en el QR ya la generó el cedente
(`MOVO-159`, todavía sin construir, con `signHandshakeNonce()` de `MOVO-195`); este
lado solo relee lo escaneado y agrega sus propias coordenadas GPS.

- **Entregado como componente + ruta standalone, sin cablear ningún CTA de
  producción** (decisión tomada con el usuario): hoy no existe ningún punto de
  entrada real — el CTA de Home para "Confirmar recepción" depende de `MOVO-192`
  (sin backend) y el de retiro depende de la fase 2 del home (`MOVO-206`, sin
  arrancar). `components/handshake/handshake-scan-step.tsx` (props
  `{shipmentId, onConfirmed}`, sin conocer wizard/orquestación) y
  `components/handshake/handshake-confirmation-result.tsx` quedan listos para que
  `MOVO-198`/`MOVO-199` los monten como un paso más cuando existan.
  `app/(app)/shipments/[id]/handshake-scan.tsx` es la ruta de prueba mientras tanto
  (navegación directa).
- **Formato del QR, definido acá por no estar en ningún ticket**: JSON
  `{shipmentId, nonce, signature}` — lo mínimo que necesita `POST
  /shipments/:id/handshake/confirm` (`{nonce, signature, lat, lng}` en el body, más
  el `shipmentId` de la URL). Documentado en un comentario de MOVO-159 (Linear) para
  que quien construya esa pantalla lo implemente igual del otro lado. `stage` no
  viaja en el QR — el backend ya lo resuelve del lado de `/confirm`.
- **`expo-camera` nuevo** (`CameraView`/`useCameraPermissions`, primer escaneo de
  códigos del repo) — plugin agregado a `app.config.js` con
  `barcodeScannerEnabled: true`, sin `cameraPermission` propio (el
  `NSCameraUsageDescription` ya existente desde MOVO-98 alcanza, solo se amplió el
  texto para mencionar el escaneo).
- **GPS reusa `getCurrentLocation()` tal cual** (`src/lib/location.ts`, mismo patrón
  que `use-my-location.ts`): si no hay permiso/no se puede obtener la posición, nunca
  se llama a `confirm` con un dato inventado (AC3) — se corta antes con un error
  explícito.
- **`HANDSHAKE_DISTANCE_EXCEEDED` es el único error "reintentable sin re-escanear"**
  (AC5): el componente guarda el último `{shipmentId, nonce, signature}` decodificado
  y el botón "Reintentar" solo vuelve a leer el GPS y reenvía la misma confirmación
  — el QR sigue vigente dentro de su TTL de 15s, no hace falta un código nuevo. El
  resto de los códigos (`HANDSHAKE_QR_EXPIRED`/`_INVALID_SIGNATURE`/
  `_CEDENTE_KEY_MISSING`/`_INVALID_SHIPMENT_STATE`, más un QR que no parsea como
  JSON válido) ofrece "Volver a escanear", sin guardar el payload.
- **Atajo de simulación de escaneo, solo `__DEV__`**: el DoD de dos-dispositivos-
  reales no es alcanzable todavía (`MOVO-159`, el generador del QR, también sigue en
  Todo) — un campo de texto para pegar el JSON a mano dispara el mismo camino que un
  escaneo real, mismo criterio que el propio prototipo de Claude Design ("Simular
  escaneo del receptor").

**Grooming de Linear hecho en el camino** (pedido explícito del usuario, al revisar
el árbol completo de dependencias de "fase 2 del home"): `MOVO-194` y `MOVO-199`
—ya con AC/DoD completos, solo sin dueño— sumadas al Cycle 6 y asignadas a Tomás.
`MOVO-207` se dejó con Pedro Yorlano a propósito (ya era suyo, no se reasignó).

Tests: `test/handshake-scan-step.test.tsx` (los 3 permisos de cámara, QR no-JSON/
incompleto, sin GPS, camino feliz, los 5 códigos de error con mensaje propio sin
cerrar la cámara, reintento de `DISTANCE_EXCEEDED` con el mismo nonce, "volver a
escanear" habilita un nuevo intento, atajo de simulación), `test/handshake-
confirmation-result.test.tsx` (copy por `stage`), caso nuevo en
`test/shipments-client.test.ts`. 115/115 suites, 881/881 tests. `tsc --noEmit`
limpio (sin `eslint.config.js` en `movo-mobile` todavía, ver pendientes del
paquete).

Pendiente / fuera de alcance: cablear un CTA real (`MOVO-198`/`MOVO-199`/`MOVO-193`
fase 2, todos sin arrancar); gating por rol en la ruta standalone (depende de
`MOVO-194`).

**`/dev-handshake` (mismo día, pedido del usuario): página de dev para probar esto
contra el backend real sin esperar a `MOVO-159`.** Mismo criterio que `/dev-tokens`/
`/dev-connection`/`/dev-home-operativo` — sin link desde la app, se navega
escribiendo la URL. Reusa `HandshakeScanStep`/`HandshakeConfirmationResult` tal cual
(cero fork).

- **Elegir un envío**: lista los envíos propios (`listMine`, emisor) tocables, o un
  campo para pegar cualquier ID — necesario para probar como transportista/receptor
  de un envío que no es propio (esos roles no tienen ningún endpoint de listado
  todavía, `MOVO-192` sigue Todo). Muestra el rol resuelto client-side y la etapa
  pendiente (retiro/entrega) como información, sin gatear ninguna sección — el
  backend es la única autoridad real de quién puede generar/confirmar.
- **`shipmentsClient.generateHandshake()` nuevo** (`POST /shipments/:id/handshake/
  generate`, MOVO-158, Done) — agregado ahora como parte del harness, pero es
  simplemente el wrapper HTTP: `MOVO-159` lo va a reusar tal cual para su pantalla
  real, no hace falta reescribirlo.
- **"Generar QR de prueba"**: pide GPS (mismo `getCurrentLocation()` que el paso de
  escaneo), llama a `generate`, firma el `canonicalPayload` con
  `signHandshakeNonce()` (MOVO-195, ya existente) y arma el JSON exacto
  `{shipmentId, nonce, signature}` que `HandshakeScanStep` espera — mostrado como
  texto seleccionable (mantener presionado para copiar, sin sumar `expo-clipboard`
  como dependencia nueva) para pegar en una segunda sesión/dispositivo logueado
  como la contraparte real, dentro del TTL de 15s.
- **Sin mock de ningún tipo**: todo pega contra `svc-shipments` real (`generate` y
  `confirm`) — el único camino no genuino es que, sin `MOVO-159`, generar y escanear
  hoy requiere dos pasadas manuales por esta misma pantalla (una por cuenta) en vez
  de dos pantallas de producción distintas.

Tests: `test/dev-handshake-screen.test.tsx` (selección de envío propio y por ID
pegado, rol/etapa resueltos, generar QR pide GPS y firma antes de llamar a
`generate`, sin GPS no llama a `generate`, confirmar desde el paso embebido llega a
la pantalla de éxito), caso nuevo en `test/shipments-client.test.ts` para
`generateHandshake`. 116/116 suites, 886/886 tests. `tsc --noEmit` limpio.

### MOVO-208 (backend, `svc-shipments`) — ajustes mobile por la extensión del set canónico

Ticket dueño en `services/movo-svc-shipments/HISTORIAL.md` — acá solo el lado mobile,
tocado porque `ShipmentStatus` (importado de `@movo/shared`) pasó de 9 a 11 valores y
dos mapas exhaustivos ya existentes no compilaban sin las claves nuevas.

- **`src/lib/shipment-format.ts`**: `STATUS_LABEL` suma `ASSIGNED_UNFUNDED: "Fondos
  pendientes"` / `COMPLETED: "Completado"` (obligatorio, `Record<ShipmentStatus,
  string>` exhaustivo — no compilaba sin esto). `shipmentStatusTone` suma
  `ASSIGNED_UNFUNDED → "warning"` (mismo bucket que "espera algo antes de seguir") y
  `COMPLETED → "success"`. `shipmentLifecycleStage` suma `COMPLETED` a `"past"`.
  `HAPPY_PATH` suma `COMPLETED` al final de `DELIVERED` (relación 1:1 sin ambigüedad,
  `remainingLifecycleSteps`/`shipmentPendingStepLabel` ganan un caso para el paso
  "Liberación del pago"). **`ASSIGNED_UNFUNDED` no se agrega a `HAPPY_PATH`**: es una
  rama alternativa a `assignment_pending` (un envío pasa por una u otra, nunca las
  dos), y ese array modela un único camino lineal — insertarlo ahí habría roto la
  proyección de pasos de la rama existente. Un envío en `assigned_unfunded` queda sin
  pasos proyectados (mismo tratamiento que un estado de excepción), decisión de
  producto pendiente para cuando `MOVO-210` exista.
- **`components/shipments/timeline-section.tsx`**: `EVENT_ICON` (`Record<ShipmentStatus,
  LucideIcon>`, también exhaustivo) suma `CircleDollarSign` para `ASSIGNED_UNFUNDED` y
  `BadgeCheck` para `COMPLETED`.
- **`app/(app)/shipments/index.tsx`**: `STAGE_STATUSES` (array a mano, no exhaustivo —
  gap real encontrado explorando el código, sin ningún mecanismo que fuerce a tocarlo
  al extender el enum) suma `ASSIGNED_UNFUNDED` a `ongoing` y `COMPLETED` a `past`, para
  que ambos aparezcan como opción del filtro de estado de "Mis Envíos".
- **`canCancelShipment` deliberadamente sin tocar**: el backend
  (`shipments.service.ts#cancelShipment`) todavía no acepta cancelar desde
  `assigned_unfunded` (eso es `MOVO-210`) — agregar el botón acá mostraría una acción
  que el servidor rechazaría hoy.

Tests: casos nuevos en `test/shipment-format.test.ts` para `shipmentStatusLabel`/
`shipmentStatusTone`/`shipmentLifecycleStage`/`shipmentEventTitle`/
`shipmentPendingStepLabel`/`remainingLifecycleSteps` con los 2 estados nuevos. 103/103
suites, 796/796 tests. `tsc --noEmit` limpio.

### MOVO-197 — Step reusable de captura de evidencia fotográfica (retiro y entrega)

Frontend de `MOVO-21`, bloqueado por `MOVO-196` (backend, Done). Componente que van a
montar los dos wizards del transportista todavía sin arrancar (`MOVO-198` retiro,
`MOVO-199` entrega) — no orquesta navegación, solo expone si la evidencia mínima está
satisfecha.

- **`components/evidence/evidence-capture-step.tsx`** (props `{ shipmentId, stage:
  "pickup" | "delivery", onValidityChange? }`) + **`photo-thumbnail.tsx`** nuevos, en
  vez de generalizar `photos-step.tsx`/`photo-slot.tsx` (MOVO-83) — esos están
  acoplados al store Zustand del wizard de creación y a subida diferida al submit.
  Acá el `shipmentId` ya existe de entrada, así que **cada foto sube su propio ciclo
  completo apenas se toma** (`src/hooks/use-evidence-photos.ts`,
  capturar→comprimir→presign→PUT→confirm), no al final — permite progreso por foto
  (AC4) y que abandonar el wizard después de subir no pierda nada (`MOVO-198` AC5).
- **`ShipmentPhotoStage` ampliado de `"creation"` a `"creation" | "pickup" |
  "delivery"`** (`shipments-client.ts`, y el mismo ensanche en
  `PhotoUploadProvider`/`real-photo-upload-provider.ts`) — el backend ya soportaba
  los tres valores, solo el tipo del cliente estaba angostado a la carga del emisor.
- **`useEvidenceStatus(shipmentId)` nuevo en `use-shipments.ts`** (`GET
  /shipments/:id/evidence-status`, MOVO-196 AC6) — única fuente de mínimo/máximo/
  satisfecho, nunca hardcodeados en el cliente. Misma query key la puede consultar el
  wizard contenedor por su cuenta para gatear su propio paso siguiente sin duplicar
  la request (AC3 de MOVO-198/199, "consulta, no asume").
- **AC2 (denegación permanente de permiso de cámara) — patrón nuevo en el repo**:
  `takePhotoWithCamera` (`photo-utils.ts`) ganó `canAskAgain`/`unavailable` en su
  retorno (aditivo, no rompe a `photos-step.tsx`/`photo-picker.tsx`, que lo ignoran).
  El step distingue "denegado, reintentar en el momento" de "denegado para siempre,
  ir a Ajustes" — ninguno de los dos consumidores previos lo hacía.
- **AC3 (cámara no disponible) sin fallback a galería**: `launchCameraAsync` tirando
  (simulador/dispositivo sin cámara) se captura como `unavailable: true` — banner
  persistente, nunca se ofrece `pickPhotoFromGallery` como alternativa (a propósito,
  a diferencia de la foto de perfil).
- **AC7 recortado, confirmado explícitamente con el usuario**: no existe `DELETE` de
  fotos en `movo-svc-shipments` (confirmado contra el código de MOVO-196, no solo el
  ticket). "Eliminar antes de avanzar" aplica solo a fotos que **todavía no se
  confirmaron** (en cola, subiendo, en error) — una foto ya confirmada contra S3/DB
  queda fija, sin botón de borrado. No se abrió ticket de backend nuevo para esto.
- **Gap de diseño documentado, no un bug**: cuando se escribió este step,
  `GET /shipments/:id/photos` (MOVO-81) no incluía al transportista en su
  autorización, así que el step no trae preview de fotos confirmadas en una sesión
  anterior al remontarse — solo trackea localmente lo capturado en el montaje actual.
  Desde MOVO-194 el backend ya deja pasar al transportista; el step sigue sin usarlo.
  `evidence-status.photoCount` sigue siendo la fuente autoritativa del conteo total;
  la diferencia contra lo capturado en sesión se renderiza como celda "Confirmada"
  sin imagen, para que el grid cuadre con el máximo real sin mentir sobre qué hay.
- Traducciones nuevas en `error-messages.ts`: `PHOTO_STAGE_LIMIT_EXCEEDED`,
  `PHOTO_CONFIRMATION_IN_PROGRESS`, `PICKUP_EVIDENCE_MISSING`,
  `DELIVERY_EVIDENCE_MISSING` (los dos últimos los tira el handshake de MOVO-158/196,
  no los endpoints de fotos — el step nunca debería disparar esos dos si `evidence-
  status` gatea bien el paso siguiente, pero el mensaje ya está listo si igual pasa).

Tests nuevos: `use-evidence-photos.test.tsx` (los tres caminos de permiso, cámara no
disponible, fallo de red con retry sin perder fotos ya confirmadas, no-borrado de
confirmadas), `photo-thumbnail.test.tsx`, `evidence-capture-step.test.tsx` (mínimo/
máximo nunca hardcodeados, `onValidityChange` según `satisfied`, alert de permiso
correcto según `canAskAgain`), caso nuevo en `shipments-client.test.ts`. 126/126
suites, 953/953 tests. `tsc --noEmit` limpio (de paso, se detectó y corrigió que el
`dist/` local de `@movo/shared` estaba desactualizado — `RatingRole` existía en su
`src/` pero no en el build, rompiendo `tsc` de forma no relacionada a esta US).

Pendiente / fuera de alcance (igual que el propio ticket): orquestación de wizard
(`MOVO-198`/`MOVO-199`), validación de negocio de evidencia (ya la hizo `MOVO-196`),
ver fotos cargadas desde el detalle de envío (`MOVO-194`). No probado en dispositivo
físico ni los tres caminos de permiso reales — pendiente del DoD, no verificable en
este entorno (mismo criterio que MOVO-195/MOVO-107).

### MOVO-198 — Wizard de retiro del transportista: evidencia, escaneo de QR y confirmación

Contenedor con estado que encadena los pasos que hasta ahora vivían sueltos (o ni
existían): resumen del retiro → evidencia (`MOVO-197`) → escaneo del QR (`MOVO-160`)
→ confirmación. Primera vez que el transportista puede transicionar un envío
`assigned → in_transit` desde la app. Ruta nueva de 4 pasos bajo `app/(app)/
shipments/[id]/pickup/` (`_layout.tsx` + `index.tsx`/`evidence.tsx`/`scan.tsx`/
`success.tsx`), `src/hooks/use-pickup-wizard.ts` (gate) y
`src/hooks/use-pickup-proximity-check.ts` (AC4).

- **MOVO-160 (escaneo/confirmación) no se construyó de nuevo: se recuperó de un
  `git stash` abandonado** que tenía el trabajo completo como archivos *untracked*
  nunca commiteados (`components/handshake/handshake-scan-step.tsx`/
  `handshake-confirmation-result.tsx`, ruta standalone, harness `/dev-handshake`,
  3 suites de test) — el diff normal del stash solo mostraba 7 archivos de
  "plumbing" (cliente HTTP, `error-messages.ts`, `expo-camera`), el resto vivía en
  el tercer padre del commit de stash (el que usa `git stash -u` para lo
  untracked). Recuperado con `git stash branch` desde esa base exacta, rebaseado
  contra `develop` actual (PR #166) — sin ese hallazgo, este ticket hubiera
  reimplementado desde cero un componente que ya estaba terminado y probado.
- **Gate del wizard (AC1) resuelto en `use-pickup-wizard.ts`, consumido por
  `_layout.tsx` antes de renderizar el `<Stack>` de los 4 pasos**: `assigned` es el
  único estado real ("ready"). `assigned_unfunded` explica que el hold de fondos
  todavía no se creó (MOVO-208/DD-021), en vez de un error genérico — es el caso
  que el propio AC1 pide cubrir explícitamente. `in_transit` (el handshake ya se
  confirmó, reingreso idempotente tras cerrar la app justo después de escanear)
  muestra "ya confirmaste este retiro" en vez de reabrir el escaneo. Cualquier otro
  estado, o un caller que no es el `carrierId` asignado, cae a un mensaje de
  bloqueo genérico con vuelta atrás. **Sin CTA real todavía** (depende del mapa de
  seguimiento de MOVO-207, en desarrollo por Pedro) — el AC1 pide un deep link para
  poder probar el flujo, que es literal: la ruta existe y funciona navegando a
  mano, sin ningún botón nuevo cableado en Home ni en `transport/[id].tsx`.
- **`HandshakeScanStep` (MOVO-160) ganó un único prop nuevo, `onEvidenceMissing`**
  (opcional, retrocompatible con la ruta standalone y `DevHandshakeScreen`, que
  siguen sin pasarlo): antes, un rechazo defensivo por
  `PICKUP_EVIDENCE_MISSING`/`DELIVERY_EVIDENCE_MISSING` (AC9 — no debería pasar si
  el gate de abajo funciona, pero el flujo tiene que degradar bien) cae al banner
  genérico sin salida. Con el prop, el wizard invalida `evidence-status` y vuelve
  al paso de evidencia en vez de dejar al usuario reintentando un escaneo que
  siempre va a fallar por el mismo motivo.
- **AC3 (paso de escaneo no accesible sin evidencia) resuelto en `scan.tsx` mismo**:
  consulta `useEvidenceStatus` (mismo query key que el paso de evidencia y que
  `EvidenceCaptureStep`, TanStack Query dedupea) y hace `<Redirect>` a `evidence` si
  todavía no está satisfecha — cubre tanto un salto directo por URL como el caso
  defensivo de arriba.
- **AC7 (reingreso con evidencia ya cargada salta al escaneo) resuelto originalmente
  en el botón "Continuar" del paso 1** consultando `evidence-status` para decidir
  `evidence` o `scan` como siguiente ruta — **revertido, ver fix post-QA más abajo**:
  saltar directo a `scan` resultó confuso incluso cuando la evidencia ya estaba
  confirmada de una corrida anterior, porque el usuario nunca había visto el paso en
  esa sesión. "Continuar" ahora siempre entra por `qr`.
- **AC4 (validación de proximidad, originalmente 150m — reducido a 100m, ver ajuste
  post-QA más abajo) es un chequeo distinto del que ya hace el handshake en sí**
  (100m entre emisor y transportista al momento de escanear, MOVO-158/160, mismo
  umbral por coincidencia, no por compartir código): acá se compara la posición
  actual del transportista contra
  `shipment.pickupLat/Lng` (la dirección del envío, estática), antes de dejarlo
  avanzar del paso 1 — `usePickupProximityCheck` (nuevo,
  `haversineDistanceKm` ya existente) bloquea "Continuar" hasta resolver
  `within_range`, con reintento manual ante `out_of_range`/`denied`/`error` (lectura
  literal del AC, "para asegurar que...").
- **AC6 (avisar que hay que pedirle el QR al emisor) es copy fijo, siempre visible
  en el paso 1**, no un tooltip descartable — el propio ticket lo señala como "la
  fricción más previsible del flujo".
- **Resultado del handshake pasado a `success.tsx` vía un `Context` acotado al
  `_layout`** (`usePickupResult`, `_layout.tsx`), no por query params: expo-router
  no serializa bien un objeto completo, y las dos pantallas viven siempre bajo el
  mismo layout. Un reingreso directo a `success` sin haber confirmado en esta
  sesión (el `Context` no sobrevive a cerrar la app) degrada a un mensaje simple con
  botón al detalle, en vez de romper.
- **AC10 (el detalle refleja `in_transit` sin depender de un refetch en el aire)**:
  el botón de `success.tsx` invalida `["shipments","detail",id]` antes de navegar.
- Fuera de alcance (igual que el propio ticket): las pantallas de evidencia/escaneo
  en sí (`MOVO-197`/`MOVO-160`, montadas tal cual); generación del QR del emisor
  (`MOVO-159`, todavía sin construir, asignada a Pedro — bloquea la prueba real de
  punta a punta con dos dispositivos); wizard de entrega (`MOVO-199`, ticket
  hermano).

Tests nuevos: `use-pickup-wizard.test.ts`, `use-pickup-proximity-check.test.ts`,
`pickup-wizard-screens.test.tsx` (gate del `_layout` + los 4 pasos), casos nuevos en
`handshake-scan-step.test.tsx` para `onEvidenceMissing`. 132/132 suites, 1014/1014
tests. `tsc --noEmit` limpio.

Pendiente / fuera de alcance: DoD de dos dispositivos reales (bloqueado por
`MOVO-159`) y prueba en dispositivo físico de cámara/GPS — no verificables en este
entorno.

**Rediseño del wizard sobre un prototipo de Claude Design (mismo ciclo, feedback
explícito del usuario: "no me gusta para nada la estética actual").** Los 4 archivos
originales (resumen+proximidad+aviso QR en `index.tsx`, `evidence.tsx`, `scan.tsx`,
`success.tsx`) pasan a 6, un propósito por pantalla, sobre el prototipo "Retiro de
paquete - flujo" (Claude Design, leído vía `DesignSync`): `index.tsx` (paso 1,
ubicación — pantalla dedicada a la proximidad de AC4, antes un widget embebido),
`resumen.tsx` **(nuevo)**, `qr.tsx` **(nuevo**, el banner amarillo de "pedile el QR"
pasa a pantalla propia, con el nombre real del emisor vía `usePublicProfile` cuando
carga), `evidence.tsx`/`scan.tsx` (mismo mecanismo/lógica, ganan el header compartido
nuevo `components/shipments/pickup-wizard-step-header.tsx` — back + "Paso N de 5" +
segmentos, mismo patrón que ya usa `transport/[id]/offer.tsx`), `success.tsx` (sin
cambios de lógica, restyle oscuro). Tres decisiones tomadas con el usuario antes de
implementar: el aviso de QR es pantalla propia (no un banner dentro del escaneo);
`EvidenceCaptureStep` (MOVO-197, compartido con el futuro wizard de entrega) no se
reescribe como viewfinder en vivo, solo se restylea el chrome alrededor; y
`HandshakeConfirmationResult` (compartido con la ruta standalone de MOVO-160 y
`/dev-handshake`) sí se restylea al lenguaje oscuro (`bg-ink-950` fijo, halo
pulsante, sin cambiar texto/props — sus tests solo verifican contenido). La paleta
del prototipo mapea 1:1 con los tokens ya existentes de `tailwind.config.js`
(`ink-950`/`lime-500`/`route-500`...), misma escala de diseño. El fondo de la
pantalla de ubicación es decorativo (grid + pulso), no un `MapView` real — sin
precedente de `Circle` de `react-native-maps` en el repo, y el valor real es el
feedback de distancia, no un mapa interactivo.

**Segunda pasada (mismo ciclo): animación de barrido en la pantalla de éxito**,
sobre un segundo prototipo de Claude Design ("Success de entrega"). Rediseño
completo de `HandshakeConfirmationResult` (antes una card estática) a una secuencia
en cascada: barrido lime desde el centro (círculo escalado con Reanimated — sin
`clip-path` real, `react-native-svg` no lo soporta de forma confiable, ver el
comentario ya existente en `app/(auth)/kyc.tsx`), check dibujado con
`strokeDashoffset` animado (mismo patrón que `AnimatedCircle` de
`publish-shipment-button.tsx`), título en cascada, y una hoja blanca inferior con
CTA horneado adentro (antes el CTA vivía afuera, a cargo de cada caller).

- **El componente pasa a fetchear sus propios datos** (`useShipment`/
  `usePublicProfile`/`useShipmentRoute`) en vez de vivir de las 5 propiedades planas
  de `ConfirmHandshakeResult` — necesita la dirección de entrega y el nombre del
  receptor para personalizar "Lo tenés vos. Ahora, a {dirección}", y la ruta/ETA
  real (`GET /shipments/route`, mismo dato que ya muestra `transport/[id].tsx`) para
  la fila "25 min · 3,4 km". Sin esto, cada uno de los 3 callers hubiera tenido que
  resolver y pasar lo mismo.
- **Sin pill de "ubicación en vivo" del mock** (decisión tomada con el usuario): no
  hay tracking en tiempo real todavía (MOVO-11/203 sin construir), afirmarlo hubiera
  sido mentir. La barra decorativa de abajo de la fila de ruta se mantuvo (no afirma
  nada por sí sola, es solo ritmo visual del reveal).
- **`onCtaPress`/`ctaLabel` nuevos, ambos opcionales**: sin `onCtaPress` no se
  muestra ningún botón (el componente sigue sin ser dueño de la navegación, mismo
  criterio de siempre) — lo usa la galería `DevHandshakeScreen`, que lo embebe en un
  box de tamaño fijo dentro de un scroll, sin ninguna acción real que ofrecer. Label
  default por stage si no se pasa uno explícito ("Ver la ruta" / "Volver al envío").
- **El CTA de retiro navega a `/route?shipmentId=...`** (pedido explícito del
  usuario, que va a construir esa pantalla de mapa/tracking en vivo aparte) — esa
  ruta no existe todavía en el repo, así que hoy cae en la pantalla "no encontrada"
  de expo-router hasta que se construya. El de entrega (sin próximo destino que
  trackear) vuelve al detalle del envío, como antes.
- `app/(app)/shipments/[id]/handshake-scan.tsx` (ruta standalone de MOVO-160) y
  `DevHandshakeScreen` actualizados al nuevo contrato — el primero perdió su propio
  footer con botón (ahora vive horneado en el componente), el segundo mockea el
  componente entero en su test (fetchea TanStack Query real y esa pantalla no tiene
  ningún `QueryClientProvider` ancestro, a diferencia del resto de la app).

Tests: `handshake-confirmation-result.test.tsx` reescrito por completo (mocks de los
3 hooks nuevos, aserciones por regex en vez de texto exacto donde hay una hora real
de por medio — timezone-dependiente); casos actualizados en
`pickup-wizard-screens.test.tsx` (CTA horneado, destino distinto por stage) y
`dev-handshake-screen.test.tsx` (mock del componente). 133/133 suites, 1053/1053
tests. `tsc --noEmit` limpio.

**Fix post-QA (mismo ciclo, reportado por el usuario en device): el paso 2 (resumen)
saltaba directo a escaneo sin pasar por el aviso de QR ni por fotos.** Era el AC7
funcionando tal como se documentó, no un bug — un envío reusado a mano durante QA
(mismo shipment, varias corridas del botón dev) ya tenía evidencia confirmada de una
corrida previa (`photoCount`/`satisfied` son acumulativos en DB, sin reset por
sesión, confirmado contra `photos.service.ts` de `svc-shipments`), así que
`evidence-status` volvía `satisfied:true` de entrada. El atajo se sacó: `pickup/
resumen.tsx#handleContinue` ya no consulta `evidence-status`, "Empezar el retiro"
siempre navega a `qr` → `evidence` → `scan`, sin importar si la evidencia ya está
confirmada — `evidence.tsx`/`EvidenceCaptureStep` (MOVO-197) igual muestran esas
fotos como ya satisfechas, así que reingresar no obliga a sacar fotos de nuevo, solo
a pasar visualmente por el paso. Test de AC7 en `pickup-wizard-screens.test.tsx`
reemplazado por uno que verifica que siempre navega a `qr`. 133/133 suites,
1053/1053 tests. `tsc --noEmit` limpio.

**Fix post-QA (mismo ciclo, pedido explícito del usuario): mapa real en el paso 1
(ubicación), no decorativo.** La primera versión del rediseño (más arriba) tenía un
fondo tipo mapa puramente estético (grid + un punto fijo en el centro, sin
coordenadas reales) — se reemplazó por un `MapView` real (mismo patrón que
`RouteMapCard`, MOVO-83/127: `PROVIDER_GOOGLE`, estilo custom `movoMapStyleDark/
Light`, truco de `MAP_EDGE_BLEED` para tapar la línea de 1px del borde nativo) con:
pin en el punto de retiro real (`shipment.pickupLat/Lng`) con badge de dirección,
pin de "vos" en la ubicación actual (`proximity.currentLocation`, GPS real) con el
mismo halo pulsante de antes, y un círculo de 150m sobre el punto de retiro (mismo
umbral que `PICKUP_PROXIMITY_THRESHOLD_METERS`, AC4) para visualizar el rango. La
distancia mostrada en el panel inferior sigue siendo la misma (GPS real vía
`haversineDistanceKm`), ahora formateada con `formatProximityDistance` nueva
(`shipment-format.ts`: metros enteros bajo 1km, un decimal en km por encima).

- **`usePickupProximityCheck` gana `currentLocation: {lat,lng} | null`** (antes solo
  exponía `distanceMeters`) — necesario para poder plotear el pin de "vos" en el
  mapa, no solo mostrar la distancia como texto.
- **`mapRef.fitToCoordinates` se dispara en dos momentos**: cuando el mapa termina
  de montarse (`onMapReady`) y de nuevo cada vez que `currentLocation` cambia — el
  GPS suele tardar más que el montaje del `MapView`, así que sin el segundo trigger
  el mapa quedaría encuadrado solo en el punto de retiro aunque la ubicación actual
  ya esté resuelta.
- **Mock de `react-native-maps` (`test/mocks/react-native-maps-mock.js`) suma
  `Circle`** (antes solo `MapView`/`Marker`/`Polyline`) — mismo criterio que el
  resto del mock, una `View` plana sin lógica nativa.

Tests nuevos: `formatProximityDistance` en `shipment-format.test.ts`, caso de
`currentLocation` en `use-pickup-proximity-check.test.ts`, dos casos nuevos en
`pickup-wizard-screens.test.tsx` (mapa con ambos pines, sin pin de "vos" mientras el
GPS no resolvió). 133/133 suites, 1056/1056 tests. `tsc --noEmit` limpio.

**Segundo ajuste (mismo día, feedback directo sobre el mapa real recién agregado):
pines chicos, badges sin identidad, sin medición visible, demasiado zoom.**

- **Pines más grandes**: pin de retiro 14px→24px, pin de "vos" 16px→24px (borde
  3px en vez de 2px en ambos), halo pulsante 54px→64px.
- **Badge del pin de retiro pasa de la dirección al nombre del emisor**
  (`usePublicProfile(shipment.senderId)`, mismo hook que ya usa `pickup/qr.tsx` —
  comparte query key, sin request de más) — la dirección ya se lee en el paso 2
  (resumen), acá lo que importa es reconocer a la persona.
- **Badge "Vos" nuevo sobre el pin del transportista** (antes sin ninguna etiqueta).
- **Chip de distancia flotante al pie del mapa** (`pickup-geo-map-distance`, ícono
  `Ruler` + `formatProximityDistance`) — la distancia ya estaba en el texto del
  panel inferior ("Estás a X m del punto"), pero ese texto explica un estado, no
  mide; el chip nuevo es una lectura numérica siempre visible mientras el GPS
  resolvió, coexiste con el texto sin duplicar su propósito.
- **Línea punteada entre ambos pines, agregada y sacada en la misma pasada** (feedback
  explícito del usuario: no era parte de lo pedido) — quedó fuera, sin `Polyline` en
  el mapa de este paso.
- **Menos zoom**: `latitudeDelta`/`longitudeDelta` inicial 0.01→0.018, `edgePadding`
  de `fitToCoordinates` 80/60→110/90 — con los pines más grandes y las dos etiquetas
  nuevas, el encuadre anterior los dejaba pegados a los bordes del mapa.

Tests nuevos en `pickup-wizard-screens.test.tsx` (chip de distancia visible/oculto
según `distanceMeters`). 133/133 suites, 1058/1058 tests. `tsc --noEmit` limpio.

**Tercer ajuste (mismo día, pedido explícito del usuario): el badge de estado ("En
el punto"/"Fuera de rango", antes flotando arriba a la izquierda) se integró en la
misma pill que la distancia**, al pie del mapa — antes eran dos elementos flotantes
separados (badge arriba, chip de distancia abajo). Ahora es una sola pill
(`pickup-geo-map-status`) con dot + label de estado + divisor vertical + distancia
(`pickup-geo-map-distance`, testID conservado en el `Text` interno). El testID viejo
del badge de arriba se eliminó — ya no existe ese elemento. Test nuevo verificando
que ambos textos conviven en la misma pill. 133/133 suites, 1059/1059 tests.
`tsc --noEmit` limpio.

**Cuarto ajuste (mismo día, pedido explícito del usuario): "Reintentar ubicación"
ocupa el lugar de "Continuar" cuando no se puede avanzar por distancia.** Antes
convivían un botón chico "Reintentar ubicación" (dentro del panel de estado) y el
botón principal "Continuar" deshabilitado, uno arriba del otro — dos botones a la
vez, uno de ellos inerte. Ahora es un solo `PrimaryButton` por vez: con
`out_of_range`/`denied`/`error`, el botón principal ES "Reintentar ubicación"
(`pickup-geo-retry`, mismo estilo/tamaño que "Continuar", ya no un `Pressable`
chico secundario); con `within_range` es "Continuar" habilitado; con `idle`/
`checking` sigue siendo "Continuar" deshabilitado (todavía no hay nada que
reintentar, el chequeo inicial corre solo). `canRetry` nueva deriva cuál de los dos
`PrimaryButton` renderizar.

Tests: el caso viejo que probaba "Continuar" deshabilitado con `out_of_range`
(testID que ya no existe en ese estado) se reemplazó por uno con `idle`/`checking`;
`it.each` nuevo cubriendo los 3 estados de reintento, verificando que
`pickup-geo-continue` no existe mientras se puede reintentar. 133/133 suites,
1061/1061 tests. `tsc --noEmit` limpio.

**Quinto ajuste (mismo día, bug reportado en device): el halo pulsante del pin
"vos" se veía recortado por una máscara cuadrada en su punto más expandido.**
`Marker` (react-native-maps) rasteriza su contenido al tamaño que mide la `View`
raíz que le pasás — el contenedor del halo estaba fijo en 64×64px mientras
`LocationPulse` escala su halo base (54px) hasta 1.8x (~97px de diámetro en el
pico del pulso), así que todo lo que se pasaba de esos 64px quedaba cortado en un
cuadrado en vez de dejarse ver como círculo. `PULSE_MARKER_SIZE` ahora se calcula
a partir de `PULSE_BASE_SIZE`/`PULSE_MAX_SCALE` (con margen) en vez de un número
fijo — el contenedor del marcador siempre queda más grande que el halo en su punto
más expandido, sin importar si alguno de los dos valores cambia después. 133/133
suites, 1061/1061 tests. `tsc --noEmit` limpio.

**Séptimo ajuste (mismo día, pedido explícito del usuario): radio de proximidad
reducido de 150m a 100m.** `PICKUP_PROXIMITY_THRESHOLD_METERS`
(`use-pickup-proximity-check.ts`) — único lugar de donde sale el valor real (el
círculo del mapa, el copy de "Acercate y volvé a probar" y el gate de "Continuar"
lo consumen todos de esa misma constante, sin ningún 150 hardcodeado en otro lado).
Coincide ahora, por casualidad y no por compartir código, con el umbral de 100m que
ya usa el handshake en sí (MOVO-158/160) al validar distancia emisor↔transportista
en el momento de escanear. 133/133 suites, 1061/1061 tests. `tsc --noEmit` limpio.

### MOVO-151 — "Mis ofertas": listado completo con tabs, avisos y estado vacío accionable

Cierra el pendiente que dejaron documentado MOVO-183 y MOVO-182 ("el listado completo
del ticket original sigue sin construirse"): `carrier/offers/index.tsx` pasa de una
lista plana sin filtrar a tabs **Activas** (default, AC4) / **Cerradas**, ahora
apoyada en los tres contratos de backend que este mismo refinamiento de ciclo había
dejado bloqueantes y que ya llegaron a `develop` (MOVO-185 distancia/paquete, MOVO-186
neto real, MOVO-188 ranking competitivo).

- **`components/transport/my-offer-card.tsx` nueva** (pedida explícitamente por el
  ticket): reemplaza la fila de una sola línea — ahora con fecha de retiro + distancia
  (`shipment.distanceKm`), el neto real (`priceNetArs`, no el bruto `priceOffered`) y
  un chip de estado con copy explicativo (`offerStatusLabel`, AC3, nunca el enum
  crudo).
- **"Requieren algo tuyo" reformulada**: antes solo `accepted`; ahora suma las
  `pending` que no lideran su ranking (`competitiveRank.rank > 1`), con el aviso
  "Quedaste 4.º de 5. Bajando a $X pasás al frente" (`competitiveRankNotice` nuevo en
  `offer-format.ts`) — el aviso que el refinamiento de MOVO-151/182 había dejado
  explícitamente "fuera de alcance hasta que exista el contrato" (MOVO-188), ya
  resuelto. El resto de las `pending` (liderando) cae en una sección "El resto" sin
  aviso — una card sin aviso no necesita destacarse.
- **AC5/AC6 sin duplicar acciones**: una oferta `accepted` navega directo al envío
  asignado (`/transport/:id`); el resto navega al detalle real de la oferta
  (`carrier/offers/[id]`, MOVO-182), que ya tiene retirar/modificar — reusa esa
  pantalla en vez de repetir el botón "Retirar" en cada card de la lista.
- **AC7**: el estado vacío (sin ninguna oferta) suma un CTA "Ver envíos disponibles"
  que vuelve al tab Transportar — antes era solo texto. Vacío de un tab con ofertas en
  el otro (ej. todo activo, tab Cerradas vacío) es un mensaje corto sin CTA, caso
  distinto del AC7 literal.
- **AC1 del ticket ("segmentador dentro de Transportar, no una pantalla aparte") no
  se tomó literal**: se mantuvo como ruta separada (`/carrier/offers`, ya así desde
  MOVO-183, con dos accesos con contador en `TransportAccessCards`) en vez de
  refactorizar a un segmentador embebido — reescribir esa navegación ya probada solo
  para calzar con el texto original del AC, escrito antes de que el mockup de
  Claude Design mostrara una pantalla dedicada con sus propios tabs internos
  (Activas/Cerradas, lo que sí se construyó acá), no aportaba nada al usuario.
- Hero "En juego"/"Confirmado" corregido para sumar `priceNetArs` (antes sumaba el
  bruto `priceOffered` — quedaba mal versus el "te queda $X" de cada card).

Tests nuevos: `test/my-offer-card.test.tsx`, `test/my-offers-summary-screen.test.tsx`
reescrito contra el comportamiento con tabs (default Activas, agrupación en avisos,
navegación AC5/AC6, ambos vacíos). 128/128 suites, 998/998 tests en `movo-mobile`.
`tsc --noEmit` limpio (de paso se detectó y corrigió, de nuevo, un `dist/` local
desactualizado de `@movo/shared` — no es parte del diff de esta US, build artifact
gitignorado).

**Cierre de la US (skill `cerrar-us`), dos gaps reales encontrados contra el
texto literal del ticket, corregidos antes de cerrar:**

- **AC3: `EXPIRED` no coincidía con el ejemplo literal del AC** ("venció antes de
  que respondieran") — `offerStatusLabel` (`offer-format.ts`, no tocado por este
  ticket hasta ahora) decía solo `"Venció"`. Corregido al texto exacto del AC.
  `offerStatusBannerCopy` (detalle de oferta, MOVO-182) no se tocó: ya era
  plenamente explicativo con título+subtítulo separados.
- **DoD ("render de cada estado con su copy correspondiente") solo cubría
  `pending`/`superseded`**: `my-offer-card.test.tsx` pasó a un `it.each` con los 6
  estados. Suite final: 128/128 suites, 1003/1003 tests, `tsc --noEmit` limpio.
- **AC2 ("tratamiento visual distinto" para los 6 estados), deviación aceptada,
  no corregida**: `withdrawn`/`expired`/`superseded` comparten el mismo chip mute
  (`bg-bg-mute`), solo distinto texto — únicamente pending/accepted/rejected
  tienen color propio. Se decidió no rediseñar el chip para 3 estados "cerrados,
  sin acción posible" con la misma US ya cerrada por lo demás; queda anotado como
  posible ajuste visual menor, no un bug funcional (el texto sigue siendo
  explicativo en los tres casos).
- **AC1 (segmentador embebido en Transportar) confirmado como no aplicable**, ver
  el punto de arriba — decisión ya tomada en MOVO-183, no de este ticket.

**Fixes de review (PR #177):**

- **El chip de estado de `MyOfferCard` perdía su color**: `bg-*` y `text-*` iban juntos
  en el `View` contenedor y el `Text` interno no tenía color propio — en RN/NativeWind
  el color de texto no se hereda de un `View`. Ahora son dos mapas
  (`STATUS_CHIP_BG_CLASS`/`STATUS_CHIP_TEXT_CLASS`), con test que fija la clase en el
  propio `Text`.
- **Una `pending` sobre un envío `cancelled` ahora "requiere algo tuyo"**: cancelar un
  envío no cierra sus ofertas `pending` (solo notifica), y llegan con
  `competitiveRank: null` — antes caían en "El resto" como una oferta viva más. Sigue
  sumando al hero "En juego" (no se tocó el total).
- **Tab Cerradas recupera contador y cuándo se ofertó** (`Cerradas (N)`,
  `MyOfferCard#showSentAgo` → `formatOfferedAgo`), que tenía la lista plana anterior.
- `router.replace` del CTA del estado vacío se dejó a propósito: es un tab, y `push`
  apilaría una segunda copia del grupo `(tabs)` sobre la de abajo.

Pendiente / fuera de alcance: no probado en dispositivo; el footer "Las ofertas
pendientes se cierran solas..." del mockup solo se muestra en el tab Activas cuando
hay al menos una `pending`, sin verificar contra el comportamiento real de expiración
del backend (ya lo cubre MOVO-145 del lado servidor, esto es solo copy).
### MOVO-159 — Pantalla de generación de QR con countdown (cedente de custodia) (`movo-mobile`)

Implementación completa de la pantalla de transferencia de custodia física vía código QR dinámico para el cedente (emisor en retiro, transportista en entrega). Diseñada según el manual de marca de Movo y el artefacto de Claude Design (`viaje_del_transportista.dc.html`).

- **Dependencia instalada**: `react-native-qrcode-svg@6.3.24` (renderizado de QR vectorial nativo en SVG).
- **Cliente API (`src/api/shipments-client.ts`)**: `generateHandshake(shipmentId, { lat, lng })` conectando con `POST /shipments/:id/handshake/generate`.
- **Hook `useHandshakeQr` (`src/hooks/use-handshake-qr.ts`)**:
  - Gating con `useDeviceKeyBootstrap()` si el estado de la clave del dispositivo no es `"ready"`.
  - Captura obligatoria de coordenadas GPS vía `getCurrentLocation()` para validar geofence de 100m.
  - Firma client-side del payload canónico retornado por el backend utilizando `signHandshakeNonce` (MOVO-195).
  - Ensamblado del payload JSON convenido con el receptor (`MOVO-160`): `{"shipmentId": "...", "nonce": "...", "signature": "..."}`.
  - Contador regresivo sincronizado contra el `expiresAt` autoritativo del backend (`new Date(generated.expiresAt).getTime()`, con fallback a `ttlSeconds`), mitigando desincronizaciones de reloj y latencia de red en la expiración del nonce. Transición a color de advertencia (`#E5484D`) en los últimos 5 segundos, y estado de expiración a los 0 segundos con opacidad atenuada (0.2).
  - Botón de regeneración manual para solicitar y firmar un nuevo nonce tras expirar.
  - Polling a `shipmentsClient.getById(id)` cada 2.5 segundos para detectar el avance de estado cuando el receptor completa el escaneo (`IN_TRANSIT` para retiro, `DELIVERED`/`COMPLETED` para entrega), transicionando inmediatamente a `"confirmed"` (reemplazable por WebSocket en `MOVO-201`).
- **Componentes (`components/handshake/` & `components/ui/`)**:
  - `MovoIsotype` (`components/ui/movo-isotype.tsx`): Implementación vectorial nativa en SVG del isotipo oficial según el Manual de Marca (`#movo-logo-dark`, 5 círculos concéntricos de apertura y esquinas redondeadas al 20%).
  - `HandshakeQrCard`: Contenedor idéntico al prototipo con QR de 186×186, isotipo oficial de Movo en el badge central (44×44), reloj monoespaciado (`00:15`), barra de progreso animada, overlay de expirado, y simulación en `__DEV__`.
  - `HandshakeSuccessView`: Pantalla de éxito con badge circular de check (64×64), paleta contextual de marca (fondo oscuro con tilde lima para retiro; fondo lima con tilde oscuro para entrega), tipografía Inter centrada, tabla resumen de envío y estado diferenciando `ShipmentStatus.COMPLETED` ("El envío figura como completado y el pago fue acreditado") de `DELIVERED` ("Estamos procesando el pago"), y botones de acción para volver al envío o a Inicio. Dispara vibración háptica de éxito (`Haptics.notificationAsync`).
  - `HandshakeDeviceKeyWarning`: Banner de advertencia si la clave criptográfica del dispositivo está pendiente o en error con botón de reintento.
- **Pantalla y Navegación**:
  - Ruta `app/(app)/shipments/[id]/handshake.tsx`: Resuelve automáticamente el rol del usuario autenticado (emisor entrega paquete al transportista → "pickup"; transportista entrega paquete al destinatario → "delivery") y el nombre de pila de la contraparte desde su perfil público.
  - Botón de acceso contextual en `app/(app)/shipments/[id].tsx`: Botón inferior con estilo lime "Confirmar retiro" para el emisor en estado `ASSIGNED`, y "Confirmar entrega" para el transportista en estado `IN_TRANSIT`.
  - Acceso a pantalla de desarrollo (`/dev-handshake`) consolidado en la pestaña de Perfil (`profile.tsx`), manteniendo la pantalla Home limpia.
  - Imports de `@movo/shared` apuntando a subpaths específicos (`@movo/shared/dist/types/shipment`, `@movo/shared/dist/errors/api-error`) para prevenir fugas de librerías Node (`node:crypto`, `jsonwebtoken`) en el runtime nativo.
- **Tests**:
  - `test/use-handshake-qr.test.tsx` (9 tests: AC2 generación y firma, AC2/AC3 countdown y expiración sincronizada con `expiresAt` autoritativo del backend, AC3 regeneración, AC4 polling de confirmación, AC5 GPS denegado y distancia excedida, pruebas de latencia de red, expiración inmediata en tránsito y fallback de TTL). Utiliza el patrón `Harness` con `render` para evitar el bug de `renderHook` de React 19 / RNTL 14.
  - `test/handshake-qr-card.test.tsx` (5 tests: render normal, cuenta regresiva en rojo, overlay de expiración y botón de regenerar, estado de carga, errores).
  - `test/handshake-success-view.test.tsx` (3 tests: retiro, entrega en estado `DELIVERED` informando procesamiento de pago, entrega en estado `COMPLETED` informando acreditación de pago, y navegación).
  - `test/handshake-device-key-warning.test.tsx` (3 tests: ready, pending, error con reintento).
  - `test/handshake-screen.test.tsx` (4 tests: resolución de rol emisor/transportista, advertencia de clave, transición a éxito).
  - `test/shipment-detail-screen.test.tsx` (3 tests nuevos para el botón contextual).
  - Suite completa: 132/132 suites, 1007/1007 tests pasando. `npx tsc --noEmit` sin errores.

### MOVO-236 — Aviso de viaje auto-creado tras aceptar una oferta sin viaje asociado

Frontend de MOVO-234 (backend, ya en `develop`): cuando se acepta una oferta sin
`tripId`, el backend crea un `Trip` `declared` y dispara una push
`{ type: "trip_auto_created", tripId }` (sin `shipmentId`) vía
`dispatchAutoTripCreatedPush` en `offers.service.ts` — título/body ya vienen fijados
por el backend, así que este ticket es routing + fallback in-app, no copy de la push.

- **AC1 (push)**: `resolveNotificationRoute` (`use-push-notifications.ts`) generaliza
  la rama de `trip_match` a `TRIP_ROUTE_NOTIFICATION_TYPES = ["trip_match",
  "trip_auto_created"]` — mismo destino, `/(app)/(tabs)/transport?tripId=`. **No existe
  una pantalla de "detalle de viaje"** pese a que el ticket la menciona (MOVO-162 solo
  tiene lista/alta/edición) — el feed filtrado por `tripId` es lo más parecido a "ver
  este viaje" que ya usa `TripCard.onPress`, mismo criterio que ya adoptó `trip_match`
  (MOVO-163).
- **AC2 (fallback in-app sin push)**: sin ningún flag de backend que distinga un `Trip`
  auto-creado de uno declarado a mano (AC3 de MOVO-234), y sin ningún mecanismo previo
  en el repo para detectar "mi oferta fue aceptada" fuera de la push (ni siquiera
  `offer_accepted` lo tiene) — se resolvió con diffing local: `src/lib/seen-trips.ts`
  persiste el set de `tripId`s vistos por dispositivo (`secureStore`, key
  `carrierSeenTripIds` — **no** `AsyncStorage`, mismo criterio ya documentado en
  `transportRadiusKm`, no amerita una dependencia nueva). "Mis viajes"
  (`carrier/trips/index.tsx`) diffea en cada carga de `useMyTrips()` y muestra un
  segundo `SuccessBanner` si aparece un `tripId` nuevo; la primera vez que corre en un
  dispositivo siembra sin avisar (evita falsos positivos sobre viajes preexistentes).
  `useCreateTrip` marca el id como visto en su propio `onSuccess`, antes de que la
  pantalla llegue a diffear — así "Declarar viaje" (que ya tiene su propio aviso,
  `?created=1`) nunca dispara también el banner de auto-creado para ese mismo viaje.
  Simplificación aceptada: si ambos casos coinciden en la misma carga, `created=1`
  tiene prioridad visual y el otro id se marca visto en silencio esa vez (edge case
  raro, no amerita apilar dos banners).
- **AC3**: no tocado — ya lo garantiza el propio `Trip` auto-creado del lado backend
  (sin campo ni indicador visual distinto).

Tests: `test/seen-trips.test.ts` (siembra inicial sin aviso, diff incremental,
`markTripAsSeen` idempotente y previniendo el diff), `test/use-trips.test.ts` nuevo
(`useCreateTrip` marca el id creado como visto), casos nuevos en
`test/use-push-notifications.test.tsx` (`trip_auto_created` con/sin `tripId`) y
`test/my-trips-screen.test.tsx` (banner simple/plural, sin viajes nuevos no muestra
nada, prioridad de `created=1` sobre el banner de auto-creado). Suite completa
verificada: 967/974 tests pasando, los 7 que fallan son preexistentes y no relacionados
(`@noble/curves`, `@react-native-menu/menu`, `expo-camera`,
`react-native-qrcode-svg` — módulos nativos no instalados en este checkout, mismo gap
que ya reporta `tsc --noEmit`).

Pendiente / fuera de alcance: copy final del push y del banner (placeholder razonable,
mismo criterio que el resto del repo); auth de `movo-admin`/MOVO-33 no aplica acá (es
mobile-only).
### MOVO-207 — Mapa de ruta optimizada multi-parada, paradas ordenadas, ETA y recálculo

Pantalla completa de itinerario y mapa de ruta optimizada para el transportista (`app/(app)/route/index.tsx`), consumiendo `GET /shipments/my-route` (MOVO-206) y el solver VRPTW. Acceso desde la pestaña Transportar (`app/(app)/(tabs)/transport.tsx`, "Mi ruta de hoy").

- **`components/route/route-map.tsx` (nuevo)**: mapa Google Maps con marcadores numerados según orden del algoritmo (AC2), diferenciación visual coherente con Claude Design (cuadrado con borde blanco para retiros, círculo con borde blanco para entregas, fondo negro con número blanco, rojo ante demora fuera de ventana AC5). Ubicación actual del transportista (punto verde lima con borde blanco) y origen del viaje (círculo blanco con punto interior).
- **Controles flotantes estilo Google Maps & Stitch**: botón individual conmutado que alterna entre "Centrar" (seguimiento continuo del conductor) y "Ver ruta" (visión completa del recorrido), botón "Abrir en Maps" con deep link externo (Google Maps / Apple Maps) y feedback toast situado debajo de la isla superior.
- **`components/route/stop-list.tsx` (nuevo)**: sheet inferior con header fijo y scrollview interno para las paradas. Soporte táctil y de arrastre continuo (`PanResponder` nativo suave con físicas de resorte) desde el drag handle superior pill y header, respondiendo a toques y arrastre sin interferencias de scroll.
- **`src/hooks/use-optimized-route.ts` (nuevo)**: maneja carga, errores, obtención de GPS foreground estricta sin coordenadas inventadas (AC8), y recálculo automático al volver a la pantalla tras completar una parada en un wizard vía `useFocusEffect` (AC7).
- **ETA como estimación (AC11)**: todos los tiempos estimados se formatean explícitamente con copy "aprox." (`formatEstimatedArrival`).
- **Modo Demo para desarrollo (`__DEV__`)**: accesible desde el estado vacío ("Sin paradas asignadas"), error o sin GPS en builds de desarrollo, permitiendo visualizar la ruta completa con polilínea trazada (Córdoba → Las Mulitas → Oncativo → Villa María) e interactuar con el flujo sin tener que generar manualmente viajes con estados complejos en base de datos.
- **Acción contextual por parada (AC9)**: la parada activa ofrece el CTA principal ("Retirar paquete" / "Entregar paquete") navegando directamente a sus respectivos wizards (`/shipments/:id/pickup` o `/shipments/:id/delivery`) vía `onPressAction`, diferenciado del enlace secundario "Ver envío" (`onPressShipment`) que lleva al detalle.
- **Centrado de cámara, sincronización bidireccional y navegación multi-parada en Google Maps**: `RouteMap` utiliza `StyleSheet.absoluteFill` para garantizar un renderizado robusto en iOS/Yoga sin colapsos de altura. El botón "Abrir en Maps" genera una ruta completa multi-parada secuenciada respetando el `stopOrder`, configurando el origen (GPS del transportista o dispositivo), paradas intermedias ordenadas (`waypoints`) y destino final en la última parada.
- **Sincronización bidireccional y selección visual (AC4)**: Cualquier parada puede seleccionarse en el mapa o bottom sheet para desplegar su detalle individual con "Ver envío". El botón de acción rápida ("Retirar/Entregar paquete") se reserva exclusivamente para la próxima parada activa, sin sombras superfluas (`shadow-sm` removido) y con tokens consistentes (`h-11`, `rounded-[10px]`).
- **Distinción visual estricta de paradas**: Cuadrado redondeado (`borderRadius: 8`) para retiros y círculo completo (`borderRadius: 999`) para entregas, con fondo `#0A0A0B` (o `#E5484D` por demora) y número blanco de alto contraste sin artefactos de borde subpíxel.
- **Formato de duración y ETA amigable**: Función `formatDuration` que convierte minutos a formato legible (ej. `115 min` a `1h55min`, y `< 60` a `X min`).
- **Spinner nativo consistente**: `RefreshControl` y loading con spinner en negro `#0A0A0B`.
- **Prevención de marcadores congelados en refetch (AC5)**: `tracksViewChanges` incorpora `stops` en su array de dependencias (`[selectedStopOrder, activeStopOrder, stops]`) para re-habilitar el snapshotting nativo durante 600ms ante refetches o cambios de ventana horaria (`outsideTimeWindow`), asegurando que el marcador cambie de color inmediatamente.
- **Prevención de race conditions y limpieza de errores**: `useOptimizedRoute` incorpora un contador de secuencia (`requestSeqRef`) e invalidación en pérdida de foco para descartar respuestas desfasadas, y limpia `route` ante un refetch fallido.
- **Actualización manual con pull-to-refresh**: `StopList` integra `RefreshControl` y tipado estricto `GestureResponderHandlers` (sin `any`), además de un botón de refresco manual en la isla superior durante viajes activos.
- **Cliente HTTP consistente**: `shipmentsClient.getMyRoute` utiliza el objeto `query` de `httpClient.get` y `getById` mantiene aislamiento estricto sin scope creep de demo.

- **Compatibilidad con MOVO-235 (`tripId`)**: `shipmentsClient.getMyRoute(coords, tripId?)` y `useOptimizedRoute(tripId?)` preparados para aceptar opcionalmente un `tripId` (por parámetro y por query param en `/route?tripId=...`), manteniendo retrocompatibilidad total si no se envía.

### MOVO-199 — Wizard de entrega del transportista: proximidad, evidencia y generación de QR

Hermano de `MOVO-198` (retiro, ya en `develop`), con los roles del handshake
**invertidos** (confirmado contra `handshake.service.ts`): el **transportista**
saca las fotos y **genera** el QR (`MOVO-197` + `useHandshakeQr`/`HandshakeQrCard`,
ya existentes de la implementación original de `MOVO-159`); el **receptor**
escanea, fuera de este wizard (`MOVO-160`). Ruta nueva de 5 pasos bajo `app/(app)/
shipments/[id]/delivery/` (`_layout.tsx` + `index.tsx`/`resumen.tsx`/`aviso.tsx`/
`evidence.tsx`/`qr.tsx`/`success.tsx`), `src/hooks/use-delivery-wizard.ts` (gate,
calcado de `use-pickup-wizard.ts`).

- **Extensión de alcance sobre el AC2 literal del ticket (4 pasos), pedida
  explícitamente por el usuario**: "deberíamos verificar la ubicación de entrega,
  igual que en el retiro, es una de las características principales de Movo" — se
  suma un paso 1 de proximidad/GPS contra `shipment.deliveryLat/Lng`, igual que el
  AC4 de `MOVO-198` para retiro. Wizard final: geo → resumen → aviso → evidencia →
  QR → confirmación.
- **El aviso del AC4 ("el receptor tiene que abrir su app y escanear") es un paso
  propio (`aviso.tsx`)**, no una card dentro del resumen (así era en la primera
  versión, y el usuario lo pidió igual que en el retiro): espejo de `pickup/qr.tsx`
  con el nombre real del receptor. Va antes de la evidencia, igual que en el retiro,
  para que el receptor tenga el tiempo de las fotos para abrir la app.
- **`ProximityGeoScreen` extraído** (`components/shipments/proximity-geo-screen.tsx`)
  del antiguo `pickup/index.tsx`: ese archivo (mapa real + pulso GPS + círculo de
  100m, ~300 líneas) no tenía nada específico de pickup pese al nombre, ya recibía
  coordenadas por parámetro. Ahora es un componente compartido parametrizado
  (`targetLat/Lng`, `counterpartId`/`counterpartFallbackLabel`, copy por prop —
  género de "el retiro"/"la entrega" en español no se puede derivar de un
  sustantivo genérico) — `pickup/index.tsx` y `delivery/index.tsx` son wrappers
  delgados. `usePickupProximityCheck`/`use-pickup-proximity-check.ts` renombrados a
  `useProximityCheck`/`use-proximity-check.ts` en el mismo movimiento, sin cambio de
  comportamiento (mismos 100m). `components/shipments/pickup-wizard-step-header.tsx`
  también renombrado a `wizard-step-header.tsx` (`WizardStepHeader`) — no tenía
  nada de pickup, solo el nombre lo sugería.
- **`useHandshakeQr` gana `onEvidenceMissing` opcional** (mismo patrón
  retrocompatible que `onEvidenceMissing` de `HandshakeScanStep`, MOVO-198): un
  rechazo por `DELIVERY_EVIDENCE_MISSING`/`PICKUP_EVIDENCE_MISSING` en `generate()`
  invoca el callback en vez de setear el error genérico — cubre el AC7 (vuelve al
  paso de evidencia con el motivo). Deliberadamente NO vuelve el status a `"idle"`
  en ese branch (retomaría el efecto de disparo automático en loop contra el mismo
  motivo mientras el `router.replace` del caller todavía no desmontó el
  componente). La pantalla standalone `/handshake` y `/dev-handshake` no pasan el
  callback, sin cambio de comportamiento ahí.
- **`ConfirmHandshakeResult` sintético en `delivery/qr.tsx`, no real**: a
  diferencia de `pickup/scan.tsx` (que llama `confirmHandshake` y obtiene la
  respuesta real del servidor), acá el transportista nunca confirma — el receptor
  lo hace, fuera de este wizard. Lo único que este paso sabe es que el polling de
  `useHandshakeQr` detectó el cambio de estado (AC6, navegación automática al paso
  5) — `previousStatus`/`status` se completan con certeza (el gate ya garantiza
  `IN_TRANSIT` de entrada), `distanceM` queda en `0` (sin equivalente real del lado
  del cedente, y `HandshakeConfirmationResult` no lo renderiza).
- **AC9 (acceso a calificar desde el éxito)**: `HandshakeConfirmationResult`
  (compartido con pickup) gana `secondaryCtaLabel`/`onSecondaryCtaPress`
  opcionales, retrocompatibles — un botón outline dentro de la misma hoja blanca,
  debajo del CTA primario. Primer intento (un `Pressable` absolutamente
  posicionado flotando sobre el componente) se descartó por superponerse con el
  CTA que ya vive dentro de la hoja animada; la prop nueva evita esa colisión de
  layout. `delivery/success.tsx` lo usa para abrir `RatingSheet` (MOVO-153)
  directo con el receptor como target — reusa el componente tal cual, sin
  reimplementar nada de la lógica de calificación. `useShipment(result.shipmentId)`
  resuelve el `receiverId` con la misma query key que ya consume
  `HandshakeConfirmationResult` internamente (TanStack Query dedupea).
- **Wiring del punto de entrada real**: `app/(app)/route/index.tsx` (MOVO-207)
  tenía `isActionDisabled={(stop) => stop.type === "delivery"}` con un comentario
  explícito "La entrega no tiene wizard todavía" — removido, `handlePressStopAction`
  ahora navega a `/shipments/:id/delivery` para paradas de entrega, simétrico a
  pickup.
- **Botón "Confirmar entrega" del detalle del envío (`shipments/[id].tsx`),
  dejado intacto**: sigue apuntando a `/handshake` (la pantalla standalone de
  `MOVO-159`) — mismo criterio que `MOVO-198` aplicó simétricamente para "Confirmar
  retiro" (tampoco se rewireó). El wizard nuevo se alcanza solo desde el mapa de
  ruta (`MOVO-207`).

Tests nuevos: `test/use-delivery-wizard.test.ts` (gate, calcado del de pickup —sin
el caso `unfunded`, no hay estado intermedio equivalente del lado de entrega),
`test/delivery-wizard-screens.test.tsx` (_layout + los 5 pasos), casos nuevos en
`test/use-handshake-qr.test.tsx` (`onEvidenceMissing`, con y sin callback) y en
`test/handshake-confirmation-result.test.tsx` (CTA secundario). Ajustados sin
cambio de comportamiento: `test/pickup-wizard-screens.test.tsx` (un testID de
marcador pasó de `pickup-geo-map-pickup-marker` a `-target-marker`, genérico tras
la extracción), `test/use-proximity-check.test.ts` (renombrado junto con el hook),
caso nuevo en `test/route-screen.test.tsx` (CTA de entrega habilitado). 146/146
suites, 1211/1211 tests. `tsc --noEmit` limpio.

**Rediseño del paso del QR (post-QA, aplica también al QR del emisor en el retiro,
`shipments/[id]/handshake.tsx` — ambos montan `HandshakeQrCard`).** Sin countdown ni
barra de progreso: `useHandshakeQr` renueva el nonce solo, 3s antes del `expiresAt` del
backend (`HANDSHAKE_QR_REFRESH_LEAD_MS`), dejando el QR vigente en pantalla mientras
pide el siguiente — el estado `"expired"` y `secondsLeft`/`progressPercent` ya no
existen. Solo un error (GPS, distancia, red) corta la renovación, saca el QR y ofrece
"Reintentar". Visualmente, la sombra queda solo en el recuadro blanco del QR (antes la
tenía la card contenedora y el logo central). `useScanBrightness` (nuevo, sobre
`expo-brightness` — **módulo nativo nuevo, requiere rebuild del dev client**) sube el
brillo al máximo mientras el QR está montado y lo repone al desmontar o pasar a
background (iOS guarda el valor previo; Android usa `restoreSystemBrightnessAsync`).
Mock global en `test/mocks/expo-brightness-mock.js`. El encabezado (badge lima +
`text-title`/`text-body`) quedó alineado arriba igual que el paso de evidencia, con el
QR centrado en el espacio restante (el aviso "se renueva solo" va en absoluto debajo
para no correr el centrado, y el paso del wizard usa un `View` plano en vez de
`ScrollView` para que ese espacio ocupe todo el alto), y se sacó el bloque `__DEV__` de "Simulación &
Pruebas" (`onSimulateScan` ya no existe) — para probar sin segundo dispositivo queda
`/dev-handshake`.

**Fixes de review (PR #188):**
- **El QR no se traba si el receptor confirma justo antes de una renovación**:
  `generateHandshake` falla contra un envío que ya avanzó de estado, y antes el `catch`
  cortaba el polling y mostraba un error sin salida. Ahora `useHandshakeQr` consulta
  el envío (`checkConfirmed`, la misma función que usa el polling) antes de mostrar
  cualquier error, y si ya se confirmó va al éxito.
- **El gate de `pickup/_layout.tsx` y de `delivery/_layout.tsx` queda fijo una vez que
  dio `ready`**, en vez de protegerse solo con el resultado guardado: un refetch que
  viera `delivered`/`in_transit` antes de que el paso guardara el resultado desmontaba
  los pasos y tapaba la pantalla de éxito.
- El paso del QR de entrega muestra `HandshakeDeviceKeyWarning` (antes ignoraba la
  clave y quedaba en `idle` sin motivo ni reintento). Además, `EvidenceStatusError`
  (nuevo, compartido con `pickup/scan.tsx`) muestra el error cuando falla la consulta
  de evidencia sin datos en caché: antes redirigía a evidencia en bucle.
- `useScanBrightness` repone el brillo con cualquier estado distinto de `active`
  (incluye `inactive` en iOS) y encola las llamadas nativas para que un `restore()`
  al desmontar nunca quede antes de un `raise()` en vuelo.

Pendiente / fuera de alcance: DoD de dos dispositivos reales (transportista genera,
receptor escanea) y prueba en dispositivo físico de cámara/GPS — no verificables en
este entorno, mismo criterio ya documentado en MOVO-198/159/160.

### MOVO-247 — Splash screen animado (opción "1A · Expansión", Claude Design)

Reemplaza el splash "horrible" que había hasta acá: un `expo-splash-screen` nativo
sin imagen (fondo en blanco, sin marca) seguido de un `ActivityIndicator` genérico
en `app/index.tsx` mientras se resolvía la sesión, y encima un salto visible ("push")
si esa resolución terminaba mandando a Home/Kyc — se veía la pantalla de Bienvenida
un instante antes de la navegación automática. Implementación fiel a la opción "1a ·
Expansión" del prototipo de Claude Design (proyecto "Launch screen con animación de
logo", leído vía `DesignSync` — el isotipo respira en grises mientras carga, se
enciende en lime de adentro hacia afuera y se expande desde el centro revelando la
app).

- **`components/splash/animated-splash.tsx` (nuevo)**: no es una traducción literal
  del `clip-path` que arma el `.dc.html` del prototipo — `react-native-svg` no lo
  aplica de forma confiable (mismo gotcha ya documentado en `app/(auth)/kyc.tsx`
  para un `<image>` recortado). En su lugar, cada uno de los 4 anillos del isotipo
  (mismos radios relativos que `MovoIsotype`) apila 3 discos planos (base gris,
  resalte de "respiración", lime de salida) que se cross-fadean por opacidad —
  matemáticamente equivalente al `lerp` de color del mock (alpha-blend de un color
  sólido sobre otro) sin depender de `interpolateColor`. El "revelado" final tampoco
  es un clip-path creciente sobre la app: es un fundido a opacidad 0 de TODO el
  overlay una vez que el conjunto ya terminó de expandirse — la app real ya está
  montada y navegada detrás (ver el punto de "sin push" más abajo), así que un fundido
  simple alcanza y es mucho más robusto que intentar clonar el `clip-path` del mock.
- **Nota de consistencia de color del ticket (AC5), resuelta sin excepción real**: el
  prototipo ya trae dos variantes propias (light/dark) — el splash sigue el
  `colorScheme` del sistema igual que el resto de la app (MOVO-73), sin ningún
  conflicto real con el manual de marca que negociar.
- **Sin push visible (arquitectura de boot)**: antes, `app/_layout.tsx` montaba TODO
  el árbol (incluido `<Stack>`) recién cuando fuentes+apiOverride+sesión estaban
  listos, y solo ahí `app/index.tsx` arrancaba a resolver a dónde navegar — con el
  splash nativo ya escondido en ese momento, el usuario veía la Bienvenida un
  instante antes del salto. Ahora el árbol real se monta apenas hay fuentes
  (`fontsLoaded`, lo único que el propio `AnimatedSplash` necesita para su wordmark)
  y el splash JS quedó como overlay encima de `<Stack>`, tapando esa resolución
  mientras corre detrás. `src/store/boot-store.ts` (`useBootStore`, Zustand chico
  nuevo) expone `initialRouteResolved`, que `app/index.tsx` prende recién cuando ya
  llamó (o decidió no llamar) a `router.replace` — el splash no empieza su salida
  hasta que esa señal, más fuentes/apiOverride/sesión, estén todas en `true`
  (`bootReady`). Cuidado documentado inline: `app/index.tsx` no puede marcar
  "resuelto" apoyándose solo en `resumeChecked`/`!isAuthenticatedSession` — mientras
  `authStatus` sigue en `"checking"` esa combinación da un falso negativo (todavía no
  se sabe si hay sesión) y revelaría la Bienvenida un instante antes de que el efecto
  de arriba redirija.
- **`LegalAcceptanceEntryMount` (MOVO-229) retrasado hasta que el splash ya
  terminó**: `LegalEntrySheet` se presenta con el `Modal` nativo de RN (una capa por
  fuera del árbol de views normal) — si se montara antes, podría aparecer POR ENCIMA
  del splash a mitad de su animación en vez de quedar detrás, sin relación con el
  z-order de JSX que sí respeta el resto del árbol.
- **Pedido explícito del usuario: mínimo ~3s de animación visible** aunque el boot
  real termine antes (para poder apreciar el efecto) — implementado redondeando ese
  piso hacia arriba al próximo múltiplo del período de respiración (1.6s, tomado del
  prototipo) en vez de cortar a mitad de un pulso, mismo criterio que el propio mock
  documenta ("la salida siempre espera a que el loop termine su ciclo").
- **`app.config.js`**: el plugin `expo-splash-screen` gana `backgroundColor`/
  `dark.backgroundColor` (antes sin config, fondo en blanco fijo sin importar el
  tema) — ese splash nativo estático solo tiene que tapar el hueco hasta que hay
  fuentes cargadas, así que ya no necesita imagen propia.

Tests nuevos: `test/animated-splash.test.tsx` (se mantiene tapando mientras `ready`
es `false`, nunca termina antes de ~3s aunque `ready` sea `true` desde el arranque,
reintenta en el próximo límite de ciclo si `ready` llega tarde, limpia su timer al
desmontar), `test/boot-store.test.ts`, `test/welcome-screen.test.tsx` (primer test de
`app/index.tsx` en el repo — cubre puntualmente la señal `initialRouteResolved` en
los 5 caminos de boot, no el contenido visual ya cubierto por los tests de
`welcome-go-register`/etc. de otras US). 147/147 suites, 1187/1187 tests en
`movo-mobile`. `tsc --noEmit` limpio.

Pendiente / fuera de alcance: validado solo con el mock oficial de Reanimated (el
DoD del ticket pide validar en iOS y Android reales, no verificable en este entorno);
sin imagen propia para el splash nativo estático (decisión tomada acá, ver arriba) —
si más adelante se decide exportar un PNG del isotipo en reposo para ese frame
inicial, es un cambio acotado a `app.config.js` + el asset, sin tocar
`AnimatedSplash`.
### MOVO-244 — Batch de fixes: KYC, TyC obligatorios, sincronización de estado y varios de UI (`movo-mobile`)

Batch de correcciones y mejoras funcionales y de UI en `movo-mobile`:
- **KYC en revisión (`manual_review`)**: rediseño de la pantalla de revisión de DNI (`app/(auth)/kyc.tsx`) y licencia (`app/(app)/license-kyc.tsx`) según lineamientos Stitch. Card con isotipo/reloj de arena, copy con plazos claros (24-48 hs), eliminación del enlace "Ir al inicio" en verificación de DNI (el usuario no verificado no debe acceder a la app) y botón primario estandarizado `PrimaryButton` con padding seguro inferior. Soporte de visualización rápida vía query param `?status=manual_review` y acceso dev en Perfil (`__DEV__`).
- **Términos y condiciones obligatorios**: `components/legal/legal-entry-sheet.tsx` documenta `onDismiss?: () => void` opcional para retrocompatibilidad pero mantiene comportamiento modal estricto. En `/profile/legal/index.tsx` se bloquea el botón volver (chevron y botón físico de Android) cuando hay TyC pendientes de aceptación.
- **Pull-to-refresh y offsets**: agregado `RefreshControl` en Inicio (`app/(app)/(tabs)/home.tsx`) y Detalle de Envío (`app/(app)/shipments/[id].tsx`) con `progressViewOffset={32}` para evitar solapamientos con la barra de navegación.
- **Aceptación de ofertas y redirect**: al aceptar una oferta en `offers.tsx`, se invalida y refetchea `['shipments', 'detail', id]` y `ChooseOfferSuccessModal` muestra animación de barra de progreso con feedback háptico (`Haptics.notificationAsync`) antes de redirigir automáticamente al detalle del envío con el transportista asignado.
- **Formateo de tiempos de ruta**: `src/lib/shipment-format.ts` (`formatDurationMin`) formatea en horas y minutos (`X h Y min` / `X h`) cuando $\ge 60$ min. En `transport/[id].tsx` se mantiene en una sola línea (`shrink-0`, `numberOfLines={1}`).
- **Zoom de foto de perfil**: long press con feedback háptico (`Haptics.impactAsync`) sobre el avatar de perfil abre `PhotoViewerModal` tanto en el perfil público (`profile/[id].tsx`) como en el propio (`(tabs)/profile.tsx`).
- **Copy de precio en vista emisor y precio pactado**: se reemplazó "Precio sugerido" por "Costo aproximado" en `components/send/price-preview-card.tsx`. En Detalle de Envío (`app/(app)/shipments/[id].tsx`), al aceptar una oferta o contar con transportista asignado se exhibe la etiqueta "Precio pactado" (precio final/confirmado, no aproximado), resolviendo la omisión de persistencia de `agreedPriceArs` en `offer-repository.ts#acceptOffer` e integrando fallback defensivo en `getShipmentDetail`.
- **Handshake success**: extensión de un ~25-30% de la duración de las animaciones en `components/handshake/handshake-confirmation-result.tsx`.
- **Estado de envío `ASSIGNMENT_PENDING`**: se mantuvo texto "Sin asignar" conforme a que la saga completa de asignación y reserva de fondos corresponde a MOVO-210 / MOVO-208 / MOVO-209 / MOVO-211.

### MOVO-246 — Pantalla de configuración de notificaciones: toggle maestro, categorías y horario de silencio

Sub-issue mobile de MOVO-239 (backend hermano: MOVO-245, `svc-users`/`svc-shipments`/
`@movo/shared`, en PR al escribir esto). Reemplaza el placeholder "Notificaciones" de
Perfil → Configuración (`profile-settings-section.tsx`, MOVO-78) por un hub real
(`app/(app)/profile/notifications/index.tsx`, mismo patrón hub→sub-rutas que
`security.tsx`) + detalle por categoría (`[categoryId].tsx`) + horario de silencio
(`quiet-hours.tsx`), sobre el prototipo de Claude Design "Control de notificaciones
en settings" (`Notificaciones.dc.html`).

- **El prototipo define el lenguaje visual, no los datos**: el `.dc.html` hardcodea
  12 filas ficticias que no coinciden con el catálogo real de MOVO-245
  (`NOTIFICATION_CATEGORIES`/`NOTIFICATION_TRIGGERS` de `@movo/shared`, subpaths
  `dist/config/notification-categories`/`dist/config/notification-templates`, nunca
  el barrel). Catálogo real al momento de MOVO-246: implementadas →
  `custody`/`offers`/`ratings`/`shipments` (sección "sending") y `trips` (sección
  "carrying"); "Pronto" → `proximity`/`payments` (sending), `kyc`/`account_security`
  (account), `chat`/`disputes` (conversations). MOVO-274 pasó después `kyc` y
  `account_security` a implementadas (ver `shared/movo-shared/HISTORIAL.md`): hoy los
  "Pronto" son `proximity`/`payments`/`chat`/`disputes`, y los tests que necesitan un
  ejemplo de "Pronto" usan `chat`. Sin canal "app" (in-app, no existe todavía) y sin el punto "live"/
  banners `critical`/`warnText` por fila del prototipo — ese campo no existe en
  `NotificationCategoryDefinition`, era solo del JS de Claude Design.
- **Toggle maestro (AC1) es una fila agregada sobre el prototipo**, que no lo tenía
  — el ticket lo pedía explícito para cumplir el AC1 del padre (MOVO-239). Apagarlo
  solo atenúa (`dimmed`) las categorías de abajo, no bloquea sus toggles: se pueden
  seguir preconfigurando, quedan respetadas apenas se vuelve a prender el maestro.
- **`components/ui/toggle-switch.tsx` (nuevo)**: primer toggle/switch del repo — ni
  el `Switch` nativo de RN se usaba en ningún lado. Pill 46×28 + knob animado
  (Reanimated), fiel a la función `sw()` del prototipo (mismo recorrido de 18px).
  Props `disabled` (no dispara `onChange` — categorías "Pronto" o permiso del SO
  bloqueado) y `dimmed` (solo opacidad, sigue tocable — toggle maestro apagado).
- **Horario de silencio**: a diferencia del resto de la pantalla, se mantiene el
  comportamiento de tap-to-cycle del prototipo tal cual (arrays fijos `HOURS`/
  `HOURS_END`, franja nocturna), no un `SelectField` de 48 opciones — decisión
  explícita del ticket ("UI completa del prototipo" para esta parte). Callout de
  excepción con copy genérico: ninguna categoría implementada es `quietHoursExempt`
  todavía, así que no promete un caso concreto que no pasa.
- **Detalle de categoría**: lista los triggers reales (`displayCopy` de
  `NOTIFICATION_TRIGGERS`, que ES el copy real del push, no una redacción aparte)
  filtrados por `category`. Una categoría "Pronto" no tiene ningún trigger real que
  listar — mensaje explícito ("Todavía no está disponible...") en vez de inventar
  filas ficticias, mismo principio ya aplicado en `security.tsx`/`legal/index.tsx`.
- **`src/api/notification-preferences-client.ts`** (`GET`/`PUT
  /users/me/notification-preferences`) + **`src/hooks/use-notification-preferences.ts`**
  (`useNotificationPreferences`/`useUpdateNotificationPreferences`, mismo criterio
  `setQueryData` que `useUpdateProfile` — el `PUT` devuelve el recurso completo, así
  que el toggle maestro, horario de silencio y cada categoría comparten una sola
  query key sin refetch extra entre ellos).
- **`src/lib/notification-permission.ts`** (`getNotificationPermissionStatus`,
  `Notifications.getPermissionsAsync()` de solo lectura, nunca pide el permiso) +
  banner "Push bloqueado" (`components/notifications/notification-permission-banner.tsx`,
  `Linking.openSettings()`) — AC4: ningún toggle miente sobre un efecto que no va a
  pasar si el SO ya bloqueó las notificaciones. Se refresca en cada foco de pantalla
  (`useFocusEffect`) para reflejar la vuelta desde Ajustes.
- **Sin dedicated hook test** para `use-notification-preferences.ts` (mismo criterio
  ya aceptado para `use-profile.ts`/`use-shipments.ts`/`use-offers.ts` — ninguno
  tiene test propio, se ejercitan vía el cliente HTTP y las pantallas que los
  consumen mockeando el módulo del hook).

Tests nuevos: `test/notification-preferences-client.test.ts`,
`test/notification-settings-format.test.ts`, `test/toggle-switch.test.tsx`,
`test/notification-permission-banner.test.tsx`,
`test/notification-category-row.test.tsx`, `test/notifications-hub-screen.test.tsx`,
`test/notification-category-detail-screen.test.tsx`,
`test/quiet-hours-screen.test.tsx`, caso agregado a
`test/profile-settings-section.test.tsx`. 147/147 suites, 1137/1137 tests en verde.
`tsc --noEmit` limpio.

Pendiente / fuera de alcance: MOVO-245 (backend) sigue en PR sin mergear a
`develop` — el `dist/` de `@movo/shared` usado durante esta US quedó de una sesión
anterior en la misma rama; correr `npm run build` en `shared/movo-shared` de nuevo
una vez que ese PR mergee y `develop` traiga el `dist/` real. No probado en device.

### MOVO-203 — [movo-mobile] Emisión de ubicación del transportista en foreground y background

Implementación del tracking y reporte de ubicación del transportista durante el
transporte activo (fase 1: foreground + offline FIFO):

- **División de alcance con MOVO-242**: El issue MOVO-242 fue creado en Linear
  (21/09/2026) para desacoplar el background headless con `expo-task-manager` y el
  profiling de batería de 1 hora. MOVO-203 implementa toda la arquitectura central
  de tracking en foreground, cola offline FIFO persistida, sincronización reactiva,
  permisos contextuales e indicadores de UI.
- **`src/api/shipments-client.ts`**:
  - `reportPosition(shipmentId, { lat, lng, accuracyM, capturedAt })` (`POST /shipments/:id/positions`).
  - `getTransporting()` (`GET /shipments/transporting`).
- **`src/location/location-service.ts`**:
  - `LocationService` (singleton): administra la captura GPS con `expo-location`
    (`Location.Accuracy.Balanced`) cada 25 segundos (configurable).
  - Cola offline FIFO en memoria y persistida en `expo-secure-store`
    (`SECURE_STORE_KEYS.carrierLocationOfflineQueue` — estrictamente sin AsyncStorage).
  - Preserva el `capturedAt` original de cada muestra GPS.
  - Al recuperar conexión (o en `flushQueue`), drena la cola en estricto orden FIFO.
  - No encola ni reintenta errores terminales 403 (`SHIPMENT_NOT_IN_TRANSIT`) o 404
    para no envenenar la cola.
  - Se detiene inmediatamente (`stopTracking`) al completar entregas o no tener envíos
    activos en tránsito (AC5, AC7).
- **`src/hooks/use-carrier-tracking.ts` y coordinación en `app/_layout.tsx`**:
  - `useCarrierTrackingCoordinator`: montado una sola vez a nivel de sesión en
    `app/_layout.tsx` (`CarrierTrackingCoordinatorMount` dentro de `QueryClientProvider`),
    siguiendo el patrón establecido de `usePushNotifications` y `useDeviceKeyBootstrap`.
    Sincroniza periódicamente `getTransporting()` filtrando envíos `in_transit`, ejecuta el
    chequeo inicial de permisos y coordina `locationService.updateActiveShipments()`.
  - `useCarrierTracking`: hook consumidor liviano para componentes visuales
    (`TrackingActiveIndicator`), que se suscribe al singleton `locationService` sin duplicar
    peticiones de red ni listeners.
  - `permissionGranted` vive centralizado en `locationService`: el otorgamiento o rechazo
    se sincroniza instantáneamente entre todas las pantallas montadas sin desfasajes de estado.
- **UI Components**:
  - `components/location/tracking-permission-modal.tsx`: Modal explicativo que
    antecede al diálogo del sistema operativo (AC4).
  - `components/location/tracking-active-indicator.tsx`: Banner/pill informativo reactivo
    que comunica si se está transmitiendo en vivo ("X envíos pendientes de entrega"),
    si el permiso fue denegado (abre modal explicativo) o si no hay red ("Sin conexión
    a internet"), ajustado a ancho completo en Home y márgenes estándar en Transportar (AC8).
  - Integrado en `app/(app)/(tabs)/home.tsx` y `app/(app)/(tabs)/transport.tsx`.
- **Herramientas de desarrollo (`__DEV__`)**:
  - `app/dev-shortcuts.tsx` y `components/dev/DevShortcutsScreen.tsx`: pantalla centralizada
    de atajos dev exclusivamente disponible en desarrollo, incluyendo simulación de tracking
    con envío de prueba y traslado del disparador de demo de ruta (limpiando código muerto en `route/index.tsx`).
- **`app.config.js`**: Justificaciones de uso de ubicación en primer plano redactadas
  específicamente para la experiencia de entrega en tiempo real.

### MOVO-242 — [movo-mobile] Emisión de ubicación del transportista en background: permisos en dos etapas, cadencia reducida y cola en archivo

Implementación del tracking en segundo plano (`expo-task-manager` + `expo-location`),
permisos en dos etapas, migración de cola offline a archivos (`expo-file-system`),
reporte unificado en lote (`POST /shipments/positions`), ciclo de vida por viaje
y descarte de envíos rechazados con `SHIPMENT_NOT_TRACKABLE`:

- **Configuración nativa y Stores (`app.config.js`)**:
  - `NSLocationAlwaysAndWhenInUseUsageDescription` y `NSLocationAlwaysUsageDescription` con textos reales y específicos de auditoría de App Store.
  - `UIBackgroundModes: ["location"]` en iOS.
  - Permiso `ACCESS_BACKGROUND_LOCATION` y plugin `expo-location` con `isAndroidBackgroundLocationEnabled: true` y notificación foreground en Android.
- **Almacenamiento de cola offline en archivo y mutex (`src/location/offline-queue-storage.ts`)**:
  - Migración desde `expo-secure-store` (límite ~2 KB) hacia almacenamiento de archivo en `expo-file-system.documentDirectory/movo_carrier_queue.json` (hasta 100 posiciones, ~15 KB).
  - Mutex asíncrono para serializar operaciones de I/O (`withLock`) y remoción atómica (`removeSentPositions`) releeyendo la cola para no pisar posiciones encoladas concurrentemente durante el envío de red.
  - Persistencia de contexto de tracking (`movo_carrier_tracking_context.json`) para restaurar `tripId` y `shipmentIds` ante un reinicio del proceso en modo headless por el SO.
- **Cliente API batch y Trips (`src/api/`)**:
  - `shipmentsClient.reportPositionsBatch(positions: BatchPositionItemInput[])` contra `POST /shipments/positions`.
  - `tripsClient.list(params?: ListTripsParams)` soporta `status` para consultar `status=active` evitando perder el viaje activo por paginación histórica.
- **Background Task Headless (`src/location/tracking-task.ts`)**:
  - Tarea registrada con `TaskManager.defineTask(MOVO_CARRIER_BACKGROUND_TRACKING_TASK)` montada en `app/_layout.tsx`.
  - Cadencia reducida de background: 45s (`timeInterval: 45_000`, `distanceInterval: 30`, `accuracy: Balanced`).
  - Vaciado unificado en lote sin carrera de datos; ante HTTP 429 aplica backoff exponencial sin descartar posiciones.
  - Manejo de respuestas por ítem: ante `SHIPMENT_NOT_TRACKABLE` (código backend de MOVO-251), desvincula el envío individual del tracking sin apagar el viaje y actualiza el contexto persistido.
  - Restauración automática del contexto de tracking en disco ante ejecución headless.
- **Ciclo de vida por Viaje y Envíos Trackeables (`location-service.ts` y `use-carrier-tracking.ts`)**:
  - El tracking arranca cuando `Trip.status === "active"` (MOVO-252) y contiene envíos elegibles en `assigned` o `in_transit` (confirmado contra `TRACKABLE_SHIPMENT_STATUSES` de MOVO-251, excluyendo `assigned_unfunded`).
  - Se detiene inmediatamente cuando `Trip.status === "completed"` o `"cancelled"`, o en `logout`, o cuando no quedan paquetes por entregar.
  - Detección explícita de transición de viaje activo a finalizado (`prevActiveTripIdRef`) para apagar la tarea de fondo y timers.
- **Permisos en dos etapas y UI (`components/location/`)**:
  - `TrackingPermissionModal`: soporte para `stage="foreground"` (etapa 1) y `stage="background"` (etapa 2 con explicación de pantalla apagada / navegación alternativa).
  - `TrackingActiveIndicator`: soporta estado degradado `"Transmitiendo solo con app abierta"` cuando el permiso de background fue denegado, permitiendo continuar operando en foreground sin bloquear al transportista (AC3).

Tests:
- `test/offline-queue-storage.test.ts` (7 tests, incluye mutex atómico y persistencia de contexto)
- `test/tracking-task.test.ts` (7 tests, incluye headless recovery y no pisar cola)
- `test/location-service.test.ts` (8 tests)
- `test/use-carrier-tracking.test.tsx` (9 tests, incluye detección de viaje completado y filtrado active)
- `test/tracking-components.test.tsx` (11 tests, incluye stage background y estado degradado)
Total MOVO-242: 42 tests pasando. Suite completa movo-mobile: 166 suites, 1363 tests en verde.

### MOVO-173 — Estrellas de categoría en `RatingSheet` (`movo-mobile`)

Lado de captura de la calificación por categorías (backend en
`services/movo-svc-shipments/HISTORIAL.md`). `reputation-card.tsx` no necesitó cambios: ya
dibujaba `breakdown.categories` si existía.

- **`RatingTarget` gana `rateeRole: RatingRole`** (requerido): `resolveCounterparties`
  ya sabía estructuralmente el rol de cada contraparte, y `delivery/success.tsx` pasa
  `"receiver"`. Sin el rol no hay forma de saber qué categorías mostrar.
- **Las categorías salen de `@movo/shared/dist/config/rating-categories`**, nunca
  hardcodeadas en el componente: transportista → puntualidad/cuidado del paquete/
  comunicación; emisor y receptor → el mismo set, puntualidad/comunicación (decisión de
  producto tras probarlo: la primera versión daba "paquete listo"/"dirección clara" al
  emisor y nada al receptor). Reusa `StarRatingInput` (`size={20}`), `testID`
  `${testID}-category-${key}`.
- **La estrella general autocompleta las categorías** con el mismo valor (pedido de
  diseño tras probarlo), pero solo las que el usuario todavía no eligió a mano: una
  categoría tocada, o precargada al editar, nunca se pisa al cambiar el puntaje general
  (`touchedCategories`, un `ref`). Lo autocompletado se envía tal cual se ve. En edición
  el sheet reenvía el estado completo, porque el backend reemplaza en vez de mergear (una
  categoría ya cargada no se puede "des-calificar", solo cambiar).
- **Confirmación al enviar** (`components/shipments/rating-success-moment.tsx`): al
  terminar bien, el sheet vibra (`Haptics.notificationAsync(Success)`, mismo criterio que
  `ChooseOfferSuccessModal`) y reemplaza el formulario por un tilde dibujado con
  `strokeDashoffset` (mismo patrón que `handshake-confirmation-result.tsx`) durante
  `SUCCESS_HOLD_MS` (1100ms); recién ahí llama a `onSuccess`/`onClose`, así el banner del
  detalle aparece después del tilde y no encima. Mientras se ve no se puede cerrar el sheet,
  y `submitted` se resetea cuando termina de cerrarse (no al abrir, para no dejar un frame
  con el tilde viejo). Un envío que falla no vibra ni muestra el tilde.
- **`RatingTarget.photoUrl`** (opcional): el header del sheet muestra el `AvatarImage` de
  la persona calificada (iniciales si no tiene foto). Lo completan
  `shipment-ratings-card.tsx` y `delivery/success.tsx`, que ya tenían su perfil cargado.
- `ratings-client.ts`: `Rating`/`CreateRatingInput`/`UpdateRatingInput` ganan los 5
  campos opcionales.
- **Atajo de dev** (`components/dev/DevRatingSection.tsx`, montado en
  `DevShortcutsScreen`): abre el `RatingSheet` para cada rol del calificado y muestra las
  barras de `ReputationCard` con datos ficticios, sin armar un envío entregado. El envío
  del sheet es ficticio, así que enviar la calificación falla contra el backend real.

Pendiente / fuera de alcance: no probado en dispositivo.

### Rediseño del tab bar (sin ticket): Liquid Glass, selección deslizable y colapso al scrollear

Reemplaza la estética de MOVO-78 tomando como referencia `rit3zh/expo-motion-tabs` (una app
de ejemplo, no una librería: se copió la estética, no se sumó como dependencia).
`FloatingTabBar` pasa a una pill centrada que se ajusta al contenido, con `GlassView` de
`expo-glass-effect` (Liquid Glass nativo, iOS 26+; en Android e iOS anteriores cae al
`BlurView` de antes, porque ahí `GlassView` es un `View` plano). La selección es una sola
pill que se desliza con spring entre tabs y se puede arrastrar (`Gesture.Pan` con
`activeOffsetX`, así los taps siguen yendo a cada botón), y la barra se achica al
scrollear hacia abajo (`src/store/tab-bar-store.ts`, `useTabBarScrollHandler` en las 3
pantallas de tabs). `expo-glass-effect` es módulo nativo: requiere rebuild del dev client.

- `SceneDelegate` generado por `app.config.js` ahora llama a `makeKeyAndVisible()` al
  conectar la escena, y el plugin lo reescribe siempre (antes solo si no existía, así que
  ninguna corrección llegaba a un `ios/` ya generado). No resolvió el indicador de inicio
  de iOS que no se ve en ninguna pantalla — causa todavía sin encontrar.
- Pantallas con scroll dentro de `SafeAreaView` con `edges={["top","bottom"]}` cortan la
  lista encima del indicador (franja fija del color de fondo) en vez de dejarla pasar por
  debajo como en iOS. Corregido solo en `profile/edit.tsx` como prueba (`edges={["top"]}` +
  `insets.bottom` en el `paddingBottom` del scroll); falta el resto de las pantallas.


### MOVO-175 — Reportar y bloquear usuarios, cierre del lado mobile (DD-026)

Completa lo que MOVO-176 había dejado armado contra endpoints inexistentes. El menú de
`profile-actions-menu.tsx` alterna "Bloquear"/"Desbloquear" según `isBlockedByMe`, avisa el
resultado con `SuccessBanner` en `profile/[id].tsx` (antes no había feedback), y reportar
navega a su propia pantalla (ver abajo). Errores vía `friendlyErrorMessage`, con override del
`RATE_LIMIT_EXCEEDED` para el tope diario de reportes; se sacó el copy temporal del 404.

- **Pantalla nueva `profile/blocked-users.tsx`** desde "Cuenta y seguridad" (sección
  "Privacidad"): lista, desbloqueo confirmado con `Alert.alert`, estado vacío. Arriba,
  `BlockImplicationsCard` explica qué implica un bloqueo (cada fila es una regla que el
  backend aplica de verdad) — toda la pantalla es un solo scroll para que la card se vea
  también con la lista vacía, cargando o con error.
- **Pantalla `profile/[id]/report.tsx` (review de PR #193)**: un solo lugar para "mi reporte
  sobre esta persona". Sin reporte en revisión muestra `ReportForm`; con uno, `PendingReportView`
  (motivo, detalle y entradas ya enviadas, más un campo para sumar información vía
  `useAddReportEntry`, nunca edita lo enviado). Al crear, la misma pantalla pasa a mostrar el
  reporte con un agradecimiento y "Bloquear a {nombre}". Un 409 `REPORT_ALREADY_PENDING` (caso
  raro: reporte hecho desde otro dispositivo, o un reintento cuyo primer envío sí llegó) muestra
  el reporte existente con un aviso, sin trasladar lo escrito a ningún campo. Empezó como sheet del
  menú y se movió a pantalla porque el historial de entradas crece sin límite y el teclado
  dentro de un sheet con scroll anidado era frágil.
- **`usePendingReport` (`GET /users/:id/report`) lo lanza `profile/[id].tsx` en paralelo con
  el perfil**: el menú lo lee del caché (`staleTime` de 30s, sin segunda request) para
  ofrecer "Reportar a {nombre}" o "Ver tu reporte", ambas navegando a la pantalla de arriba.
- **Bloquear/desbloquear invalida más que el perfil** (`invalidateBlockDependentQueries`):
  el feed disponible, los matches de viaje y las ofertas de cualquier envío
  (`["shipments", id, "offers", ...]`, por predicado porque el id va en el medio de la key).

### MOVO-256 — Fotos en el reporte y rediseño de "Tu reporte" (mockup 1A de Claude Design)

`profile/[id]/report.tsx` con reporte en revisión sigue la opción 1A del proyecto "Reportar
usuario": el reporte como hilo. Card oscura de estado (`GridPattern` ganó `fade="top-right"` y
`cellSize` para el desvanecido radial del mockup), historial en línea de tiempo (lo original con
su motivo y cada entrada con fecha, `formatReportTimestamp`), "Tu seguridad" con bloquear como
acción secundaria (o "Bloqueaste a X" si ya está bloqueado) y composer fijo abajo tipo chat. El
agradecimiento con botón rojo de bloquear que aparecía al crear el reporte se fue: el card de
estado ya lo dice y bloquear queda siempre a mano. Los avisos ("Lo sumamos a tu reporte.",
"Bloqueaste a X.") son el toast flotante del mockup en vez de `SuccessBanner`.

- **Fotos (`use-report-photos.ts`)**: cada foto sube al elegirla (cámara o galería vía
  `Alert.alert`, comprimir → presign → PUT), así cada una muestra su estado; un error queda en
  la foto puntual y se reintenta tocándola. Mientras haya una subiendo o con error el envío está
  bloqueado: mandarlo igual la descartaría sin avisar. Las keys recién se asocian al enviar.
  Mismo flujo en el formulario de reporte nuevo (no cubierto por el mockup: fila de miniaturas +
  botón "agregar").
- Las fotos enviadas se ven en grilla de 4 por envío y abren `PhotoViewerModal`.
- El estado "Resuelto" del mockup no se implementó: `GET /users/:id/report` solo devuelve el
  reporte `pending`, un reporte revisado nunca llega a esta pantalla.

Pendiente / fuera de alcance: no probado en device (cámara/galería reales, teclado con el
composer fijo).

**Fixes de review (PR #198, Alena1812):**
- **Se podía perder una foto agregada mientras se enviaba la entrada**
  (`pending-report-view.tsx`): el botón de agregar foto solo se deshabilitaba al
  llegar a 4 fotos, no mientras `addEntryMutation.isPending` -- una foto elegida
  entre tocar "enviar" y que vuelva la respuesta no viajaba en el request y
  `draftPhotos.reset()` la borraba del borrador sin avisar. Ahora también se
  deshabilita mientras la mutación está en vuelo.
- **Las URLs de las fotos vencían en el visor** (`report-photos.tsx`): las
  presignadas duran 300s y la pantalla no volvía a pedir el reporte mientras
  estaba abierta -- tocar una miniatura pasado ese tiempo daba 403 de S3.
  `ReportPhotoGrid` gana `onOpen?: () => void`, llamado antes de abrir el visor;
  `report.tsx` lo conecta a `reportQuery.refetch()` (URLs frescas del último
  `GET /users/:id/report`).
### MOVO-174 — Conexiones mutuas: conectado al backend real

`MutualConnectionsRow`/`useMutualConnections`/`usersClient.getMutualConnections` ya existían desde
MOVO-176 esperando el endpoint; esta US es solo limpieza: `MutualConnections` pasa a importarse de
`@movo/shared/dist/types/user-profile` (antes tipo local) y se sacan los comentarios "todavía sin
backend". Con la decisión de privacidad (backend manda `sampleFirstNames` siempre vacío) el copy que se
ve es siempre el del conteo ("Ya envió con N personas con las que vos también enviaste"), sin nombrar a
nadie; la variante con nombres sigue soportada por el componente. Se agrega el test faltante de
`getMutualConnections` en `users-client.test.ts`.

- **Diseño ("anillos", elegido con el usuario entre 3 propuestas hechas sobre el manual de marca
  v1.0)**: sin card, un medallón de anillos concéntricos de 96px junto al copy, con eyebrow "EN COMÚN".
  Los anillos son las "capas de confianza" del símbolo de la marca: se suman hacia el centro según el
  conteo (1, 2 o 3 anillos) y el núcleo lleva el número en JetBrains Mono ("99+" si no entra). **Sin
  fotos ni iniciales de terceros** (decisión de privacidad, solo el conteo). Los elementos entran del
  centro hacia afuera, 200ms con el ease-out del manual y sin rebote; el medallón está oculto a lectores
  de pantalla (`accessibilityElementsHidden`) porque el copy dice lo mismo en texto. Anillos como
  `View`s con borde (no SVG), color del tema con alfa vía `useThemeColors().fg1`, así sirven en claro y
  oscuro. **Subió al hero de `profile/[id].tsx`**, debajo de `VerificationChips` (antes al final, tras
  las cards): es prueba social que ayuda a decidir.
- **Núcleo en Signal Lime, por pedido explícito del usuario, apartándose del manual**: el manual reserva
  el lima para estados activos/en vivo y lo prohíbe como decoración; acá es un acento deliberado (texto
  ink sobre lime, combinación que el manual sí permite). Es una sola constante (`LIME` en
  `mutual-connections-row.tsx`) si hay que revertirlo.
- **Copy: "Ya hizo envíos con N personas que vos también conocés"** — no "transportó paquetes de N
  conocidos": la conexión mutua cuenta contrapartes en CUALQUIER rol (emisor/receptor/transportista) de
  envíos entregados, así que "transportó" sería falso para quien solo envió o recibió. "Conocés" =
  personas con las que el viewer también hizo envíos.
- **Atajo de dev** (`components/dev/DevMutualConnectionsSection.tsx`, montado en `DevShortcutsScreen`):
  muestra la fila con datos de prueba (0, 1, 2, 3 y 150 conexiones para ver los anillos y el "99+")
  en un desplegable cerrado por defecto, para no alargar la pantalla de atajos. Sin
  variantes con nombre: el backend nunca manda `sampleFirstNames`. Para eso la parte visual se separó en `MutualConnectionsSummary` (recibe los
  datos por props); `MutualConnectionsRow` sigue siendo el que hace el fetch y lo usa.
- Claude Design no se pudo consultar (`DesignSync` pide `/design-login`): el diseño sale del manual de
  marca y del código de la pantalla; queda pendiente contrastarlo con el prototipo si hace falta.

Pendiente / fuera de alcance: no probado en dispositivo; requiere el backend desplegado.

### MOVO-204 — Mapa de seguimiento en vivo para emisor y receptor (`movo-mobile`)

Implementación del mapa táctico y bottom sheet interactivo para emisor y receptor (`app/(app)/shipments/[id]/tracking.tsx`) consumiendo telemetría en tiempo real sobre el canal WebSocket (`useShipmentChannel`) y el endpoint HTTP `GET /shipments/:id/positions/latest`.

- **Pantalla y Bottom Sheet de Seguimiento**:
  - Bottom sheet deslizable con física basada en `PanResponder` y `Animated.spring` (tensión 65, fricción 11, feedback háptico con `Haptics.impactAsync(Light)`), expandible y colapsable a su altura base (220px), sin `ScrollView` anidada para evitar conflictos de gestos con el mapa.
  - Tarjeta de contraparte integrada con `CounterpartCard` (muestra perfil público del transportista asignado, reputación, estado de verificación y navegación a `/profile/[id]`).
  - Hero ETA Card con llegada estimada aproximada (`~X min (aprox.)`) y distancia en km calculadas mediante Haversine sin datos ni barras de progreso ficticias cuando no hay telemetría.
  - Tarjeta técnica de destino con link directo a coordenadas lat/lng en Google Maps / Apple Maps.
  - Píldora de telemetría superior flotante con estados reales ("En vivo", "Sin posición", "Reconectando", "Pausado", "Finalizado"), sin indicadores de latencia ficticios.
  - Overlay terminal al recibir entrega finalizada (`delivered` / código 4009) informando el arribo del paquete y ofreciendo regreso a la app.
- **Cumplimiento estricto de Privacidad (DD-023)**:
  - El componente `LiveMap` (`components/tracking/live-map.tsx`) NO renderiza trazas históricas ni polilíneas pasadas del recorrido del transportista. Únicamente muestra la posición actual del conductor y el pin del destino.
  - Disclaimer de privacidad exacto según DD-023: "Solo se comparte la ubicación en tiempo real mientras el envío está en camino. No se almacena historial de rutas."
  - Al recibir estado `delivered` o código terminal `4009` del WebSocket, la UI finaliza el seguimiento y desactiva la telemetría.
- **Hooks de Sincronización y Resiliencia**:
  - `useShipmentChannel` (`src/hooks/use-shipment-channel.ts`): canal WebSocket resiliente con backoff exponencial progresivo (1s..30s), reconexión inmediata al volver de segundo plano (`AppState === "active"`), token dinámico vía `useAuthStore.getState().accessToken`, limpieza estricta de listeners en `unmount` para prevenir leaks de sockets concurrentes, y cierre terminal ante código `4009`.
  - `useLivePosition` (`src/hooks/use-live-position.ts`): combina fetch inicial HTTP contra `GET /shipments/:id/positions/latest` con updates WebSocket en vivo, evalúa obsolescencia de posición (> 120s / 2 min sin updates marca estado `stale` y "Pausado" con actualización de timer reactivo), contempla estado `no_position`, y calcula distancias mediante Haversine.
- **Acceso desde el Detalle del Envío y Home**:
  - En `app/(app)/shipments/[id].tsx`, solo emisor y receptor (no el transportista, que ve su propia pantalla de navegación) acceden a "Seguimiento en vivo" para envíos en curso (`assigned` o `in_transit`).
  - En la card de envío activo en inicio (`ActiveShipmentCard`), la acción tipada `live_tracking` navega directamente al mapa de seguimiento en vivo.
- **Soporte de Modo Demo**:
  - Parámetro `demo=true` y atajo en `DevShortcutsScreen` para probar la pantalla en desarrollo.
- **Tests**:
  - Unitarios y de integración para `useShipmentChannel` (`test/use-shipment-channel.test.ts`), `useLivePosition` (`test/use-live-position.test.ts`), `LiveTrackingScreen` (`test/live-tracking-screen.test.tsx`), `ActiveShipmentCard` (`test/active-shipment-card.test.tsx`), `activeShipmentCta` (`test/active-shipment-format.test.ts`) y endpoint backend `GET /shipments/:id/positions/latest` (`test/positions.routes.test.ts`).

### MOVO-253 — Elegir otro receptor tras un rechazo

Lado mobile del DD-027 (`rejected_by_receiver` deja de ser terminal, ver
`services/movo-svc-shipments/HISTORIAL.md`).

- **"Requiere tu atención"**: la tarea de rechazo pasa a una card propia
  (`AttentionRejectedCard`, kind `"rejected"`) con el nombre de quien rechazó, el motivo
  (`rejectionReason`), el plazo (`redesignationDeadlineLabel`, "Tenés hasta mañana
  18:00") y el CTA "Elegir otro receptor". Con el plazo vencido o nulo la tarea no se
  lista. La fuente pide solo los dos estados que generan tareas (`?status=`, AC8) —
  `http-client.ts` ahora serializa arrays como clave repetida.
- **`app/(app)/shipments/[id]/change-receiver.tsx`**: reusa `ReceiverSearchField`, que
  gana `excludeIds` (quienes ya rechazaron, sacados de los eventos, y uno mismo). Solo se
  elige la persona, la dirección no cambia.
- **Detalle (vista emisor)**: `RejectedReceiverBanner` con motivo, plazo y CTA; se
  re-renderiza al vencer (`useDeadlineExpired`). `canCancelShipment` incluye el estado.
- **Formato**: tono `warning`; `shipmentLifecycleStage` depende del rol (en curso para el
  emisor, terminado para quien rechazó). Línea de tiempo: "Elegiste otro receptor", y un
  rechazo anterior se muestra como "El receptor actual rechazó el envío" en vez de
  tomar el nombre del receptor actual.

Pendiente: no probado en device.

### MOVO-255 — Precio real y congelado en el resumen del wizard de envío

`RealPricingProvider` (`src/adapters/pricing-provider.ts`) contra `POST /shipments/quote`;
se borró `mock-pricing-provider.ts` y el flag `USE_MOCK_PRICING`. El resumen cotiza solo al
entrar (reusa la cotización guardada si sigue vigente) y manda el `quoteId` al publicar.

- **`priceQuote` del store** guarda `quoteId`/`expiresAt`/`highDemand`/`updated`. Los setters
  de tipo, peso, dimensiones y coordenadas de retiro/entrega la descartan solo si el valor
  cambia de verdad; descripción, receptor y franja no la tocan.
- **409 `QUOTE_EXPIRED`/`QUOTE_MISMATCH`**: se vuelve a cotizar, aparece "El precio se
  actualizó" y el botón vuelve a idle; nunca se reintenta la creación sola (AC4). Una
  respuesta de cotización que llega cuando el wizard ya tiene otros datos se descarta.
- Si pricing no responde se muestra "Precio a estimar" y se crea sin `quoteId` (el backend
  cotiza al crear), igual que antes.

Pendiente: el badge "Alta demanda en tu zona" (`highDemand` ya queda en el store) entra
con MOVO-254. No probado en device.

### MOVO-184 — Actividad reciente del home: prioridad por acción y expiración de terminales

Rediseño del widget "Actividad reciente" (`RecentShipmentsSection`) de Inicio para que los envíos más relevantes no queden ocultos detrás de cancelados o completados recientes. AC1 y AC2 resueltos 100% client-side sobre una ventana más amplia.

- **Tres consultas por grupo de estado** (review de la PR): `useRecentShipments` pide en curso, `delivered`/`completed` y `cancelled` por separado (20 c/u) y une el resultado. Una sola ventana de los 20 más nuevos dejaba afuera un envío en curso viejo o vaciaba el widget si los 20 eran cancelados vencidos.
- **`selectRecentShipments` puro y testeado** (`src/lib/recent-shipments-selection.ts`):
  - **Nivel 1 (Acción)**: Usa el mismo helper `presentMyShipment.strip` de MOVO-257, solo si es de `kind: "action"` (el aviso `warning` de "se cancela solo" no sube de nivel). Receptores pendientes de confirmar, emisores con ofertas, plazos por vencer o receptores a re-designar quedan siempre arriba.
  - **Nivel 2 (Ongoing)**: El resto de los envíos en curso.
  - **Nivel 3 (Historial)**: Envíos terminales.
  - Dentro de cada nivel se desempatan por `createdAt desc`.
- **Expiración a las 48h**: `cancelled` y `rejected_by_receiver` (vistos por el receptor) desaparecen del widget pasadas 48 horas desde `lastStatusChangedAt`. `delivered` y `completed` no expiran nunca (sirven de fallback).
- **Contador "N activos" no sufre regresiones (AC3)**: Sigue computando los envíos `"ongoing"` visibles en el widget (hasta 3), alineado con la expectativa visual de la lista mostrada debajo.
- **Aviso de ofertas recibidas (AC5)**: va en "Requiere tu atención" (`use-attention-tasks.ts`), no en la fila del widget — es una tarea `info` con `icon: "offers"` ("Recibiste N ofertas", card → detalle, "Ver ofertas" → `/shipments/:id/offers`). Cierra el gap que MOVO-193 había dejado documentado por falta de datos: el conteo sale de `pendingOffersCount` de `/mine` (MOVO-257), por eso `useAttentionSourceShipments` hace una consulta aparte de `published` con `withPendingOffers` (filtro de backend), para que no compita por lugar con las tareas de confirmar/redesignar (MOVO-253 AC8). Rechazar una oferta ahora invalida `["shipments","mine"]` para que el aviso no quede con un conteo viejo. El envío igual sigue arriba en "Actividad reciente" por el nivel 1 de AC1.

### MOVO-257 — Rediseño de "Mis envíos" para emisor y receptor

`app/(app)/shipments/index.tsx` rehecha sobre el prototipo "Mis envíos 4a": accesos por
rol ("Enviás"/"Recibís", con conteo y punto de acción), segmentado En curso/Historial,
filas con franja de acción (aceptar, elegir oferta, elegir otro receptor, aviso de
"por vencer sin ofertas") y filtros de Persona/Estado con etiquetas removibles.
`ShipmentCard` se borró; la presentación vive en `src/lib/my-shipments-format.ts`
(pura, testeada) y los componentes `my-shipment-row`/`my-shipments-controls`/
`my-shipments-filter-sheet`. El conteo de ofertas sale de `pendingOffersCount` de
`GET /shipments/mine` (ver `services/movo-svc-shipments/HISTORIAL.md`).

Alcance ampliado en la misma rama (probando en device, detalle en los comentarios del
ticket):
- **`expo-image` (módulo nativo, requiere rebuild del dev client)**: `components/ui/
  remote-image.tsx` es el único punto que carga imágenes por red — caché memoria+disco
  con clave estable (la URL sin query, `src/lib/remote-image.ts`), porque las fotos de
  envío son presigned GET que cambian en cada pedido y el `Image` de RN las volvía a
  bajar siempre. Skeleton/spinner, fundido y fallback. `useShipmentPhotos` con
  `staleTime` de 4 min (la firma vence a los 5). Las imágenes locales y los assets
  siguen con `Image` de RN. Mock propio en Jest (`test/mocks/expo-image-mock.js`): el
  real revienta al importarse por la integración con `expo-observe`.
- **`RouteMapCard`**: skeleton sobre todo el mapa mientras carga la ruta (antes dibujaba
  una recta que después se reemplazaba de golpe; la recta queda solo como fallback de
  error) y zoom out limitado a un nivel por debajo del encuadre. **Siempre con
  `maxZoomLevel` explícito**: en iOS (Google Maps, Fabric) min y max se aplican juntos
  y sin max queda en 0 — fijar un mínimo mayor cierra la app. Una prueba de animar la
  opacidad de la línea de base con `processColor` la dejó roja en nativo: la base
  quedó estática.
- **Paleta del mapa** (`src/constants/map-style.ts`, todos los mapas): calles en tres
  grises, gris propio para zonas urbanas, lima apagado para parques/deportes y más
  lavado para hospitales/escuelas/aeropuertos. `landscape.natural` descartado (teñía
  casi todo el mapa en rutas largas). Las reglas lima van al final: tienen que pisar el
  `visibility: off` de `poi`/`transit`.
- **Detalle del envío**: rol + código `#MOVO` bajo el título; el receptor no ve el
  precio; `CounterpartCard` sin estrellas si no hay calificaciones y badges cortos
  ("Pendiente"/"Aceptó"/"Rechazó").
- **`assignment_pending` ya no se lee como "sin transportista"**: es el estado final de
  toda oferta aceptada mientras no exista el hold de MP (MOVO-12/210). Pill "Asignado",
  el evento se titula por la elección ("Elegiste a Juan como transportista") con "Falta
  reservar el pago" de detalle, el paso pendiente es "Reserva del pago", y el `reason`
  de un evento solo se muestra en cancelaciones y rechazos (`shouldShowEventReason`: el
  resto es texto interno del backend, como "Oferta <uuid> aceptada").
- **Perfil público**: "Miembro desde hace…" (`formatMemberSince`, meses y años por
  calendario) en vez de la fecha ISO cruda, y `BrandAvatar` en la ficha de vehículo.

Pendiente: `offer-card.tsx` sigue mostrando estrellas vacías sin calificaciones;
expiración de envíos con transportista y cierre de viajes `active` derivados a
MOVO-258; no probado en device tras los últimos ajustes.

### MOVO-254 — Badge "Alta demanda en tu zona" junto al precio sugerido

`HighDemandBadge` (`components/shipments/high-demand-badge.tsx`) explica el recargo de
`demand_fuel_routes_v1` sin mostrar el porcentaje (ADR-021): pill en tinta sobre la card
lima de precio, y un tap despliega el texto de ayuda (no un tooltip flotante: medir la
posición con `measureInWindow` no es testeable en jest-expo, mismo gap que MOVO-29). El
componente no decide cuándo mostrarse; eso queda en cada caller.

- **Detalle (`shipments/[id].tsx`)**: `ShipmentSummary` suma `highDemand: boolean | null`.
  Se muestra solo al emisor, con `highDemand === true` (`null` no equivale a `false`) y
  sin precio pactado. Usa la misma condición que la etiqueta "Precio pactado"
  (`agreedPriceArs` o `carrierId`), no solo `agreedPriceArs` como decía el AC3: con
  transportista asignado la card ya no muestra el precio sugerido.
- **Resumen del wizard**: `PricePreviewCard` suma la prop `highDemand`; `SummaryStep` la
  pasa con `priceQuote.status === "ready"` y `priceQuote.highDemand === true` (el valor que
  guarda la cotización congelada de MOVO-255), así el badge corresponde siempre al precio
  mostrado.

Pendiente: no probado en device.
                                                                                   
### MOVO-252 — CTA "Iniciar viaje" para el transportista

Punto de entrada mobile para `POST /trips/:id/start` (MOVO-221 backend), permitiendo
transicionar un viaje de `declared` a `active` cuando tiene paquetes aceptados
(`hasAcceptedPackages: true`), desbloqueando el arranque del tracking en vivo (MOVO-251).
Diseño visual fiel al prototipo de Tomás ("Viaje del transportista.dc.html", MOVO-191):

- **`CarrierTripCta` (`components/trips/carrier-trip-cta.tsx`)**:
  - Estado `declared` con paquetes aceptados: botón primario "Iniciar viaje" (`bg-lime-500`,
    `text-ink-950`, altura de 52px, `font-sans-semibold`). Al presionar, ejecuta la mutación y
    muestra un spinner de carga.
  - Estado `active`: cambia a botón "Viaje en curso · ver mapa" (`bg-fg`, `text-bg`), que
    navega directamente a `/route?tripId=${trip.id}`.
  - Estado `declared` sin paquetes aceptados (o `cancelled`/`completed`): el CTA no se renderiza (AC8).
- **Pantalla de Inicio (`app/(app)/(tabs)/home.tsx` y `components/home/carrier-transporting-section.tsx`)**:
  - Incorpora la sección operativa "Estoy transportando", fiel al prototipo de Tomás (`Viaje del transportista.dc.html`, líneas 52-85).
  - Si el transportista tiene un viaje activo o viajes declarados con paquetes aceptados, muestra el encabezado con ícono, texto y contador de viajes, y la card con el CTA correspondiente ("Iniciar viaje" / "Viaje en curso · ver mapa").
  - Si no hay ningún viaje activo ni declarado con paquetes aceptados, no se renderiza nada.
  - Prioriza el viaje de hoy sobre fechas futuras o pasadas al ordenar los viajes declarados.
- **Ruta del transportista (`app/(app)/route/index.tsx`)**:
  - Al abrir `/route?tripId=...` para un viaje `declared` con paquetes aceptados, muestra el CTA
    "Iniciar viaje" en vez del estado genérico "Sin paradas asignadas". Al iniciar el viaje, pasa
    a `active` y calcula la ruta optimizada inmediatamente.
- **Tarjetas en Mis Viajes (`components/trips/trip-card.tsx` y `app/(app)/carrier/trips/index.tsx`)**:
  - `TripCard` gana los botones "Iniciar viaje" (declared con paquetes) y "Viaje en curso · ver mapa" (active).
  - Manejo de errores con Alert amigable ante fallos de red o backend.
- **Mapeo de errores (`src/lib/error-messages.ts` y `src/lib/trip-format.ts`)**:
  - 409 `TRIP_ALREADY_HAS_ACTIVE_TRIP`: "Ya tenés otro viaje en curso. Solo podés tener 1 viaje activo a la vez." (AC6).
  - 409 `TRIP_START_TOO_EARLY`: "Podés iniciar este viaje el {fecha}." con formateo en español (AC5).
  - 409 `TRIP_NOT_DECLARED`: "El viaje ya fue iniciado o finalizado."
  - Errores de red/servidor: mensaje amigable sin cambiar el estado local (AC4).
- **Cliente y Store**:
  - `src/api/trips-client.ts`: método `start(id: string): Promise<Trip>`.
  - `src/hooks/use-trips.ts`: hook `useStartTrip()` que invalida `["trips", "mine", "list"]`,
    `["trips", "detail", id]` y `["route"]`.

Tests agregados/actualizados:
- `test/trips-client.test.ts`: test de llamada a `POST /trips/:id/start`.
- `test/use-trips.test.tsx`: test de la mutación `useStartTrip`.
- `test/trip-format.test.ts`: tests de formateo de fechas y traducción de códigos de error de viaje.
- `test/carrier-trip-cta.test.tsx`: tests completos de renderizado según estado, botón de inicio, botón de mapa, banner de error e indicador de carga.
- `test/carrier-transporting-section.test.tsx`: tests unitarios de la sección "Estoy transportando" en Inicio.
- `test/home.test.tsx`: tests de renderizado y flujo de inicio en la pantalla de Inicio.
- `test/my-trips-screen.test.tsx`: tests de interacción de inicio y navegación en las tarjetas de viaje.
- `test/route-screen.test.tsx`: test de visualización de CTA y transición de inicio desde la pantalla de ruta.
- Cobertura: 182/182 suites pasando (1564 tests en `movo-mobile`). `tsc --noEmit` con 0 errores.

### MOVO-194 — Detalle del envío: vista del transportista y del receptor

`app/(app)/shipments/[id].tsx` completo para los tres roles, con CTA contextual por rol y
estado (`shipmentDetailCta`, `shipment-format.ts`; `assigned_unfunded` muestra texto, no botón).
El transportista ve "Te queda" con la tasa de comisión del cliente. El receptor ve el mapa completo con
retiro y entrega, igual que el resto de las partes (revierte el AC4 original, que ocultaba el retiro exacto
con `pickup={null}` + `pickupLabel`; la card "Voy a recibir" del Home sigue mostrando solo la localidad). `EvidencePhotosSection` (fotos por stage, también en `transport/[id].tsx` solo para el
transportista asignado) reemplaza la tira de `PackageCard`. Fuera del ticket, en el mismo PR:
el Home lista los viajes `declared` con paquetes que no se llevan la card "Estoy transportando"
(`splitCarrierHomeTrips`, `CarrierTripRow`), intercalados por fecha en "Actividad reciente" sin
pasar por delante de los envíos que piden acción y con el mismo tope de 3.

Pendiente: no probado en device con las tres cuentas; `transport/[id].tsx` sigue mostrando la
entrega como "deshabilitada" aunque MOVO-199 ya existe.

### MOVO-271 — Paquete de fixes #2: ofertas, seguimiento en vivo y detalle de envío

- **Mapas (AC1)**: la causa raíz no estaba en el código. La key de Maps SDK para iOS no tenía cargado el bundle id de los builds de EAS/TestFlight (`com.movosend.movomobile`; en local cada uno usa el suyo vía `IOS_BUNDLE_ID` en `.env.local`, que no viaja a EAS). Se resolvió en la consola de Google Cloud.
- **Oferta aceptada (AC2)**: `ChooseOfferSuccessModal` usa `SuccessMoment` (antes `RatingSuccessMoment`, movido a `components/ui/success-moment.tsx` para reusarlo). En iOS el modal no aparecía: se abría en el mismo render en que se cerraba el sheet de confirmación, y iOS descarta un `Modal` presentado mientras otro se está cerrando. Ahora se abre desde `ChooseOfferModal#onClosed`, cuando el sheet terminó de cerrarse. El auto-cierre pasó de 1,6 s a 3,5 s (`AUTO_DISMISS_MS`) porque no se llegaba a leer.
- **Redirect duplicado (AC4)**: `offers.tsx` (aceptar oferta), `transport/[id]/offer.tsx` (crear o editar una oferta), `handshake.tsx` ("Volver al envío"), `tracking.tsx` ("Ver detalle del envío" con el envío entregado) y `change-receiver.tsx` (tras elegir otro receptor) vuelven al detalle con `router.dismissTo` en vez de `replace`, que apilaba una segunda instancia del detalle de origen. `dismissTo` hace pop hasta la existente o reemplaza si no está en la pila (ej. desde el aviso de ofertas del home). Los flujos `pickup/*` y `delivery/*` siguen con `replace` a propósito: se abren desde "Mi ruta" o Transportar, nunca desde el detalle del envío, así que no duplican.
- **Seguimiento en vivo (AC3/AC5)**: `LiveTrackingCard` con el lenguaje de `OffersBanner`, en estado `available` o placeholder `pending`, según `liveTrackingAvailability` (`shipment-format.ts`). Decisión de producto: la ubicación se ve desde "Iniciar viaje" hasta la entrega y antes no se captura. Hoy se habilita recién en `in_transit`, porque el backend rechaza posiciones con el envío en `assignment_pending` (el hold de fondos sigue bloqueado). Cuando MOVO-270 habilite el tramo inicio del viaje → retiro, cambia solo ese helper. Mientras está en placeholder, el detalle se refresca cada 30 s (`liveTrackingPendingPollInterval`) para habilitarse sin salir de la pantalla.
- **Badge de tipo de paquete (AC6)**: `PackageCard` toma el ícono de `packageTypeIcon` (`category-grid.tsx`), el mismo mapeo que el wizard.

### MOVO-237 — Botón "Navegar" por parada (deep-link a Google Maps/Waze, DD-033)

La parada seleccionada de `StopList` (MOVO-207) suma `NavigateButton`
(`components/route/navigate-button.tsx`) junto a "Ver envío" y el CTA de retiro/entrega.
`src/lib/navigation-deeplink.ts` arma la cascada Google Maps nativo (`google.navigation:` en
Android, `comgooglemaps://` en iOS) → Waze → Google Maps web y la resuelve probando
`Linking.openURL` en orden, sin `canOpenURL`: así no hace falta declarar
`LSApplicationQueriesSchemes`/`<queries>` ni rebuildear el dev client. No llama a ningún
endpoint (costo cero para Movo). Detalle en `docs/navigation/README.md`.

**Rediseño de la pantalla "Mi ruta" sobre el mockup 2a de Claude Design** ("Morph desde la
parada activa", proyecto "Parada en curso"). La card ancla es la parada seleccionada (por
defecto la próxima); al abrir aparece detrás de ella un fondo con borde lima y el resto de la ruta
se despliega arriba y abajo con escalonado por distancia. Tocar una fila la vuelve ancla (así
"Navegar" sigue disponible en cualquier parada); el CTA de retiro/entrega solo aparece si la ancla
es la próxima. El encabezado cruza "Próxima parada" con "Tu ruta", el mapa se oscurece al 45%
(tocarlo cierra) y la isla de arriba (sin el punto pulsante del mockup), "Centrar" y "Abrir en Maps" suben y se apagan. Duración y
curva en `src/lib/route-sheet-motion.ts` (360ms, ease-out). El ID del envío se reemplaza por
"Retirás de / Entregás a" + nombre (`use-stop-counterpart.ts`: `useShipment` + `usePublicProfile`);
sin nombre todavía muestra solo la acción.

- **El contenido de la card ancla nunca cambia de tamaño**: el fondo y el borde lima son una capa
  aparte que sobresale 12px y aparece por opacidad. La primera versión animaba padding y tamaño de
  letra (como el mockup), y en device el texto de la dirección se reacomodaba cuadro a cuadro al
  abrir y el alto colapsado medido cambiaba durante la animación, con el sheet persiguiéndolo
  (vibraba al arrastrar). Por eso tampoco se cambia de contenedor entre estados (un solo
  `ScrollView`) y el alto colapsado sale de encabezado + card, no del layout del sheet.
- **El `PanResponder` se crea una sola vez** y lee los altos desde refs: recrearlo a mitad de un
  arrastre reinicia el gesto.
- "Abrir en Maps" se mantiene (el mockup lo sacaba): es la única forma de ver el recorrido
  completo en la app de mapas. Va como un control chico ("Maps") a la izquierda de "Centrar",
  no como botón flotante grande sobre el sheet.
- La isla de arriba no tiene botón de actualizar: la ruta se recalcula al volver a la pantalla
  (`useFocusEffect`) y, con el sheet abierto, hay pull-to-refresh.
- "Volver" es el botón circular con `ChevronLeft` a la izquierda de la isla (mismo patrón que el
  resto de la app, `canGoBack` o Inicio); se sacó el botón "Inicio" de la derecha.
- Desvíos del mockup: la dirección es la línea principal también en las filas (el nombre llega
  después y movería el layout), las filas mantienen cuadrado/círculo de los marcadores (AC3 de
  MOVO-207), la card ancla suma la ventana horaria (AC4), y no hay estado "hecha" por parada porque
  `GET /shipments/my-route` solo devuelve las pendientes.

Pendiente: DoD manual del ticket (Android e iOS con Google Maps, fallback a Waze sin Google
Maps, fallback a browser sin ninguna de las dos) — no probado en device.

### MOVO-258 — Ajustes del mobile por la expiración y el cierre automático de envíos y viajes

Cambios chicos de soporte al backend (detalle en `services/movo-svc-shipments/HISTORIAL.md`):
- **`OfferStatus.SHIPMENT_CANCELLED`** (oferta cerrada porque su envío se canceló): etiqueta, chip y
  banner en `src/lib/offer-format.ts`/`components/transport/my-offer-card.tsx`, y cuenta como oferta
  cerrada en `app/(app)/carrier/offers/index.tsx`.
- **`TRIP_NO_PACKAGES`**: mensaje en `src/lib/error-messages.ts` para `POST /trips/:id/start` sobre un
  viaje sin paquetes. El botón "Iniciar viaje" sigue visible; ocultarlo depende del rediseño de "Mis
  viajes" (MOVO-259).
- **Tocar la card de un viaje `active` en "Mis viajes" abre el mapa (`/route`)** en vez del feed filtrado:
  un viaje iniciado tiene sus paquetes fijos y `GET /trips/:id/matches` le responde 409
  `TRIP_NOT_AVAILABLE`. Un viaje `declared` sigue abriendo el feed (`test/my-trips-screen.test.tsx`).

### MOVO-277 — "Iniciar viaje" según fecha de salida y paquetes ejecutables

`tripStartBlocker(trip, now)` (`src/lib/trip-format.ts`) devuelve `"too_early"`, `"packages_not_ready"`
o `null` con la misma regla que el backend: la fecha sale de `canStartTripOn` (`@movo/shared`) y los
paquetes de `executablePackagesCount` (campo nuevo de `GET /trips`), así la app no interpreta estados
de envío. `CarrierTripCta` (Inicio y `/route?tripId=`) muestra el motivo en
lugar del botón: "Podés iniciarlo el jueves 15 de octubre." o "Tus paquetes todavía esperan la
confirmación del pago.". La `TripCard` de "Mis viajes" ya no inicia viajes desde MOVO-262 (el botón
vive en el detalle, MOVO-263), así que no usa `tripStartBlocker`. Para no prometer paradas que la ruta
no muestra, `CarrierTripCta` dice "3 paquetes · 1 listo" cuando no todos son ejecutables. `formatTripStartErrorMessage` traduce de
nuevo `TRIP_START_TOO_EARLY` (con la fecha) y `TRIP_PACKAGES_NOT_READY`, para cuando el dato de la
pantalla quedó viejo. `isTripDepartureToday` pasa a usar el día argentino en vez del del dispositivo.
Esto revierte la decisión de MOVO-252 de permitir iniciar sin importar la fecha.

Pendiente: el detalle de viaje (MOVO-263) tiene que usar `tripStartBlocker` cuando exista; no probado
en device.

### MOVO-262 — "Mis viajes": tabs Próximos/Historial y pills de estado

Implementado siguiendo el mockup de Claude Design (variante de card **Horario**, la default del mockup):
`app/(app)/carrier/trips/index.tsx` + `components/trips/` (`trips-segmented`, `trip-card`,
`trip-history-card`, `pressable-scale`, `pulse-dot`). Cada tab consume `GET /trips?scope=upcoming|history`
(`useMyTrips(scope)`, query key por scope) con su propio estado vacío. Animaciones del mockup: indicador del
segmented que se desliza (280ms) con etiquetas que cambian de color (200ms), escala .98 al presionar
cards/CTA, y punto lima con halo (`mvPulse`) en el estado "En curso". La barra inferior "Declarar viaje" se
muestra en ambos tabs.
- La card ya no tiene editar/eliminar ni "Iniciar viaje"/"Ver mapa" (el mockup los lleva al detalle,
  MOVO-263): tocar la card navega a `/carrier/trips/[id]` (el detalle, ver MOVO-263 abajo). Esto
  reemplaza lo de MOVO-258 (viaje `active` → `/route` al tocar la card).
- Buscar paquetes (feed filtrado por `tripId`) y el vehículo ya no están en la card: van en el detalle (MOVO-263, AC4).
- Historial: "Completado" muestra el chip "Llevaste N paquetes"; "Venció" solo "Sin paquetes aceptados"; "Cancelado" "Lo cancelaste el {fecha}".
- Fixes del review (PR #219): colores con tokens semánticos (`text-fg`, `bg-bg-sub`, `border-border`) en vez de
  la escala fija `ink-*` sobre `bg-bg`, que en modo oscuro dejaba direcciones y talón invisibles; el chip dice
  "N aceptados" (no "a bordo") y "Llevaste N paquetes" (no "entregados"), porque `acceptedPackagesCount` también
  cuenta los entregados, los por retirar y los en disputa; las cards del historial abren el detalle; la lista
  pagina (`useMyTripsPaged`, "Cargar más" según el `total` del backend); la barra inferior y el scroll usan
  `insets.bottom`, y la barra se oculta con "Próximos" vacío (ya hay un "Declarar viaje" en el estado vacío).
  `TripStatusPill` es el único lugar donde se definen los colores de estado; se borraron `tripStatusTone`,
  `formatDepartureLabel` y `useDeleteTrip` (sin uso).
- Sin datos de recurrencia en el backend: el chip "Todos los viernes" del mockup no se renderiza.
- `useDeleteTrip` se eliminó en MOVO-263 (lo reemplaza `useCancelTrip`).

### MOVO-263 — Pantalla de detalle de viaje: paquetes aceptados, búsqueda y cancelación

`app/(app)/carrier/trips/[id]/index.tsx`, sobre el mockup de Claude Design (variante Scroll): mapa estático con
la ruta y los marcadores numerados de retiro/entrega de cada paquete (`trip-detail-map.tsx`), pill de estado
(`TripStatusPill`, extraída y compartida con la card y el historial), recorrido, salida/vehículo y los
paquetes (`trip-package-row.tsx`, tocar uno abre `/shipments/:id`). Para los marcadores se extendió el
backend: `packages[]` ahora trae `pickupLat/Lng` y `deliveryLat/Lng` (ver `svc-shipments/CLAUDE.md`).
- Acciones por estado: `declared` sin paquetes → vacío con "Buscar paquetes compatibles" y, en el header, un menú nativo de tres
  puntos (`MenuView`, mismo patrón que `sender-actions-bar`) con "Editar viaje" y "Cancelar viaje" en rojo
  (que abre el sheet `trip-cancel-sheet.tsx`); con paquetes → sin editar/cancelar, nota de bloqueo y
  footer "Iniciar viaje"; `active` → "Ver ruta en vivo"; terminales → solo lectura.
- **"Buscar más paquetes" solo en `declared`** (el AC4 decía declared/active): el feed de un viaje `active`
  responde 409 `TRIP_NOT_AVAILABLE` (MOVO-258), ofrecerlo ahí llevaría a un error.
- **"Total acordado", no "Ganás"**: `agreedPriceArs` es el bruto (incluye la comisión de Movo), no lo que
  cobra el transportista.
- Cancelar usa `POST /trips/:id/cancel` (`useCancelTrip`, invalida ambos tabs, detalle, matches y viaje
  activo) y vuelve con `router.dismissTo` a "Mis viajes" con el banner "Cancelaste el viaje a {destino}"
  (param `cancelledTo`). Un 409 cierra el sheet y muestra el motivo como banner del detalle (el refresco trae los paquetes y desmonta el sheet); otros errores siguen dentro del sheet. `cancelledAt` (timestamp) viaja junto a `cancelledTo` para que dos cancelaciones al mismo destino vuelvan a mostrar el banner. `useDeleteTrip` se
  eliminó (el `DELETE` está deprecado por DD-029).
- El footer usa botones planos del mockup con la lógica de `useStartTrip`, no `CarrierTripCta` (que es una
  card completa); ese componente sigue en el home y en "Mi ruta".
- El vehículo muestra el logo de la marca (`BrandAvatar`, o iniciales si no hay logo); la marca sale de
  `vehicleType` ("marca modelo") con `brandFromVehicleLabel` (`src/data/vehicle-catalog.ts`).
- Fixes del review (PR #225): todos los marcadores del mapa usan `StaticMarker` (`tracksViewChanges` apagado a los
  600 ms); el mapa se re-encuadra cuando cambian los puntos (clave de coordenadas, no identidad del array); cada
  fila lleva un badge con el número del marcador del mapa; iniciar el viaje con éxito navega a `/route`. Los
  overlays del mapa y los colores del estado de la fila siguen el tema. Los marcadores (negro/blanco) y el azul
  de la ruta quedan fijos a propósito: tienen que contrastar con el mapa, no con el fondo de la app.
  `tripDisplayCode` sigue siendo decorativo (no identifica al viaje).
- Pendiente: no probado en device; el estado "bloqueado hasta 2 h antes" del mockup no se implementó
  (el backend no lo valida).

### MOVO-249 — Carrusel de onboarding de primer uso

`app/onboarding.tsx` + `use-onboarding-flow.ts`: una vez por dispositivo
(`hasSeenOnboarding` en secure-store), antes de la Bienvenida, con los pasos de permisos
obligatorios (ubicación y cámara, `required-permissions.ts`) y notificaciones opcional.
`app/index.tsx` no lo muestra con sesión o registro en curso, y en esos casos marca el
flag, así no aparece al cerrar sesión. `/` y `/onboarding` quedan fuera del gate de
permisos obligatorios.

### MOVO-279 — Ubicación en segundo plano obligatoria para operar como transportista

`carrier-location-readiness.ts` (GPS → ubicación → precisa → segundo plano) y un único
`CarrierLocationGate` que abren `requireCarrierLocation()` (ofertar, declarar/iniciar
viaje, wizard de retiro; descarta el doble tap) o un viaje en curso, sin salida.
`BlockingGatesMount` (`app/_layout.tsx`) muestra un solo modal bloqueante por vez
(permisos obligatorios → ubicación del transportista → legal): dos `Modal` nativos a la
vez no conviven en iOS. Política de Privacidad 0.2 (`2026-10-07`): dispara la
re-aceptación (MOVO-229). Limitación aceptada: el permiso solo se verifica en el
teléfono. Pendiente: no probado en device.

### MOVO-112 — "Pagos y cobros": vincular la cuenta de Mercado Pago del transportista

Pantalla `app/(app)/profile/payments.tsx` (fila de Perfil → Configuración, con pill de estado),
fiel al mockup de Claude Design "MOVO-112 Vincular Mercado Pago". Hecha contra el contrato
publicado en MOVO-111 (`@movo/shared`, `types/mp-connect.ts`); el backend todavía no existe.

- **`expo-web-browser` nuevo (módulo nativo, requiere rebuild del dev client)**:
  `openAuthSessionAsync(url, "movo://mp-connect", { preferEphemeralSession: true })`, nunca
  `Linking.openURL`. Ephemeral para que no quede logueada otra cuenta de MP (clave en sandbox).
- **El resultado sale de `GET /status`, no del deep link** (`src/lib/mp-connect-flow.ts`): al
  cerrar el navegador siempre se vuelve a consultar. `result=success` sin status `linked` es un
  error, y un `dismiss` con status `linked` es éxito (Android a veces lo devuelve igual). El
  `code` del deep link solo elige el texto. `runMpConnectLink` es puro para testearlo sin React.
- **Dos desvíos del mockup**: un error al vincular es un banner sobre el estado real (el mockup
  volvía siempre a "Sin vincular", falso si estaba "inválida"), y un fallo de `GET /status`
  muestra error + "Reintentar" (el mockup no tenía ese estado).
- `app/mp-connect.tsx` atrapa el deep link si llega al router (Android) y redirige a la pantalla.
  Logo de MP como componente de `react-native-svg` (`components/payments/mercadopago-logo.tsx`,
  no hay transformer de SVG). En dark mode solo el wordmark pasa a blanco: el contorno marino
  del emblema dibuja las manos blancas y en blanco desaparecen. El avatar de la cuenta usa
  `bg-fg`/`text-bg` como `ProfileAvatar`, así acompaña al tema.

**Fixes de review (PR #224):** `messageForCode` (`error-messages.ts`) traduce un código sin
fabricar un `ApiError`; un solo listener de AppState para todas las instancias de
`useMpConnectStatus`, que no refetchea mientras se vincula, y el foco de la pantalla no depende
de la fase (sin refetch de más al terminar de vincular); un 503 `MP_CONNECT_NOT_CONFIGURED` se
muestra sin "Reintentar" (no sirve hasta que se carguen los secrets); `BottomSheetModal`
(`components/ui/`) extrae el boilerplate de `Modal` + `SafeAreaProvider` + overlay y lo usan
`UnlinkMpSheet` y `RejectOfferModal` (quedan otros sheets por migrar); `accessibilityRole`/
`accessibilityLabel` en los botones de la pantalla; íconos y fondos de estado salen de
`STATE_COLORS`/`bg-paper` en vez de hex sueltos. El deep link `movo://mp-connect` sin sesión lo
cubre el guard de `(app)/_layout.tsx` (redirige a `/login`; después del login no vuelve a la
pantalla de pagos).

Probado de punta a punta en local contra MOVO-111 (ya en `develop`). Pendiente: probarlo en dev
cuando estén cargados `MP_REDIRECT_URI` y `MP_TOKEN_ENCRYPTION_KEY` en sus secrets.

**Rediseño sobre el prototipo "MOVO-112 Pagos y cobros v3"**: "Medios de cobro" pasa a la misma
lista que las tarjetas (`components/payments/payment-method-list.tsx`: recuadro de marca, fila
punteada de acción y estado vacío, compartidos con `saved-cards-list.tsx`). La cuenta vinculada es
una fila con el emblema de MP (`MercadoPagoEmblem`; el logo con wordmark se borró, ya no se usaba),
el email en mono y acortado (`shortenEmail`, conserva el dominio) y "Cambiar cuenta" al final.
Desvincular pasa a la hoja de opciones de la cuenta (`mp-account-sheet.tsx`), igual que eliminar
una tarjeta. `invalid` no está en el prototipo: misma fila con el detalle en rojo y "Volver a
vincular". La confirmación de desvincular no usa el texto del prototipo ("lo que ya ganaste se
acredita igual"), porque al desvincular se borran los tokens y los cobros pendientes no se pueden
operar. `useLinkMpAccount#start` devuelve si quedó vinculada, para el aviso "Vinculaste tu cuenta".
La fila "Pagos y cobros" de Perfil → Configuración deja la pill de estado de MP (`MpStatusPill`,
borrada) y muestra un aviso solo si hay algo que resolver (`paymentsAttention`): "Revisar" si MP
dejó de funcionar, "Vencidas" si todas las tarjetas vencieron. Sin MP o sin tarjetas no se marca: es
normal para quien solo envía.

### MOVO-116 (lado mobile mínimo) — mensaje del emisor al aceptar una oferta

Solo `OFFER_CARRIER_NOT_ELIGIBLE` en `error-messages.ts`, que ve el emisor si el transportista
ya no cumple los requisitos para operar (DD-036). Los códigos del lado del transportista
(`CARRIER_LICENSE_NOT_APPROVED`/`CARRIER_MP_ACCOUNT_NOT_LINKED`, 403 con
`details.missingRequirements`) y leer `details` en `http-client.ts#parseErrorBody` quedan para
MOVO-117, que además tiene que cubrir "Iniciar viaje" y editar oferta, no solo declarar viaje y
ofertar.

### MOVO-275 — Transferencia de receptor (DD-037)

Sobre el mockup de Claude Design ("Transferencia de receptor v2"). Pantallas nuevas:
`shipments/[id]/receiver-transfer.tsx` (elegir a la persona: `ReceiverSearchField` gana
`disabledReasons`, emisor y transportista aparecen deshabilitados con el motivo) y
`receiver-transfers/[id].tsx` (invitación: aceptar, rechazar con motivo en un
`BottomSheetModal`, estado "ya no vigente"). Cliente/hooks en `receiver-transfers-client.ts`/
`use-receiver-transfers.ts`; textos en `src/lib/receiver-transfer-format.ts`.

- **Detalle**: sección "Recepción" (`receiver-transfer-section.tsx`) para el receptor vigente
  (acción, solicitud pendiente con "Cancelar solicitud", o "ya cambió de receptor una vez").
  El receptor original ve `TransferredByYouBanner` y el detalle en solo lectura: sin precio
  (como el receptor), sin acciones ni calificaciones, con tracking.
- **Línea de tiempo**: un item por solicitud (`GET /shipments/:id/receiver-transfers`)
  intercalado por fecha, con pill de estado y detalle desplegable; el texto cambia según
  quién mira. Los eventos que hizo el receptor anterior (aceptar el envío) llevan su nombre
  (`parties.formerReceiverId/Name`), no el del vigente.
- "Requiere tu atención" suma la invitación (`transfer_invite`, fixture en la galería);
  "Actividad reciente" y "Mis envíos" muestran "Transferido" (historial). Push:
  `receiver_transfer_invite` abre la invitación, `receiver_transfer` el detalle.

Pendiente: no probado en device.

**Rendimiento de `RouteMapCard`** (sin ticket): el barrido animado trabaja sobre un trazo
simplificado (`simplifyPolyline`, la línea de base conserva todos los puntos) que avanza por
distancia (`cumulativeFractions`), solo escribe los shared values que cambian y se pausa con la
pantalla sin foco (prop `paused`) o la app en segundo plano. Los pines usan `StaticMarker`
(`components/map/static-marker.tsx`, compartido con `trip-detail-map`) y el mapa apaga capas y
controles que no usa. Pendiente: pausar el barrido cuando la card sale de pantalla dentro del
mismo scroll; si el scroll del detalle sigue trabado, desactivar gestos del mapa o mostrarlo como imagen.

### MOVO-167 — Tab Transportar bloqueado sin licencia verificada + pulido del header

`transport.tsx` lee `kycStatus`/`licenseKycStatus` de `useMyProfile()` y, vía
`resolveTransportGate` (`src/lib/carrier-requirements.ts`), bloquea primero por identidad
(perfil o 403 `CARRIER_NOT_VERIFIED` del feed) y después por licencia. El bloqueo reemplaza
listado, zona, accesos, radio y filtros (también en modo `?tripId=`); mientras dura no se
resuelve el origen (no pide GPS) ni se piden envíos. Al ganar foco con el bloqueo activo se
refetchea el perfil (y el feed, si el bloqueo vino de su 403), así volver de `/kyc` o
`/license-kyc` lo destraba sin reabrir la app; el bloqueo también tiene pull-to-refresh, para
cuando la licencia se aprueba sin salir del tab. Si el perfil falla no se deja pasar: se
muestra el error con "Reintentar" (decisión de la review, el bloqueo es UX pero sin perfil no
se sabe qué falta). La autoridad sigue siendo el backend (DD-036).

- **`CarrierRequirementGate`** (`components/carrier/`) es genérico (ícono, título, texto, CTA).
  MOVO-117 reemplazó la rama de licencia por la checklist (licencia + Mercado Pago, ver su
  entrada abajo), así que hoy solo lo usa el bloqueo de identidad. El copy de licencia varía por estado (`licenseGateCopy`): en
  `manual_review` dice "Estamos revisando tu licencia" con "Ver estado", porque pedir
  "verificá" sobre algo ya enviado se lee como error. El CTA pasa `status` a `/license-kyc`,
  igual que el banner de Perfil.
- **Header**: chip de zona más legible (pin en `fg`, 13px) y con `PressableScale`; "Mi ruta de
  hoy" y los accesos "Mis viajes"/"Mis ofertas" también con `PressableScale` y labels de
  accesibilidad. Los íconos de los accesos eran lima puro sobre `bg-bg-sub`, ilegibles en modo
  claro: ahora van en un círculo `bg-lime-500/20` con el color de texto del tema.
- El AC2 describía el header anterior a MOVO-183 ("Envíos cerca de…", "Cambiar", pill "Mis
  viajes"); se pulió el header actual en vez de volver a ese diseño.

**Fuera del ticket, en el mismo PR (commit aparte)**: "Actividad reciente" del Inicio decía
"Todavía no hiciste ningún envío." cuando el usuario tenía historial pero todo oculto
(cancelados de más de 48h, MOVO-184). Ahora dice "No tenés actividad reciente." y el link a
"Mis envíos" sigue visible.

Probado en device.

### MOVO-117 — Checklist de requisitos para operar como transportista (licencia + Mercado Pago)

Frontend de DD-036 / MOVO-116. Un solo componente, `CarrierRequirementsChecklist`
(`components/carrier/carrier-requirements-checklist.tsx`), fiel al prototipo de Claude Design
("Requisitos para transportar": título, contador N/2 en lima, barra de 2 segmentos, una fila por
requisito con pill Pendiente/Listo y CTA, "Después"), en dos contenedores: `CarrierRequirementsScreen`
(entrada al tab Transportar) y `CarrierRequirementsSheet` (bottom sheet ante un 403). Los dos tienen
la misma hoja del prototipo; la del tab no es un `Modal`: es un overlay absoluto montado como hermano
del contenido de `transport.tsx` (oscurece también el título, se extiende bajo la tab bar y tiene
pull-to-refresh), porque el gate no se cierra, se resuelve o se sale con "Después". El título lleva un
salto fijo ("…esto\npara transportar") para verse igual al prototipo en teléfonos más anchos. Los CTA llevan a `/license-kyc` (con `status`) y `/profile/payments`; el sheet navega recién
cuando termina de cerrarse (`onClosed`), porque iOS no presenta una pantalla con un `Modal` abierto.

- **Gate de entrada**: `resolveTransportGate` pasa a devolver `"identity"`, la lista de
  `CarrierRequirement` que faltan o `null`. Suma `useMpConnectStatus` (`unlinked` e `invalid` cuentan
  como faltante). Si no se puede consultar el perfil o MP no se deja pasar: "No pudimos verificar tus
  requisitos" + Reintentar. Al volver a ganar foco el tab refresca siempre perfil y MP (el primer foco,
  coincidente con el montaje, se salta para no duplicar la request).
- **Sheet ante el 403** (`useCarrierRequirementsSheet`): crear y editar oferta, declarar viaje e iniciar
  viaje (detalle del viaje, Inicio y `/route`) pasan el error a `handleError`, que decide por `code`
  (`carrierRequirementsFromError`, no por status: `CARRIER_MP_ACCOUNT_NOT_LINKED` sigue siendo 409 en
  los holds de `svc-payments`) y lee `details.missingRequirements`. Un 502 `*_SERVICE_UNAVAILABLE` sigue
  siendo un error para reintentar. El 403 invalida perfil y MP: es la señal de que el estado del cliente
  estaba viejo; el backend es la autoridad.
- `http-client.ts#parseErrorBody` ahora pasa `body.error.details` al `ApiError`.
- **Fuera del prototipo, mismo lenguaje visual**: contextos "iniciar viaje"/"editar oferta"/"gate" de la
  frase de introducción, y la pill "En revisión" + CTA "Ver estado" de la licencia en `manual_review`.
- **`profile-license-status-banner.tsx` queda como está** (AC9): su "Perfil verificado 1/2" cuenta
  identidad + licencia (verificaciones del perfil), mientras la checklist cuenta licencia + Mercado Pago;
  sumar MP lo volvería un 3-pasos que el prototipo no define.

Pendiente: no probado en device (sheet sobre cada pantalla, vuelta desde `/license-kyc` y
`/profile/payments`).

**Fixes de review (PR #241):** editar el precio desde el detalle de la oferta (`carrier/offers/[id].tsx`) también
abre la checklist ante el 403 (cierra antes el sheet de precio, iOS no presenta un `Modal` sobre otro); el error
de MP no tapa el gate de identidad cuando el feed rechazó por identidad (`requirementsUnavailable` se calcula
después de `gate`); ganar foco sin bloqueo solo refetchea perfil + MP si pasaron más de 30 s
(`GATE_STALE_MS`); la hoja del gate es `accessibilityViewIsModal` y el contenido de atrás queda con
`no-hide-descendants`; `/license-kyc` no recibe `status=approved` si el backend dice que la licencia falta.

### MOVO-269 — Pago del envío con tarjeta guardada + CVV (DD-039 propuesto)

`app/(app)/shipments/[id]/pay.tsx`, fiel al prototipo de Claude Design "Pago con tarjeta v3": el emisor elige una
tarjeta guardada (la predeterminada viene elegida) y escribe solo el CVV. Es una **reserva, no un cobro**. Se genera
el token en el dispositivo con `card_id` + CVV y la `public_key` del transportista (`carrierPublicKey` de
`GET /shipments/:id/funding`, `createSavedCardToken` en `mp-card-tokenizer.ts`) y se manda a
`POST /shipments/:id/funding` con `savedCardId` (`funding-client.ts`, `use-shipment-funding.ts`). La lógica vive
en funciones puras (`pay-shipment-flow.ts`, `pay-shipment-format.ts`) para testearla sin montar `useMutation`.
El CVV se tokeniza (`tokenizeSavedCard`) en el handler de la pantalla, **antes** de la mutación: React Query retiene
las variables de cada mutación en el `MutationCache`, así que `useMutation` (`fundWithToken`) recibe solo token e ids.

- **El CVV no sale del dispositivo**: campo seguro (`secureTextEntry`, sin autocompletar), al backend van solo
  `cardToken` y `savedCardId`; se limpia al fallar, al cambiar de tarjeta y al salir. Un rechazo de la tarjeta es
  HTTP 200 con `funded:false` y un motivo (`insufficient_funds`/`card_rejected`/`invalid_data`/`platform_error`),
  cada uno con su copy; `invalid_data` es "Revisá el código de seguridad". Sin red de idempotencia del lado cliente:
  la garantiza el backend por envío; el botón queda deshabilitado mientras hay un intento en curso.
- **Entradas**: tras aceptar una oferta con retiro cercano (`assignment_pending`) `offers.tsx` hace `replace` a
  `pay` (deja el detalle debajo); el detalle suma el CTA "Pagar y reservar fondos" (`?resumed=1` muestra "Retomaste
  tu pago") y, con `assigned_unfunded`, "Confirmar el pago" solo si la ventana está abierta
  (`isFundingWindowOpen`, `FUNDING_WINDOW_DAYS = 3`, espeja `FUNDING_NEAR_PICKUP_DAYS` del backend, que es quien
  decide; se abre 72 h antes del INICIO de la ventana de retiro acordada, `pickupDate` + `pickupTimeWindowStart`
  en hora argentina, no al empezar el día calendario). Los pushes de la saga ya abren el detalle (`type: "shipment"`).
- **"Agregar tarjeta nueva"** reusa tal cual el `AddCardWizard` de MOVO-101 (`pay-add-card-modal.tsx`, un `Modal` a
  pantalla completa, mismo patrón que `AddressSearchSheet`): sin una segunda implementación del alta. Al guardar, la
  nueva queda elegida y se pide el CVV otra vez, con un aviso que lo explica (el token de alta es de la `public_key` de
  Movo y no sirve para pagar al transportista).
- **Plazo vencido o 409 `SHIPMENT_FUNDING_NOT_AVAILABLE`**: la pantalla explica qué pasó según el estado del envío
  (`unavailableKind`: volvió a publicarse / ya está pago / todavía no se puede pagar).
- Sin cuotas ni pasos de v2 (el hold no soporta cuotas).
- **Fuera del ticket, en el mismo PR**: "Generar retiro" y "Confirmar recepción" de la card de envío activo del Inicio
  (MOVO-193) mostraban "Muy pronto" aunque MOVO-159/160 ya existen. Ahora navegan a la misma ruta que el CTA del
  detalle (`handshake` / `handshake-scan`, salen de `shipmentDetailCta`, una sola fuente).

Pendiente: probarlo en development build contra el sandbox (reserva exitosa, CVV incorrecto con titular `SECU`,
fondos insuficientes `FUND`, rechazo genérico `OTHE`) y verificar en los requests que el backend nunca recibe número
ni CVV; el aviso "Confirmá el pago" en "Requiere tu atención" no se agregó.

Nombre de referencia de la tarjeta: es el título en el selector, que siempre muestra también los últimos 4.

### MOVO-281 — Navegación al tocar todas las notificaciones push

`resolveNotificationRoute` (`use-push-notifications.ts`, ahora exportada) rutea cada `data.type`
que manda el backend, no solo 9. Envíos (`shipment_accepted`, `shipment_cancelled`, `custody_*`,
`trip_started`, `rating_pending`, `carrier_nearby` de MOVO-240) → detalle del envío;
`shipment_rejected` → elegir otro receptor; `offer_created` → ofertas del envío;
`offer_superseded`/`offer_rejected`/`offer_voided` → detalle de la oferta (el del envío le daba 403
al transportista que perdió); `trip_auto_created` → detalle del viaje (antes el feed filtrado, de
cuando no existía); `trip_match`/`trip_reminder` → feed filtrado por viaje; `account_*` →
`/profile/security`; `kyc_result` → Inicio si quedó en revisión o se aprobó la identidad,
Transportar si se aprobó la licencia, y a reintentar (`/kyc` o `/license-kyc` con `status`) si
se rechazó. Un resultado de oferta sin `offerId` (push vieja) abre "Mis ofertas". Un tipo desconocido, o un `data` sin el id
que necesita la ruta, devuelve `null` y no navega. Tests en
`test/resolve-notification-route.test.ts`. Con MOVO-240, la categoría "Transportista en camino"
deja de mostrarse como "Pronto" en Configuración de notificaciones.

Para probarlo sin push remota (el team de Apple es individual y el build local va con
`ENABLE_PUSH_NOTIFICATIONS=false`), `/dev-shortcuts` tiene "Navegación de notificaciones":
programa una notificación local a 10 s con el mismo `data` que manda el backend, y muestra
la ruta que resuelve cada tipo. Al tocarla pasa por el mismo handler que una push real.

Gotcha de entorno: con un `ios/` local generado (Pods y build, ~2 GB) jest se cuelga armando el
mapa de módulos sin mostrar nada. Correrlo con
`--modulePathIgnorePatterns '<rootDir>/ios' '<rootDir>/android'`.

### MOVO-101 — "Pagos y cobros": tarjetas guardadas (alta, lista, predeterminada, nombre y baja)

"Medios de pago" en `profile/payments/index.tsx` (backend de MOVO-100). El alta es
`AddCardWizard` (`components/payments/`), montado en `profile/payments/add-card.tsx`; no navega,
avisa con `onSaved`/`onCancel` para que MOVO-269 lo reuse.

- **Captura propia contra la API de MP** (`src/lib/mp-card-tokenizer.ts`), no Bricks (no soporta
  cuentas de prueba): `payment_methods/search` con el BIN y `card_tokens` con la `public_key` de
  `GET /payments/cards/checkout-data`. Al backend solo va `{ cardToken, paymentMethodId?, alias? }`;
  número, CVV y DNI viven solo en el estado local del wizard.
- **`card_number.length` del BIN es un tope, no el largo exacto** (Visa responde 19 con tarjetas de
  16): el número vale entre el mínimo de la marca y ese tope, y tiene que pasar Luhn.
- **Banco por palabras clave** del `issuer.name` (`src/lib/bank-logos.ts`, por palabra completa, no
  por substring), con logos de las apps oficiales en `assets/bank-logos/`; sin logo, iniciales.
- Si el alta sale bien pero marcarla predeterminada falla, queda guardada y se avisa
  (`saveNewCard` devuelve `defaultFailed`); mientras no se sabe si ya hay tarjetas no se fuerza.
- Al borrar la predeterminada el backend promueve a la vigente más reciente (si no queda ninguna,
  a la más reciente); `nextDefaultAfterDelete` lo espeja para que el copy no prometa otra.
- "Cambiar cuenta" de Mercado Pago pide confirmación (`ChangeMpAccountSheet`): pisa los tokens
  de la cuenta, igual que desvincular.

Pendiente: probar en development build con tarjetas de test (Visa y Mastercard; el titular
`OTHE` solo rechaza al pagar, MOVO-269) y revisar los requests.

### MOVO-284 — Chat del envío: conversación, lista de chats y accesos (ADR-023)

Lado mobile del chat de MOVO-26 (backend en `services/movo-svc-shipments/HISTORIAL.md`), sobre el prototipo
"Chat del envío · v2". `src/api/chat-client.ts`, `src/hooks/use-chat.ts` (consultas, mutaciones y helpers del
caché), `use-chat-channel.ts` (WebSocket de recepción, calcado de `use-shipment-channel.ts`) y
`use-chat-conversation.ts` (orquesta todo); formato puro en `src/lib/chat-format.ts`; componentes en
`components/chat/`; pantallas `app/(app)/shipments/[id]/chat.tsx` y `app/(app)/chats.tsx`.

- **Se envía por HTTP y se recibe por WebSocket.** El mensaje propio aparece enseguida como `sending`; si falla
  queda `failed` con "Reintentar"/"Descartar", y reintentar reusa el mismo `clientMessageId`, así que el
  servidor no lo duplica. Un mensaje que llega por WebSocket y por HTTP se suma una sola vez (se deduplica por
  `clientMessageId`). Los tildes los calcula el servidor: cada `chat_receipt` vuelve a pedir la primera página
  con un debounce de 400 ms, y también al (re)conectar el canal.
- **Lista invertida (`FlatList inverted`) con el historial del más nuevo al más viejo**; `buildChatTimeline`
  intercala las tarjetas del envío (`GET /shipments/:id/events`: aceptado, retiro, entrega, disputa, cancelación)
  con los mensajes por fecha, agrupa las burbujas de una misma persona y pone separador de día. "Llegando" no
  existe: el backend no tiene evento de cercanía.
- **Solo lectura, archivado y receptor original**: sale de `access`/`archived` de la primera página; quien ya
  no figura entre los integrantes con `read_only` es el receptor original (DD-038) y no escribe. `CHAT_CLOSED`
  (409) se muestra como error con "Reintentar" y sin campo de texto.
- **Bloqueo y reporte** desde "Tu seguridad" (`chat-safety-sheet.tsx`): bloquear o desbloquear a cada integrante
  (`useChatBlockToggle`, invalida lo mismo que el resto del bloqueo y todo `["chat"]`) y "Reportar conversación"
  (queda como "Reporte enviado"). El contenido de un bloqueado llega oculto del servidor y se muestra como
  "Mensaje de un usuario bloqueado"; el chat sigue y se puede escribir. La advertencia de lenguaje
  (`CHAT_MODERATION_WARNING`) sale cuando la respuesta del envío trae `moderated: true`.
- **Dónde se entra** (decidido con el usuario sobre un mockup): ícono de mensajes de 36 px en el header de
  Inicio con el total de no leídos (`HomeChatButton`) hacia la lista, y un botón de chat con contador dentro de
  la card de cada envío activo (`ActiveShipmentCard` recibe `chat` por prop desde `RoleSection`, que lo toma de
  `useChatList` en `home.tsx`: solo los envíos que ya tienen chat lo muestran). La push `chat_message` abre la
  conversación (`resolveNotificationRoute`). El detalle del envío suma `ChatAccessCard` para las tres partes desde que hay
  transportista (`chatAvailability`, misma regla que `resolveChatAccess` del backend; entregado queda como solo
  lectura). Aceptar una oferta y el pull-to-refresh de Inicio refrescan la lista de chats: un envío en
  `assignment_pending` ya tiene chat pero todavía no tiene card en Inicio (las cards son de `assigned_unfunded` en
  adelante). No se tocó la barra de tabs.
- **Diseño calcado del prototipo** (revisado contra su código, no a ojo): burbuja propia en `fg`/`bg` (negra en
  claro, blanca en oscuro) y ajena en `bg-mute`, radios 20/20/6, tilde lima de 2.2 de trazo que se toca para ver el
  estado, tarjetas del envío siempre en `#EEFCBF` con tinta fija, fondo de puntos de 14 px (`chat-dot-background.tsx`,
  `fg` al 7 %), campo sin relleno con borde `strong` y botón de enviar lima fijo, hoja "Tu seguridad" con sus textos.
  Los textos de las tarjetas cambian según quién mira ("Aceptaste el envío" / "Diego aceptó el envío"). Se mantienen
  del lado de la app, no del prototipo: el código `#MOVO-xxxxx` en la lista (el prototipo usa `MV-2841`, un número que
  el backend no tiene), la advertencia de lenguaje y el contador de 800+ caracteres, que el prototipo no tiene.
- El trío de avatares de cada fila sale de `ChatListItem.participants`, que `GET /shipments/chats` devuelve desde
  que se sumó (un solo lookup a `svc-users` por persona, aunque se repita en varios envíos).
- Las tarjetas del envío se piden con `GET /shipments/:id/events` y se vuelven a pedir cuando el canal del chat
  (re)conecta; no hay suscripción al canal de tracking, así que un cambio de estado con la conversación abierta y el
  socket sano aparece al reconectar o al volver a entrar. El receptor original entra en solo lectura también desde el
  detalle del envío. Se mantienen del prototipo, no del texto del ticket: las respuestas rápidas ("Te espero en la
  puerta", "Tengo el QR listo"), los textos de las tarjetas por rol y el estado de los tildes, que se ve al tocarlos.
- Sin imágenes, sin "escribiendo" y sin pasar el texto del mensaje por la push (igual que el backend).

Pendiente: no probado en dispositivo (teclado con el composer, `inverted` con paginación y tildes en vivo contra
el backend real). Los no leídos de los chats que no están abiertos se actualizan por el refetch de la lista
(cada 60 s) y al volver a Inicio: no hay un WebSocket global, solo uno por conversación abierta.

### MOVO-214 — Detalle del pago (bruto, comisión, neto) en el envío entregado

Sobre el canvas de Claude Design "MOVO-214 · Detalle del pago" y el contrato de MOVO-212
(`GET /shipments/:id/settlement`, `paymentsClient.getShipmentSettlement` +
`useShipmentSettlement`; un 404 `SETTLEMENT_NOT_FOUND` se lee como `null` = en proceso).
`resolvePaymentView` (`src/lib/settlement-format.ts`, pura) decide qué se ve: un monto
acreditado solo aparece con la liquidación `credited` y el neto informado (AC4).

- **Detalle del envío**: `PaymentBreakdown` (`components/shipments/payment-breakdown.tsx`) arriba
  de todo para emisor y transportista con el envío `delivered`/`completed` (la push de cobro,
  `type: "shipment"`, cae ahí: AC6 sin cambios de routing). El transportista ve bruto, comisión
  de Movo, fee de MP, neto y fecha; el emisor solo total y fecha; el receptor (y el que
  transfirió) nada y no se consulta. Con la sección visible se oculta la card de precio estimado
  ("Te queda"/"Precio pactado"), para no mostrar dos montos distintos. Mientras no está acreditada
  se vuelve a consultar cada 15 s con la pantalla enfocada con un tope de 2 min (`DEFAULT_SETTLEMENT_POLL_TIMEOUT_MS`),
  cortando inmediatamente si la consulta arroja error y reseteándose al hacer refetch/pull-to-refresh.
- **Escalado (MOVO-213 AC5)**: el transportista ve "Demorado" con aviso de que se le responderá
  "a la brevedad" (sin prometer horas hasta que MOVO-213 lo defina). El emisor lo ve como "Procesando":
  la demora es entre Movo y el transportista.
- **Éxito de entrega (AC5)**: `HandshakeConfirmationResult` gana `paymentSlot` y pierde el
  "El pago se está procesando." provisorio de MOVO-199 AC8. Solo `delivery/success.tsx` (el
  transportista) lo pasa, con `DeliveryPaymentStatus` (consulta cada 4 s con tope de polling):
  el receptor que escanea ya no ve nada del pago (AC3). Si la consulta falla o se agota el tope de
  polling, muestra "Mirá el detalle del envío" con el botón "Ver detalle" hacia el envío.
- **Reuso**: el bloque "Cómo se reparte" de `carrier/offers/[id].tsx` pasó a
  `components/payments/price-breakdown-card.tsx` (lo usan la oferta y el pago, mismo formato de
  MOVO-186; sobre lima el texto va en tinta fija, antes era `text-fg` y en modo oscuro quedaba
  blanco sobre lima). `SectionLabel` pasó a `components/ui/section-label.tsx` (con soporte para `noMargin`,
  reusado en la oferta, detalle de oferta y desglose de pago).

Probado en device contra el stack local con datos sembrados (3 roles × sin liquidación /
acreditada / escalada). Pendiente: una captura real contra el sandbox de MP vista desde la app
(el desglose real de `fee_details` lo cubre el test de sandbox de MOVO-212), y una push real de
cobro abriendo el detalle.
                                                                                    
### MOVO-276 — Suma de lados en el paso de paquete del wizard

`isPackageStepValid` exige además largo + ancho + alto ≤ 300 cm y `DimensionInputs` muestra
el aviso ("no pueden sumar más de 300 cm, ahora suman N") cuando cada medida está en rango
pero la suma no: sin esto, un 150 × 100 × 60 pasaba "Siguiente" y recién fallaba al cotizar
en el resumen. `SIDES_SUM_CM_MAX` replica `PACKAGE_MAX_SIDES_SUM_CM` del backend solo para
ese aviso; `PACKAGE_LIMITS_EXCEEDED` tiene copy propio en `error-messages.ts` para el caso de
que el backend recalibre los límites. Test en `test/package-limits.test.tsx`.

### MOVO-266 — Viajes recurrentes: "Se repite" al declarar/editar, badge de serie y avisos (DD-042)

UI del modelo de MOVO-264/265, sobre el artefacto de Claude Design (lo que contradice los AC
se ignoró: anticipación de 2 semanas, calendario, "Iniciar 2 h antes", sheet de una opción).
PR apilada sobre la de MOVO-265 (#246), que trae los tipos y helpers de `@movo/shared`.

- **`TripRecurrenceCard`** (`components/trips/trip-recurrence-card.tsx`): switch "Se repite",
  chips L→D, "Hora de salida"/"Desde" (el mismo `departureAt`, `DepartureDateTimePicker` ganó
  `fields`/`minimumDate`/`disabled`), radio de "Hasta" y preview lima. **El chip del día de
  "Desde" es de la fecha, no del usuario**: queda fijo y, si cambia "Desde", se saca el viejo
  y se suma el nuevo (`withFixedDay`). Cada chip mapea a `RECURRENCE_WEEKDAY` (0 = domingo).
  El preview usa `nextRecurrenceOccurrence` (la misma cuenta que el barrido) y avisa si la
  fecha de fin no deja declarar otro viaje.
- **`TripForm`** pasa a `variant: "create" | "edit"`. En la edición los campos de recurrencia
  viajan solo si cambiaron, así un PATCH de ruta/hora no choca con `TRIP_NOT_SERIES_HEAD`;
  apagar manda `recurrenceWeekdays: null`. Un viaje con paquetes aceptados no se edita,
  tampoco su recurrencia (review de PR #246; se sacó el modo `recurrence-only`): cortar la
  serie es "Dejar de repetir" del detalle. Sin `isSeriesHead`, la recurrencia es de solo
  lectura. `RECURRING_SERIES_LIMIT` se muestra inline en la card. "Hasta" se valida contra el
  día argentino de la salida (`isUntilAfterDeparture`/`minimumUntilDate`), como el backend.
- **Detalle**: badge (`TripRecurrenceBadge`, también en la card de Próximos), "Dejar de
  repetir" en el menú con confirmación (`Alert.alert`, PATCH `recurrenceWeekdays: null`,
  disponible con paquetes) y `TripCancelSheet` con "Solo este viaje"/"Este y dejar de
  repetir" (`onConfirm(stopRecurrence)`). Las acciones de recurrencia solo con `isSeriesHead`.
- **Avisos**: el banner de MOVO-236 distingue las ocurrencias generadas
  (`newTripsBannerMessage`, `src/lib/trip-recurrence.ts`) y las pushes
  `trip_recurrence_generated`/`trip_recurrence_stopped` abren el detalle del viaje.

Pendiente: no probado en device; revisar contra el backend real cuando #246 esté en dev.

### MOVO-278 — Envío demorado: "Demorado", aviso en el mapa y disputa abierta como transportista (DD-045)

`isTransitDelayed`/`TRANSIT_DELAYED_LABEL`/`TRANSIT_DELAYED_INFO_TEXT` (`active-shipment-format.ts`)
sobre `transitAnomalyFlaggedAt`. La card del Home muestra el pill "Demorado" en warning, sin el punto
ni el halo pulsante del paso "En camino", y el texto explicativo en la fila inferior. El detalle pisa
el badge (`ShipmentStatusBadge` gana `delayed`) y suma un banner con el mismo estilo que el de plazo
vencido (de paso se corrigieron `bg-warning-50`/`text-warning-800`, que no existen en la escala). El
mapa en vivo muestra "No tenemos la ubicación del transportista" sin posición (o "La entrega está
demorada" si la hay pero el envío está marcado), nunca mientras carga la primera posición.

- **Texto neutro (decisión de producto)**: "Si no se confirma pronto, vamos a abrir una disputa", no
  "estamos revisando qué pasó": no hay panel ni resolución de disputas todavía (MOVO-33/34).
- **`CARRIER_DISPUTE_OPEN` no abre la checklist de MOVO-117**: es un paso que el transportista no
  puede completar, así que `carrierRequirementsFromError` devuelve `null` y se muestra el mensaje de
  `error-messages.ts`.

Pendiente: no probado en device.

### MOVO-301 — Chat del envío: animación, botón de ir al final, rol del autor, detalle rediseñado y fixes

Pulido de MOVO-284 (todo mobile, sin backend).
- **Animación de mensajes**: `useLiveChatKeys` (`src/hooks/`) distingue lo que llega en vivo (nuevo y antes del que era el más
  nuevo) de historial y paginación. Es una función pura de `(timeline, keys ya confirmadas)`: guarda las keys vistas en un
  `useEffect` (no en el render), así un render descartado no pierde llegadas, y no usa temporizadores (una vez "vista" la key,
  volver a montar la burbuja por virtualización no la anima). Más de `MAX_ANIMATED_ARRIVALS` (3) nuevos juntos es una carga en
  bloque (refetch al volver de segundo plano): se cuentan como llegadas pero no se animan. Solo las burbujas en vivo montan
  `LiveBubbleEnter` (valores compartidos + mappers); las del historial son `View`s simples. La entrada arranca en el estado
  inicial y no usa `entering` (dibujaba un cuadro final y se veía como un parpadeo blanco en modo oscuro); `translateY` es
  positivo porque la `FlatList inverted` espeja la lista y cada celda y el doble espejo se cancela (verificar en dispositivo).
  Al enviar: el mensaje propio crece con un resorte desde su esquina, pasa de atenuado a opaco al confirmarse y el botón
  rebota con una vibración suave. No hay `layout={LinearTransition}`: dentro de la celda de la `FlatList` no mueve a los de
  abajo. Respeta `useReducedMotion`. El mock de Jest de reanimated no trae ese hook: `test/mocks/reanimated-setup.js` lo suma
  (`globalThis.__reduceMotion`).
- **"Ir al último mensaje"** (`scroll-to-bottom-button.tsx`): aparece a más de una altura de lista del final, cuenta los
  mensajes que llegan estando arriba y baja con `scrollToOffset({offset: 0})`; baja solo el mensaje que acaba de enviar este
  teléfono (todavía `localState: "sending"`): uno propio de otro dispositivo cuenta como nuevo.
  **Sin cambiar todavía** cuándo se marca como leído un mensaje ajeno (sigue al llegar): decisión pendiente en el ticket.
- **Rol del autor** (`chatAuthorLabel`): lista de participantes → ids del envío → "Ex integrante". Se eligió esa etiqueta
  genérica y no "Receptor anterior" porque el mensaje no trae el rol y un ex integrante también podría ser un transportista
  reasignado.
- **Contador de Inicio**: `useChatUnreadSync` (montado en `_layout`) vuelve a pedir la lista con una push `chat_message` en
  foreground y al volver a primer plano; salir del chat también la invalida. Sin WebSocket global, y un build local sin push
  no recibe la push: por eso en desarrollo la lista se pide cada 15 s y en uso normal cada 60 s (`CHAT_LIST_POLL_MS`).
  Esa lista tarda unos segundos (resuelve los integrantes contra `svc-users`), así que la push en foreground además suma el
  no leído al caché al instante (`bumpChatUnread`) y la lista real lo confirma después.
- **Doble entrada al chat**: `pushOnce` (`navigation-guard.ts`) ignora un segundo toque a la misma ruta en 800 ms (todos los
  accesos al chat). Las push comparan con la ruta actual (`isSameRoute`: sin grupos de rutas y con los
  parámetros, así sirve también para rutas con objeto), y las respuestas atendidas/cold start viven en
  `notification-response-log.ts`, de módulo y no de hook, para que un remonte (logout → login) no repita la navegación.
- **Detalle**: `RouteTrackingChatCard` reúne mapa (`RouteMapCard bare`), franja "En vivo" y botón "Chat" con punto lima si hay no
  leídos; reemplaza `LiveTrackingCard` y `ChatAccessCard` (borradas). El texto de solo lectura se muestra como una línea debajo de la franja (no solo como pista de accesibilidad). La card pide la
  lista de chats solo si hay chat.
  Orden nuevo: pago → ruta → avisos → ofertas → retiro/precio → paquete → participantes → evidencias → transferencia →
  calificaciones.

Pendiente: probar en dispositivo (dirección del slide en la lista invertida, iOS y Android); confirmar el criterio de leído.

**Notificaciones del chat al estilo WhatsApp (MOVO-301)**: la push ahora trae el nombre, el rol y el texto, y una ráfaga se
junta en un solo resumen (ver `docs/chat/README.md` y `services/movo-svc-shipments/HISTORIAL.md`). Del lado mobile,
`dismissChatNotifications` (`src/lib/`) saca de la bandeja las `chat_message` de un envío cuando se abre la conversación
(`useChatConversation`, con la pantalla al frente), solo esas y best-effort.

### MOVO-313 (lado mobile mínimo) — mensaje de deuda vencida

Solo `USER_DEBT_OVERDUE` en `error-messages.ts` ("Tenés una deuda vencida con Movo. Saldala para volver a operar como
transportista.") y la nota en `carrierRequirementsFromError`: como la disputa, no abre la checklist de MOVO-117
(se resuelve con un pago, no con un paso), así que devuelve `null` y las pantallas de acciones del transportista
(declarar/iniciar viaje, ofertar, editar oferta) muestran el mensaje de error. Un `details.missingRequirements`
que trae `no_overdue_debt` junto a otro code se filtra solo. Como emisor la app no cambia: no se bloquea.

La push `trip_recurrence_blocked` (ocurrencia recurrente frenada por la deuda) abre el detalle del viaje, como
`trip_recurrence_stopped` (`TRIP_DETAIL_TYPES`).

Pendiente: la pantalla con el saldo y el botón para saldarla es de MOVO-312.

### MOVO-252 — CTA "Iniciar viaje" y conteo de paradas por viaje

Entrada completa en `services/movo-svc-shipments/HISTORIAL.md` (backend, shared y mobile).

### MOVO-211 — Estado de la reserva de fondos en el detalle y desenlaces de aceptar una oferta

Sobre el prototipo de Claude Design "MOVO-211 Estado de la reserva". `components/shipments/funds-status.tsx`
va arriba de todo en la pestaña Detalle y renderiza `shipment.funding` (lo calcula `svc-shipments`, ver su
CLAUDE.md): el componente no calcula plazos ni fases. Variantes y copy en `src/lib/funds-status-format.ts`
(puro): pendiente con la ventana cerrada (con línea de tiempo), confirmá tu pago, procesando, sin terminar,
rechazado con motivo (AC5), reservada/en camino/entregada, cobrada, liberada y vuelta a publicar (AC6); para
el transportista, pendiente, reservado y "Este envío se liberó". AC7: ningún texto afirma un débito antes de
`captured` (hay un test que lo verifica).

- **CTAs de pago a la pantalla real `shipments/[id]/pay`** (MOVO-269); "Retomar pago" entra con `?resumed=1`. El pie del
  detalle no repite el CTA de pago ni el aviso de fondos pendientes cuando la card está a la vista (`fundsCardVisible`
  en `shipments/[id].tsx`); `shipmentDetailCta` los conserva porque también alimentan la card del Home (MOVO-193).
- **Entregado/cobrado**: con `showPayment` (MOVO-214) la card de la reserva no se muestra, el detalle del cobro es
  `PaymentBreakdown`.
- **Ex-transportista** (`funding.viewer === "former_carrier"`, llega por el push "Envío liberado"): vista
  reducida, sin precio, partes, evidencia ni CTA.
- **`assigned_unfunded` ya no muestra `FUNDS_PENDING_INFO_TEXT` al pie** (`shipmentDetailCta`): la card lo
  explica con fechas reales. El texto sigue en el home (MOVO-193).
- **Polling de 5 s** mientras MP revisa el pago (`fundingProcessingPollInterval`), con foco.
- **AC4**: `ChooseOfferSuccessModal` lee `assignment` de la respuesta de accept. Retiro cercano: "Elegiste a
  X", monto a reservar y "Reservar el pago" (sin auto-cierre, reemplaza la pantalla de ofertas por la de
  pago). Retiro lejano: "X lleva tu paquete" con la línea de tiempo y auto-cierre al detalle. Sin `assignment`
  (backend viejo), el mensaje genérico de antes.

Pendiente: no probado en device; copy del AC7 a revisar con el equipo (DoD).

### MOVO-308 — Emisor cancela un envío asignado (penalidad de DD-047)

Réplica del prototipo "MOVO-308 Emisor cancela" de Claude Design. `canCancelShipment` suma `assigned` y `assigned_unfunded`. El menú nativo de `SenderActionsBar` abre `CancelShipmentSheet`, que reemplaza al modal anterior en todos los estados cancelables. En `assigned` pide `GET /shipments/:id/cancellation-quote` al abrir. Muestra sin cargo, penalidad (con barra y desglose) o franja vencida (motivo fijo, el backend solo manda el enum). Confirma con `expectedPenaltyArs`. Ante 409 `CANCELLATION_PENALTY_MISMATCH` re-cotiza y avisa el cambio, también cuando baja a 0. Un 409 de estado refresca el detalle y explica el bloqueo según si el paquete ya se retiró. Los estados sin reserva no cotizan. El motivo opcional se mantiene. El éxito usa `SuccessBanner`, no el toast del prototipo.

En el detalle cancelado, `SenderCancelledPayment` muestra la card "Tu pago" (reservado, penalidad según `cancellationPenaltyStatus`, tarjeta y liberado) solo si hubo reserva, con `useShipmentHold` sobre el filtro `shipmentId` de `/payments/transactions`. `CarrierCancellationCompensation` muestra al transportista el neto de la penalidad (`settlement.kind = cancellation_penalty`): "Recibís aprox." hasta acreditarse. El "Recibís aprox." del viaje ya no aparece en un envío cancelado. La línea de tiempo dice "Cancelaste el envío" al emisor que canceló. Lógica pura en `src/lib/cancellation-format.ts`.

No se copió el pie "{transportista} retira el paquete el…" del prototipo: en `assigned`, ese lugar lo ocupa la CTA del QR de retiro. El monto reservado del sheet se unificó después con `hold.amountArs` en MOVO-318.

Cambios de UI en la misma rama, a pedido de diseño:
- **Card de precio del detalle**: el badge de alta demanda dice "Alta demanda". Su ayuda se despliega a todo el ancho debajo de la fila (`HighDemandHelp`) y no dentro de la media card, que la cortaba y estiraba.
- **Header del detalle**: la pill de estado es compacta (`ShipmentStatusBadge compact`) y en `awaiting_receiver_confirmation` dice "Por confirmar". Para el emisor va en neutro, porque la fila del receptor ya marca "Pendiente".
- **Resumen del wizard**: mientras cotiza, `PricePreviewCard` muestra un skeleton en lugar de "Precio a estimar" a 38 px.
- **Card "Tu pago" cancelado**: la pill "Cancelado" se quitó (ya está en el header); solo queda "Procesando" mientras se cobra la penalidad. El aviso de penalidad pendiente va en su propia card de alerta (`AlertCard`).

### MOVO-315 — Cuenta corriente y saldo en mobile

`Pagos y cobros` usa las tabs Saldo y Métodos de pago del prototipo variante 1b. Saldo muestra balance, movimientos con origen y rol, anulaciones y paginación; desde allí permite pagar total o parcialmente con tarjeta guardada y CVV. Las vistas de Transportar y de envío muestran el descuento estimado de deuda: la card lo recibe desde matches por viaje y la fila del feed general muestra el neto solo para el precio sugerido, no para una oferta propia. El pago del emisor suma su saldo y la entrada a Transportar consulta la deuda vencida para ofrecer el camino al pago. Pendiente: prueba de punta a punta en development build contra backend desplegado.

**Fix del sheet "Pagar mi saldo"**: el contenido scrollea con alto máximo calculado (ventana − safe areas − teclado, `useKeyboardHeight`) y el botón de pagar queda fijo abajo, fuera del scroll (antes `max-h-[90%]` sobre un padre sin alto dejaba el botón tapado y se rompía con el teclado). "Otro monto" se expande dentro de su opción, en pesos enteros con punto de miles (`formatBalanceAmountInput`; el `parseAmount` anterior leía "2.500" como inválido). Si `GET /payments/balance/pay-data` falla sin datos, el formulario se reemplaza por el error con "Reintentar" (y `retry: 1`: con los 3 reintentos de default el error aparecía ~7 s después, en medio de la carga del CVV).

**Aviso de deuda en Perfil**: la fila "Pagos y cobros" de Configuración suma la pill "Debés $X" (rojo) cuando el saldo es positivo (`paymentsAttention`, prioridad: Mercado Pago roto → deuda → tarjetas vencidas, un solo aviso). Con un aviso de Mercado Pago o de tarjetas la fila abre la pestaña de medios de pago (`?tab=methods`); sin aviso o con deuda, Saldo.

### MOVO-310 — `OfferStatus.CARRIER_WITHDRAWN` (solo compatibilidad)

Etiqueta, banner y chip de la oferta en "Mis ofertas" (pestaña de cerradas) para el estado nuevo, y la push
`carrier_withdrawal_penalty` abre el detalle de la oferta (el envío ya no es del transportista). La pantalla para
bajarse de un envío es MOVO-314.

### MOVO-304 — Historial de pagos y cobros (sub-issue mobile de MOVO-28), integrado con la cuenta corriente

`Pagos y cobros` pasa a tres pestañas, **Saldo · Historial · Medios** (prototipo "Pagos y cobros 2c", que integra la cuenta
corriente de MOVO-315 con el historial): se abre en Saldo si hay deuda (o mientras carga) y en Historial si no; un `?tab=` explícito
manda. **Historial** (`components/payments/history-tab.tsx`) lista los holds de `GET /payments/transactions` (MOVO-303): Pagos
(`role=sender`) y Cobros (`role=carrier`) son chips de filtro, no pestañas, cada rol con sus filtros y su paginación por cursor
(`useTransactions`, la key lleva rol y filtros). El detalle sigue en `profile/payments/history/[id].tsx` y recibe el rol como param
porque el backend arma el desglose según quién mira.

- **Cada evento vive en un solo lugar.** Saldo ya no es el libro mayor completo: lista solo lo que forma la deuda abierta ("Qué forma
  tu saldo": `amountArs > 0` y `pending`/`reserved`, pill "Por pagar"). Los pagos de saldo están en Historial › Pagos ("Pago de tu
  saldo", `kind: balance_payment`, sin envío); el recargo que el emisor paga por su deuda ("Incluye $X de tu saldo") y lo descontado de
  un cobro ("Se descontaron $X de tu saldo") salen de `debtAmountArs` en la fila y el detalle. Deudas saldadas o anuladas no se muestran.
- **Etiquetas en un solo lugar** (`src/lib/transaction-format.ts`): estados ("Completado" es "Cobrado" en Cobros), pills, agrupado por
  mes y atajos de fecha sobre el día argentino. El neto de un cobro solo se muestra con la liquidación acreditada.
- **Fila de deuda en Saldo** (entre el prototipo 2c y el de MOVO-315): sin círculo de ícono, en una lista con borde; el origen
  ("Envío a Rivadavia 387", sin el `#id` interno que el backend pega a la etiqueta) es lo primero que se lee, el tipo es una
  etiqueta chica arriba y rol y fecha son contexto. No hay pill "Por pagar" por fila (toda la lista lo es); solo "En proceso"
  si ya se está cobrando. Un ajuste sin envío usa el tipo como título. Montos con centavos siempre a dos dígitos
  (`formatBalanceArs`: "$1.742,50", no "$1.742,5"), y más aire: tarjeta de saldo `p-5`, filas `py-4`, separación `gap-6`.
- **Detalle de un pago**: el método de pago es la misma tarjeta que se ve en Medios (nombre de referencia, banco con su logo, marca,
  crédito/débito; `PaymentMethodCard`). La línea de tiempo (`senderTimeline`) lleva día y hora de cada hito: reserva, cobro al
  entregar, o la liberación con su motivo ("No se te cobró nada"); mientras no pasó ninguna de las dos se ve el paso que falta, apagado.
  Los reembolsos y disputas también llevan hora.
- Con filtros activos las etiquetas solo se quitan: botón "Filtros" aparte (no está en el prototipo) para reabrir la hoja.
- **Fuera de alcance:** el resumen "Cobrado en octubre / Por acreditar" de Cobros (falta definir bruto/neto y la fecha de acreditación;
  no hay agregados en el backend) y la penalidad del emisor como fila propia (MOVO-308). Un pago de saldo `pending` aparece en Historial
  recién cuando MP lo aprueba. Pendiente: probarlo en dispositivo con cuentas con pagos y cobros reales.

### MOVO-314 — Transportista: bajarse de un envío asignado y cancelar el viaje con paquetes

Prototipos "MOVO-314 Transportista se baja" y "v2 Transportista cancela viaje" (Claude Design). **Un envío:** menú ⋮ del detalle
(`CarrierActionsBar`, solo `assignment_pending`/`assigned_unfunded`/`assigned`, `canCarrierWithdraw`) → `CarrierWithdrawSheet`, modelado
sobre `CancelShipmentSheet`: cotiza con `GET /carrier-withdrawal-quote`, muestra "sin cargo" o "Se te va a registrar una deuda de $X que se
descuenta de tus próximos cobros", y confirma con `expectedPenaltyArs` (re-cotiza ante el 409 de monto). El monto sale siempre del quote del
servidor, el mobile no calcula la penalidad. Al confirmar sale al Inicio (el detalle daría 403: el envío vuelve a `published`) con
`withdrawnNotice` por param y un `SuccessBanner`; `invalidateAfterCarrierWithdrawal` refresca "Estoy transportando", viajes, ofertas y saldo.
Sin código nuevo para AC4: la push al emisor es `type: "shipment"` y ya abría el envío. Se cambió su copy en `@movo/shared`
(`carrierWithdrewSender`): "Tu envío vuelve a estar publicado", con el nombre del transportista y que puede cancelarlo sin cargo.

**Viaje completo:** el backend no tiene endpoint (`POST /trips/:id/cancel` da 409 con paquetes aceptados), así que se resuelve en el
cliente y en secuencia (`useCancelTripWithPackages`): una baja por envío y, al final, el cancel del viaje. "Cancelar viaje" se ofrece en un
viaje `declared` mientras todos sus paquetes sean retirables (con uno en tránsito no); "Editar" sigue oculto con paquetes. `TripCancelSheet`
suma la lista de envíos con su cargo y el total. **No es atómico**: si falla a mitad, las filas bajadas quedan marcadas y el reintento sigue
con las que faltan (la baja es idempotente en el backend). Candidato a endpoint atómico en una US futura.

- Decisión: `assignment_pending` también paga el 25 % si faltan < 12 h (`quoteCarrierWithdrawal`); el estado "Mixto" del prototipo del viaje,
  que lo mostraba sin cargo, no se implementó así. Cada fila muestra lo que devuelve su quote. Los montos del prototipo son mock.
- Entrada del envío en el menú ⋮ (consistente con el emisor) en vez del link del footer del prototipo; feedback con `SuccessBanner`, no toast.
- Pendiente: probarlo en dispositivo contra dev con un envío a < 12 h y otro a > 12 h.


### MOVO-168 — Estados de carga granulares y mapeo de dobles redirects

**Skeletons.** Cada bloque de Inicio carga y falla por su cuenta: `RoleSection` (enviando/recibiendo), `CarrierTransportingSection` y
`AttentionTaskList` muestran su skeleton mientras la query carga y un aviso con "Reintentar" local si falla (antes devolvían `null` en los dos
casos, indistinguible de "no tenés nada"); con datos ya cargados la lista manda aunque un refetch falle. "Actividad reciente" cambió el spinner
por filas skeleton. Estados compartidos en `components/home/home-section-states.tsx`; `useAttentionSourceShipments` ahora expone `isError`/`refetch`.
**Perfil** ya no reemplaza la pantalla entera: cabecera y actividad tienen skeleton y error propios (`profile-section-states.tsx`) y Configuración y
"Cerrar sesión" quedan usables aunque `GET /users/me` falle. La reputación (segunda query, `usePublicProfile`) también: skeleton con la
silueta de "Tu reputación" y, si falla, un aviso con reintento local dentro de `ProfileActivityCard` (`reputationLoading`/`reputationError`). **Detalle del envío** y **detalle disponible** muestran el header de entrada y el skeleton
va solo en el cuerpo (`ShipmentDetailBodySkeleton`, con `tabs={false}` para el segundo). **Mis envíos**: conteos de las tarjetas de rol en skeleton
(antes decían "0 activos" mientras cargaban) y el footer de paginación, también el de Transportar, es una fila skeleton. `SkeletonBlock` respeta
"reducir movimiento" (queda quieto).
- Los `ActivityIndicator` de `PaymentBreakdown`/`FundsStatus` se dejaron: marcan un pago "en proceso", no una carga de datos.
- "Estoy transportando" (skeleton y error) solo se monta con el rol `CARRIER`, para que un emisor no vea un bloque que después desaparece ni el
  error de `/trips`. El perfil usa `!!data` como criterio: un refetch fallido con datos en caché no lo tapa con el error. "Reintentar" es un
  `Pressable` con área mínima de 44px. `useAttentionSourceShipments.isError` es true si falla cualquiera de las dos fuentes y se muestran las
  tareas parciales: decisión consciente, mejor ver las tareas de una fuente que ocultarlas todas por la falla de la otra.
- Las alturas de los skeletons de Inicio (`ACTIVE_CARD_SKELETON_HEIGHT` etc.) son estimadas contra las cards reales; **pendiente**: medirlas en
  dispositivo (claro y oscuro) y ajustarlas para cerrar el CLS.

**Dobles redirects.** Inventario de navegación (todo `movo-mobile`): `app/index.tsx` es la raíz del stack y seguía montada bajo `/login`,
`/register`, `/kyc` y `/profile-photo`, así que sus efectos de arranque hacían un `replace` a la vez que la pantalla de encima (login, registro y foto:
dos `replace` seguidos al mismo destino; en foto, además, podía saltear el paso). Fix: esos efectos solo navegan con `useIsFocused()`. Aparte, el
cold start de una push hacía `push(target)` antes del `replace` de `index` y el deep link se perdía; ahora espera `initialRouteResolved` y se
descarta si el KYC no está aprobado (los destinos viven en `(app)`). Sin cambios, ya guardados o de un solo salto: `offers.tsx` (`hasAcceptedRef`),
`pushOnce`/`isSameRoute`, `dismissTo`, los `<Redirect>` de `mp-connect`/`scan`/`qr`, el guard de `(app)/_layout.tsx`. Fuera de alcance:
`/` → `/auth/refresh` → `/` de `movo-admin` (302 intencional) y el 80 → 443 de nginx (un salto).
### MOVO-169 — Tutorial in-app con coach marks

Dos tours (prototipo `prototipo-tutorial.dc.html`, textos y orden tal cual): "Primeros pasos" (`src/tours/first-steps.ts`)
arranca solo en Inicio con la identidad aprobada; "Cómo transportar" (`src/tours/carrier.ts`) en Transportar con `canBrowse`.
Motor propio: `src/store/tour-store.ts` (tour activo, pasos visibles, registro de anclas), `useTourAnchor(id)` (mide con
`measureInWindow` recién cuando el paso es el suyo, no al hacer layout) y `components/tour/tour-overlay.tsx`, montado en
`app/(app)/_layout.tsx` como `View` absoluto (spotlight con `Mask` de react-native-svg, `tour-spotlight.tsx`). Persistencia en
`movo-svc-users` (`PUT /users/me/tours/:tourId`, `useRecordTour`) con update optimista del perfil cacheado. "Ayuda y soporte" de
Perfil abre `TourReplaySheet` para relanzar a mano, sin escribir el registro.

- Decisión: los `when` de cada paso se evalúan una sola vez al arrancar (`TourContext`: nombre, `canBrowse`, hay envíos en el feed),
  así "Paso X de N" no cambia a mitad del tour. Un ancla que no aparece en 1,5 s saca el paso de la lista.
- Decisión: el tour espera mientras haya un `Modal` bloqueante encima (`src/store/blocking-gates-store.ts`, lo publican
  `BlockingGatesMount` y `TripMatchAlertBanner`). Antes del splash cuenta como bloqueado.
- Decisión: un `PUT` que falla queda guardado en secure-store (`src/lib/tour-pending.ts`, por cuenta) y se reintenta al arrancar
  (`usePendingToursFlush`); mientras tanto cuenta como visto. La app no usa AsyncStorage.
- `useTransportGate` (`src/hooks/use-transport-gate.ts`) saca de `transport.tsx` la regla de `canBrowse`, sin cambio de
  comportamiento; la usan también Inicio (último paso del Tour 1) y el sheet de Perfil.
- La card del tooltip y del modal es siempre blanca (`bg-paper`), como el prototipo: va sobre el scrim oscuro en los dos temas.
- Probado en dispositivo (iPhone). Un ancla sin card propia ("Actividad reciente") necesita más `padding` (12) para que el anillo
  no quede pegado al texto.

### MOVO-300 — Cuenta suspendida o inhabilitada

La suspensión vigente sale de `PrivateProfile.activeSanction` (motivo y fin, sin nota interna; se agregó en `svc-users` en esta
misma US) y la expone `useActiveSuspension` (`src/hooks/use-account-restriction.ts`), que trata como levantada una suspensión
ya vencida aunque el barrido no la haya cerrado. Aviso compacto en Inicio (`AccountSuspendedBanner`) que abre `/account-status`
(motivo, qué puede y qué no, contacto `soporte@movosend.app`, `src/lib/account-restriction.ts`). Los CTA que inician algo nuevo
se reemplazan por `SuspendedActionNotice` (publicar, ofertar, editar oferta, "Elegir" oferta, declarar viaje, invitar receptor),
y las cuatro pantallas de formulario van envueltas en `SuspendedScreenGate`. El perfil público y las tarjetas de contraparte
muestran `AccountStatusChip`. La pantalla de login de `ACCOUNT_SUSPENDED` pasó a ser `app/(auth)/account-disabled.tsx`.

- Decisión: la app no depende del `details` del 403 de MOVO-298. `http-client.ts` avisa de `ACCOUNT_SUSPENDED` a un listener
  que refresca el perfil, y de ahí salen el plazo y el motivo.
- Decisión: `ACCOUNT_DISABLED` (gateway o refresh) cierra la sesión por `signOutDisabledAccount` con `signOutReason`, y el guard
  de `app/(app)/_layout.tsx` redirige a la pantalla de inhabilitada. No llama al logout del backend ni desregistra el
  dispositivo: el gateway rechazaría esos requests y el 403 volvería a entrar al hook. Inhabilitar revoca el access token, así
  que la app abierta recibe 401 `AUTH_TOKEN_INVALID` y no 403: `http-client.ts` ahora refresca también ante ese código, y el
  refresh (`svc-users`) responde `ACCOUNT_DISABLED`. Antes un token revocado dejaba la sesión abierta con todo en 401.
- Decisión: el bloqueo de formularios es por pantalla y no solo del botón final: el wizard cotiza a mitad del flujo (también
  bloqueado) y hay entradas secundarias a `/send` (vacío del historial de cobros).
- AC7: el perfil se refresca al volver a primer plano (listener de `AppState` puntual, no el `focusManager` global), al recibir un
  push de sanción y con un timer hasta `endsAt`. Se corrigió la key del pull-to-refresh de Inicio (`["users","me"]` no existía).
- Push: `account_suspended` → `/account-status`, levantada/vencida → Inicio, `account_disabled` → cierra la sesión o, en cold
  start sin sesión, abre la pantalla de inhabilitada.
- "Contactar a soporte" queda deshabilitado con "No disponible hasta MOVO-324": el canal es Ayuda y soporte en la app. El email
  `soporte@movosend.app` sigue como texto.
- Inicio (seguimiento de MOVO-168): una sección que falla sin datos ya no muestra su error, porque no sabemos si te corresponde
  (un emisor veía "No pudimos cargar tus viajes"). Hay un solo aviso, "No pudimos cargar parte de tu inicio", que reintenta las
  queries que fallaron. Con datos ya cargados la sección sigue mostrándolos.
- Pendiente: el 403 real del gateway cuando exista MOVO-298, y los push (en local el proveedor es mock).

### MOVO-270 — Seguimiento en vivo antes del retiro y cancelación con llegada registrada

`liveTrackingAvailability(status, carrierTripActive)` habilita el seguimiento de un `assigned` cuando el viaje del transportista
está activo (`carrierTripActive` de `GET /shipments/:id`); `assignment_pending`/`assigned_unfunded` siguen en "pending". La tarea
en segundo plano y la captura en primer plano mandan `mocked` de expo-location (solo Android, se omite si no viene). El sheet de
cancelación muestra el motivo `carrier_arrived` (vista `penalty` con `reasonText`) y `HANDSHAKE_PICKUP_DEADLINE_PASSED` tiene copy.
Pendiente: subir la precisión del GPS cerca del retiro (DD-052, toca la medición de batería de MOVO-242).

### MOVO-285 — Monto exacto del transportista con el fee real de MP

- `shipments/[id].tsx`: si el detalle trae `carrierReceivedArs` (calculado por el backend con el hold), la card muestra "Recibís" con ese
  monto y el desglose de `DebtDiscount` dice "Recibís antes" (prop `exact`); sin él sigue el estimado con "Recibís aprox.". Sin cambios de
  diseño. "Cobraste" sigue saliendo solo de la liquidación acreditada (`settlement-format`). Las pantallas de oferta y "Mis ofertas"
  mantienen el estimado.
### MOVO-340 — Paquete de fixes #3

- **Horas y duraciones** (`src/lib/time-format.ts`): `formatTimeOfDay` (`14:30 h`), `formatTimeRange` (`14:00 a 16:00 h`),
  `formatDuration`/`formatDurationSeconds` (`45 min`, `2 h 15 min`) y `formatRelativeDuration` ("hace 3 h"). Reemplazan a
  `formatTimeHHMM`/`formatPickupWindowLabel`/`formatDurationMin` y a los formateos sueltos (paradas de ruta, ETA del tracking,
  chips de franja, chat, viajes, pagos, transferencias). `toHHMM` queda solo para comparar franjas.
- **Declarar viaje**: vuelve a "Mis viajes" con `dismissTo` (patrón de MOVO-271) y `createdAt` para que la instancia reusada
  muestre el banner.
- **Fecha por defecto del wizard** (`src/lib/pickup-windows.ts`): el store arranca con `defaultPickupDate` (hoy en Argentina si
  quedan franjas, si no mañana), el selector es controlado y las franjas ya empezadas se deshabilitan. La pantalla de oferta no
  tenía el problema (una sola fuente de verdad).
- **Búsqueda por coordenadas**: una predicción con `lat`/`long` se confirma sin llamar a `/places/details`.
- **Chat tras una transferencia de receptor**: `chat_participants_changed` refresca integrantes, acceso y lista; tarjeta de
  sistema por transferencia completada (`chatTransferCard`).
- **Cancelar**: `canCancelShipment` usa `isSenderCancellableStatus` de `@movo/shared`.
- **Registro**: manda `firstName`/`lastName` por separado (antes un `fullName` que el backend cortaba en el primer espacio).
- Fuera de alcance: el ítem 1 (pantalla externa) se resolvió fuera del código.

### MOVO-317 — Peso y medidas libres al publicar un envío

- **Wizard** (`components/send/`): `WeightStepper` pasa a pasos de 0,5 kg con campo editable (coma o punto; al salir se redondea al
  múltiplo de 0,5 más cercano; vacío, 0 o negativo vacían el valor y no dejan avanzar). `DimensionInputs` son tres `SelectField` de 10 a
  300 cm de a 10 más "Más de 300 cm". Mínimo, paso y tope salen de `@movo/shared` (`config/package-dimensions.ts`, import profundo
  `@movo/shared/dist/...`: el barrel arrastra `node:crypto` y rompe el bundle de Metro). Sin máximos: `isPackageStepValid` pide peso > 0 y
  las tres medidas elegidas.
- **"Más de 300 cm"** vive en el store como `"oversized"` (`src/lib/package-dimensions.ts`) y viaja como la medida tope (300) más
  `oversized: true` en cotizar y crear. En el campo cerrado se muestra "+300 cm" (la etiqueta completa no entra en un tercio del ancho);
  el resumen muestra `+300`.
- Al elegir Estándar o Frágil el peso arranca cargado en 0,5 kg; al pasar de Documento a otro tipo se limpian los valores fijos de la carta
  (30 × 21 × 1 cm no son opciones de los desplegables). Documento sigue mandando 0,1 kg fijo.
- **Transportista** (M7): la tarjeta del feed y `PackageCard` muestran peso y medidas con el aviso "Más de 300 cm"
  (`formatPackageDimensions`). El detalle de la oferta del transportista no repite el paquete (decisión de MOVO-182).
- **Tamaños rápidos**: tres botones Pequeño / Mediano / Grande bajo las medidas (`components/send/package-presets.tsx`, valores en
  `src/lib/package-presets.ts`) que cargan peso y las tres medidas de un toque (2 kg 30 × 20 × 20, 8 kg 50 × 40 × 30, 25 kg
  100 × 60 × 60). Mismo estilo que `CategoryGrid`; queda marcado el que coincide con los cuatro valores y se desmarca al ajustar uno.
  No aparecen con Documento. Los valores salen de los perfiles del juego de precios (pequeño y mediano); el grande es nuevo.
- `SelectField` suma `displayValue` y espacio inferior en la lista (la última opción quedaba bajo la barra de gestos).
- Tests: `test/package-dimensions.test.tsx` reemplaza a `package-limits.test.tsx` (límites de MOVO-276).
- Pendiente: el copy de `PACKAGE_LIMITS_EXCEEDED` en `error-messages.ts` queda por compatibilidad con backends viejos.
### MOVO-324 — Ayuda y soporte: submenú, consultas y conversación con el equipo de Movo

Prototipo `Movo App Soporte.dc.html` (Claude Design). "Ayuda y soporte" de Perfil deja de abrir el sheet del tutorial y empuja
`/support`, un **submenú** (`app/(app)/support/index.tsx`, no está en el prototipo): "Escribirle a Movo" (con el total de sin leer),
"Repasar el tutorial" (el `TourReplaySheet` de MOVO-169, que se mudó acá) y lugar para preguntas frecuentes. Pantallas: `conversations`
(Mis consultas), `new` (modal), `pending` (la consulta que se está creando) y `[id]` (conversación). Entrada extra: "Necesito ayuda con
este envío" al pie del detalle del envío → `/support/new?shipmentId=`.

- **Reutilización.** Los componentes del chat del envío se reusan con props opcionales retrocompatibles (`ChatBubble`: `attachments`,
  `avatarNode`, `statusLabel`; `ChatComposer`: `maxLength`, `leftAction`, `attachmentsSlot`, `allowEmpty`, `sendDisabled`; `ChatHeader`:
  `title`, `subtitle`, `trailing`), y `buildChatTimeline`/`useLiveChatKeys` se hicieron genéricos (`buildTimeline`). Los hooks son
  propios con el mismo molde (`use-support*`), no una versión parametrizada de `useChatConversation`: así el chat del envío no se toca.
  Las notas internas no existen para el cliente: el hook filtra todo `kind` que no sea `user|agent|system`.
- **Contrato del usuario** en `shared/.../types/support.ts` (nombres con otro prefijo para no pisar los `Support*` del agente) y
  `docs/support/README.md`. Mientras no exista MOVO-320/321, `EXPO_PUBLIC_SUPPORT_MOCK=1` responde todo desde `src/api/support-mock.ts`
  (reapertura, evento `system`, moderación, adjuntos de un solo uso) y no abre el WebSocket.
- **Crear sin `conversationId`.** "Enviar consulta" guarda un borrador (`support-draft-store`) y pasa a `support/pending`, que hace el POST:
  la burbuja se ve "Enviando…", si falla reintenta con el mismo `clientMessageId` (idempotente) y al salir siembra el caché y hace `replace`
  a la conversación real. Las fotos de una consulta nueva se piden sin `conversationId` (ver MOVO-321).
- **Selector de envíos.** `GET /shipments/mine` solo trae emisor/receptor, no transportista; `GET /support/shipments` (cualquier rol y estado) se implementó en `svc-shipments` en esta misma rama, porque MOVO-320 lo había dejado afuera.
- Decisiones: tildes solo `sent|read`; reabrir una resuelta se refleja cuando el POST confirma (no antes); las URLs de adjuntos vencen, así
  que abrir el visor vuelve a pedir la primera página.
- Pendiente / fuera de alcance: la galería elige de a una foto (el prototipo pedía multiselección), el visor no tiene el "No pudimos cargar la
  foto. Reintentar" ni cierre deslizando hacia abajo (reusa `PhotoViewerModal`), diseño del submenú, y la prueba en dispositivo contra el backend
  real con un agente en el panel (depende de MOVO-320/321/322).

### MOVO-318 — Sheet de cancelación del emisor usa el monto real del hold (`hold.amountArs`)

- `shipments/[id].tsx`: `useShipmentHold` también se habilita en `assigned` para el emisor y pasa `hold.amountArs` a `SenderActionsBar` → `CancelShipmentSheet` → `cancellationQuoteView`. Así, cuando el hold incluye deuda cobrada (MOVO-311), el sheet y la card "Tu pago" del detalle cancelado muestran el mismo monto reservado y a liberar.
- El sheet no muestra montos ni deja confirmar hasta que el hold resuelve (`holdState`: `loading` mantiene "Calculando…", `error` ofrece reintentar y re-pide el hold con `onRetryHold`): la cotización suele llegar antes y, con el fallback a `agreedPriceArs`, habría mostrado un monto erróneo confirmable. El fallback al precio pactado queda solo para el hold que resolvió sin resultado.

### MOVO-346 — Fixes de frontend de la prueba de flujo completo del 25/10

Informe en `docs/pruebas/2026-10-25-flujo-completo.md`. Un commit por punto; el backend fue en el PR #322.

- **Sesión (1).** `secure-store` escribe con `AFTER_FIRST_UNLOCK` (la tarea de ubicación guarda el token con el teléfono bloqueado),
  y `migrateKeychainAccess` recrea una vez las keys `session*` al arrancar: sobre una key existente, `setItemAsync` cambia el valor y
  conserva la accesibilidad vieja. `setSession` actualiza la memoria antes de persistir y, si persistir falla, reintenta al volver a
  `active`. Solo un rechazo del servidor al refresh (401/403, `isRefreshRejected`) cierra la sesión; la red caída o un error local no.
  Falta la prueba manual: viaje de más de 60 min con el iPhone bloqueado.
- **Indicador de tracking (13).** "Sin conexión" sale de `TrackingStatus.deliveryFailing` (el último vaciado falló por red o 5xx), no
  de que la cola tenga ítems. `flushBatchQueue` comparte la promesa en curso, avisa a `LocationService` al terminar (`onFlushed`,
  también los de fondo) y descarta el lote ante un 4xx que no sea 401 ni 429.
- **Ráfaga al volver a primer plano (6).** `src/lib/query-client.ts`: sin reintentos ante 4xx (un 429 reintentado agrava el rate
  limit) y `focusManager` atado a `AppState`, así los `refetchInterval` no corren en segundo plano. `refetchOnWindowFocus` queda apagado.
- **Fixes chicos.** Matches solo de un viaje `declared` (8). Calificaciones solo con el envío terminado (9). El éxito del handshake
  según quién confirma, `viewer` (11). La entrega informa la distancia al pin y deja seguir, `blocking={false}` de
  `ProximityGeoScreen`; el retiro sigue bloqueando (16). La card de envío activo abre el detalle (17); "Ver en el mapa" con el viaje
  iniciado y el envío `assigned` queda afuera: `ActiveShipmentSummary` no trae `carrierTripActive`.
- **Mapas (12, 14, 18).** `src/lib/route-geometry.ts` (`splitRoute`) es el port del `remainingRouteProgress` del panel. "Mi ruta"
  dibuja el `polyline` de `my-route` recortado desde el vehículo, porque el backend lo cachea 2 h desde la posición del primer pedido,
  y destaca en lima el tramo hasta la próxima parada. El detalle del envío tiene un solo mapa: `RouteMapCard` con `live` suma el
  marcador del transportista (WS, solo con la pantalla enfocada), el recorrido y lo que falta, punteado
  (`useShipmentTracking` → `GET /shipments/:id/tracking`). Sin retiro a la vista (receptor) no dibuja la traza. La franja "En vivo"
  es un botón a la pantalla completa, que también dibuja la ruta y el recorrido (`LiveMap`).

### MOVO-37 (parte M) — Envíos pagados en efectivo

`paymentMethod` (`card`/`cash`, opcional: sin el campo es tarjeta) en los DTOs de envíos y ofertas; `isCashShipment` y `carrierPriceBreakdown` (único lugar donde se decide cuánto cobra el transportista según la modalidad) en `src/lib/payment-method.ts`.
- Emisor: selector Tarjeta/Efectivo en el resumen del wizard (se bloquea una vez creado el envío; saldo pendiente vía `useBalanceArs` deshabilita efectivo con "Pagar mi saldo"). En efectivo no se consultan hold ni settlement (`/settlement` da 404): `/pay` redirige al detalle sin pedir funding ni tarjetas, y la penalidad de una cancelación tardía se muestra con `cash-cancellation-note.tsx`.
- Transportista: badge "Efectivo" y monto bruto "Cobrás en mano" (pasado tras la entrega); la comisión queda como saldo, sin fee de MP ni descuento por deuda. La entrega exitosa muestra una nota con link al saldo; si el envío no carga se asume tarjeta.
- 403 `CASH_DEBT_LIMIT_EXCEEDED` → fila `cash_debt_within_limit` en la checklist de MOVO-117. Push `cash_commission` → `/profile/payments?tab=balance`; historial con `cash_shipment` y su detalle propio.

### Fixes de la prueba del 04/11 — fechas, retiro, entrega y modales (DD-060, DD-061, DD-062)

- **Fechas**: `availableWindowsFor` filtra por fin de franja. En la oferta, `offerDayOffsets` da días desde hoy y `isTimeWindowEnded` deshabilita las franjas terminadas. `tripStartBlocker` sigue con `too_early`, ahora a más de 3 días de la salida.
- **Retiro**: `shipmentDetailCta` recibe `carrierTripActive`: sin viaje iniciado, "Iniciar viaje" para el transportista y un aviso para el emisor. `pickup/index.tsx` redirige al detalle para las entradas desde Home o ruta, y `useStartTrip` invalida el detalle.
- **Entrega**: el paso 1 sigue informativo con textos que no sugieren una validación; `getCurrentLocation({ highAccuracy })` solo en el handshake.
- **Modales**: `AcceptSuccessModal`, su copia en `shipment-confirmation-sheets.tsx` y `ChooseOfferSuccessModal` llegan al borde en Android (`statusBarTranslucent` + `navigationBarTranslucent`), con el contenido en `SafeAreaView`. Falta verlo en un Android real.

### Registro de 4 pasos sin nombre, DNI ni dirección (DD-065)

`register.tsx` pasa de 7 pasos a 4: email y teléfono, código SMS, contraseña, revisión. Se sacaron nombre, apellido, DNI, dirección y mapa:
el nombre y el DNI los completa Didit al aprobar el KYC (`svc-users`), y la dirección se carga desde la libreta. `use-registration.tsx` queda con
`email`/`phone`/`password`/`passwordConfirm` (`isStepValid` solo tiene los pasos 0 y 1), sin `geocodeAddress` ni `confirmLocation`; `authClient` sin
`geocodeAddress` ni `RegisterAddress`. `capitalizeName` delega en `normalizePersonName` de `@movo/shared` (partículas y apóstrofes). `profile-photo.tsx` toma el nombre
del perfil, y `kyc.tsx` avisa que el nombre y el número salen del documento. Tests: `register-screen.test.tsx` (nuevo) y `use-registration.test.tsx`.
La barra "Paso x" cuenta solo los pasos que se ven: con el teléfono ya verificado el código SMS deja de contar (`src/lib/register-steps.ts`, estado `otpSkipped` en `register.tsx`).
La Política de Privacidad y los Términos se actualizaron (versión 2026-11-09): el nombre, el número de documento y la fecha de nacimiento salen del documento y no se editan; los builds anteriores
no pueden registrarse hasta actualizar (`LEGAL_DOCUMENT_VERSION_MISMATCH`).
### Feedback de TestFlight builds 16 y 17

- **"Usar mi ubicación actual"**: si falla el reverse-geocode, `useMyLocation` avisa ("Escribila en el buscador") y no devuelve nada, en vez de guardar "Ubicación actual" como dirección. La pestaña Transportar pasa `requireAddress: false`: ese origen no se guarda y conserva el GPS.
- **Viaje en curso con 0 paquetes**: `splitCarrierHomeTrips` ignora un `active` sin paquetes, y `useTripsSync` (montado con `useChatUnreadSync`) refresca los viajes con la push `shipment_cancelled` y al volver a primer plano.
- **"Ventana vencida"**: `activeShipmentPickupWindowLabel` antepone el día ("dom 25/10 · 21:00 a 23:00 h") cuando la ventana venció otro día; antes la franja sola parecía futura.
- **Viaje**: iniciarlo desde Inicio abre el mapa, como desde el detalle. El botón de la parada dice "Ver detalle".
- **Inicio sin envíos viejos** (`home-visibility.ts`): un envío cerrado sin completarse (cancelado, vencido, rechazado) se ve en "Actividad reciente" el día del cierre y el siguiente, en días calendario; antes eran 48 h corridas. Uno abierto sin retirar, con el retiro antes de ayer, sale de "Actividad reciente" salvo que pida una acción, y de las cards "Estoy enviando"/"Voy a recibir" si tiene la ventana vencida (salvo el `assigned_unfunded` del emisor, que espera su pago). Los días se cuentan en hora argentina, como el backend. Todos siguen en "Mis envíos". `delivered`/`completed` no cambian.
### Feedback de TestFlight build 17 (segunda tanda)

- **Calificar desde el éxito de la entrega**: `HandshakeConfirmationResult` acepta una lista de CTAs secundarios (`secondaryCtas`). El transportista califica al emisor y al receptor (uno solo si son la misma persona); el receptor, al transportista desde `handshake-scan.tsx`.
- **Reseñas por rol**: la tarjeta del perfil y el perfil ajeno usan `recentRatingCommentsByRole` (`ratingCommentsForRole` en `profile-format.ts`, que cae a la lista general si no llega). "Como emisor" incluye las recibidas como receptor, y aparece también sin envíos hechos si hay reseñas de ese lado (`hasSenderSide`). Con `?role=`, el encabezado de "Ver todas" muestra el puntaje y el conteo de ese rol. "Ver todas" (`?role=`) pagina con `GET /users/:id/ratings` (`useUserRatings`); antes mostraba solo las 10 del perfil. El perfil propio se refresca al tirar hacia abajo y con `useProfileSync` (push `rating_received` y vuelta a primer plano, `useInvalidateOnPushOrForeground`, compartido con `useTripsSync`).
- **Calificación propia**: los botones de calificar de los éxitos buscan la calificación por `raterId` y `rateeId`: `GET /shipments/:id/ratings` trae las de todas las partes.
- **Mis ofertas**: una oferta `accepted` cuyo envío está entregado o cancelado va a "Cerradas" como "Completada"/"Cancelada" (`acceptedOfferOutcome` en `offer-format.ts`); la oferta no tiene estado de cierre propio. Se oculta la `assignment_lapsed` del mismo envío si después volvieron a aceptarte. El banner "Te eligieron" de `transport/[id].tsx` cambia de texto con el envío terminado.
- **Dirección tras mover el pin**: `resolvePinAddress` (`src/lib/pin-address.ts`, con tope de 8 s) vuelve a resolver la dirección en el wizard y en las direcciones guardadas; si falla queda "Ubicación en el mapa", nunca el texto anterior. Mientras busca, la selección va con `resolving: true` (`AddressSelection`) y `isAddressSelectionReady` no deja guardarla ni avanzar el wizard o el formulario de viaje.
- **Soporte**: con el tema "Envío" hay que elegir el envío (sin "No es sobre un envío"). El backend todavía acepta `topic=shipment` sin envío, para no romper la build 17 que tienen los testers.
- **"Pagar mi saldo"**: la hoja se vuelve a montar en cada toque (`key`) y el atajo `?pay=1` la abre después de la transición; el param se limpia recién al abrir (limpiarlo antes cancelaba la apertura). La causa no se pudo confirmar; la hipótesis es un `Modal` de iOS que no se presentó y dejó `payOpen` trabado en `true`.
- Copy y detalles: "Retiro confirmado"/"Entrega confirmada" también en la fila "Etapa"; el marcador del seguimiento en vivo es un auto. Pendiente: el "se ve horrible" de la reputación en tema claro, a la espera de que Juan Cruz diga qué parte.

### Feedback de TestFlight build 18 (prueba del 09/11 a la tarde)

Comentarios en `docs/pruebas/testflight/2026-11-09-build-18.md`. El seguimiento dibuja una sola ruta (`src/lib/live-route-lines.ts`, para `LiveMap` y `RouteMapCard`): lo que falta en gris `fg3` continuo y lo recorrido en tinta. Con seguimiento en vivo, `RouteMapCard` no dibuja ni la base ni el barrido de `/shipments/route`, porque es otra llamada a Google y se veía una doble línea. Antes del retiro va la ruta entera con el pin "Retiro" y sin recorte desde el auto; con el envío cerrado no se dibuja recorrido (DD-023). `useOptimizedRoute` guarda en memoria la última ruta por usuario y viaje (si el pedido falla, se descarta) y sigue al GPS con la pantalla enfocada. Pendiente: verlo en un dispositivo (mapas y safe areas).

### MOVO-357 — "Mi ruta": la ruta verde que hacía un triángulo

Apilado sobre el feedback de la build 18, que ya sacó la pantalla de carga al volver a entrar y sigue al GPS. Causa del triángulo: el recorte de `app/(app)/route/index.tsx` buscaba el tramo más cercano en toda la línea, empezando por el primero. Si la línea de `my-route` (guardada 2 h desde la posición del primer pedido) pasa dos veces por la misma calle, como en una vuelta en U, la proyección caía en la ida y conservaba el giro entero; además la recta auto → proyección podía apuntar hacia atrás. Ahora `carrierRouteLine` (`src/lib/route-geometry.ts`) guarda el tramo entre posiciones (en estado, no en un ref escrito en el render) y no retrocede. Tampoco salta para adelante por ruido: entre los tramos a 15 m del más cercano se queda con el primero. Como la ida y la vuelta por la misma calle están igual de cerca, decide el rumbo del GPS, y se descartan los tramos que van en contra. Hasta 50 m de la línea arranca en la proyección, sin recta; más lejos deja la recta y no avanza el tramo. El seguimiento de la pantalla pasa a `Accuracy.High` (3 s o 10 m), porque Balanced erraba ~100 m en iOS. `my-route` recibe el `heading` (solo con el auto a más de ~7 km/h; `headingFromCoords` descarta el `0` exacto de Android). Como la línea se arma en el pedido del foco, casi siempre antes de que haya rumbo, el primer rumbo de la visita vuelve a pedir la ruta una vez, y el backend la rearma. Limitaciones aceptadas: no se recalcula por desvío, y con el auto quieto (sin rumbo) una vuelta en U por la misma calle se toma como la ida.

### MOVO-354 — Reputación en el perfil: reseña rediseñada y "Ver todas" con buscador

`components/profile/reputation-comment-card.tsx`: la reseña muestra estrellas y fecha, el comentario como protagonista (4 líneas en el carrusel, completo en la lista; "Sin comentario" si no hay) y al pie el nombre entero con el rol de quien calificó (`raterRole`, `formatRaterRole`) como etiqueta. `showRaterRole` lo oculta donde no aporta: en "Como Emisor o Receptor" y en las reseñas hechas por un transportista siempre califica el transportista; en "Como Transportista" sí se ve, porque pudo calificar el emisor o el receptor. `components/profile/profile-activity-card.tsx`: sin el degradado (card y mini-cards planas, puntos del carrusel en tinta), pestañas "Como Transportista" / "Como Emisor o Receptor", sin la nota de "Promedio ponderado", y la card muestra solo las 3 más recientes de la pestaña. "Ver todas" aparece solo si hay más de 3 (el máximo entre la lista cargada y el `ratingCount` real, porque el perfil trae como mucho 10) y abre todas las reseñas de cualquier rol: ya no pasa `?role=` y `ratings.tsx` dejó de filtrar por pestaña (puntaje y conteo globales). "Perfil nuevo" se muestra solo si el perfil entero es nuevo: una pestaña sin calificaciones de un perfil con reputación queda solo con el estado vacío. `app/(app)/profile/ratings.tsx` suma `RatingsSearchField` (`filterRatingsByRaterName`: sin tildes ni mayúsculas, en cualquier parte del nombre). El filtro corre en el cliente: mientras hay texto se traen solas las páginas que faltan y se oculta "Cargar más". Fuera de alcance: un `?q=` en el backend si algún usuario llegara a tener cientos de reseñas.

### MOVO-354 (review de PR #341) — ajustes de reseñas del perfil

La insignia del rol de quien calificó sigue una sola regla (`shouldShowRaterRole`, solo si calificó el emisor o el receptor) en el carrusel y en "Ver todas". "Ver todas" se muestra según el total de calificaciones, no el de la pestaña. En la búsqueda de "Ver todas": tope de 10 páginas automáticas, reintento ante error y `keyboardShouldPersistTaps="handled"`; un rater borrado no matchea por el texto de respaldo. Con menos calificaciones que el umbral, la pestaña muestra "Te faltan N calificaciones para mostrar tu puntaje." (`formatRatingsMissing`) en vez del chip "Perfil nuevo", que ya está en el cuadro de actividad. `normalizeSearchText` pasó a `src/lib/search-text.ts`.
### MOVO-361 — Un solo mapa en el detalle del envío

Se retiró la pantalla "Seguimiento en vivo" (`LiveMap` incluido): el seguimiento vive en `RouteMapCard`, que suma el `startSegment` de esa pantalla, avisos dentro del mapa (`notice`: todavía no disponible, sin ubicación) y, a pantalla completa, el sheet `components/shipments/live-tracking-sheet.tsx` (llegada estimada y km, transportista con Chat, aviso DD-023). Los km se miden sobre lo que falta de la ruta (`liveArrivalEstimate`, `src/lib/live-route-lines.ts`); antes del retiro el emisor ve la distancia al retiro en línea recta (hasta MOVO-359) y el receptor solo la etapa. `/shipments/:id/tracking` redirige a `/shipments/:id?map=live`, que abre el mapa a pantalla completa una vez (`openOnMount` de `ExpandableMap`); la tarjeta del inicio usa la misma URL. Desde el sheet se navega después de cerrar el modal (`close(then)`), o la pantalla nueva quedaba debajo. El receptor ve el retiro como el emisor (vale la reversión de MOVO-194 AC4 del 10/10). Se borró el demo del seguimiento (DD-030 sigue para los juegos). El banner de demora (DD-045) queda en el detalle, fuera del mapa. Pendiente: probarlo en dispositivo con un envío en curso.

En el mismo PR, del chat: el texto de solo lectura va al lado del botón Chat de la card de la ruta, y la hora va una vez por racha de la misma persona en el mismo minuto (`showTime` de `buildTimeline`, `src/lib/chat-format.ts`).

### MOVO-355 — Mapa en vivo: línea de ruta gris lisa

Lo que ya había hecho la PR del feedback de la build 18 (gris `fg3` continuo para lo que falta, tinta para lo recorrido, sin punteado ni base debajo) se completa con el AC4. Las líneas llevan `zIndex` (`ROUTE_BELOW_Z_INDEX`/`ROUTE_ABOVE_Z_INDEX` en `src/lib/live-route-lines.ts`): lo recorrido y el barrido siempre encima, porque donde se cruzan (una vuelta en U, un desvío) Google Maps no garantiza el orden entre líneas con el mismo `zIndex`. El auto es un marcador y Google Maps lo dibuja encima de las líneas. A pantalla completa, sin seguimiento, la ruta pasa de una línea en tinta a la misma base gris con el barrido que la card (`routeLayer` en `RouteMapCard`); el worklet del barrido se extrajo a `sweepFrame`, y hay un `animatedProps` por mapa porque uno solo va a un componente. Los colores no cambian en modo oscuro (blanco sobre `#8A8A93`). Pendiente: validar en dispositivo, en claro y oscuro, con las líneas superpuestas.

Ajustes de la review de la PR: el frame del barrido se calcula una vez (`useDerivedValue`) y los dos `animatedProps` solo lo copian; con la pantalla completa abierta la card (tapada) deja de dibujar el barrido (`onVisibleChange` de `ExpandableMap`) y queda solo su base. `ROUTE_LINE_WIDTH` pasó a ser un valor propio, ya no sigue al de la línea en vivo. Pendiente de dispositivo: en Android (nueva arquitectura) el `Polyline` de Fabric no declara `zIndex` en su spec y llega solo por un fallback de `BaseViewManager`, así que hay que confirmar el orden en una vuelta en U. A pantalla completa, sin seguimiento, durante la pausa y el desvanecido del barrido solo queda `fg3` (en oscuro `#8A8A93`): es lo que pide el ticket (igual que la card), pero conviene validar el contraste en el teléfono.

### MOVO-359 — Mapa del emisor: el primer tramo sigue la ruta real

Antes del retiro el mapa dibuja una sola línea gris: la ruta por calle del vehículo al retiro (`approachRoute` de `GET /shipments/:id/tracking`, decodificada en `useShipmentTracking` como `approach`) recortada desde el vehículo, y a continuación la planificada. `liveRouteLines` recibe `approach` y devuelve `toPickup`; el índice del tramo (`startSegment`) pasa a reiniciarse también al cambiar de etapa o de ruta, porque en `pickup` es el de la ruta al retiro y en `delivery` el de la planificada. Lejos de la línea (60 m) no se une con una recta, como en la entrega. Como el backend factura cada ruta, el móvil la pide una vez y la recorta mientras el auto avanza; `useApproachRefresh` la renueva solo si el auto se aleja más de 150 m de la línea o si todavía no hay ruta, y no más de una vez por minuto. La llegada y los km al retiro del sheet del emisor se miden sobre esa ruta (la recta queda de respaldo); el receptor sigue viendo solo la etapa. Si el auto está a más de 60 m de esa línea, ese tramo no se dibuja pero sí se suma a los km (`toPickupGapM`). Review de PR-340: solo el emisor activa `useApproachRefresh` (el receptor no pide ni ve la ruta), el hook espera a que el seguimiento haya respondido (`settled`) y refetchea con `cancelRefetch: false`, y `useRetainedPolyline` unifica la conservación de la última ruta de `planned` y `approach`. Con `approachRoute: null` (proveedor caído, sin posición) se conserva la última del envío, o la planificada entera como antes; con el campo ausente (el backend decidió no calcularla, p. ej. se sumó otro retiro al viaje) no se conserva y se dibuja la planificada. Pendiente: probarlo en dispositivo con un envío en `assigned` y el viaje iniciado, del lado del emisor.

### fix — Tracking de fondo huérfano deja el GPS prendido (sin ticket)

La tarea de fondo (`src/location/tracking-task.ts`) solo se frenaba desde el coordinador de primer plano (`use-carrier-tracking` → `stopTracking`). Si el viaje terminaba con la app cerrada o en segundo plano, o un dev build sin Metro, nadie llamaba a `stopLocationUpdatesAsync`: iOS seguía entregando posiciones que `handleLocations` descartaba y dejaba el indicador azul prendido. Ahora `handleLocations`, cuando no hay envíos en memoria y el contexto en disco se leyó bien y tampoco tiene (no existe, o `removeShipment` sacó el último al rechazarlo el backend), llama a `stopBackgroundTracking`. Si la lectura falla o el JSON está roto (`loadTrackingContext` devuelve `unreadable`, distinto de `missing`), pierde ese lote pero no frena: en segundo plano nadie volvería a arrancar la tarea. No hay rebote con el coordinador: solo arranca la tarea con al menos un envío (`updateActiveShipments` frena si no hay ninguno), y `startTracking` con `tripId` y sin envíos no tiene otro llamador. Pendiente: confirmarlo en dispositivo (terminar un viaje con la app cerrada y ver que el indicador se apague con la próxima posición). El último vaciado de `stopBackgroundTracking` es un solo intento: si falla, las posiciones quedan en disco hasta que se abra la app.
### MOVO-349 — mismo monto en la fila y el detalle del cobro

El hero del detalle (`app/(app)/profile/payments/history/[id].tsx`) mostraba el precio salvo con la liquidación acreditada, y la fila ya mostraba `receivedArs`. Los dos salen de `transactionShownAmount` (`src/lib/transaction-format.ts`): neto acreditado, estimado o efectivo menos comisión, y si no le quedó nada, el precio. El estimado va redondeado a pesos con `≈` delante (el AC2 decía "aprox.", se cambió a pedido para no desalinear la columna de montos) y el lector de pantalla dice "aprox." (`transactionAmountA11y`). En efectivo el hero dice "Te queda del cobro en efectivo". Pendiente: probarlo en dispositivo.

### Feedback de TestFlight (rama `fix/fixes-varios`) — Inicio del transportista y envíos en curso

- **Viaje en curso.** Al abrir la app (o iniciar sesión) con un viaje `active`, `useResumeActiveTrip` lleva a `/route` una vez por apertura y por usuario (`activeTripResumeCheckedFor` en `boot-store.ts`); espera el foco de Inicio y no pisa una navegación de arranque. El botón de la tarjeta dice "Ver mapa" con ícono y flecha, y el aviso de ubicación compartida pasa a ser su pie (`footer` de `CarrierTripCta`, `TrackingStatusPill` en `tracking-active-indicator.tsx`); sin viaje en curso sigue suelto. Los cuatro estados del aviso comparten estilo, solo cambia el ícono. Un viaje dentro de una localidad dice "Viaje en Córdoba" (`tripRouteLabel`).
- **Envíos en curso.** "Estoy enviando" y "Voy a recibir" son una sola sección, ordenada por urgencia (`mergeActiveShipments`, `src/lib/active-shipment-format.ts`), con "Enviás"/"Recibís" en cada tarjeta. Con más de un envío, `RoleSection` es un carrusel (siguiente asomando, contador, vibración de selección, aire vertical para la sombra). La tarjeta que espera el pago lleva la misma sombra que el resto.
- **Estados.** `assigned` dice "Por retirar" (tarjeta, detalle, Mis envíos); `assignment_pending` sigue "Asignado" (MOVO-248). Con `tripStarted` (ver `svc-shipments`), emisor y receptor ven "ya salió a retirar". En Mis ofertas, una aceptada muestra en qué va el envío (`acceptedOfferPhase`, `src/lib/offer-format.ts`) y la que espera el pago va a "El resto".
- **Mapa.** `hexToRgba` acota y redondea el alpha: una opacidad cerca de 0 quedaba en notación científica y Reanimated tiraba "Invalid color value".

La galería de atajos (`HomeOperativoGalleryScreen`) muestra la tarjeta del viaje, los estados del aviso y el carrusel. Pendiente: validar en dispositivo el carrusel (sombra y vibración) y el achique de letra del código. Fuera de alcance: los envíos y viajes viejos con "Ubicación actual" guardada siguen así (los nuevos guardan la dirección real desde la build 17).

### Feedback de TestFlight — envío en disputa en Inicio y en Mis ofertas

Una push `dispute_opened` refresca los viajes (`use-trips-sync.ts`): el backend completa el viaje cuando se disputa su último paquete y la card "Estoy transportando" desaparecía recién al refrescar. En Mis ofertas, una aceptada cuyo envío está `disputed` pasa a "Cerradas" con el chip "En disputa" y "monto en disputa" (tocar una aceptada lleva directo a `/shipments/:id`; antes pasaba por `/transport/:id`, la pantalla de evaluar y ofertar, que solo enlazaba a ese mismo detalle) (`acceptedOfferOutcome` en `offer-format.ts`, chips por resultado en `my-offer-card.tsx`): la oferta sigue `accepted`, así que antes sumaba a "Confirmado" y decía "Seguí el retiro". El detalle del envío del transportista (`transport/[id].tsx`) dice "Este envío está en disputa", en vez de "Te eligieron… el viaje arranca el…", y el chip de la entrega ya no dice "lo definís vos en la oferta" con el envío asignado. El viaje figura "Completado" con el paquete "En disputa": es lo esperado (la disputa termina el viaje, MOVO-258). Cuando exista el expediente en la app (MOVO-30) y el transportista pueda cargar su descargo desde ahí, conviene revisar si vuelve a "Requieren algo tuyo".

### Feedback de TestFlight — paquetes en disputa en Mis viajes y el motivo de la disputa

El historial ya no dice "Llevaste N paquetes" con los que están en disputa: van en su propio chip ("1 paquete en disputa", `tripCarriedCount`/`tripDisputedChipLabel` en `trip-format.ts`), y el detalle del viaje suma un aviso y la fila en amarillo. Donde se muestra una disputa (fila del viaje, detalle del envío del transportista, detalle del emisor y del receptor, Mis ofertas) se dice quién la abrió y por qué (`disputeExplanation` en `src/lib/dispute-format.ts`, con el `DisputeSummary` que manda el backend). La card del historial no lleva el motivo: el listado solo trae el conteo.

### Feedback de TestFlight — cambios de estado en el chat como la línea de tiempo

`ChatEventCard` deja la cápsula lima del prototipo de MOVO-284: cada cambio de estado lleva el círculo con el ícono y el color de su estado, título y hora, los mismos que la línea de tiempo del detalle (`components/shipments/shipment-status-visual.ts`, compartido). Las tarjetas seguidas, sin mensajes ni cambio de día en el medio, forman un solo bloque unido por el riel (`chatEventGroupPositions` en `chat-format.ts`), todas del mismo ancho para que el riel quede alineado. La de disputa suma quién la abrió y por qué, y en solo lectura no se muestra "Coordinen acá". Tocar una tarjeta abre `ChatEventInfoSheet` (qué pasó, cuándo, qué significa y qué sigue, `chatEventExplanation`; en una cancelación, el motivo) con acceso a la línea de tiempo (`shipments/[id]?tab=timeline`). La aceptación ya no dice "Aceptaste el envío": quien acepta es el emisor ("Juan aceptó tu oferta", "Aceptaste la oferta de Tomás"). Una aceptación en efectivo (`published → assigned`, MOVO-37) no se reconocía: el chat no mostraba su tarjeta ni encontraba el corte de la asignación, y la línea de tiempo la titulaba "Pago reservado". `isOfferAcceptance` (`shipment-format.ts`) es ahora la fuente única de las dos pantallas.

### Review de PR #343 — textos de la disputa sin afirmar retención

Ningún texto de la disputa dice que el cobro "queda retenido": por DD-054 casi siempre se abre desde `completed`, con el cobro ya acreditado, y por DD-056 también desde `assigned` sin reserva; solo en `in_transit`/`delivered` queda plata retenida. Los avisos dicen "te va a avisar cuando se resuelva" y el rótulo del monto del transportista es "Monto en disputa". El contador del carrusel de envíos en curso se acota si la lista se achica con el carrusel montado (`role-section.tsx`).

### Fix — el viaje del día manda en Inicio, confirmación al iniciar y pines del mapa

Con un viaje para iniciar hoy (o uno en curso), Inicio es ese viaje: `CarrierTripCta` tiene la variante `hero` (superficie oscura, único botón lima) y `home.tsx` saca "Enviar un paquete" y no arranca el tour de primeros pasos, que la señala. Tocar la tarjeta abre el detalle del viaje; el botón ya no lo inicia directo: `useTripStartConfirm` + `TripStartSheet` piden confirmación en Inicio, el detalle y el mapa, y el inicio corre en `onClosed` (el gate de ubicación puede abrir otro `Modal`). En "Mis viajes" los avisos pasan a `SuccessToast` flotante, que no empuja la lista. Los pines de `RouteMapCard` dicen solo "Retiro"/"Entrega" (sin la calle: con dos direcciones sobre la misma avenida no se distinguían y el mapa quedaba cargado). `SuccessBanner` sigue en el resto de las pantallas.
### PR #345 — Calificar solo cuando el backend lo permite

`ShipmentRatingsCard` muestra "Calificar"/"Editar" por contraparte según `GET /shipments/:id/ratings/eligibility` (`useRatingEligibility`, bajo la clave de las calificaciones), no según `deliveredAt` y el estado: ese cálculo no sabía de disputas resueltas y le ofrecía calificar al receptor, que el backend rechaza con 403. La sección se muestra en cualquier envío entregado, cancelado o en disputa (`RATING_SECTION_STATUSES`): el emisor que ganó una disputa o al que no le retiraron el paquete califica un `cancelled`; una contraparte con `not_delivered` y sin calificación no aparece, y sin filas tampoco el encabezado. El texto dice hasta cuándo (`windowEndsAt`) y la consulta se repite al cierre de la ventana (`msUntilNextWindowClose`). Mientras carga no se ofrece calificar; solo un 404 (backend sin el endpoint) vuelve al cálculo local: un timeout o un 5xx no, porque reabría el bug. El ex receptor no consulta (sería un 403).

### PR #345 — Ofertas aceptadas abiertas y el punto de atención de Transportar

`isOpenAcceptedOffer` (`offer-format.ts`): aceptada con el envío en curso. La usan los contadores de Transportar y de "Mis ofertas" y el feed (`offersByShipmentId`), así una aceptada de un envío entregado, cancelado o en disputa no cuenta ni se marca como aceptada. `offerNeedsAttention` es el único criterio de "requiere algo tuyo", para la sección de "Mis ofertas" y para el punto del acceso en Transportar: una aceptada que espera el pago del emisor o en disputa no lo prende, una pendiente superada sí. En "Mis ofertas", el descarte de la caducada y la navegación al detalle siguen mirando cualquier aceptada, a propósito.

### MOVO-362 — La resolución de una disputa en el chat y la línea de tiempo (feedback de TestFlight, build 19)

La salida de `disputed` (DD-056, `isDisputeResolution`) es "Disputa resuelta" en el chat y en la línea de tiempo, con el resultado visto por quien mira y sin montos (`disputeOutcomeText`) y su propio ícono neutro (`DISPUTE_RESOLUTION_VISUAL`): con el color del estado de llegada, una resolución a favor del emisor se pintaba en rojo. El resultado sale del `reason` del evento, que el backend escribe y el mobile lee con las mismas funciones de `@movo/shared` (`dispute-resolution-reason.ts`) hasta que la API exponga el `outcome` (MOVO-363). `useShipmentsSync` refresca envío, chats y ofertas con las pushes de disputa y al volver a primer plano: una pantalla montada no se refresca sola. Con `→ cancelled` el backend cierra el chat y la resolución solo se ve en la línea de tiempo. Pendiente: el "razonamiento" que promete la push (MOVO-364) y el "Completado" de un no-retiro resuelto (MOVO-365).

### MOVO-363 — El resultado de la disputa sale de la API, no del motivo del evento

El chat y la línea de tiempo empiezan a leer `resolvedDisputes` del detalle del envío. `resolvedDisputeByEvent` (`dispute-format.ts`) empareja la n-ésima apertura y la n-ésima resolución con la n-ésima disputa resuelta, sobre todos los eventos (no sobre los de la asignación vigente: el conteo depende de las disputas anteriores). Una "Disputa abierta" resuelta vuelve a decir quién la abrió y por qué; si su disputa todavía no cargó, queda sin detalle antes que con el de otra. La franja de solo lectura solo dice "se archiva en 24 h" si el envío se entregó (`willArchive`: `archivesAt` en el chat, `deliveredAt` en la card de ruta; defensivo, hoy la resolución siempre fija `deliveredAt`, MOVO-337). Se borró `disputeOutcomeFromReason`. Sin la disputa cargada, el resultado cae al texto genérico "Movo revisó el caso y cerró la disputa.".

### MOVO-335 — Disputas: reclamo, wizard de apertura, expediente con descargos y "Cerrado por disputa" (incluye MOVO-364 y MOVO-365)

Primera vez que la app llama a los endpoints de disputas (`src/api/disputes-client.ts`, `src/hooks/use-disputes.ts`). `DisputeEntryButton` (`components/disputes/`) va en el detalle del envío para las tres partes y en `transport/[id]` para el transportista asignado: "Tengo un problema con este envío" en camino o hasta `DISPUTE_WINDOW_DAYS` después de `deliveredAt` (incluye `completed`, DD-054), o "Ver disputa" con una sin resolver; la regla está en `dispute-eligibility.ts` (`disputeEntry`). Decisión propia: un envío que ya tuvo una disputa resuelta no ofrece abrir otra (el backend lo permitiría), porque un no-retiro resuelto queda `completed` con `deliveredAt` y mostraría el botón una semana. El wizard (`shipments/[id]/dispute.tsx`, motivo → descripción y fotos → confirmación) y el descargo (`disputes/[id]/statement.tsx`) comparten `DisputeEvidenceForm`; las fotos reusan el borrador de reportes, que pasó a `useDraftPhotos(presign)` con `useReportPhotos` como envoltorio. El expediente (`disputes/[id].tsx`) muestra reclamo, descargos y estado, y el resultado con `disputeOutcomeText` sobre el `outcome` de `resolvedDisputes`, sin montos ni razonamiento (DD-056). `statementAction` replica la regla del backend: la contraparte cuenta su versión, quien abrió amplía, una vez cada uno, y en una disputa de sistema las tres partes cargan descargo.
Las pushes `dispute_opened`/`dispute_resolved` abren `/disputes/:disputeId` (sin id, el detalle del envío); `useShipmentsSync` también refresca `["disputes"]` y la elegibilidad. `CARRIER_DISPUTE_OPEN` ahora abre la checklist de requisitos con la fila "Disputa abierta" y CTA al expediente (`details.openDisputeId`; sin id, la fila va sin CTA). MOVO-365: "CERRADO POR DISPUTA" (neutro) en Mis envíos con `closedByDispute` de la API, y en el badge del detalle con `isClosedByDispute` sobre la línea de tiempo (el handshake de entrega siempre pasa por `delivered`). La card de envío activo de Inicio no lista envíos en disputa (el backend la acota a `assigned`/`in_transit`), así que no lleva pill: queda fuera de alcance. Pendiente: probar el circuito completo en dispositivo contra dev.

### MOVO-335 — Motivos del wizard de disputa según el estado

El paso 1 de `shipments/[id]/dispute.tsx` lista `disputeReasonsFor(shipment.status)` de `@movo/shared` en vez de los cuatro fijos: en camino solo "No llegó a destino" y "Otro motivo". El 422 `DISPUTE_REASON_NOT_ALLOWED` (el envío cambió de estado con el wizard abierto) tiene su propio mensaje.

### MOVO-366 — Preview del recorrido en el detalle del viaje

`components/trips/trip-detail-map.tsx`: con el viaje `declared` y con paquetes, el mapa pide `GET /trips/:id/planned-route` (`useTripPlannedRoute`, `use-trips.ts`) y dibuja el recorrido que va a hacer el transportista: las paradas en orden con el mismo pin de "Mi ruta" (`components/route/route-stop-pin.tsx`, extraído de `route-map.tsx`), la línea por calles (rectas entre las paradas si no viene) y los km/min del recorrido. Mientras carga no se pide la ruta origen → destino; si la preview falla o viene vacía, el mapa vuelve a lo de antes. La query key lleva los paquetes del viaje (id y estado), así la ruta se vuelve a pedir cuando el detalle se refresca con otro conjunto de paquetes, sin sumar invalidaciones en cada mutación.

### Fix — Wizards: teclado abierto al cambiar de paso

Al tocar "Siguiente" con el teclado abierto (p. ej. desde "Descripción" del paso de paquete), el input se desmontaba pero el
teclado seguía abierto sin nada enfocado: no se podía escribir y el `KeyboardAvoidingView` dejaba el paso nuevo aplastado detrás
del botón. `goToStep` de `app/(app)/send.tsx` y de `app/(auth)/register.tsx` ahora llama a `Keyboard.dismiss()` y vuelve el
`ScrollView` arriba (antes arrastraba el offset del paso anterior). Test en `test/send-screen.test.tsx`. Se corrige además el
placeholder de "Descripción" en `package-step.tsx`.

### Fix — Campos aplastados al duplicar pantalla por AirPlay

Con AirPlay, iOS conecta una segunda escena (`windowExternalDisplayNonInteractive`), activa y sin ventanas. `RCTKeyWindow()` de React Native toma la primera escena activa de `connectedScenes`, que no tiene orden: si le toca esa, los eventos de teclado llegan con el frame en cero y todo `KeyboardAvoidingView` calcula un padding mayor que la pantalla. Por eso fallaba solo en algunos arranques. El `SceneDelegate` que genera `app.config.js` ahora saca esas escenas de `connectedScenes` (swizzle del getter), así se corrige en todas las pantallas sin tocar cada una. No corta la duplicación, que la hace iOS. React Native 0.89.1 tiene la misma búsqueda, así que actualizar no alcanza. En contraseñas y CVV la grabación sigue ocultando el teclado: es protección de iOS. Requiere un build nativo nuevo. Pendiente: compilarlo y probarlo en un iPhone con AirPlay.
