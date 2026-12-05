"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, ImageIcon, LoaderCircle, RefreshCw, Search, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { DateRangeFilter } from "@/components/date-range-filter";
import { ImageLightbox } from "@/components/image-lightbox";
import { ImageThumbnail, getImageThumbnailUrl, toSameOriginUrl } from "@/components/image-thumbnail";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cleanupAccountLogs, deleteSystemLogs, fetchSystemLog, fetchSystemLogIds, fetchSystemLogPage, type SystemLog } from "@/lib/api";
import { useAuthGuard } from "@/lib/use-auth-guard";

const LogType = {
  Call: "call",
  Account: "account",
} as const;

const typeLabels: Record<string, string> = {
  [LogType.Call]: "调用日志",
  [LogType.Account]: "账号管理日志",
};

function getDetailText(item: SystemLog, key: string) {
  const value = item.detail?.[key];
  return typeof value === "string" || typeof value === "number" ? String(value) : "-";
}

function formatDuration(item: SystemLog) {
  const value = item.detail?.duration_ms;
  return typeof value === "number" ? `${(value / 1000).toFixed(2)} s` : "-";
}

function getUrls(item: SystemLog | null) {
  const urls = item?.detail?.urls;
  return Array.isArray(urls) ? urls.filter((url): url is string => typeof url === "string") : [];
}

function getStatus(item: SystemLog) {
  const status = item.detail?.status;
  if (status === "success") return "成功";
  if (status === "failed") return "失败";
  if (status === "partial") return "部分成功";
  return "-";
}

