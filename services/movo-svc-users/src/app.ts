import Fastify, { FastifyInstance } from "fastify";
import fastifyEnv from "@fastify/env";
import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";
import { envSchema } from "./config/env";
import dbPlugin from "./plugins/db";
import redisPlugin from "./plugins/redis";
import authPlugin from "./plugins/auth";
import errorHandlerPlugin from "./plugins/error-handler";
import healthRoutes from "./modules/health/health.routes";
import usersRoutes, { UsersRoutesOptions } from "./modules/users/users.routes";
import authRoutes, { AuthRoutesOptions } from "./modules/auth/auth.routes";
import kycRoutes, { KycRoutesOptions } from "./modules/kyc/kyc.routes";
import kycInternalRoutes from "./modules/kyc/kyc-internal.routes";
import kycReviewInternalRoutes from "./modules/kyc/kyc-review-internal.routes";
import usersDeletionInternalRoutes from "./modules/users/users-deletion-internal.routes";
import geocodeRoutes, {
  GeocodeRoutesOptions,
} from "./modules/geocode/geocode.routes";
import placesRoutes, {
  PlacesRoutesOptions,
} from "./modules/places/places.routes";
import notificationsRoutes, {
  NotificationsRoutesOptions,
} from "./modules/notifications/notifications.routes";
import addressesRoutes from "./modules/addresses/addresses.routes";
import deviceKeysRoutes from "./modules/device-keys/device-keys.routes";
import notificationPreferencesRoutes from "./modules/notification-preferences/notification-preferences.routes";
import toursRoutes from "./modules/tours/tours.routes";
import moderationRoutes, { internalModerationRoutes } from "./modules/moderation/moderation.routes";
import adminsInternalRoutes, { AdminsInternalRoutesOptions } from "./modules/admins/admins-internal.routes";
import adminStepUpInternalRoutes, { AdminStepUpInternalRoutesOptions } from "./modules/admin-step-up/admin-step-up-internal.routes";
import adminUsersInternalRoutes, { AdminUsersInternalRoutesOptions } from "./modules/admin-users/admin-users-internal.routes";
import adminOverviewInternalRoutes from "./modules/admin-users/admin-overview-internal.routes";
import orphanPhotoSweepPlugin from "./plugins/orphan-photo-sweep";
import sanctionSweepPlugin from "./plugins/sanction-sweep";
import partyCardsInternalRoutes, { PartyCardsInternalRoutesOptions } from "./modules/users/party-cards-internal.routes";
import kycAbandonedSweepPlugin from "./plugins/kyc-abandoned-sweep";
import sanctionsInternalRoutes, { SanctionsInternalRoutesOptions } from "./modules/sanctions/sanctions-internal.routes";
import { SmsProvider } from "./adapters/sms-provider";
import { EmailProvider } from "./adapters/email-provider";
import { DiditClient, DiditSessionReader } from "./adapters/didit-client";
import { GeocodingProvider } from "./adapters/geocoding-provider";
import { PlacesProvider } from "./adapters/places-provider";
import { StorageProvider } from "./adapters/storage-provider";
import { PushNotificationProvider } from "./adapters/push-notification-provider";
import { ShipmentsClient } from "./adapters/shipments-client";

export interface BuildAppOptions {
  /** Override solo para tests de integración — permite capturar el código de OTP
   * generado, ya que nunca sale por HTTP (DoD de MOVO-71). */
  smsProvider?: SmsProvider;
  /** Override solo para tests de integración — evita depender de red/credenciales
   * reales de Didit.me (MOVO-72), mismo criterio que `smsProvider`. */
  diditClient?: DiditClient;
  /** Lector de Didit del panel (`/kyc`); `null` fuerza el listado desde la base. Solo para tests. */
  diditReader?: DiditSessionReader | null;
  /** Override solo para tests de integración — evita depender de red/credenciales
   * reales de Google Maps (MOVO-73), mismo criterio que `diditClient`. */
  geocodingProvider?: GeocodingProvider;
  /** Override solo para tests de integración — evita depender de red/credenciales
   * reales de Google Maps (MOVO-83), mismo criterio que `geocodingProvider`. */
  placesProvider?: PlacesProvider;
  /** Override solo para tests de integración — evita depender de un bucket real/
   * credenciales de AWS (MOVO-97), mismo criterio que `geocodingProvider`. */
  storageProvider?: StorageProvider;
  /** Override solo para tests de integración — evita depender de red (MOVO-106),
   * mismo criterio que `storageProvider`. */
  pushProvider?: PushNotificationProvider;
  /** Override solo para tests de integración — evita depender de un `movo-svc-shipments`
   * real levantado (MOVO-134), mismo criterio que `storageProvider`. */
  shipmentsClient?: ShipmentsClient;
  /** Override solo para tests de integración — evita depender de la API de Resend
   * (MOVO-139/ADR-016), mismo criterio que `smsProvider`. */
  emailProvider?: EmailProvider;
  /** Override para habilitar/deshabilitar el sweep de fotos huérfanas en background (MOVO-124). */
  orphanPhotoSweepEnabled?: boolean;
  /** Override para habilitar/deshabilitar el barrido de sanciones de cuenta (MOVO-296). */
  sanctionSweepEnabled?: boolean;
  /** Override para habilitar/deshabilitar la purga de intentos de KYC abandonados (MOVO-230). */
  kycAbandonedSweepEnabled?: boolean;
}

