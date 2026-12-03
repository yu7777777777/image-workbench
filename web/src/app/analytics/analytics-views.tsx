"use client";

import { LoaderCircle } from "lucide-react";
import { RefreshIcon } from "@hugeicons/core-free-icons";
import { useSearchParams } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";

import { AppIcon } from "@/components/ui/app-icon";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { bearerAuthHeader } from "@/lib/auth-key";
import { httpRequest } from "@/lib/request";
import { useAuthGuard } from "@/lib/use-auth-guard";
import { getSessionOwner } from "@/store/auth";
import { CoverageDetails, MemberMetrics, OverviewHighlights, UsageMetrics, UsageTrends } from "./analytics-summary";
import { MemberRanking, ModelBreakdown } from "./analytics-tables";
import type { AnalyticsCoverage, BrowserImageUsage, MemberAnalytics, ModelAnalytics, MyAnalytics, OverviewAnalytics } from "./types";

type Period = 1 | 7 | 30 | 90;
const periods: { days: Period; label: string }[] = [
  { days: 1, label: "24 小时" },
  { days: 7, label: "7 天" },
  { days: 30, label: "30 天" },
  { days: 90, label: "90 天" },
];

type RequestResult<Data> = {
  key: string;
  data: Data;
} | {
  key: string;
  error: string;
};

export function AnalyticsView<Data>({
  title,
  endpoint,
  children,
  coverage,
  initialDays = 7,
}: {
  title: string;
  endpoint: "overview" | "models" | "members" | "me" | "accounts";
  children: (data: Data) => ReactNode;
  coverage?: (data: Data) => AnalyticsCoverage;
  initialDays?: Period;
}) {
  const adminOnly = endpoint !== "me";
  const hasPeriod = endpoint === "models" || endpoint === "me";
  const { session, isCheckingAuth } = useAuthGuard(adminOnly ? ["admin"] : undefined);
  const [days, setDays] = useState<Period>(initialDays);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<RequestResult<Data> | null>(null);
  const owner = session ? getSessionOwner(session) : "";
  const authKey = session?.key ?? "";
  const canView = Boolean(session && owner && (!adminOnly || session.role === "admin"));
  const path = `/api/analytics/${endpoint}${hasPeriod ? `?days=${days}` : ""}`;
  const requestKey = canView ? JSON.stringify([owner, path, attempt]) : "";

  useEffect(() => {
    if (!requestKey) return;
    let active = true;
    void Promise.resolve().then(() => httpRequest<Data>(path, {
      headers: { Authorization: bearerAuthHeader(authKey) },
      sendStoredAuth: false,
      timeoutMs: 20000,
    })).then((data) => {
        if (active) setResult({ key: requestKey, data });
      })
      .catch((error: unknown) => {
        if (active) setResult({
          key: requestKey,
          error: error instanceof Error ? error.message : "请稍后重试",
        });
      });
    return () => { active = false; };
  }, [authKey, path, requestKey]);

  if (isCheckingAuth) {
    return <p data-plain-background role="status" className="admin-page text-sm text-muted-foreground">正在检查登录状态…</p>;
  }
  if (!canView) return null;

  const current = result?.key === requestKey ? result : null;
  const showToolbar = endpoint === "overview" || endpoint === "accounts" || hasPeriod;
  return (
    <div data-plain-background className="admin-page min-w-0 space-y-5 pb-6" aria-busy={!current}>
      <h1 className="sr-only">{title}</h1>
      {showToolbar ? (
        <div className="flex flex-wrap items-center justify-end gap-3">
          {(endpoint === "overview" || endpoint === "accounts") && (
            <Button type="button" variant="outline" size="sm" disabled={!current} onClick={() => setAttempt((value) => value + 1)}>
              <AppIcon icon={RefreshIcon} className="size-3.5" />
              刷新
            </Button>
          )}
          {hasPeriod && (
            <div role="group" aria-label="统计时段" className="inline-flex flex-wrap gap-1 rounded-lg border border-border bg-muted/40 p-0.5">
              {periods.map((period) => (
                <Button
                  key={period.days}
                  size="sm"
                  variant="ghost"
                  type="button"
                  aria-pressed={period.days === days}
                  onClick={() => setDays(period.days)}
                  className="h-7 px-2.5 text-xs aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs"
                >
                  {period.label}
                </Button>
              ))}
            </div>
          )}
        </div>
      ) : null}
      {!current ? (
        <Card className="min-h-40 items-center justify-center rounded-xl border-border shadow-none">
          <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
            <LoaderCircle aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" />
            正在读取统计…
          </div>
        </Card>
      ) : "error" in current ? (
        <Card className="min-h-40 items-center justify-center gap-3 rounded-xl border-border p-4 text-center shadow-none">
          <div role="alert">
            <p className="font-medium">统计加载失败</p>
            <p className="mt-1 break-all text-sm text-muted-foreground">{current.error}</p>
          </div>
          <Button type="button" variant="outline" size="sm" onClick={() => setAttempt((value) => value + 1)}>重试</Button>
        </Card>
      ) : (
        <>
          {children(current.data)}
          {coverage && <CoverageDetails coverage={coverage(current.data)} />}
        </>
      )}
    </div>
  );
}

