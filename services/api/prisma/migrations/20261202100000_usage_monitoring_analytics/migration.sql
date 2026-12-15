-- Privacy-minimized Usage Monitoring table with strict PostgreSQL RLS and FORCE RLS.
-- Zero clinical details, PHI, raw emails, passwords, or tokens are stored in this table.

CREATE TABLE public."UsageAnalyticsEvent" (
  "id" TEXT NOT NULL,
  "practiceId" TEXT,
  "actorPseudoId" TEXT,
  "surface" TEXT NOT NULL,
  "eventType" TEXT NOT NULL,
  "sessionId" TEXT,
  "devicePseudoId" TEXT,
  "appVersion" TEXT,
  "osVersion" TEXT,
  "durationMs" INTEGER,
  "success" BOOLEAN NOT NULL DEFAULT true,
  "errorCategory" TEXT,
  "metadataJson" TEXT,
  "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "retainUntil" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "UsageAnalyticsEvent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "UsageAnalyticsEvent_surface_occurredAt_idx" ON public."UsageAnalyticsEvent"("surface", "occurredAt");
CREATE INDEX "UsageAnalyticsEvent_eventType_occurredAt_idx" ON public."UsageAnalyticsEvent"("eventType", "occurredAt");
CREATE INDEX "UsageAnalyticsEvent_practiceId_occurredAt_idx" ON public."UsageAnalyticsEvent"("practiceId", "occurredAt");
CREATE INDEX "UsageAnalyticsEvent_devicePseudoId_occurredAt_idx" ON public."UsageAnalyticsEvent"("devicePseudoId", "occurredAt");
CREATE INDEX "UsageAnalyticsEvent_actorPseudoId_occurredAt_idx" ON public."UsageAnalyticsEvent"("actorPseudoId", "occurredAt");
CREATE INDEX "UsageAnalyticsEvent_retainUntil_idx" ON public."UsageAnalyticsEvent"("retainUntil");

GRANT SELECT, INSERT, DELETE ON public."UsageAnalyticsEvent" TO aarogyadamu_app;
REVOKE UPDATE ON public."UsageAnalyticsEvent" FROM aarogyadamu_app;

ALTER TABLE public."UsageAnalyticsEvent" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."UsageAnalyticsEvent" FORCE ROW LEVEL SECURITY;

CREATE POLICY usage_event_insert_policy ON public."UsageAnalyticsEvent"
  FOR INSERT TO aarogyadamu_app
  WITH CHECK (
    public.is_system_worker('ANALYTICS_WORKER')
    OR public.current_app_user_id() IS NOT NULL
  );

CREATE POLICY usage_event_owner_select_policy ON public."UsageAnalyticsEvent"
  FOR SELECT TO aarogyadamu_app
  USING (
    public.is_system_worker('ANALYTICS_WORKER')
    OR EXISTS (
      SELECT 1
      FROM public."PracticeMembership" pm
      WHERE pm."userId" = public.current_app_user_id()
        AND pm."role" = 'OWNER'
        AND pm."isActive" = true
        AND (
          public."UsageAnalyticsEvent"."practiceId" IS NULL
          OR pm."practiceId" = public."UsageAnalyticsEvent"."practiceId"
        )
    )
  );

CREATE POLICY usage_event_retention_delete_policy ON public."UsageAnalyticsEvent"
  FOR DELETE TO aarogyadamu_app
  USING (
    public.is_system_worker('ANALYTICS_WORKER')
    AND "retainUntil" < CURRENT_TIMESTAMP
  );

