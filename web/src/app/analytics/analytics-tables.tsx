import { useState, type ReactNode } from "react";

import { Card } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { countFormat, formatPercent } from "./analytics-summary";
import type { ModelKind, ModelMetrics, RankedMember } from "./types";

const durationFormat = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });

function count(value: number | null) {
  return value == null ? "—" : countFormat.format(value);
}

function duration(value: number | null, samples: number) {
  return (
    <>
      <div className="whitespace-nowrap tabular-nums">
        {value == null ? "—" : value >= 1000 ? `${durationFormat.format(value / 1000)} 秒` : `${count(value)} 毫秒`}
      </div>
      <div className="mt-1 whitespace-nowrap text-xs tabular-nums text-muted-foreground">{count(samples)} 个样本</div>
    </>
  );
}

function ResultsCard({
  title,
  action,
  children,
  emptyMessage,
}: {
  title: string;
  action?: ReactNode;
  children?: ReactNode;
  emptyMessage: string;
}) {
  return (
    <Card className="min-w-0 rounded-xl border-border shadow-none">
      <div className="flex min-h-14 flex-wrap items-center justify-between gap-2 px-4 py-3 sm:px-5">
        <h2 className="font-semibold">{title}</h2>
        {action}
      </div>
      {children ? (
        <div
          role="region"
          aria-label={title}
          tabIndex={0}
          className="max-w-full overflow-x-auto border-t border-border focus-visible:outline-ring"
        >
          {children}
        </div>
      ) : (
        <p className="border-t border-border p-8 text-center text-sm text-muted-foreground">{emptyMessage}</p>
      )}
    </Card>
  );
}

export function ModelBreakdown({ models, personal = false }: { models: ModelMetrics[]; personal?: boolean }) {
  const [kind, setKind] = useState<ModelKind | "all">("all");
  const rows = kind === "all" ? models : models.filter((model) => model.kind === kind);
  const title = personal ? "我的模型使用" : "模型统计";
  const eligibleCalls = rows.reduce((total, model) => total + model.calls - model.cancelled, 0);
  const successfulCalls = rows.reduce((total, model) => total + model.succeeded, 0);
  return (
    <ResultsCard
      title={title}
      emptyMessage="所选范围暂无模型调用"
      action={(
        <div className="flex flex-wrap items-center gap-3">
          {personal && eligibleCalls > 0 && (
            <span className="text-xs tabular-nums text-muted-foreground">
              完整成功率 {formatPercent(successfulCalls / eligibleCalls)}
            </span>
          )}
          <select
            aria-label="模型类型"
            value={kind}
            onChange={(event) => {
              const value = event.target.value;
              setKind(value === "image" || value === "text" ? value : "all");
            }}
            className="h-8 rounded-md border border-border bg-background px-2 text-sm focus-visible:outline-2 focus-visible:outline-ring"
          >
            <option value="all">全部模型</option>
            <option value="image">生图</option>
            <option value="text">文本</option>
          </select>
        </div>
      )}
    >
      {rows.length > 0 && (
        <Table aria-label={title} className="min-w-[52rem] table-auto">
          <TableHeader className="border-border bg-muted/50 text-xs tracking-normal text-muted-foreground">
            <TableRow className="border-border hover:bg-transparent">
              <TableHead scope="col">模型</TableHead>
              <TableHead scope="col">调用次数</TableHead>
              <TableHead scope="col">生图张数</TableHead>
              <TableHead scope="col">完整成功率</TableHead>
              <TableHead scope="col">调用结果</TableHead>
              <TableHead scope="col">平均完成耗时</TableHead>
              <TableHead scope="col">平均首响</TableHead>
              <TableHead scope="col">平均单图耗时</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((model) => (
              <TableRow key={`${model.kind}:${model.model}`} className="border-border hover:bg-muted/50">
                <TableCell className="max-w-56">
                  <div className="break-words font-medium">{model.model}</div>
                  <div className="mt-1 text-xs text-muted-foreground">{model.kind === "image" ? "生图" : "文本"}</div>
                </TableCell>
                <TableCell className="tabular-nums">{count(model.calls)}</TableCell>
                <TableCell className="tabular-nums">{count(model.image_count)}</TableCell>
                <TableCell className="tabular-nums">{formatPercent(model.success_rate)}</TableCell>
                <TableCell>
                  <div className="grid grid-cols-2 gap-x-3 gap-y-1 whitespace-nowrap text-xs tabular-nums text-muted-foreground">
                    <span>成功 {count(model.succeeded)}</span>
                    <span>部分 {count(model.partial)}</span>
                    <span>失败 {count(model.failed)}</span>
                    <span>取消 {count(model.cancelled)}</span>
                  </div>
                </TableCell>
                <TableCell>{duration(model.avg_response_ms, model.response_sample_count)}</TableCell>
                <TableCell>{duration(model.avg_first_response_ms, model.first_response_sample_count)}</TableCell>
                <TableCell>{duration(model.avg_image_ms, model.image_time_sample_count)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </ResultsCard>
  );
}

export function MemberRanking({ ranking }: { ranking: RankedMember[] }) {
  return (
    <ResultsCard
      title="深度使用 Top 10"
      action={<span className="text-xs text-muted-foreground">近 7 天 · 按有效调用数排列</span>}
      emptyMessage="近 7 天暂无成功或部分成功的模型调用"
    >
      {ranking.length > 0 && (
        <Table aria-label="成员使用排行榜" className="min-w-[28rem]">
          <TableHeader className="border-border bg-muted/50 text-xs tracking-normal text-muted-foreground">
            <TableRow className="border-border hover:bg-transparent">
              <TableHead scope="col">名次</TableHead>
              <TableHead scope="col">成员</TableHead>
              <TableHead scope="col">有效调用</TableHead>
              <TableHead scope="col">生图张数</TableHead>
              <TableHead scope="col">活跃天数</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {ranking.map((member, index) => (
              <TableRow key={member.id} className="border-border hover:bg-muted/50">
                <TableCell className="text-muted-foreground tabular-nums">{index + 1}</TableCell>
                <TableCell className="max-w-64 break-words font-medium">{member.name}</TableCell>
                <TableCell className="tabular-nums">{count(member.successful_calls)}</TableCell>
                <TableCell className="tabular-nums">{count(member.image_count)}</TableCell>
                <TableCell className="tabular-nums">{count(member.active_days)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </ResultsCard>
  );
}