export function OverviewView() {
  return (
    <AnalyticsView<OverviewAnalytics> title="总览" endpoint="overview" coverage={(data) => data.coverage}>
      {(data) => (
        <>
          <UsageMetrics usage={data} />
          <OverviewHighlights data={data} />
          <UsageTrends daily={data.daily} />
        </>
      )}
    </AnalyticsView>
  );
}

export function ModelsView() {
  const requestedDays = useSearchParams().get("days");
  const initialDays = periods.find(({ days }) => String(days) === requestedDays)?.days ?? 7;
  return (
    <AnalyticsView<ModelAnalytics> key={initialDays} title="模型" endpoint="models" initialDays={initialDays} coverage={(data) => data.coverage}>
      {(data) => <ModelBreakdown models={data.models} />}
    </AnalyticsView>
  );
}

export function MembersView() {
  return (
    <AnalyticsView<MemberAnalytics> title="成员" endpoint="members" coverage={(data) => data.coverage}>
      {(data) => (
        <>
          <MemberMetrics members={data} />
          <MemberRanking ranking={data.top_members} />
        </>
      )}
    </AnalyticsView>
  );
}

export function PersonalUsageView() {
  return (
    <AnalyticsView<MyAnalytics> title="我的使用统计" endpoint="me" coverage={(data) => data.coverage}>
      {(data) => (
        <>
          <UsageMetrics usage={data} />
          <UsageTrends daily={data.daily} />
          <ModelBreakdown models={data.models} personal />
          <BrowserImageUsageCard rows={data.browser_image_usage ?? []} />
        </>
      )}
    </AnalyticsView>
  );
}

const browserProviders: Record<string, string> = { openai: "OpenAI 兼容", fal: "Fal", custom: "自定义" };

function BrowserImageUsageCard({ rows }: { rows: BrowserImageUsage[] }) {
  return (
    <section className="rounded-xl border border-border bg-card p-5" aria-label="直连生图记录">
      <h2 className="text-sm font-medium">直连生图记录</h2>
      {rows.length > 0 ? (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full whitespace-nowrap text-sm tabular-nums">
            <thead className="text-xs text-muted-foreground">
              <tr className="border-b border-border text-right [&>th]:px-2 [&>th]:py-2 [&>th]:font-medium">
                <th scope="col" className="text-left">渠道</th><th scope="col">调用</th><th scope="col">图片</th><th scope="col">成功</th><th scope="col">部分成功</th><th scope="col">失败</th><th scope="col">取消</th>
              </tr>
            </thead>
            <tbody>{rows.map((row) => (
              <tr key={row.provider} className="border-b border-border/70 text-right last:border-b-0 [&>td]:px-2 [&>td]:py-2">
                <td className="text-left font-medium">{browserProviders[row.provider] ?? row.provider}</td>
                <td>{row.calls}</td><td>{row.images}</td><td>{row.succeeded}</td><td>{row.partial}</td><td>{row.failed}</td><td>{row.cancelled}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      ) : <p className="mt-3 text-xs text-muted-foreground">当前时段暂无数据</p>}
    </section>
  );
}
