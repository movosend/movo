/**
 * Copia exacta del contenido de docs/legal/terminos-y-condiciones.md (MOVO-224),
 * para renderizar los Términos y Condiciones dentro de la app (Perfil -> Legal).
 *
 * Generado por `scripts/sync-legal-docs.ts` a partir del .md fuente — no editar
 * a mano. Corré `npm run sync:legal` después de tocar el .md.
 */
export const TERMS_MARKDOWN = `# Términos y Condiciones de Uso de MOVO

**Versión**: 0.3 (borrador de trabajo)
**Última actualización**: 2026-12-05
**Vigencia**: aún no publicada / no vigente

> ## ⚠️ Aviso académico — leer antes de usar este documento
>
> MOVO es el proyecto final de la carrera Ingeniería en Sistemas de Información,
> UTN Facultad Regional Córdoba (equipo: Ariza, Bordino Blanche, Dalmagro,
> Yorlano, Vergara). Este documento es un **borrador exhaustivo con fundamento
> en la legislación argentina vigente**, redactado como entregable académico
> del TFG. **No constituye asesoramiento legal certificado.** Antes de
> publicarlo como términos vigentes para usuarios reales fuera del ámbito de
> evaluación académica, debe ser revisado y validado por un abogado/a
> matriculado/a.

## 0. Índice

1. Aceptación y capacidad para contratar
2. Definiciones
3. Descripción del servicio y rol de MOVO
4. Registro de cuenta y verificación de identidad
5. Roles y responsabilidades de cada actor
6. Objetos prohibidos
7. Precios, comisiones y pagos
8. Formación del contrato de transporte entre Emisor y Transportista
9. Ejecución del envío: retiro, tránsito, handshake y entrega
10. Cancelaciones y penalidades
11. Disputas y reclamos
12. Calificaciones, reputación y moderación de contenido
13. Responsabilidad y limitaciones
14. Suspensión y terminación de cuentas
15. Propiedad intelectual
16. Privacidad
17. Derecho de arrepentimiento (Ley 24.240)
18. Modificaciones a estos Términos
19. Ley aplicable y jurisdicción
20. Contacto

---

## 1. Aceptación y capacidad para contratar

Al registrarte y usar MOVO aceptás estos Términos y Condiciones de Uso (los
"Términos") en su totalidad. Si no estás de acuerdo, no debés usar la
aplicación.

Para usar MOVO declarás que:

- Sos **mayor de 18 años** y tenés capacidad legal para contratar según el
  Código Civil y Comercial de la Nación.
- La información que nos proporcionás (identidad, contacto, documentación)
  es veraz, completa y te pertenece.
- Usás la plataforma para vos mismo/a, no en representación de un tercero sin
  su consentimiento.

## 2. Definiciones

- **MOVO**: la plataforma tecnológica (aplicación móvil, panel de
  administración, backend) descripta en estos Términos.
- **Emisor**: usuario que solicita el envío de un paquete y paga por el
  servicio.
- **Transportista**: usuario que declara una ruta/viaje, acepta transportar
  envíos de otros usuarios y cobra por ello.
- **Receptor**: persona que recibe el paquete y confirma su entrega. Puede o
  no tener cuenta propia en MOVO, según el flujo de confirmación vigente.
- **Administrador**: personal interno de MOVO que monitorea la plataforma y
  resuelve disputas.
- **Envío**: la operación completa de transporte de un paquete desde un punto
  de retiro hasta un punto de entrega, gestionada dentro de la plataforma.
- **Oferta**: propuesta de precio que un Transportista hace sobre un Envío
  publicado por un Emisor.
- **Handshake criptográfico**: el mecanismo de confirmación de custodia del
  paquete (entre Emisor-Transportista, y luego Transportista-Receptor)
  mediante criptografía asimétrica y validación de proximidad GPS.
- **KYC** ("Know Your Customer"): proceso de verificación de identidad
  requerido para operar, en particular como Transportista.

Un mismo usuario puede actuar como Emisor y Transportista en distintos
Envíos, o incluso simultáneamente en Envíos distintos.

## 3. Descripción del servicio y rol de MOVO

MOVO es una **plataforma de intermediación tecnológica** que conecta a
Emisores con Transportistas para facilitar el transporte P2P de paquetes,
mediante un algoritmo de precios dinámico y optimización de rutas. **MOVO no
transporta paquetes, no es parte del contrato de transporte que se celebra
entre el Emisor y el Transportista**, y no es un servicio de correo,
mensajería ni logística tradicional.

**Aviso de riesgo — a tener presente en la redacción final**: la
jurisprudencia argentina reciente ha mostrado una tendencia a extender
responsabilidad a plataformas de intermediación (marketplaces) más allá de lo
que sus términos de uso declaran, especialmente cuando la plataforma
interviene en el cobro, la fijación de precios o la resolución de disputas —
como hace MOVO. Esta cláusula de "mero intermediario" reduce pero **no
elimina** el riesgo de que un tribunal considere a MOVO co-responsable ante un
reclamo de consumidor. Este riesgo se documenta explícitamente y debe
evaluarse con asesoramiento legal antes de cualquier lanzamiento real.

MOVO sí:

- Verifica la identidad de sus usuarios (KYC) antes de habilitarlos a operar
  como Transportistas.
- Calcula un precio sugerido y optimiza rutas mediante su motor de
  precios/logística.
- Procesa el cobro al Emisor y la liquidación al Transportista a través de
  Mercado Pago, reteniendo su comisión (calculada sobre el monto que el
  Transportista quiere cobrar, ver sección 7).
- Provee el mecanismo de confirmación de custodia (handshake criptográfico).
- Modera disputas y calificaciones dentro de los límites descriptos en estos
  Términos.

## 4. Registro de cuenta y verificación de identidad

- El registro requiere datos de contacto (teléfono verificado por OTP, email)
  y una contraseña. Tu **nombre, tu número de documento y tu fecha de
  nacimiento** no los escribís vos: los toma tu documento de identidad cuando
  Didit lo lee en la verificación de identidad (KYC). Un administrador de MOVO
  puede corregirlos si se leyeron mal, y una vez aprobada la verificación no se
  pueden modificar desde la app.
- Para operar como **Transportista** es obligatorio aprobar un proceso de
  verificación de identidad (KYC) mediante un proveedor externo
  especializado. Ver la [Política de Privacidad](./politica-privacidad.md)
  para el detalle de qué datos se procesan en este paso.
- Sos responsable de mantener la confidencialidad de tu contraseña y de toda
  actividad que ocurra en tu cuenta. Notificanos de inmediato ante cualquier
  uso no autorizado.
- MOVO puede rechazar un registro o una verificación de identidad a su sólo
  criterio, sin obligación de expresar causa, cuando existan indicios
  razonables de fraude o incumplimiento de estos Términos.

## 5. Roles y responsabilidades de cada actor

### 5.1 Emisor

- Es responsable de declarar honestamente el contenido, peso y dimensiones
  del paquete, y de que no contenga objetos prohibidos (sección 6).
- Es responsable de estar disponible en el punto y ventana horaria de retiro
  acordados.
- Es quien paga el precio acordado con el Transportista. Ese precio ya
  incluye la comisión de MOVO, y ni MOVO ni el Transportista le suman ningún
  otro cargo (ver sección 7). Si el Emisor elige pagar en cuotas, el costo
  financiero de esas cuotas, si lo hay, lo fijan Mercado Pago o el emisor de
  su tarjeta según las condiciones del medio de pago elegido, y no forma
  parte del precio del Envío.

### 5.2 Transportista

- Es responsable de la custodia, cuidado y entrega en tiempo y forma del
  paquete durante el transporte, en los términos del contrato de transporte
  de cosas regulado por el Código Civil y Comercial de la Nación
  (Arts. 1280 a 1318).
- Es responsable de la veracidad de los datos de su vehículo y de contar con
  la documentación habilitante (licencia de conducir vigente, seguro del
  vehículo si correspondiera según la normativa de tránsito aplicable).
- Es quien percibe el precio ofertado y aceptado, neto de la comisión de
  MOVO y de los costos de procesamiento de pago.

### 5.3 Receptor

- Es responsable de confirmar la recepción del paquete mediante el mecanismo
  de handshake (QR/validación de proximidad) al momento de la entrega.
- Puede aceptar o rechazar la recepción de un envío antes de que sea
  publicado a Transportistas.

### 5.4 MOVO (plataforma)

- Ver sección 3.

## 6. Objetos prohibidos

Está prohibido usar MOVO para transportar:

- Sustancias ilegales o estupefacientes.
- Armas de fuego, explosivos o materiales peligrosos/inflamables no
  autorizados.
- Dinero en efectivo, metales preciosos o joyas de alto valor.
- Animales vivos.
- Mercadería robada o de procedencia ilícita.
- Cualquier objeto cuyo transporte esté prohibido o restringido por la
  legislación argentina vigente (aduanera, sanitaria, de tránsito, u otra
  aplicable).

Los **bienes perecederos** (alimentos, plantas, medicamentos que requieran
cadena de frío, u otros bienes sensibles al tiempo o la temperatura) sí están
permitidos, bajo responsabilidad exclusiva del Emisor: MOVO no ofrece cadena
de frío, empaque especializado, ni garantiza un tiempo máximo de tránsito
para este tipo de bienes. El Emisor asume el riesgo de deterioro por el
tiempo de tránsito real del envío, y MOVO no es responsable por ese
deterioro salvo que se origine en una demora imputable al Transportista más
allá de lo razonablemente informado al aceptar la oferta.

El Emisor es el único responsable frente a terceros y autoridades por el
contenido declarado del paquete. MOVO puede exigir la apertura o inspección
del paquete ante sospecha razonable de incumplimiento de esta sección, y
suspender la cuenta del Emisor infractor (sección 14).

## 7. Precios, comisiones y pagos

- El precio de un Envío surge de una **oferta** que el Transportista realiza
  sobre un precio sugerido calculado por el motor de precios de MOVO (hoy una
  implementación provisoria basada en distancia y peso, sujeta a evolución —
  ver nota de transparencia abajo).
- MOVO cobra una **comisión del 15%** sobre el monto que el Transportista
  indica que quiere cobrar. Esa comisión se suma a ese monto para formar el
  precio que paga el Emisor (equivale a aproximadamente el 13% de ese
  precio), y Mercado Pago la descuenta y se la acredita a MOVO cuando se
  cobra el pago al confirmarse la entrega.
- El procesamiento de pagos se realiza a través de **Mercado Pago**, que
  cobra su propia comisión por cada transacción. Esa comisión **está a cargo
  del Transportista**: Mercado Pago la descuenta del monto que le acredita en
  su cuenta, y el Emisor paga exactamente el precio acordado. MOVO no fija ni
  percibe esa comisión. Su porcentaje depende de las tarifas vigentes de
  Mercado Pago y de cómo esté configurada la cuenta del Transportista (por
  ejemplo, el plazo en que elige tener disponible el dinero) y del medio con
  el que pague el Emisor; puede consultarse en Mercado Pago. Antes de
  confirmar su oferta, la app le muestra al Transportista un estimado de este
  costo; el monto que efectivamente se descuenta es el que informa Mercado
  Pago en cada operación.
- **Nota de transparencia sobre el motor de precios**: el precio sugerido que
  ve el Emisor al crear un envío usa hoy un modelo provisorio (distancia
  euclidiana + peso + tipo de paquete), no un cálculo de mercado en tiempo
  real basado en demanda o combustible. El precio final de cada Envío es
  siempre el que resulta de la oferta aceptada, no el sugerido.
- **Pago con tarjeta**: al aceptar la oferta, o cuando se acerca la fecha de
  retiro si todavía falta, el Emisor confirma el pago y Mercado Pago **reserva** ese monto en su medio de pago
  (no lo cobra todavía). La reserva se cobra recién al confirmarse la entrega
  mediante el handshake, y en ese momento se acredita al Transportista lo que
  le corresponde. Si el Envío se cancela antes, la reserva se libera, salvo la
  penalidad que corresponda según la sección 10.
- **Pago en efectivo**: si el Envío se acordó en efectivo, el Emisor le paga
  el precio acordado directamente al Transportista y MOVO no interviene en ese
  pago. Al confirmarse la entrega, la comisión de MOVO se registra como deuda
  en la cuenta corriente del Transportista (sección 7.1). Un Emisor con deuda
  pendiente no puede elegir pagar en efectivo, y un Transportista cuya deuda
  supere el tope que informa la app no puede ofertar en Envíos en efectivo.
- Todos los precios se expresan en pesos argentinos (ARS).

### 7.1 Cuenta corriente del usuario

Cada usuario tiene una **cuenta corriente** en MOVO, única para la persona y
común a sus dos roles: una deuda generada como Emisor se puede saldar
operando como Transportista, y viceversa. La app muestra el saldo y el
detalle de cada movimiento.

- **Qué la compone**: las penalidades por cancelar que no se cobraron en el
  momento (sección 10) y las comisiones de MOVO de los Envíos pagados en
  efectivo. También puede tener créditos a favor, como la compensación que
  recibe el Transportista cuando el Emisor cancela tarde un Envío en
  efectivo; un crédito se descuenta de las deudas de la misma cuenta.
- **Cómo se cobra**:
  - **En tu próxima operación con tarjeta, en cualquier rol**: como
    Transportista, se descuenta de lo que cobrás por el Envío; como Emisor,
    se suma como recargo al monto que pagás. En los dos casos el cobro por
    operación tiene un **tope del 30 % del precio del Envío**, y la deuda que
    exceda ese tope queda para las operaciones siguientes. Antes de confirmar
    el pago, el Emisor ve el total con el recargo incluido; si el total
    cambió, el pago no se hace. El recargo no altera lo que cobra el
    Transportista de ese Envío.
  - **Con un pago voluntario con tarjeta**, en cualquier momento, desde
    "Pagar mi saldo".
- **Deuda vencida**: una deuda con **más de 14 días** sin saldar **impide
  operar como Transportista** (declarar viajes, ofertar, editar ofertas e
  iniciar viajes) hasta que se salde. Como Emisor se puede seguir operando con
  tarjeta, y la deuda se cobra como recargo según el punto anterior.
- Lo que MOVO cobra por penalidades registradas como deuda queda
  para MOVO y no compensa a la contraparte del Envío, salvo en los casos en
  que la sección 10 dice lo contrario.

## 8. Formación del contrato de transporte entre Emisor y Transportista

Al aceptar una oferta, se perfecciona un contrato de transporte de cosas
entre el Emisor y el Transportista, regido por el Código Civil y Comercial de
la Nación, del cual **MOVO no es parte** (sección 3). MOVO actúa como
facilitador tecnológico de ese acuerdo y como procesador del pago asociado.

Publicar un Envío y hacer u ofertar sobre él no requieren un consentimiento
adicional al de estos Términos: al aceptar este documento, el Emisor y el
Transportista ya reconocen que esas acciones dentro de la plataforma generan
las obligaciones de la sección 5 y perfeccionan, al aceptarse una oferta, el
contrato de transporte descripto en este artículo.

## 9. Ejecución del envío: retiro, tránsito, handshake y entrega

- El retiro y la entrega se confirman mediante un **handshake criptográfico**:
  un mecanismo de intercambio de claves asimétricas combinado con validación
  de proximidad GPS, diseñado para reducir la posibilidad de confirmar una
  entrega sin que el paquete haya cambiado de manos realmente.
- Durante el tránsito, la ubicación del Transportista se comparte en tiempo
  real dentro de la plataforma para que las partes del Envío puedan hacer
  seguimiento.
- Ni el Emisor ni el Receptor deben compartir el código/QR de confirmación
  con nadie fuera del flujo de la app — hacerlo puede permitir una
  confirmación de entrega fraudulenta, de la cual MOVO no es responsable.

## 10. Cancelaciones y penalidades

Las penalidades de esta sección se miden siempre contra el **inicio de la
ventana de retiro acordada** (la que quedó fijada al aceptarse la oferta) y se
calculan sobre el **precio acordado** del Envío.

### 10.1 Cancelación por el Emisor

- **Sin Transportista asignado o sin pago reservado**: el Emisor puede
  cancelar sin cargo.
- **Con Transportista asignado y el pago reservado**:
  - con **12 horas o más** de anticipación al inicio de la ventana de retiro:
    sin cargo, y se libera toda la reserva;
  - con **menos de 12 horas** de anticipación y la ventana de retiro todavía
    abierta: el Emisor paga una **penalidad del 25 % del precio acordado**,
    que se cobra de la reserva; el resto de la reserva se libera;
  - con la ventana de retiro **ya cerrada**: sin cargo, porque quien no se
    presentó fue el Transportista. La excepción es que la app haya registrado
    por GPS que el Transportista llegó al punto de retiro: en ese caso
    corresponde la penalidad del 25 %.
- **Monto confirmado**: antes de cancelar, la app le muestra al Emisor el
  monto exacto de la penalidad, si la hay. Si al confirmar el monto ya no es
  el que vio (por ejemplo, porque pasó el plazo de 12 horas), la cancelación
  no se hace y no se cobra nada; el Emisor ve el monto nuevo y decide otra
  vez.
- **Si la penalidad no se puede cobrar de la reserva** (por ejemplo, porque la
  reserva venció o porque el monto no alcanza para cubrir las comisiones del
  cobro), la reserva se libera entera y la penalidad queda como **deuda en la
  cuenta corriente** del Emisor (sección 7.1).
- **Qué recibe el Transportista**: cuando la penalidad se cobra de la
  reserva, el Transportista recibe una **compensación neta**, que es menor al
  25 % del precio porque de la penalidad se descuentan la comisión de MOVO y
  la de Mercado Pago. La app le informa el monto real. Cuando la penalidad
  queda como deuda, el Transportista no recibe compensación.
- **Envíos en efectivo**: como no hay pago reservado, la penalidad del 25 %
  queda como deuda en la cuenta corriente del Emisor, y al Transportista se le
  acredita en su cuenta corriente la misma compensación neta que recibiría en
  un Envío con tarjeta.
- Cancelar con penalidad no afecta la reputación del Emisor.

### 10.2 Baja del Transportista

- El Transportista puede bajarse de un Envío que tiene asignado, con los
  mismos tramos de 12 horas: con 12 horas o más de anticipación al inicio de
  la ventana de retiro, sin cargo; con menos de 12 horas, una penalidad del
  25 % del precio acordado.
- La regla aplica aunque el Emisor todavía no haya confirmado el pago, y
  también con la ventana de retiro ya cerrada, hasta que MOVO cancele el
  Envío por retiro no realizado.
- Cuando el Transportista se baja, el Envío **se vuelve a publicar** para que
  otros Transportistas oferten, y el **Emisor recupera toda la reserva y no
  paga nada**.
- La penalidad del Transportista no se cobra de ninguna reserva: queda como
  **deuda en su cuenta corriente** (sección 7.1) y es para MOVO; no compensa
  al Emisor. Antes de confirmar la baja, la app le muestra el monto, con la
  misma regla de monto confirmado de la sección 10.1.
- Si el Transportista no se presenta al retiro sin bajarse, MOVO cancela el
  Envío pasado el plazo de retiro. Si la app registró que el Transportista no
  llegó al punto de retiro, se le aplica la misma penalidad como deuda; si
  registró que llegó pero el retiro no se concretó, MOVO abre una disputa
  (sección 11).

### 10.3 Receptor

- Un Receptor puede rechazar la recepción de un Envío antes de que sea
  publicado a Transportistas, sin costo para nadie.

## 11. Disputas y reclamos

### 11.1 Quién puede abrir una disputa y cuándo

- Ante una controversia (paquete dañado, no entregado, entregado a otra
  persona u otro problema), **cualquiera de las tres partes del Envío**
  (Emisor, Transportista o Receptor) puede abrir una disputa desde la app.
- Se puede abrir mientras el Envío está **en camino**, o **hasta 7 días
  después de la entrega**. Pasado ese plazo ya no se puede abrir.
- Cada Envío admite **una sola disputa abierta a la vez**. Una vez que un
  Administrador resuelve la disputa de un Envío, esa resolución es definitiva
  dentro de la plataforma y no se puede abrir otra sobre el mismo Envío.

### 11.2 Disputas que abre MOVO

MOVO abre una disputa automáticamente, sin que nadie la pida, cuando:

- el Envío lleva **en camino más tiempo del esperado** (pasado un margen
  sobre la entrega estimada, primero se lo muestra como "Demorado" y se le
  avisa al Transportista; si sigue sin entregarse, pasa a disputa); o
- el **retiro no se concreta** aunque la app registró que el Transportista
  llegó al punto de retiro.

### 11.3 Expediente

- Quien abre la disputa indica el **motivo**, una **descripción** y puede
  adjuntar **fotos**.
- Cada una de las otras partes puede presentar **un descargo**, con texto y
  fotos, y quien abrió la disputa puede **ampliar su evidencia una vez**. En
  una disputa abierta por MOVO, todas las partes pueden presentar su
  descargo.
- Un Administrador de MOVO revisa el expediente y la evidencia disponible en
  la plataforma (eventos del Envío, confirmaciones de handshake, ubicación
  registrada, comunicación en la app).

### 11.4 Efectos mientras la disputa está abierta

- El Transportista del Envío **no puede declarar viajes, ofertar, editar
  ofertas ni iniciar viajes** hasta que la disputa se resuelva. La excepción
  es la disputa por un retiro no concretado (sección 11.2), que no lo
  bloquea.
- **Ninguna de las partes puede dar de baja su cuenta** mientras tenga una
  disputa abierta (sección 14).
- Abrir una disputa no mueve el dinero: lo que se cobra, se libera o se
  reembolsa lo define la resolución.

### 11.5 Resolución

- Un Administrador decide la disputa **a favor del Emisor**, **a favor del
  Transportista** o con un **reparto parcial** entre los dos, y esa decisión
  define qué se le reembolsa al Emisor y qué cobra el Transportista. Si el
  dinero ya no está reservado, el ajuste puede hacerse a través de la cuenta
  corriente (sección 7.1).
- Las partes reciben un aviso y ven en la app **el resultado** de la
  disputa, pero no el razonamiento interno del Administrador ni los montos
  internos de la resolución.
- **MOVO no garantiza un resultado específico de la disputa ni actúa como
  árbitro con poder vinculante** — su rol es de mediación de buena fe sobre
  la base de la información disponible en la plataforma. Las partes conservan
  sus derechos y acciones legales conforme al derecho común.
- MOVO no es responsable por el contenido, valor o estado del paquete más
  allá de lo que la plataforma puede verificar objetivamente (fotos
  registradas, eventos de estado, confirmaciones de handshake).

## 12. Calificaciones, reputación y moderación de contenido

- Tras una entrega, las partes involucradas pueden calificarse mutuamente
  (1 a 5 estrellas + comentario opcional) dentro de una ventana de 72 horas.
- Los comentarios de calificación son contenido generado por el usuario. Sos
  responsable de que tus comentarios no sean difamatorios, injuriosos ni
  violen el derecho al honor de terceros (Art. 1770 del Código Civil y
  Comercial de la Nación).
- MOVO puede remover un comentario que incumpla lo anterior, a pedido de la
  persona afectada o de oficio, sin que ello genere derecho a indemnización a
  favor de quien lo publicó.
- Las calificaciones no pueden editarse fuera de la ventana de 72 horas ni
  eliminarse unilateralmente, salvo intervención de un Administrador ante una
  denuncia fundada.

## 13. Responsabilidad y limitaciones

- MOVO pone sus mejores esfuerzos para operar la plataforma de forma
  continua y segura, pero **no garantiza disponibilidad ininterrumpida** —
  como proyecto académico (TFG), no ofrece un SLA (acuerdo de nivel de
  servicio) formal ni soporte 24/7.
- MOVO no es responsable por daños indirectos, lucro cesante, o pérdidas
  derivadas del uso o imposibilidad de uso de la plataforma, salvo dolo o
  culpa grave de su parte.
- **MOVO no asume responsabilidad por la pérdida, daño, robo o entrega
  fuera de término de un paquete durante el transporte.** Esa responsabilidad
  recae exclusivamente en el Transportista, como parte del contrato de
  transporte de cosas celebrado directamente con el Emisor (sección 8), en
  los términos de los Arts. 1280 a 1318 del Código Civil y Comercial de la
  Nación. MOVO no es parte de ese contrato, no cobra un seguro sobre el
  contenido del envío, y no verifica el contenido real del paquete más allá
  de lo declarado por el Emisor.
- Nada en esta sección limita los derechos irrenunciables que la Ley 24.240
  de Defensa del Consumidor reconoce a los usuarios que califiquen como
  consumidores.

**Aviso de riesgo — postura elegida deliberadamente agresiva**: esta es la
postura de deslinde más fuerte de las evaluadas para este documento (frente a
la alternativa de un tope atado al valor declarado del envío). Es la que
menos expone a MOVO en el texto, pero también la que un tribunal tiene más
margen para considerar abusiva frente a un Emisor que califique como
consumidor (Ley 24.240), en particular porque MOVO sí interviene en el cobro,
la fijación de precios y la resolución de disputas (ver el aviso de riesgo de
la sección 3). Esta cláusula reduce el riesgo declarado en el texto, pero no
lo elimina en los hechos — debe revisarse con asesoramiento legal antes de
cualquier lanzamiento real.

## 14. Suspensión y terminación de cuentas

MOVO puede suspender o dar de baja una cuenta, con o sin previo aviso según
la gravedad, ante:

- Incumplimiento de estos Términos (incluyendo el transporte de objetos
  prohibidos, sección 6).
- Sospecha razonable de fraude, suplantación de identidad o uso de
  documentación falsa.
- Reincidencia en disputas resueltas en contra del usuario.
- Contenido inapropiado en calificaciones/comentarios (sección 12).

Podés dar de baja tu propia cuenta en cualquier momento desde Perfil → Cuenta
y seguridad → Eliminar cuenta, salvo que tengas Envíos activos o disputas
abiertas. Ver la [Política de Privacidad](./politica-privacidad.md) para el
tratamiento de tus datos tras la baja.

## 15. Propiedad intelectual

- El software, diseño, marca y contenido propio de MOVO (no generado por
  usuarios) son propiedad de sus creadores. No se otorga ninguna licencia
  sobre ellos más allá del uso normal de la app conforme a estos Términos.
- El contenido que subís (fotos de paquete, foto de perfil, comentarios de
  calificación) sigue siendo tuyo, pero le otorgás a MOVO una licencia no
  exclusiva para mostrarlo dentro de la plataforma en la medida necesaria
  para prestar el servicio (por ejemplo, mostrar la foto del paquete a la
  contraparte de un Envío).

## 16. Privacidad

El tratamiento de tus datos personales se rige por nuestra
[Política de Privacidad](./politica-privacidad.md), parte integrante de estos
Términos.

## 17. Derecho de arrepentimiento (Ley 24.240)

La Ley 24.240 (Art. 34) y la Resolución 424/2020 reconocen un derecho de
arrepentimiento de 10 días corridos para compras a distancia, cuando el
usuario califica como consumidor.

**Este derecho no aplica una vez aceptada una oferta sobre un Envío.** El
Art. 34 exceptúa expresamente de este derecho a los servicios cuya ejecución
ya comenzó con consentimiento expreso del consumidor. En MOVO, aceptar una
oferta perfecciona el contrato de transporte y pone en marcha su ejecución de
inmediato (el Transportista se organiza para el retiro pactado) — encuadra en
esa excepción.

Antes de aceptar una oferta, el Emisor puede cancelar el Envío sin cargo
(sección 10), lo que cumple una función equivalente de protección sin
necesidad de invocar el derecho de arrepentimiento sobre un servicio ya en
ejecución.

## 18. Modificaciones a estos Términos

Podemos modificar estos Términos para reflejar cambios en el servicio o en la
normativa aplicable. Te notificaremos dentro de la app ante cambios
sustanciales antes de que entren en vigencia, y conservamos un historial de
versiones para acreditar qué versión aceptaste y cuándo.

## 19. Ley aplicable y jurisdicción

Estos Términos se rigen por las leyes de la República Argentina. Para
cualquier controversia que no pueda resolverse mediante los mecanismos de
disputa de la sección 11, las partes se someten a la jurisdicción de los
Tribunales Ordinarios de la Ciudad de Córdoba, Provincia de Córdoba, con
renuncia expresa a cualquier otro fuero, sin perjuicio de las reglas de
competencia irrenunciables que la Ley 24.240 reconoce a los consumidores
(que pueden optar por el fuero de su domicilio).

## 20. Contacto

Para consultas sobre estos Términos, escribinos a
[privacy@mail.movosend.app](mailto:privacy@mail.movosend.app).

---

*Ver también: [Política de Privacidad](./politica-privacidad.md).*
`;
