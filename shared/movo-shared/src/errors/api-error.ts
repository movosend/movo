/**
 * Código de error estable de la API. Es un contrato de wire: nunca se
 * renombra ni se elimina un valor existente, solo se agregan nuevos.
 */
export type ApiErrorCode =
  | "AUTH_INVALID_CREDENTIALS"
  | "AUTH_TOKEN_EXPIRED"
  | "AUTH_TOKEN_INVALID"
  | "AUTH_FORBIDDEN"
  | "ACCOUNT_SUSPENDED"
  | "ACCOUNT_DISABLED"
  // MOVO-296: sanciones de cuenta. Inhabilitar a una cuenta ya inhabilitada; levantar una
  // sanción que no existe o que ya está cerrada.
  | "ACCOUNT_ALREADY_DISABLED"
  | "SANCTION_NOT_FOUND"
  | "SANCTION_ALREADY_CLOSED"
  | "VALIDATION_FAILED"
  | "NOT_FOUND"
  | "RATE_LIMIT_EXCEEDED"
  | "INTERNAL_ERROR"
  | "USER_EMAIL_ALREADY_EXISTS"
  | "USER_PHONE_ALREADY_EXISTS"
  | "AUTH_OTP_INVALID"
  | "AUTH_OTP_EXPIRED"
  | "KYC_SESSION_NOT_ALLOWED"
  | "KYC_WEBHOOK_INVALID_SIGNATURE"
  | "KYC_PROVIDER_ERROR"
  | "AUTH_REFRESH_INVALID"
  | "GEOCODING_PROVIDER_ERROR"
  | "GEOCODING_ADDRESS_NOT_FOUND"
  | "USER_NOT_FOUND"
  | "STORAGE_PROVIDER_ERROR"
  | "PHOTO_OBJECT_NOT_FOUND"
  | "PHOTO_FORBIDDEN_KEY"
  | "SHIPMENT_RECEIVER_IS_SENDER"
  | "SHIPMENT_RECEIVER_KYC_NOT_APPROVED"
  | "SHIPMENT_PICKUP_WINDOW_IN_PAST"
  | "SHIPMENT_PICKUP_WINDOW_INVALID"
  | "SHIPMENT_PICKUP_DELIVERY_TOO_CLOSE"
  // MOVO-276: peso o medidas fuera de los límites duros (`details.violations`). Deprecado por MOVO-317: ya no se emite.
  | "PACKAGE_LIMITS_EXCEEDED"
  | "USERS_SERVICE_UNAVAILABLE"
  | "PUSH_PROVIDER_ERROR"
  | "ADDRESS_NOT_FOUND"
  | "PLACES_PROVIDER_ERROR"
  | "PLACE_NOT_FOUND"
  | "SHIPMENT_INSUFFICIENT_CREATION_PHOTOS"
  | "SHIPMENT_INVALID_TRANSITION"
  | "SHIPMENT_RECEIVER_CONFIRMATION_EXPIRED"
  // MOVO-253: venció el plazo para elegir otro receptor tras un rechazo.
  | "SHIPMENT_REDESIGNATION_EXPIRED"
  // MOVO-253: el receptor elegido ya rechazó este mismo envío.
  | "SHIPMENT_RECEIVER_ALREADY_REJECTED"
  | "ROUTES_PROVIDER_ERROR"
  | "ROUTE_NOT_FOUND"
  // MOVO-237: modo `live` del RoutesProvider, placeholder intencional (DD-033).
  | "ROUTE_MODE_NOT_IMPLEMENTED"
  | "PROFILE_NAME_LOCKED_BY_KYC"
  | "PHONE_ALREADY_IN_USE"
  | "EMAIL_ALREADY_IN_USE"
  | "ACCOUNT_HAS_ACTIVE_DISPUTES"
  | "ACCOUNT_HAS_ACTIVE_SHIPMENTS"
  | "SHIPMENTS_SERVICE_UNAVAILABLE"
  | "SHIPMENT_CONCURRENT_MODIFICATION"
  | "SHIPMENT_CANCELLATION_PENALTY_NOT_SUPPORTED"
  // MOVO-307: el emisor confirmó una penalidad de cancelación (`expectedPenaltyArs`) distinta
  // de la que corresponde ahora (pasó el umbral de 12 h o cerró la ventana). Viaja con
  // `details.penaltyArs`: el mobile vuelve a mostrar el monto y pide confirmar de nuevo.
  | "CANCELLATION_PENALTY_MISMATCH"
  | "ACCOUNT_DELETION_IN_PROGRESS"
  | "PHOTO_CONFIRMATION_IN_PROGRESS"
  | "OFFER_NOT_FOUND"
  | "SHIPMENT_NOT_AVAILABLE_FOR_ASSIGNMENT"
  | "OFFER_CONCURRENT_MODIFICATION"
  | "OFFER_INVALID_TRANSITION"
  | "SHIPMENT_NOT_DELIVERED"
  | "SHIPMENT_RATING_DISPUTE_ACTIVE"
  | "SHIPMENT_RATING_WINDOW_EXPIRED"
  | "SHIPMENT_RATING_ALREADY_EXISTS"
  | "SHIPMENT_RATING_NOT_FOUND"
  | "CARRIER_NOT_VERIFIED"
  | "DEVICE_KEY_NOT_FOUND"
  | "TRIP_NOT_FOUND"
  | "TRIP_HAS_ACCEPTED_PACKAGES"
  | "TRIP_ORIGIN_DESTINATION_TOO_CLOSE"
  | "TRIP_DEPARTURE_IN_PAST"
  // MOVO-221: código histórico de MOVO-162, dejado de usar al ampliar el chequeo de
  // `createOfferForShipment` para aceptar tripId de un viaje `declared` (antes exigía
  // `active` a secas) -- nunca se elimina un valor del contrato de wire, ver el
  // comentario de arriba. Reemplazado por `TRIP_NOT_AVAILABLE`.
  | "TRIP_NOT_ACTIVE"
  | "SHIPMENT_NOT_AVAILABLE_FOR_OFFER"
  | "OFFER_DATE_OUT_OF_RANGE"
  | "OFFER_DUPLICATE_ACTIVE"
  | "OFFER_PICKUP_WINDOW_INVALID"
  // DD-060: la franja efectiva de la oferta ya terminó; la oferta nacería vencida.
  | "OFFER_PICKUP_WINDOW_IN_PAST"
  | "OFFER_NOT_EDITABLE"
  | "HANDSHAKE_QR_EXPIRED"
  | "HANDSHAKE_DISTANCE_EXCEEDED"
  | "HANDSHAKE_INVALID_SIGNATURE"
  | "HANDSHAKE_CEDENTE_KEY_MISSING"
  | "HANDSHAKE_INVALID_SHIPMENT_STATE"
  // MOVO-270: el plazo del retiro (ventana + gracia) ya venció; el barrido cierra el envío.
  | "HANDSHAKE_PICKUP_DEADLINE_PASSED"
  // DD-061: el retiro exige el viaje del transportista iniciado.
  | "HANDSHAKE_TRIP_NOT_STARTED"
  | "ROUTING_SERVICE_ERROR"
  | "ROUTING_SERVICE_UNAVAILABLE"
  // MOVO-221 / MOVO-252: rediseño de estados de viaje (declared/active/completed).
  | "TRIP_NOT_DECLARED"
  | "TRIP_ALREADY_HAS_ACTIVE_TRIP"
  | "TRIP_NOT_AVAILABLE"
  // MOVO-258 (D5): `POST /trips/:id/start` sobre un viaje sin ningún paquete aceptado --
  // los paquetes quedan fijos al iniciar, así que no se puede arrancar uno vacío.
  | "TRIP_NO_PACKAGES"
  // MOVO-277: `POST /trips/:id/start` antes del día de salida (calendario argentino,
  // `canStartTripOn`, config/trip-start.ts). MOVO-252 lo había declarado sin emitirlo
  // nunca y lo sacó; vuelve con el mismo nombre.
  | "TRIP_START_TOO_EARLY"
  // MOVO-277: el viaje tiene paquetes aceptados pero ninguno ejecutable todavía
  // (`assigned`/`in_transit`) -- p. ej. todos esperan el hold de fondos
  // (`assignment_pending`/`assigned_unfunded`). Distinto de `TRIP_NO_PACKAGES`.
  | "TRIP_PACKAGES_NOT_READY"
  // MOVO-265 (DD-042): prender la recurrencia con 3 series activas ya (tope de
  // `MAX_ACTIVE_RECURRING_SERIES`), y editar la recurrencia de un trip que no es el
  // vigente de su serie (ya tiene sucesor).
  | "RECURRING_SERIES_LIMIT"
  | "TRIP_NOT_SERIES_HEAD"
  // MOVO-265: prender o cambiar la recurrencia de un viaje que ya terminó (expired,
  // cancelled, completed): solo `declared`/`active` pueden repetirse.
  | "TRIP_NOT_EDITABLE"
  // MOVO-228: la app mandó una versión de Términos/Privacidad distinta a la vigente
  // (`LEGAL_DOCUMENT_VERSIONS`, config/legal.ts) -- app desactualizada, el usuario
  // tiene que revisar y aceptar el contenido actual antes de poder registrarse.
  | "LEGAL_DOCUMENT_VERSION_MISMATCH"
  // MOVO-196: al confirmar el handshake de retiro/entrega sin al menos una foto
  // CONFIRMADA (`shipment_photos`, no solo un presign emitido) de la etapa correspondiente.
  | "PICKUP_EVIDENCE_MISSING"
  | "DELIVERY_EVIDENCE_MISSING"
  // MOVO-196: al confirmar una foto de evidencia (`pickup`/`delivery`) que superaría
  // el máximo permitido por etapa (`MAX_EVIDENCE_PHOTOS_PER_STAGE`).
  | "PHOTO_STAGE_LIMIT_EXCEEDED"
  // MOVO-202: reportar una posición GPS sobre un envío que no está `in_transit` --
  // AC2 del ticket lo trata como 403, no 409 (mismo status que un actor equivocado,
  // aunque el problema sea de estado y no de autorización).
  | "SHIPMENT_NOT_IN_TRANSIT"
  // MOVO-251: el envío no está en un viaje activo (o ya cerró su ciclo) para reportar o leer tracking.
  | "SHIPMENT_NOT_TRACKABLE"
  // MOVO-250: `capturedAt` de una posición GPS en el futuro (más allá de la tolerancia de
  // desfase de reloj) o anterior a que el envío pasara a `in_transit`.
  | "INVALID_CAPTURED_AT"
  // MOVO-175: interacción (oferta, aceptación, envío como receptor) entre dos usuarios
  // con un bloqueo en cualquier dirección -- explícito a propósito (DD-026).
  | "USER_BLOCKED"
  // MOVO-26: el chat del envío ya no está disponible (el envío se canceló, se rechazó o
  // todavía no tiene transportista). Un envío entregado NO da este error: queda en solo lectura.
  | "CHAT_CLOSED"
  // MOVO-26: el chat sigue visible pero no admite mensajes nuevos de quien escribe
  // (receptor original, envío en disputa).
  | "CHAT_READ_ONLY"
  // MOVO-175: reportarse o bloquearse a uno mismo.
  | "CANNOT_MODERATE_SELF"
  // MOVO-175: ya hay un reporte propio en revisión sobre ese usuario -- se suma
  // información con `POST /users/:id/report/entries` en vez de crear otro.
  | "REPORT_ALREADY_PENDING"
  // MOVO-256: la foto ya está asociada a otro envío del reporte (o al mismo, reintento).
  | "REPORT_PHOTO_ALREADY_USED"
  // MOVO-175: sumar información sin un reporte propio en revisión sobre ese usuario.
  | "REPORT_NOT_FOUND"
  // MOVO-255: el `quoteId` mandado al crear el envío no existe, venció, ya se usó o es
  // de otro usuario -- el cliente vuelve a cotizar y pide confirmación de nuevo.
  | "QUOTE_EXPIRED"
  // MOVO-255: los datos que afectan el precio cambiaron después de cotizar.
  | "QUOTE_MISMATCH"
  // Juego de precios de la feria (módulo demo de svc-shipments + API key en el gateway)
  | "AUTH_API_KEY_INVALID"
  | "PRICING_UNAVAILABLE"
  // Juego del optimizador: partida vencida en Redis y sin los números offline del iPad.
  | "ROUTE_GAME_NOT_FOUND"
  // MOVO-111/112: vinculación de la cuenta de Mercado Pago del transportista.
  // Faltan las credenciales `MP_*` de la app en el ambiente (503 en authorization-url).
  | "MP_CONNECT_NOT_CONFIGURED"
  // Los cuatro siguientes viajan en el deep link de vuelta del callback de OAuth
  // (`MpConnectReturnErrorCode`, types/mp-connect.ts), no como respuesta HTTP.
  // `state` vencido, ya usado o inexistente.
  | "MP_CONNECT_STATE_INVALID"
  // El transportista rechazó la autorización en Mercado Pago.
  | "MP_CONNECT_ACCESS_DENIED"
  // Falló el canje del code (`/oauth/token`) o la consulta de la cuenta (`/users/me`).
  | "MP_CONNECT_EXCHANGE_FAILED"
  // Esa cuenta de MP ya está vinculada a otro usuario de Movo.
  | "MP_ACCOUNT_ALREADY_LINKED"
  // MOVO-209: endpoints internos de holds de `svc-payments`.
  // El transportista no tiene una cuenta de MP vigente (nunca vinculó, desvinculó,
  // revocó o el token venció): sin ella no hay `public_key` ni access_token para cobrar.
  // MOVO-116 (DD-036): también lo devuelve `svc-shipments` (403) al bloquear declarar
  // viaje, ofertar, editar oferta o iniciar viaje, con `details.missingRequirements`.
  | "CARRIER_MP_ACCOUNT_NOT_LINKED"
  // El envío no tiene ningún hold (ni siquiera un intento rechazado).
  | "HOLD_NOT_FOUND"
  // MOVO-282: el hold pidió pagar con una `savedCardId` que no existe, no es del emisor o ya se
  // dio de baja. Distinto de `NOT_FOUND` para que el mobile refresque la lista de tarjetas.
  | "SAVED_CARD_NOT_FOUND"
  // Liberar un hold que ya no se puede liberar (capturado) o que todavía no está creado.
  | "HOLD_NOT_RELEASABLE"
  // Ya hay un hold vigente del envío con otro transportista o monto: no se pisa en silencio.
  | "HOLD_CONFLICT"
  // MOVO-311: lo que hay que cobrar cambió desde que el emisor vio el total (se sumó una deuda a su cuenta
  // corriente). No se cobra distinto de lo confirmado: `details.totalArs` trae el total actual.
  | "HOLD_AMOUNT_CHANGED"
  // Mercado Pago no respondió o devolvió un error que no es un rechazo de la tarjeta
  // (5xx, timeout, red). El hold queda reintentable con la misma idempotency key.
  | "PAYMENT_PROVIDER_ERROR"
  // MOVO-212: capturar un hold que no está en `authorized` (rechazado, cancelado, todavía
  // en revisión...) o que MP ya no sostiene (vencido).
  | "HOLD_NOT_CAPTURABLE"
  // El envío todavía no tiene liquidación (no se pidió la captura).
  | "SETTLEMENT_NOT_FOUND"
  // MOVO-213: la liquidación está escalada a revisión manual (se agotaron los reintentos o el fallo no
  // se arregla reintentando): no se vuelve a capturar sola. `svc-shipments` lo trata como permanente.
  | "SETTLEMENT_ESCALATED"
  // MOVO-213: la captura ya falló y su reintento está programado (backoff persistido): lo hace el barrido de
  // `svc-payments` a su hora, no se adelanta con otro pedido de captura.
  | "SETTLEMENT_RETRY_PENDING"
  // MOVO-306: el envío ya tiene una liquidación de otro tipo (entrega vs. penalidad) o por
  // otro monto. Una por envío: no se pisa en silencio.
  | "SETTLEMENT_CONFLICT"
  // MOVO-306: la penalidad pide capturar más que lo autorizado en el hold.
  | "CAPTURE_AMOUNT_EXCEEDS_HOLD"
  // MOVO-306: la penalidad no supera el `application_fee` del hold; MP la rechazaría (`4201`,
  // spike MOVO-305). El hold sigue `authorized`: `svc-shipments` aplica el plan B (MOVO-307).
  | "CAPTURE_BELOW_APPLICATION_FEE"
  // MOVO-116 (DD-036): el transportista no tiene la licencia de conducir aprobada
  // (`kyc_status_license`). Viaja con `details.missingRequirements`.
  | "CARRIER_LICENSE_NOT_APPROVED"
  // MOVO-278 (DD-045): el transportista tiene un envío en `disputed` (automática por
  // entrega demorada o iniciada por un usuario). Viaja con `details.missingRequirements`.
  | "CARRIER_DISPUTE_OPEN"
  // MOVO-313 (DD-044): la cuenta tiene una deuda sin saldar hace más de 14 días
  // (`USER_DEBT_OVERDUE_DAYS`). Bloquea operar como transportista (declarar viaje, ofertar,
  // editar oferta, iniciar viaje); como emisor no. Viaja con `details.missingRequirements`.
  | "USER_DEBT_OVERDUE"
  // MOVO-37: la deuda total de la cuenta corriente del transportista (vencida o no) supera
  // `CASH_SHIPMENT_MAX_CARRIER_DEBT_ARS`: no puede ofertar en un envío en efectivo. Viaja con
  // `details.missingRequirements` (`cash_debt_within_limit`).
  | "CASH_DEBT_LIMIT_EXCEEDED"
  | "SHIPMENT_PAYMENT_METHOD_CHANGED"
  // MOVO-37: el emisor tiene deuda en su cuenta corriente y no puede crear (ni pasar a) un envío
  // en efectivo; con tarjeta sí, porque la deuda se cobra en el pago. Viaja con
  // `details.missingRequirements` (`no_pending_debt`).
  | "CASH_PAYMENT_SENDER_HAS_DEBT"
  // MOVO-37: la modalidad de pago ya no se puede cambiar (el envío recibió ofertas o dejó de estar publicado).
  | "SHIPMENT_PAYMENT_METHOD_LOCKED"
  // MOVO-116: `svc-payments` no respondió al consultar la cuenta de MP del transportista.
  | "PAYMENTS_SERVICE_UNAVAILABLE"
  // MOVO-116: el emisor quiso aceptar la oferta de un transportista que ya no cumple los
  // requisitos para operar (licencia o MP). Sin `details`: el emisor no puede resolverlo.
  | "OFFER_CARRIER_NOT_ELIGIBLE"
  // MOVO-210: el envío no está en un estado/ventana en que el emisor pueda pagar la
  // reserva (no es `assignment_pending`, o es `assigned_unfunded` con la ventana cerrada).
  | "SHIPMENT_FUNDING_NOT_AVAILABLE"
  // MOVO-275 (DD-038): transferencia de receptor.
  // El envío ya tuvo una transferencia completada (una sola por envío).
  | "SHIPMENT_RECEIVER_TRANSFER_LIMIT"
  // Ya hay una solicitud de transferencia esperando respuesta.
  | "SHIPMENT_RECEIVER_TRANSFER_PENDING"
  // Venció el plazo de la persona invitada (aunque el barrido no haya corrido).
  | "SHIPMENT_RECEIVER_TRANSFER_EXPIRED"
  // El envío no está en un estado que permita transferir (o ya empezó la entrega).
  | "SHIPMENT_RECEIVER_TRANSFER_NOT_ALLOWED"
  // La persona elegida es el receptor actual, el emisor o el transportista
  // (`details.reason` = `self` | `sender` | `carrier`).
  | "SHIPMENT_RECEIVER_TRANSFER_INVALID_TARGET"
  | "RECEIVER_TRANSFER_NOT_FOUND"
  // La solicitud ya no está pendiente (aceptada, rechazada, vencida o cancelada).
  | "RECEIVER_TRANSFER_NOT_PENDING"
  // MOVO-100 (DD-039): tarjetas guardadas del emisor en `svc-payments`.
  // La tarjeta tiene un hold vivo asociado: no se puede dar de baja hasta que se libere.
  | "CARD_IN_USE"
  // Tope de tarjetas vivas por usuario (`MAX_SAVED_CARDS_PER_USER`).
  | "CARD_LIMIT_REACHED"
  // Mercado Pago rechazó guardar la tarjeta (datos inválidos, vencida, cuenta de prueba que
  // no corresponde); `details.providerCode` trae el código crudo de MP si lo hay.
  | "CARD_SAVE_REJECTED"
  // El customer de MP que corresponde al email del emisor ya está asociado a otra cuenta de
  // Movo (p. ej. alguien que se cambió el email y otra persona se registró con el viejo).
  | "CARD_CUSTOMER_CONFLICT"
  // Falta la `public_key` o las credenciales de Movo para operar con tarjetas (503).
  | "CARDS_NOT_CONFIGURED"
  // MOVO-309 (DD-044): cuenta corriente del usuario (`svc-payments`). La `idempotencyKey` ya
  // existe con otro cuerpo (otro usuario, tipo, monto o referencia).
  | "LEDGER_IDEMPOTENCY_CONFLICT"
  // El movimiento no existe para ese usuario.
  | "LEDGER_ENTRY_NOT_FOUND"
  // El movimiento ya no está en el estado esperado: otro llamador lo movió primero.
  | "LEDGER_ENTRY_STATE_CONFLICT"
  | "LEDGER_INVALID_TRANSITION"
  // MOVO-312: "Pagar mi saldo". El monto pedido supera el saldo deudor, o no hay deuda (422).
  | "BALANCE_AMOUNT_EXCEEDS_DEBT"
  // Ya hay un pago del mismo monto en curso para ese usuario: esperar su resultado (409).
  | "BALANCE_PAYMENT_IN_PROGRESS"
  // La cuenta cobradora de Movo no está configurada, vinculada o vigente (503).
  | "BALANCE_COLLECTOR_NOT_CONFIGURED"
  // MOVO-268: webhook de Mercado Pago (`svc-payments`). `x-signature` ausente o que no
  // coincide con la clave secreta de webhooks de la app.
  | "PAYMENT_WEBHOOK_INVALID_SIGNATURE"
  // Falta `MP_WEBHOOK_SECRET` en el ambiente: no hay contra qué validar, se rechaza todo.
  | "PAYMENT_WEBHOOK_NOT_CONFIGURED"
  // MOVO-290: alta y baja del rol admin (`svc-users`, endpoints internos y script).
  // Otorgar el rol a una cuenta con el email sin verificar.
  | "ADMIN_GRANT_EMAIL_NOT_VERIFIED"
  // Otorgar el rol a una cuenta que no está `active`.
  | "ADMIN_GRANT_ACCOUNT_NOT_ACTIVE"
  // Revocar el rol a alguien que no lo tiene.
  | "ADMIN_NOT_FOUND"
  // Revocar el rol al único admin que queda: nunca puede quedar el sistema sin admins.
  | "ADMIN_LAST_ADMIN"
  // Otorgar el rol compitió con una revocación: no es "no es admin" (404), hay que reintentar.
  | "ADMIN_GRANT_CONFLICT"
  // MOVO-288: el admin intenta una acción de escritura sobre algo en lo que es parte
  // (él mismo, su rol, un envío suyo o un reporte que lo involucra). Leer sí puede.
  | "ADMIN_CONFLICT_OF_INTEREST"
  // MOVO-294 (acciones de soporte sobre la cuenta). `expectedCurrent` ya no es el valor
  // guardado: alguien lo cambió mientras el admin editaba (409).
  | "CONTACT_CHANGED"
  // El email o teléfono nuevo es igual al actual (400).
  | "CONTACT_UNCHANGED"
  // La cuenta está eliminada: no admite acciones de soporte salvo notas (409).
  | "USER_DELETED"
  // Ajuste manual de saldo en cero o por encima de `ADMIN_LEDGER_ADJUSTMENT_MAX_ARS` (422).
  | "AMOUNT_OUT_OF_RANGE"
  // MOVO-299: inhabilitar una cuenta con envíos en curso (409, `details.shipments` con
  // `InProgressShipment[]`). No se aplica nada: se sugiere suspender primero.
  | "USER_HAS_IN_PROGRESS_SHIPMENTS"
  // MOVO-322/321 (bandeja de soporte, contrato definido por MOVO-323). La consulta no existe (404).
  | "SUPPORT_CONVERSATION_NOT_FOUND"
  // Adjunto de tipo, tamaño o cantidad inválidos, ajeno o ya usado (422).
  | "SUPPORT_ATTACHMENT_INVALID"
  // MOVO-321: el usuario ya tiene `SUPPORT_ATTACHMENT_MAX_PENDING` adjuntos pedidos sin usar (429).
  | "SUPPORT_ATTACHMENT_PENDING_LIMIT"
  // El usuario de la consulta no es parte del envío que se quiere vincular (422).
  | "SUPPORT_SHIPMENT_NOT_PARTY"
  // Ticket del WS del panel vencido, ya usado o de otro admin (401).
  | "SUPPORT_TICKET_INVALID"
  // `svc-shipments` (dueño del modelo de soporte) no respondió (502).
  | "SUPPORT_SERVICE_UNAVAILABLE"
  // MOVO-334 (DD-054): disputas abiertas por las partes.
  // El envío no está en un estado que se pueda disputar desde la app (422).
  | "DISPUTE_NOT_ALLOWED"
  // El motivo no corresponde al estado del envío: en camino, "dañado" o "entrega equivocada" (422, `disputeReasonsFor`).
  | "DISPUTE_REASON_NOT_ALLOWED"
  // `delivered`/`completed` con más de `DISPUTE_WINDOW_DAYS` desde el handshake de entrega (422).
  | "DISPUTE_WINDOW_EXPIRED"
  // Ya hay una disputa abierta sobre el envío (409, `details.disputeId`).
  | "DISPUTE_ALREADY_OPEN"
  | "DISPUTE_NOT_FOUND"
  // La disputa ya no está abierta (409).
  | "DISPUTE_NOT_OPEN"
  // La parte ya cargó su descargo, o quien abrió ya amplió su evidencia (409).
  | "DISPUTE_STATEMENT_ALREADY_SUBMITTED"
  // Una de las fotos ya está asociada a una disputa (409).
  | "DISPUTE_PHOTO_ALREADY_USED"
  // MOVO-331 (DD-055): cambio forzado de estado de un envío desde el panel.
  // El par origen -> destino está bloqueado en `FORCED_TRANSITION_MATRIX` (422, `details.reason`).
  | "TRANSITION_NOT_ALLOWED"
  // El estado actual ya no es el `expectedStatus` que vio el admin (409, `details.currentStatus`).
  | "STATUS_CHANGED"
  // Se pidió `assigned` y el hold del envío no está autorizado en payments (422).
  | "HOLD_NOT_AUTHORIZED"
  // Pago simulado (DD-055): el entorno no lo permite (403) o el envío ya tiene un hold real (409).
  | "PAYMENT_SIMULATION_DISABLED"
  | "HOLD_ALREADY_EXISTS"
  // Falló un efecto externo (liberar o capturar el hold): el envío quedó en su estado original (502).
  | "FORCE_STATUS_EFFECT_FAILED"
  // La misma `idempotencyKey` ya se usó para otro envío o destino (409).
  | "IDEMPOTENCY_KEY_REUSED"
  // Hay otro cambio forzado en curso sobre el mismo envío (409).
  | "FORCE_STATUS_IN_PROGRESS"
  // MOVO-332: cambio de estado desde el panel con segundo factor por acción.
  // La transición lo exige (forzada o crítica) y no vino `stepUpToken` (403).
  | "STEP_UP_REQUIRED"
  // Código o token del segundo factor inválido: vencido, ya usado, de otro envío o destino, o inexistente.
  // Un solo código para todos los casos, así no se enumeran motivos (401).
  | "STEP_UP_INVALID"
  // El código del envío tipeado no coincide (422).
  | "TYPED_CODE_MISMATCH"
  // MOVO-336: reembolso de un envío cuya liquidación no está capturada (`credited`): no hay nada que devolver (409).
  | "SETTLEMENT_NOT_REFUNDABLE"
  // MOVO-336: el monto pedido supera lo reembolsable (capturado menos lo ya reembolsado). Viaja con
  // `details.refundableArs` (422).
  | "REFUND_AMOUNT_EXCEEDS_REFUNDABLE"
  // MOVO-336: la `idempotencyKey` del reembolso ya se usó con otro monto o motivo (409).
  | "REFUND_IDEMPOTENCY_CONFLICT"
  // MOVO-336: otro pedido con la misma `idempotencyKey` está hablando con MP en este momento; reintentar en unos segundos (409).
  | "REFUND_IN_PROGRESS"
  // MOVO-336: el intento quedó sin confirmar hace más de lo que MP garantiza la key: reintentarlo podría reembolsar
  // dos veces. Lo resuelve una persona mirando el pago en MP (409).
  | "REFUND_NEEDS_REVIEW"
  // MOVO-337 (DD-056): resolución de disputas.
  // `partial` sin `percentage` ni `amountArs`, con los dos, o con un porcentaje fuera del set (400).
  | "DISPUTE_PARTIAL_INVALID"
  // La disputa ya está `resolving`/`resolved` con otro resultado, monto o razonamiento que el pedido (409).
  | "DISPUTE_RESOLUTION_MISMATCH"
  // Otra resolución de la misma disputa está en curso (409).
  | "DISPUTE_RESOLUTION_IN_PROGRESS"
  // La acción de pago no se pudo confirmar: la disputa queda `resolving` y se reintenta (502).
  | "DISPUTE_PAYMENT_FAILED"
  // El monto parcial no cubre el `application_fee` del hold más la comisión de MP; `details.minimumArs` (422).
  | "DISPUTE_PARTIAL_BELOW_MINIMUM"
  // El monto libre supera lo que hay en juego; `details.maximumArs` (422).
  | "DISPUTE_PARTIAL_ABOVE_MAXIMUM"
  // MOVO-342 (ADR-025): reportes del panel.
  // Rango de fechas inválido, invertido, futuro o más largo que `REPORT_RANGE_MAX_DAYS`; `details.reason` (400).
  | "REPORT_RANGE_INVALID"
  // Cola de revisión manual de KYC del panel: la sesión no existe (404), el caso ya no está en revisión o cambió
  // mientras se decidía (409) o el usuario abrió una verificación más nueva (409).
  | "KYC_SESSION_NOT_FOUND"
  | "KYC_REVIEW_STATUS_CHANGED"
  | "KYC_REVIEW_SUPERSEDED"
  // Didit no conoce la sesión cuyo detalle se pidió (422, no 404: el cliente interno de svc-admin lee un 404 como "no existe el objetivo").
  | "KYC_EVIDENCE_NOT_FOUND"
  // Otro admin está decidiendo el mismo caso en este momento (409).
  | "KYC_REVIEW_IN_PROGRESS"
  // No se puede aprobar una identidad en revisión si el documento no trae un nombre y un apellido legibles: el nombre de la
  // cuenta sale del documento (DD-065), así que la única salida es rechazar para que la persona repita (409).
  | "KYC_REVIEW_IDENTITY_MISSING"
  // Didit no respondió o respondió 5xx al pedido de decisión: el cambio pudo haberse aplicado o no (502). A diferencia de
  // KYC_PROVIDER_ERROR (Didit rechazó el pedido), no es un rechazo seguro.
  | "KYC_PROVIDER_UNCONFIRMED";

/**
 * Datos extra y opcionales de un error, para que el cliente reaccione sin parsear el
 * mensaje (MOVO-116: `missingRequirements` del bloqueo del transportista). Solo viaja
 * cuando el error lo trae.
 */
export type ApiErrorDetails = Record<string, unknown>;

/** Forma resultante de `ApiError.toJSON()` — el formato único de error que la API expone. */
export interface SerializedApiError {
  error: {
    code: ApiErrorCode;
    message: string;
    statusCode: number;
    details?: ApiErrorDetails;
  };
}

/** Formato único de error de la API. No contiene lógica de negocio. */
export class ApiError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: ApiErrorCode,
    message: string,
    public readonly details?: ApiErrorDetails,
  ) {
    super(message);
    this.name = "ApiError";
  }

  /** Serializa al formato único de error de la API. */
  toJSON(): SerializedApiError {
    return {
      error: {
        code: this.code,
        message: this.message,
        statusCode: this.statusCode,
        ...(this.details !== undefined ? { details: this.details } : {}),
      },
    };
  }
}
