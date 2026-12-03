import Link from "next/link";
import { useState, type KeyboardEvent, type ReactNode } from "react";
import {
  Activity01Icon,
  ArrowRight01Icon,
  CheckmarkCircle02Icon,
  Database01Icon,
  Image02Icon,
  UserGroupIcon,
} from "@hugeicons/core-free-icons";
import type { IconSvgElement } from "@hugeicons/react";

import { AppIcon } from "@/components/ui/app-icon";
import { cn } from "@/lib/utils";
import type { AnalyticsCoverage, DailyActivity, MemberTotals, OverviewAnalytics, UsageOverview } from "./types";

export const countFormat = new Intl.NumberFormat("zh-CN");
const percentFormat = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 1 });

export function formatPercent(value: number | null) {
  return value == null ? "—" : percentFormat.format(value);
}

const coverageDateFormat = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  dateStyle: "medium",
  timeStyle: "short",
});

type Metric = {
  label: string;
  value: number;
  unit?: string;
  period?: string;
  icon: IconSvgElement;
};

function MetricGrid({ items, columns }: { items: Metric[]; columns: 3 | 4 }) {
  return (
    <dl
      className={cn(
        "grid gap-4",
        columns === 4 ? "grid-cols-1 sm:grid-cols-2 xl:grid-cols-4" : "grid-cols-1 sm:grid-cols-3",
      )}
    >
      {items.map(({ label, value, unit, period, icon }) => (
        <div key={label} className="flex min-w-0 flex-col rounded-xl border border-border bg-muted/30 p-3.5">
          <dt className="flex items-center justify-between gap-2 px-0.5 text-xs text-muted-foreground">
            <span className="flex min-w-0 items-center gap-1.5 truncate font-normal text-muted-foreground">
              <AppIcon icon={icon} className="size-3.5 text-muted-foreground/80" />
              <span className="truncate">{label}</span>
            </span>
            {period ? <span className="shrink-0 text-[11px] text-muted-foreground/75">{period}</span> : null}
          </dt>
          <dd className="mt-2.5 flex items-baseline justify-between gap-2 rounded-lg border border-border/70 bg-card px-4 py-4">
            <span className="text-2xl font-medium leading-none tabular-nums tracking-tight text-foreground">
              {countFormat.format(value)}
            </span>
            {unit ? <span className="text-xs text-muted-foreground">{unit}</span> : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function UsageMetrics({ usage }: { usage: UsageOverview }) {
  return (
    <MetricGrid
      columns={4}
      items={[
        { label: "模型调用", period: "24 小时", value: usage.call_count_24h, unit: "次", icon: Activity01Icon },
        { label: "生图数量", period: "今日", value: usage.images.today, unit: "张", icon: Image02Icon },
        { label: "生图数量", period: "本周", value: usage.images.week, unit: "张", icon: Image02Icon },
        { label: "生图数量", period: "本月", value: usage.images.month, unit: "张", icon: Image02Icon },
      ]}
    />
  );
}

export function MemberMetrics({ members }: { members: MemberTotals }) {
  return (
    <MetricGrid
      columns={3}
      items={[
        { label: "成员总数", value: members.member_count, icon: UserGroupIcon },
        { label: "活跃成员", period: "24 小时", value: members.active_members_24h, icon: UserGroupIcon },
        { label: "活跃成员", period: "7 天", value: members.active_members_7d, icon: UserGroupIcon },
      ]}
    />
  );
}

function OverviewSection({
  title,
  icon,
  href,
  link,
  children,
}: {
  title: string;
  icon: IconSvgElement;
  href: string;
  link: string;
  children: ReactNode;
}) {
  return (
    <section aria-label={title} className="min-w-0 rounded-xl border border-border bg-muted/30 p-3.5">
      <div className="flex items-center justify-between gap-3 px-0.5">
        <h2 className="flex items-center gap-1.5 text-xs font-medium text-foreground/80">
          <AppIcon icon={icon} className="size-3.5 text-muted-foreground" />
          {title}
        </h2>
        <Link
          href={href}
          className="inline-flex items-center gap-0.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
        >
          {link}
          <AppIcon icon={ArrowRight01Icon} className="size-3.5" />
        </Link>
      </div>
      <dl className="mt-2.5 grid grid-cols-2 gap-3 rounded-lg border border-border/70 bg-card px-4 py-3.5 sm:grid-cols-3">
        {children}
      </dl>
    </section>
  );
}

function OverviewMetric({
  label,
  children,
  tone,
  hint,
}: {
  label: string;
  children: ReactNode;
  tone?: string;
  hint?: string;
}) {
  return (
    <div className="min-w-0" title={hint}>
      <dt className="text-[11px] leading-5 text-muted-foreground">{label}</dt>
      <dd className={cn("mt-0.5 break-words text-xl font-medium tabular-nums tracking-tight text-foreground", tone)}>
        {children}
      </dd>
    </div>
  );
}

export function OverviewHighlights({ data }: { data: OverviewAnalytics }) {
  const calls = data.model_outcomes_24h;
  const pool = data.account_pool;

  return (
    <div className="grid min-w-0 gap-4 lg:grid-cols-3">
      <OverviewSection title="模型结果（24 小时）" icon={CheckmarkCircle02Icon} href="/analytics/models/?days=1" link="明细">
        <OverviewMetric label="成功率" hint={calls.success_rate === null ? "暂无有效调用" : undefined}>
          {formatPercent(calls.success_rate)}
        </OverviewMetric>
        <OverviewMetric label="失败" tone={calls.failed ? "text-rose-600 dark:text-rose-400" : undefined}>
          {countFormat.format(calls.failed)}
        </OverviewMetric>
      </OverviewSection>
      <OverviewSection title="成员活跃" icon={UserGroupIcon} href="/analytics/members/" link="明细">
        <OverviewMetric label="总数">{countFormat.format(data.member_count)}</OverviewMetric>
        <OverviewMetric label="24 小时">{countFormat.format(data.active_members_24h)}</OverviewMetric>
        <OverviewMetric label="7 天">{countFormat.format(data.active_members_7d)}</OverviewMetric>
      </OverviewSection>
      <OverviewSection title="号池状态" icon={Database01Icon} href="/analytics/accounts/" link="明细">
        <OverviewMetric label="正常 / 总数">
          {countFormat.format(pool.normal)}
          <span className="mx-1 text-sm font-normal text-muted-foreground">/</span>
          {countFormat.format(pool.total)}
        </OverviewMetric>
        <OverviewMetric label="剩余额度">{countFormat.format(pool.remaining_quota)}</OverviewMetric>
        <OverviewMetric label="限流 / 异常">
          <span className={pool.limited ? "text-amber-600 dark:text-amber-400" : undefined}>
            {countFormat.format(pool.limited)}
          </span>
          <span className="mx-1 text-sm font-normal text-muted-foreground">/</span>
          <span className={pool.abnormal ? "text-rose-600 dark:text-rose-400" : undefined}>
            {countFormat.format(pool.abnormal)}
          </span>
        </OverviewMetric>
      </OverviewSection>
    </div>
  );
}

function shortDate(date: string) {
  return date.slice(5).replace("-", "/");
}

function TrendCard({
  daily,
  metric,
  title,
  unit,
  icon,
}: {
  daily: DailyActivity[];
  metric: "calls" | "images";
  title: string;
  unit: string;
  icon: IconSvgElement;
}) {
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const selectedIndex = daily.findIndex(({ date }) => date === selectedDate);
  const currentIndex = selectedIndex === -1 ? daily.length - 1 : selectedIndex;
  const selected = daily[currentIndex];
  const max = Math.max(1, ...daily.map((day) => day[metric]));
  const hasActivity = daily.some((day) => day[metric] > 0);

  function moveSelection(event: KeyboardEvent<HTMLDivElement>) {
    const last = daily.length - 1;
    const next = ({
      ArrowLeft: Math.max(0, currentIndex - 1),
      ArrowRight: Math.min(last, currentIndex + 1),
      Home: 0,
      End: last,
    } as Record<string, number>)[event.key];
    if (next === undefined) return;
    event.preventDefault();
    event.currentTarget.querySelectorAll("button")[next]?.focus();
  }

  return (
    <div className="min-w-0 rounded-xl border border-border bg-muted/30 p-3.5">
      <div className="flex items-center justify-between gap-3 px-0.5">
        <h2 className="flex items-center gap-1.5 text-xs font-medium text-foreground/80">
          <AppIcon icon={icon} className="size-3.5 text-muted-foreground" />
          {title}
        </h2>
        <span className="text-[11px] text-muted-foreground">近 {daily.length} 天</span>
      </div>
      <div className="mt-2.5 rounded-lg border border-border/70 bg-card p-4">
        {selected && hasActivity ? (
          <>
            <div className="flex items-baseline gap-2" aria-live="polite">
              <strong className="text-xl font-medium tabular-nums">{countFormat.format(selected[metric])}</strong>
              <span className="text-xs text-muted-foreground">{unit} · {shortDate(selected.date)}</span>
            </div>
            <div
              role="group"
              aria-label={title}
              onKeyDown={moveSelection}
              className={cn(
                "relative mt-4 flex h-24 border-y border-border/80 before:pointer-events-none before:absolute before:inset-x-0 before:top-1/2 before:border-t before:border-dashed before:border-border/80",
                daily.length > 30 ? "gap-px" : "gap-[min(1vw,4px)]",
              )}
            >
              {daily.map((day, index) => {
                const active = currentIndex === index;
                return (
                  <button
                    key={day.date}
                    type="button"
                    aria-label={`${day.date} ${countFormat.format(day[metric])} ${unit}`}
                    aria-pressed={active}
                    title={`${shortDate(day.date)} · ${countFormat.format(day[metric])} ${unit}`}
                    tabIndex={active ? 0 : -1}
                    onFocus={() => setSelectedDate(day.date)}
                    onClick={() => setSelectedDate(day.date)}
                    className="relative z-10 flex min-w-0 flex-1 items-end justify-center rounded-sm outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    <span
                      className={cn(
                        "min-h-[2px] w-full max-w-8 rounded-t-sm bg-foreground/25 transition-colors",
                        active ? "bg-foreground" : "hover:bg-foreground/55",
                      )}
                      style={{ height: `${(day[metric] / max) * 100}%` }}
                    />
                  </button>
                );
              })}
            </div>
            <div className={cn("mt-2 flex text-xs tabular-nums text-muted-foreground", daily.length === 1 ? "justify-center" : "justify-between")} aria-hidden="true">
              {[...new Set([0, Math.floor((daily.length - 1) / 2), daily.length - 1])].map((index) => (
                <span key={daily[index].date}>{shortDate(daily[index].date)}</span>
              ))}
            </div>
          </>
        ) : (
          <div className="grid min-h-32 place-content-center text-xs text-muted-foreground">
            当前时段暂无数据
          </div>
        )}
      </div>
    </div>
  );
}

export function UsageTrends({ daily }: { daily: DailyActivity[] }) {
  return (
    <div className="grid min-w-0 gap-4 lg:grid-cols-2">
      <TrendCard daily={daily} metric="calls" title="模型调用趋势" unit="次" icon={Activity01Icon} />
      <TrendCard daily={daily} metric="images" title="生图趋势" unit="张" icon={Image02Icon} />
    </div>
  );
}

export function CoverageDetails({ coverage }: { coverage: AnalyticsCoverage }) {
  const started = coverage.since ? new Date(coverage.since) : null;
  const since = started && !Number.isNaN(started.getTime()) ? coverageDateFormat.format(started) : null;

  return (
    <details className="rounded-xl border border-border bg-card px-4 py-3 text-xs text-muted-foreground">
      <summary className="cursor-pointer font-medium text-foreground">统计口径</summary>
      <dl className="mt-2.5 grid gap-x-5 gap-y-1.5 leading-5 sm:grid-cols-[auto_1fr]">
        <dt className="font-medium text-foreground">时间</dt>
        <dd>{since ? `自 ${since} 起（北京时间）` : "北京时间"}</dd>
        {coverage.sources.length > 0 && <>
          <dt className="font-medium text-foreground">包含</dt>
          <dd>{coverage.sources.join("、")}</dd>
        </>}
        {coverage.excluded.length > 0 && <>
          <dt className="font-medium text-foreground">不含</dt>
          <dd>{coverage.excluded.join("、")}</dd>
        </>}
      </dl>
    </details>
  );
}