export function buildApp(opts: BuildAppOptions = {}): FastifyInstance {
  const app = Fastify({ logger: true });

  app.register(fastifyEnv, {
    schema: envSchema,
    dotenv: true,
    data: process.env,
  });

  app.register(swagger, {
    openapi: {
      info: {
        title: "movo-svc-users",
        version: "0.1.0",
      },
    },
  });
  app.register(swaggerUi, { routePrefix: "/docs" });

  app.register(errorHandlerPlugin);
  app.register(dbPlugin);
  app.register(redisPlugin);
  app.register(authPlugin);
  app.register(orphanPhotoSweepPlugin, {
    ...(opts.storageProvider ? { storageProvider: opts.storageProvider } : {}),
    ...(opts.orphanPhotoSweepEnabled !== undefined ? { enabled: opts.orphanPhotoSweepEnabled } : {}),
  });

  app.register(sanctionSweepPlugin, {
    emailProvider: opts.emailProvider,
    pushProvider: opts.pushProvider,
    enabled: opts.sanctionSweepEnabled,
  });

  app.register(kycAbandonedSweepPlugin, { enabled: opts.kycAbandonedSweepEnabled });

  // Fuera de /api/v1 a propósito: lo consultan el healthcheck de Docker y el
  // load balancer, conviene que sea estable y no versionado.
  app.register(healthRoutes);

  const usersRouteOpts: UsersRoutesOptions = {
    prefix: "/users",
    ...(opts.storageProvider ? { storageProvider: opts.storageProvider } : {}),
    ...(opts.shipmentsClient ? { shipmentsClient: opts.shipmentsClient } : {}),
    // MOVO-133: cambio de teléfono/email reusa el motor de OTP -- mismo override que
    // ya usa authRouteOpts para tests de integración.
    ...(opts.smsProvider ? { smsProvider: opts.smsProvider } : {}),
    // MOVO-139: el OTP de verificación/cambio de email y el aviso al email anterior.
    ...(opts.emailProvider ? { emailProvider: opts.emailProvider } : {}),
    // MOVO-274: push de "contraseña cambiada" (cambio de contraseña logueado).
    ...(opts.pushProvider ? { pushProvider: opts.pushProvider } : {}),
  };
  app.register(usersRoutes, usersRouteOpts);

  // `exactOptionalPropertyTypes` no deja escribir `smsProvider: undefined` explícito
  // en el literal — se arma condicionalmente para que la clave falte del todo cuando
  // no hay override (producción usa el SmsProvider real armado en auth.routes.ts).
  const authRouteOpts: AuthRoutesOptions = {
    prefix: "/auth",
    ...(opts.smsProvider ? { smsProvider: opts.smsProvider } : {}),
    ...(opts.emailProvider ? { emailProvider: opts.emailProvider } : {}),
    // MOVO-274: push de "contraseña cambiada" (recuperación de contraseña).
    ...(opts.pushProvider ? { pushProvider: opts.pushProvider } : {}),
  };
  app.register(authRoutes, authRouteOpts);

  const kycRouteOpts: KycRoutesOptions = {
    prefix: "/kyc",
    ...(opts.diditClient ? { diditClient: opts.diditClient } : {}),
    ...(opts.pushProvider ? { pushProvider: opts.pushProvider } : {}),
  };
  app.register(kycRoutes, kycRouteOpts);

  const geocodeRouteOpts: GeocodeRoutesOptions = {
    prefix: "/geocode",
    ...(opts.geocodingProvider
      ? { geocodingProvider: opts.geocodingProvider }
      : {}),
  };
  app.register(geocodeRoutes, geocodeRouteOpts);

  const placesRouteOpts: PlacesRoutesOptions = {
    prefix: "/places",
    ...(opts.placesProvider ? { placesProvider: opts.placesProvider } : {}),
    ...(opts.geocodingProvider ? { geocodingProvider: opts.geocodingProvider } : {}),
  };
  app.register(placesRoutes, placesRouteOpts);

  // Interno (AC6/AC7 de MOVO-106): no se declara `/internal` en
  // `gateway/src/config/routes-map.ts`, así que el gateway no lo proxea — solo
  // alcanzable dentro de la red Docker por otros servicios.
  const notificationsRouteOpts: NotificationsRoutesOptions = {
    prefix: "/internal/notifications",
    ...(opts.pushProvider ? { pushProvider: opts.pushProvider } : {}),
  };
  app.register(notificationsRoutes, notificationsRouteOpts);

  // MOVO-119: prefijo propio (no anidado bajo /users), mismo criterio que /kyc y
  // /geocode -- recurso con identidad propia aunque comparta este mismo servicio.
  app.register(addressesRoutes, { prefix: "/addresses" });

  // MOVO-157 AC3/AC4: interno, mismo criterio que /internal/notifications de arriba --
  // no se declara en gateway/src/config/routes-map.ts, así que el gateway no lo proxea.
  app.register(deviceKeysRoutes, { prefix: "/internal" });

  // MOVO-116: estado de KYC (identidad + licencia) para el bloqueo de transportista de
  // svc-shipments. Interno, mismo criterio que device-key.
  app.register(kycInternalRoutes, { prefix: "/internal" });

  // Cola de revisión manual de KYC del panel: interno, lo llama svc-admin.
  app.register(kycReviewInternalRoutes, {
    prefix: "/internal",
    ...(opts.diditClient ? { diditClient: opts.diditClient } : {}),
    ...(opts.diditReader !== undefined ? { diditReader: opts.diditReader } : {}),
    ...(opts.pushProvider ? { pushProvider: opts.pushProvider } : {}),
  });

  // MOVO-230: fechas de baja para la purga de historial de svc-shipments. Interno, mismo
  // criterio que kyc-status.
  app.register(usersDeletionInternalRoutes, { prefix: "/internal" });

  // MOVO-245: /users/me/notification-preferences -- protegida, ya cubierta por el
  // prefijo /users existente en gateway/src/config/routes-map.ts (sin cambios ahí).
  app.register(notificationPreferencesRoutes, { prefix: "/users" });

  // MOVO-169: /users/me/tours/:tourId -- protegida, mismo criterio que la de arriba.
  app.register(toursRoutes, { prefix: "/users" });

  // MOVO-175: reportar/bloquear bajo /users (ya proxeado por el gateway) + la unión
  // simétrica de bloqueos para svc-shipments bajo /internal (no proxeado).
  // MOVO-256: las fotos de reportes usan el mismo StorageProvider (override de tests).
  const storageOverride = opts.storageProvider ? { storageProvider: opts.storageProvider } : {};
  app.register(moderationRoutes, { prefix: "/users", ...storageOverride });
  app.register(internalModerationRoutes, { prefix: "/internal", ...storageOverride });

  // MOVO-290: alta y baja del rol admin para svc-admin. Interno, mismo criterio que
  // device-key: no se declara en gateway/src/config/routes-map.ts.
  const adminsInternalRouteOpts: AdminsInternalRoutesOptions = {
    prefix: "/internal",
    ...(opts.emailProvider ? { emailProvider: opts.emailProvider } : {}),
  };
  app.register(adminsInternalRoutes, adminsInternalRouteOpts);

  // MOVO-332: segundo factor por acción para el cambio de estado de un envío desde el panel. Interno.
  const adminStepUpRouteOpts: AdminStepUpInternalRoutesOptions = {
    prefix: "/internal",
    ...(opts.emailProvider ? { emailProvider: opts.emailProvider } : {}),
    ...(opts.smsProvider ? { smsProvider: opts.smsProvider } : {}),
  };
  app.register(adminStepUpInternalRoutes, adminStepUpRouteOpts);

  // MOVO-294: búsqueda y ficha de usuarios del panel, y acciones de soporte. Interno, mismo
  // criterio que el de arriba.
  const adminUsersInternalRouteOpts: AdminUsersInternalRoutesOptions = {
    prefix: "/internal",
    ...(opts.emailProvider ? { emailProvider: opts.emailProvider } : {}),
  };
  app.register(adminUsersInternalRoutes, adminUsersInternalRouteOpts);
  // MOVO-342: bandejas de la home del panel (KYC, reportes, sanciones) para svc-admin.
  app.register(adminOverviewInternalRoutes, {
    prefix: "/internal",
    ...(opts.diditReader !== undefined ? { diditReader: opts.diditReader } : {}),
  });

  // MOVO-296: sanciones de cuenta (suspender, inhabilitar, levantar, historial) para svc-admin.
  const sanctionsInternalRouteOpts: SanctionsInternalRoutesOptions = {
    prefix: "/internal",
    ...(opts.emailProvider ? { emailProvider: opts.emailProvider } : {}),
    ...(opts.pushProvider ? { pushProvider: opts.pushProvider } : {}),
  };
  app.register(sanctionsInternalRoutes, sanctionsInternalRouteOpts);

  // MOVO-325: fichas (verificación y reputación) de las partes de un envío para el detalle del panel.
  const partyCardsRouteOpts: PartyCardsInternalRoutesOptions = {
    prefix: "/internal",
    ...(opts.shipmentsClient ? { shipmentsClient: opts.shipmentsClient } : {}),
  };
  app.register(partyCardsInternalRoutes, partyCardsRouteOpts);

  return app;
}