function LogsContent() {
  const [items, setItems] = useState<SystemLog[]>([]);
  const [type, setType] = useState<string>(LogType.Call);
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [detailLog, setDetailLog] = useState<SystemLog | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [lightboxIndex, setLightboxIndex] = useState(0);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [page, setPage] = useState(1);
  const [loadedPage, setLoadedPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [revision, setRevision] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [selectingAll, setSelectingAll] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const pageRequest = useRef(0);
  const selectionRequest = useRef(0);
  const detailRequest = useRef(0);
  const [isDeleting, setIsDeleting] = useState(false);
  const [isCleaning, setIsCleaning] = useState(false);
  const [cleanupDays, setCleanupDays] = useState("30");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [deletingIds, setDeletingIds] = useState<string[]>([]);
  const detailUrls = getUrls(detailLog);
  const detailImages = detailUrls.map((url, index) => ({ id: `${index}`, src: toSameOriginUrl(url) }));
  const isCallLog = type === LogType.Call;
  const pageSize = 10;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const safePage = loadedPage;
  const currentRows = items;
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const currentPageSelected = currentRows.length > 0 && currentRows.every((item) => selectedSet.has(item.id));
  const allSelected = total > 0 && selectedIds.length === total;
  const filters = useMemo(() => ({ type, start_date: startDate, end_date: endDate }), [type, startDate, endDate]);

  const loadLogs = useCallback(async () => {
    const requestId = ++pageRequest.current;
    setIsLoading(true);
    try {
      const data = await fetchSystemLogPage(filters, page, pageSize);
      if (requestId !== pageRequest.current) return;
      setItems(data.items);
      setTotal(data.total);
      setLoadedPage(data.page);
    } catch (error) {
      if (requestId === pageRequest.current) {
        setItems([]);
        setTotal(0);
        toast.error(error instanceof Error ? error.message : "加载日志失败");
      }
    } finally {
      if (requestId === pageRequest.current) setIsLoading(false);
    }
  }, [filters, page]);

  function clearSelection() {
    selectionRequest.current++;
    setSelectingAll(false);
    setSelectedIds([]);
  }

  function clearFilters() {
    setStartDate("");
    setEndDate("");
    setPage(1);
    clearSelection();
  }

  async function toggleAllLogs(checked: boolean) {
    if (!checked) {
      clearSelection();
      return;
    }
    const requestId = ++selectionRequest.current;
    setSelectingAll(true);
    try {
      const { ids } = await fetchSystemLogIds(filters);
      if (requestId === selectionRequest.current) setSelectedIds(ids);
    } catch (error) {
      if (requestId === selectionRequest.current) toast.error(error instanceof Error ? error.message : "选择日志失败");
    } finally {
      if (requestId === selectionRequest.current) setSelectingAll(false);
    }
  }

  async function openDetail(item: SystemLog) {
    const requestId = ++detailRequest.current;
    setDetailLog(item);
    setDetailOpen(true);
    setDetailLoading(true);
    setDetailError("");
    try {
      const data = await fetchSystemLog(item.id);
      if (requestId === detailRequest.current) setDetailLog(data.item);
    } catch (error) {
      if (requestId === detailRequest.current) setDetailError(error instanceof Error ? error.message : "加载日志详情失败");
    } finally {
      if (requestId === detailRequest.current) setDetailLoading(false);
    }
  }

  const openLogImage = (item: SystemLog, index: number) => {
    setDetailLog(item);
    setLightboxIndex(index);
    setLightboxOpen(true);
  };

  const toggleIds = (ids: string[], checked: boolean) => {
    setSelectedIds((current) => checked ? Array.from(new Set([...current, ...ids])) : current.filter((id) => !ids.includes(id)));
  };

  const confirmDelete = async () => {
    const ids = deletingIds;
    if (ids.length === 0) return;
    setIsDeleting(true);
    try {
      const data = await deleteSystemLogs(ids);
      toast.success(`已删除 ${data.removed} 条日志`);
      setDeletingIds([]);
      setSelectedIds((current) => current.filter((id) => !ids.includes(id)));
      if (detailLog && ids.includes(detailLog.id)) {
        setDetailOpen(false);
        setDetailLog(null);
      }
      setRevision((value) => value + 1);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "删除日志失败");
    } finally {
      setIsDeleting(false);
    }
  };

  const cleanupOldAccountLogs = async () => {
    const days = Number.parseInt(cleanupDays, 10);
    if (!Number.isInteger(days) || days < 1) {
      toast.error("请输入至少 1 天");
      return;
    }
    setIsCleaning(true);
    try {
      const data = await cleanupAccountLogs(days);
      toast.success(`已清理 ${data.removed} 条账号管理日志`);
      clearSelection();
      setRevision((value) => value + 1);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "清理日志失败");
    } finally {
      setIsCleaning(false);
    }
  };

  useEffect(() => {
    void loadLogs();
    return () => { pageRequest.current++; };
  }, [loadLogs, revision]);

  return (
    <section className="admin-page space-y-5">
      <h1 className="sr-only">日志管理</h1>
      <div role="group" aria-label="日志筛选" className="flex flex-wrap items-center gap-2">
        <Select value={type} onValueChange={(value) => { setType(value); setPage(1); clearSelection(); }}>
          <SelectTrigger className="page-toolbar-control w-[150px] rounded-[10px] border-border bg-card shadow-none"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value={LogType.Call}>调用日志</SelectItem>
            <SelectItem value={LogType.Account}>账号管理日志</SelectItem>
          </SelectContent>
        </Select>
        <DateRangeFilter startDate={startDate} endDate={endDate} onChange={(start, end) => { setStartDate(start); setEndDate(end); setPage(1); clearSelection(); }} />
        <Button variant="outline" onClick={clearFilters} className="page-toolbar-control rounded-[10px] border-border bg-card px-4 text-foreground shadow-none">
          清除筛选条件
        </Button>
        <Button onClick={() => void loadLogs()} disabled={isLoading} className="page-toolbar-control rounded-[10px] px-4 shadow-none">
          {isLoading ? <LoaderCircle className="size-4 animate-spin" /> : <Search className="size-4" />}
          查询
        </Button>
      </div>

      <Card className="overflow-hidden rounded-xl border-border bg-card shadow-none">
        <CardContent className="p-0">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-stone-100 px-5 py-4">
            <div className="flex flex-wrap items-center gap-3 text-sm text-stone-600">
              <span>共 {total} 条</span>
              <label className="flex items-center gap-2">
                <Checkbox checked={currentPageSelected} disabled={isLoading || selectingAll} onCheckedChange={(checked) => toggleIds(currentRows.map((item) => item.id), Boolean(checked))} />
                本页全选
              </label>
              <label className="flex items-center gap-2">
                <Checkbox checked={allSelected} disabled={total === 0 || isLoading || selectingAll} onCheckedChange={(checked) => void toggleAllLogs(Boolean(checked))} />
                全选结果
              </label>
              {selectedIds.length > 0 ? <span>已选 {selectedIds.length} 条</span> : null}
            </div>
            <div className="flex items-center gap-2">
              {type === LogType.Account ? (
                <div className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-2 py-1">
                  <span className="text-xs text-amber-800">清理</span>
                  <input aria-label="清理多少天前的账号管理日志" type="number" min={1} value={cleanupDays} onChange={(event) => setCleanupDays(event.target.value)} className="h-7 w-16 rounded-md border border-amber-200 bg-white px-2 text-xs text-stone-700" />
                  <span className="text-xs text-amber-800">天前</span>
                  <Button variant="outline" className="h-7 rounded-md border-amber-300 bg-white px-2 text-xs text-amber-800 hover:bg-amber-100" onClick={() => void cleanupOldAccountLogs()} disabled={isCleaning || isLoading}>
                    {isCleaning ? <LoaderCircle className="size-3 animate-spin" /> : null}
                    自动清理
                  </Button>
                </div>
              ) : null}
              <Button variant="ghost" className="h-8 rounded-lg px-3 text-stone-500" onClick={() => void loadLogs()} disabled={isLoading}>
                <RefreshCw className={`size-4 ${isLoading ? "animate-spin" : ""}`} />
                刷新
              </Button>
              <button type="button" className="text-sm text-stone-500 hover:text-stone-900 disabled:text-stone-300" onClick={clearSelection} disabled={selectedIds.length === 0 || isDeleting}>
                取消选择
              </button>
              <Button variant="outline" className="h-8 rounded-lg border-rose-200 bg-white px-3 text-rose-600 hover:bg-rose-50" onClick={() => setDeletingIds(selectedIds)} disabled={selectedIds.length === 0 || isDeleting}>
                <Trash2 className="size-4" />
                删除所选
              </Button>
            </div>
          </div>
          <div className="overflow-x-auto">
            <Table className="min-w-[900px]">
              <TableHeader>
                <TableRow>
                  <TableHead className="w-12"></TableHead>
                  <TableHead>时间</TableHead>
                  <TableHead>类型</TableHead>
                  {isCallLog ? <TableHead>令牌名称</TableHead> : null}
                  {isCallLog ? <TableHead>调用耗时</TableHead> : null}
                  {isCallLog ? <TableHead>状态</TableHead> : null}
                  {isCallLog ? <TableHead className="w-36">图片</TableHead> : null}
                  <TableHead>简述</TableHead>
                  <TableHead className="w-40">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {currentRows.map((item) => {
                  const urls = getUrls(item);
                  return (
                    <TableRow key={item.id} className="text-stone-600">
                      <TableCell>
                        <Checkbox checked={selectedSet.has(item.id)} disabled={isLoading || selectingAll} onCheckedChange={(checked) => toggleIds([item.id], Boolean(checked))} />
                      </TableCell>
                      <TableCell className="whitespace-nowrap">{item.time}</TableCell>
                      <TableCell><Badge variant="secondary" className="rounded-md">{typeLabels[item.type] || item.type}</Badge></TableCell>
                      {isCallLog ? <TableCell>{getDetailText(item, "key_name")}</TableCell> : null}
                      {isCallLog ? <TableCell>{formatDuration(item)}</TableCell> : null}
                      {isCallLog ? (
                        <TableCell>
                          <Badge variant={item.detail?.status === "failed" ? "danger" : item.detail?.status === "partial" ? "warning" : "success"} className="rounded-md">
                            {getStatus(item)}
                          </Badge>
                        </TableCell>
                      ) : null}
                      {isCallLog ? (
                        <TableCell>
                          {urls.length ? (
                            <div className="flex items-center gap-1.5">
                              {urls.slice(0, 3).map((url, imageIndex) => (
                                <button
                                  key={`${url}-${imageIndex}`}
                                  type="button"
                                  className="relative size-9 overflow-hidden rounded-lg border border-stone-200 bg-stone-100"
                                  onClick={() => openLogImage(item, imageIndex)}
                                  title="预览图片"
                                >
                                  <ImageThumbnail src={url} thumbnailSrc={getImageThumbnailUrl(url)} className="h-full w-full" />
                                </button>
                              ))}
                              {urls.length > 3 ? <span className="text-xs text-stone-400">+{urls.length - 3}</span> : null}
                            </div>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-xs text-stone-400">
                              <ImageIcon className="size-3.5" />
                              -
                            </span>
                          )}
                        </TableCell>
                      ) : null}
                      <TableCell className="max-w-[420px] truncate text-stone-500">{item.summary || "-"}</TableCell>
                      <TableCell>
                        <div className="flex items-center gap-1">
                          <Button variant="ghost" className="h-8 rounded-lg px-3 text-stone-600" onClick={() => void openDetail(item)}>
                            查看详情
                          </Button>
                          <Button variant="ghost" className="h-8 rounded-lg px-3 text-rose-600 hover:bg-rose-50 hover:text-rose-700" disabled={isLoading} onClick={() => setDeletingIds([item.id])}>
                            删除
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
          {!isLoading && items.length === 0 ? <div className="px-6 py-14 text-center text-sm text-stone-500">没有找到日志</div> : null}
          <div className="flex items-center justify-end gap-2 border-t border-stone-100 px-4 py-3 text-sm text-stone-500">
            <span>第 {safePage} / {pageCount} 页，共 {total} 条</span>
            <Button variant="outline" size="icon" className="size-9 rounded-lg border-stone-200 bg-white" disabled={isLoading || safePage <= 1} aria-label="上一页" onClick={() => setPage(safePage - 1)}>
              <ChevronLeft className="size-4" />
            </Button>
            <Button variant="outline" size="icon" className="size-9 rounded-lg border-stone-200 bg-white" disabled={isLoading || safePage >= pageCount} aria-label="下一页" onClick={() => setPage(safePage + 1)}>
              <ChevronRight className="size-4" />
            </Button>
          </div>
        </CardContent>
      </Card>
      <Dialog open={detailOpen} onOpenChange={(open) => {
        if (!open) detailRequest.current++;
        setDetailOpen(open);
      }}>
        <DialogContent className="flex max-h-[88dvh] w-11/12 max-w-[920px] flex-col gap-0 overflow-hidden rounded-2xl border-border p-0">
          <DialogHeader className="shrink-0 border-b border-border py-4 pr-14 pl-4 sm:pl-6">
            <DialogTitle>日志详情</DialogTitle>
            <DialogDescription>{detailLog?.summary || "调用记录"} · {detailLog?.time}</DialogDescription>
          </DialogHeader>
          <div className="min-h-0 min-w-0 space-y-4 overflow-y-auto px-4 py-4 sm:px-6">
            {detailLoading ? <p role="status">正在加载日志详情…</p> : detailError ? (
              <p role="alert" className="text-destructive">{detailError}</p>
            ) : <>
            <dl className="grid gap-x-5 gap-y-3 rounded-xl border border-border bg-card p-4 text-sm sm:grid-cols-2">
              {Object.entries(detailLog?.detail || {})
                .filter(([key, value]) => key !== "urls" && typeof value !== "object")
                .map(([key, value]) => (
                  <div key={key} className={key === "request_text" || key === "error" ? "sm:col-span-2" : undefined}>
                    <dt className="break-words text-xs text-muted-foreground">{key}</dt>
                    <dd className="mt-0.5 whitespace-pre-wrap [overflow-wrap:anywhere]">{String(value)}</dd>
                  </div>
                ))}
            </dl>
            {detailUrls.length ? (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {detailUrls.map((url, index) => (
                  <button
                    key={`${url}-${index}`}
                    type="button"
                    aria-label={`预览图片 ${index + 1}`}
                    className="aspect-square overflow-hidden rounded-xl border border-border"
                    onClick={() => {
                      setLightboxIndex(index);
                      setLightboxOpen(true);
                    }}
                  >
                    <ImageThumbnail src={url} className="h-full w-full" />
                  </button>
                ))}
              </div>
            ) : null}
            <details className="rounded-xl border border-border bg-card p-4">
              <summary className="cursor-pointer text-sm font-medium">原始日志</summary>
              <pre className="mt-3 whitespace-pre-wrap text-xs leading-5 [overflow-wrap:anywhere]">
                {JSON.stringify(detailLog?.detail || {}, null, 2)}
              </pre>
            </details>
            </>}
          </div>
        </DialogContent>
      </Dialog>
      <ImageLightbox
        images={detailImages}
        currentIndex={lightboxIndex}
        open={lightboxOpen}
        onOpenChange={setLightboxOpen}
        onIndexChange={setLightboxIndex}
      />
      <Dialog open={deletingIds.length > 0} onOpenChange={(open) => (!open ? setDeletingIds([]) : null)}>
        <DialogContent showCloseButton={false} className="rounded-2xl p-6">
          <DialogHeader className="gap-2">
            <DialogTitle>{deletingIds.length === 1 ? "删除日志" : "删除所选日志"}</DialogTitle>
            <DialogDescription className="text-sm leading-6">
              确认删除 {deletingIds.length} 条日志吗？删除后无法恢复。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" className="rounded-xl" onClick={() => setDeletingIds([])} disabled={isDeleting}>
              取消
            </Button>
            <Button className="rounded-xl bg-rose-600 text-white hover:bg-rose-700" onClick={() => void confirmDelete()} disabled={isDeleting || deletingIds.length === 0}>
              {isDeleting ? <LoaderCircle className="size-4 animate-spin" /> : null}
              确认删除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}

export default function LogsPage() {
  const { isCheckingAuth, session } = useAuthGuard(["admin"]);
  if (isCheckingAuth || !session || session.role !== "admin") {
    return <div className="flex min-h-[40vh] items-center justify-center"><LoaderCircle className="size-5 animate-spin text-stone-400" /></div>;
  }
  return <LogsContent />;
}
