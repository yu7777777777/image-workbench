"use client";

import Link from "next/link";
import { AlertCircleIcon, ArrowRight01Icon } from "@hugeicons/core-free-icons";

import { AppIcon } from "@/components/ui/app-icon";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { countFormat } from "../analytics-summary";
import { AnalyticsView } from "../analytics-views";

const windows = [[1, "24 小时"], [7, "7 天"], [30, "30 天"]] as const;
type Days = (typeof windows)[number][0];
type AutoRemovals = { invalid: number; limited: number };
type AccountPoolAnalysis = {
  total: number;
  normal: number;
  limited: number;
  abnormal: number;
  disabled: number;
  other_status: number;
  remaining_quota: number;
  free: number;
  memberships: number;
  other_plan: number;
  plans: { plan: string; accounts: number; remaining_quota: number }[];
  recent_used: Record<Days, number>;
  auto_remove_invalid_enabled: boolean;
  auto_remove_limited_enabled: boolean;
  auto_removals: { total: AutoRemovals; periods: Record<Days, AutoRemovals> };
  as_of: string;
};

const formatTime = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", dateStyle: "medium", timeStyle: "medium", hour12: false });

function AccountState({ data }: { data: AccountPoolAnalysis }) {
  const metrics = [
    { label: "账号总数", count: data.total },
    { label: "正常", count: data.normal, tone: "text-emerald-700 dark:text-emerald-300" },
    { label: "限流", count: data.limited, tone: "text-amber-700 dark:text-amber-300" },
    { label: "异常", count: data.abnormal, tone: "text-rose-700 dark:text-rose-300" },
    { label: "禁用", count: data.disabled },
    { label: "剩余生图额度", count: data.remaining_quota, tone: "text-primary" },
  ];

  return (
    <section aria-label="号池当前状态">
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
        {metrics.map(({ label, count, tone }) => (
          <div key={label} className="min-w-0 rounded-xl border border-border bg-muted/30 p-3">
            <dt className="px-0.5 text-xs text-muted-foreground">{label}</dt>
            <dd className={`mt-2 rounded-lg border border-border/70 bg-card px-3.5 py-3 text-2xl font-medium tabular-nums ${count && tone ? tone : ""}`}>
              {countFormat.format(count)}
            </dd>
          </div>
        ))}
      </dl>
      {data.other_status > 0 && <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground"><AppIcon icon={AlertCircleIcon} className="size-3.5" />另有 {countFormat.format(data.other_status)} 个其他状态账号</p>}
    </section>
  );
}

function PlanBreakdown({ data }: { data: AccountPoolAnalysis }) {
  return (
    <section className="min-w-0 rounded-xl border border-border bg-card" aria-labelledby="pool-plans-title">
      <div className="border-b border-border px-5 py-4">
        <h2 id="pool-plans-title" className="text-sm font-medium">账号类型</h2>
        <dl className="mt-3 grid grid-cols-3 gap-3 text-sm">
          {([["免费", data.free], ["会员", data.memberships], ["其他", data.other_plan]] as const).map(([label, count]) => (
            <div key={label}>
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd className="mt-1 text-xl font-medium tabular-nums">{countFormat.format(count)}</dd>
            </div>
          ))}
        </dl>
      </div>
      {data.plans.length > 0 ? (
        <Table className="tabular-nums">
          <TableHeader><TableRow>
            <TableHead scope="col" className="pl-5">套餐</TableHead>
            <TableHead scope="col" className="text-right">账号数</TableHead>
            <TableHead scope="col" className="pr-5 text-right">可用额度</TableHead>
          </TableRow></TableHeader>
          <TableBody>{data.plans.map((row) => (
            <TableRow key={row.plan}>
              <TableCell className="pl-5 font-medium">{row.plan === "free" ? "免费" : row.plan === "other" ? "其他套餐" : row.plan}</TableCell>
              <TableCell className="text-right">{countFormat.format(row.accounts)}</TableCell>
              <TableCell className="pr-5 text-right">{countFormat.format(row.remaining_quota)}</TableCell>
            </TableRow>
          ))}</TableBody>
        </Table>
      ) : <p className="px-5 py-6 text-xs text-muted-foreground">暂无账号</p>}
    </section>
  );
}

function RecentActivity({ data }: { data: AccountPoolAnalysis }) {
  const { total, periods } = data.auto_removals;
  return (
    <section className="min-w-0 rounded-xl border border-border bg-card" aria-labelledby="pool-activity-title">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-5 py-4">
        <div className="space-y-0.5">
          <h2 id="pool-activity-title" className="text-sm font-medium">调用与自动移除</h2>
          <p className="text-xs text-muted-foreground">异常自动移除：{data.auto_remove_invalid_enabled ? "开" : "关"} · 限流自动移除：{data.auto_remove_limited_enabled ? "开" : "关"}</p>
        </div>
        <Button asChild size="sm" variant="ghost" className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground">
          <Link href="/settings?section=basic">设置<AppIcon icon={ArrowRight01Icon} className="size-3.5" /></Link>
        </Button>
      </div>
      <Table className="tabular-nums max-sm:[&_td]:px-2 max-sm:[&_th]:px-2 max-sm:[&_tr>:first-child]:pl-4 max-sm:[&_tr>:last-child]:pr-4">
        <TableHeader><TableRow>
          <TableHead scope="col" className="pl-5">时段</TableHead>
          <TableHead scope="col" className="whitespace-nowrap text-right">调用账号</TableHead>
          <TableHead scope="col" className="text-right">移除异常</TableHead>
          <TableHead scope="col" className="pr-5 text-right">移除限流</TableHead>
        </TableRow></TableHeader>
        <TableBody>
          {windows.map(([days, label]) => (
            <TableRow key={days}>
              <TableCell className="whitespace-nowrap pl-5 text-xs font-medium sm:text-sm">近 {label}</TableCell>
              <TableCell className="text-right">{countFormat.format(data.recent_used[days])}</TableCell>
              <TableCell className="text-right">{countFormat.format(periods[days].invalid)}</TableCell>
              <TableCell className="pr-5 text-right">{countFormat.format(periods[days].limited)}</TableCell>
            </TableRow>
          ))}
          <TableRow className="bg-muted/35">
            <TableCell className="whitespace-nowrap pl-5 text-xs font-medium sm:text-sm">日志累计</TableCell>
            <TableCell className="text-right text-muted-foreground">—</TableCell>
            <TableCell className="text-right font-medium">{countFormat.format(total.invalid)}</TableCell>
            <TableCell className="pr-5 text-right font-medium">{countFormat.format(total.limited)}</TableCell>
          </TableRow>
        </TableBody>
      </Table>
    </section>
  );
}

export default function AccountAnalysisPage() {
  return (
    <AnalyticsView<AccountPoolAnalysis> title="账号分析" endpoint="accounts">
      {(data) => (
        <>
          <AccountState data={data} />
          <div className="grid items-start gap-4 lg:grid-cols-2">
            <PlanBreakdown data={data} />
            <RecentActivity data={data} />
          </div>
          <footer className="flex flex-wrap items-center justify-between gap-3 text-xs text-muted-foreground">
            <span>更新时间：<time dateTime={data.as_of}>{formatTime.format(new Date(data.as_of))}</time></span>
            <Link href="/accounts" className="inline-flex items-center gap-1 text-foreground hover:underline">号池管理<AppIcon icon={ArrowRight01Icon} className="size-3.5" /></Link>
          </footer>
        </>
      )}
    </AnalyticsView>
  );
}
