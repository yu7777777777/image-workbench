"use client";

import { lazy, Suspense, useEffect, useState } from "react";
import { LoaderCircle } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";

import { useAuthGuard } from "@/lib/use-auth-guard";
import { getSessionOwner, type StoredAuthSession } from "@/store/auth";
import { AccountSettingsCard } from "./components/account-settings-card";
import { ApiDocsCard } from "./components/api-docs-card";
import { GallerySettingsCard } from "./components/gallery-settings-card";
import { SettingsSections } from "./components/settings-sections";
import { memberSettingsSections } from "./sections";

const AdminSettingsPageContent = lazy(() => import("./components/admin-settings-page"));

function UserSettingsPageContent({
  initialSession,
  requestedSection,
}: {
  initialSession: StoredAuthSession;
  requestedSection: string | null;
}) {
  const [session, setSession] = useState(initialSession);
  const owner = getSessionOwner(session);
  return (
    <div className="admin-page min-w-0">
      <SettingsSections
        compact
        sections={memberSettingsSections}
        requestedSection={requestedSection}
        panels={{
          account: <AccountSettingsCard session={session} onSessionChange={setSession} />,
          workspace: <GallerySettingsCard showSharedProfiles={false} owner={owner} />,
          "api-docs": <ApiDocsCard />,
        }}
      />
    </div>
  );
}

function SettingsLoading() {
  return (
    <div role="status" className="flex min-h-[40vh] items-center justify-center gap-2 text-sm text-muted-foreground">
      <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />
      正在加载设置…
    </div>
  );
}

function SettingsPageContent() {
  const requestedSection = useSearchParams().get("section");
  const router = useRouter();
  const { session: guardedSession } = useAuthGuard();
  const [sessionOverride, setSessionOverride] = useState<StoredAuthSession | null>(null);
  const session = sessionOverride && guardedSession && sessionOverride.subjectId === guardedSession.subjectId
    ? sessionOverride
    : guardedSession;
  const redirectToChat = Boolean(session) && requestedSection === "chat";

  useEffect(() => {
    if (redirectToChat) router.replace("/chat/");
  }, [redirectToChat, router]);

  if (!session || redirectToChat) return <SettingsLoading />;

  if (session.role === "admin") {
    return (
      <AdminSettingsPageContent
        owner={getSessionOwner(session)}
        session={session}
        onSessionChange={setSessionOverride}
        requestedSection={requestedSection}
      />
    );
  }

  return (
    <UserSettingsPageContent
      key={session.subjectId}
      initialSession={session}
      requestedSection={requestedSection}
    />
  );
}

export default function SettingsPage() {
  return (
    <div data-plain-background>
      <Suspense fallback={<SettingsLoading />}>
        <SettingsPageContent />
      </Suspense>
    </div>
  );
}
