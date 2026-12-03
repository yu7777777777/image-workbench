"use client";

import { useEffect, useRef, useState } from "react";
import type { StoredAuthSession } from "@/store/auth";

import { AccountSettingsCard } from "./account-settings-card";
import { ApiDocsCard } from "./api-docs-card";
import { AnnouncementSettingsCard } from "@/components/site-announcement";
import { GallerySettingsCard } from "./gallery-settings-card";
import { SettingsSections } from "./settings-sections";
import { BackupSettingsCard } from "./backup-settings-card";
import { ConfigCard } from "./config-card";
import { CPAPoolDialog } from "./cpa-pool-dialog";
import { CPAPoolsCard } from "./cpa-pools-card";
import { ImportBrowserDialog } from "./import-browser-dialog";
import { GlobalProxyCard, ProxyRuntimeCard } from "./proxy-runtime-card";
import { Sub2APIConnections } from "./sub2api-connections";
import { ThirdPartyAppsCard } from "./third-party-apps-card";
import { UserKeysCard } from "./user-keys-card";
import { useSettingsStore } from "../store";
import { adminSettingsSections } from "../sections";

function SettingsDataController({ loadAccountSources }: { loadAccountSources: boolean }) {
  const didLoadRef = useRef(false);
  const initialize = useSettingsStore((state) => state.initialize);
  const loadPools = useSettingsStore((state) => state.loadPools);
  const loadBackups = useSettingsStore((state) => state.loadBackups);
  const pools = useSettingsStore((state) => state.pools);
  const backupState = useSettingsStore((state) => state.backupState);

  useEffect(() => {
    if (didLoadRef.current) {
      return;
    }
    didLoadRef.current = true;
    void initialize();
  }, [initialize]);

  useEffect(() => {
    if (!loadAccountSources) {
      return;
    }
    void loadPools();
  }, [loadAccountSources, loadPools]);

  useEffect(() => {
    const hasRunningJobs = pools.some((pool) => {
      const status = pool.import_job?.status;
      return status === "pending" || status === "running";
    });
    if (!hasRunningJobs) {
      return;
    }

    const timer = window.setInterval(() => {
      void loadPools(true);
    }, 1500);
    return () => window.clearInterval(timer);
  }, [loadAccountSources, loadPools, pools]);

  useEffect(() => {
    if (!backupState?.running) {
      return;
    }
    const timer = window.setInterval(() => {
      void loadBackups(true);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [backupState?.running, loadBackups]);

  return null;
}

export default function AdminSettingsPageContent({
  owner,
  session,
  onSessionChange,
  requestedSection,
}: {
  owner: string;
  session: StoredAuthSession;
  onSessionChange: (session: StoredAuthSession) => void;
  requestedSection: string | null;
}) {
  const [advancedSourcesOpen, setAdvancedSourcesOpen] = useState(false);
  return (
    <div className="admin-page min-w-0">
      <SettingsDataController loadAccountSources={advancedSourcesOpen} />
      <SettingsSections
        sections={adminSettingsSections}
        requestedSection={requestedSection}
        panels={{
          basic: <ConfigCard />,
          announcement: <AnnouncementSettingsCard />,
          workspace: <GallerySettingsCard owner={owner} />,
          keys: (
            <div className="space-y-6">
              <UserKeysCard session={session} />
              <AccountSettingsCard session={session} onSessionChange={onSessionChange} />
            </div>
          ),
          "api-docs": <ApiDocsCard />,
          system: (
            <div className="space-y-5">
              <BackupSettingsCard />
              <details className="rounded-xl border border-border bg-card px-5 py-4">
                <summary className="cursor-pointer text-sm font-medium text-foreground">
                  外部账号来源（CPA / Sub2API）
                </summary>
                <div className="mt-4">
                  <button
                    type="button"
                    className="mb-4 rounded-lg border border-border bg-background px-3 py-1.5 text-xs text-foreground hover:bg-muted transition-colors"
                    onClick={() => setAdvancedSourcesOpen((value) => !value)}
                  >
                    {advancedSourcesOpen ? "收起配置" : "加载配置"}
                  </button>
                  {advancedSourcesOpen ? (
                    <div className="space-y-5">
                      <CPAPoolsCard />
                      <Sub2APIConnections />
                    </div>
                  ) : null}
                </div>
              </details>
            </div>
          ),
          network: (
            <div className="w-full space-y-4">
              <GlobalProxyCard />
              <details className="rounded-xl border border-border">
                <summary className="cursor-pointer rounded-xl bg-card px-5 py-4 text-sm font-medium">高级清障代理</summary>
                <ProxyRuntimeCard />
              </details>
            </div>
          ),
          canvas: <ThirdPartyAppsCard />,
        }}
      />
      <CPAPoolDialog />
      <ImportBrowserDialog />
    </div>
  );
}
