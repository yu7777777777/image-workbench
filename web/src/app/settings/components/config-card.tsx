"use client";

import { ChevronDown, Cloud, LoaderCircle, RefreshCw, Save } from "lucide-react";
import { useRef, type ComponentProps } from "react";

import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type { ImageStorageMode } from "@/lib/api";
import { IMAGE_TASK_CONCURRENCY_ERROR, parseImageTaskConcurrency } from "@/lib/image-concurrency";

import { useSettingsStore } from "../store";

function ConfigDetails({ title, children, ...props }: ComponentProps<"details"> & { title: string }) {
  return (
    <details {...props} className="group border-t border-border">
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 text-sm font-medium [&::-webkit-details-marker]:hidden">
        {title}
        <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-muted-foreground group-open:rotate-180" />
      </summary>
      <div className="pb-5 pt-1">{children}</div>
    </details>
  );
}

export function ConfigCard() {
  const imageDetails = useRef<HTMLDetailsElement>(null);
  const logLevelOptions = ["debug", "info", "warning", "error"];
  const config = useSettingsStore((state) => state.config);
  const isLoadingConfig = useSettingsStore((state) => state.isLoadingConfig);
  const isSavingConfig = useSettingsStore((state) => state.isSavingConfig);
  const setRefreshAccountIntervalMinute = useSettingsStore((state) => state.setRefreshAccountIntervalMinute);
  const setImageRetentionDays = useSettingsStore((state) => state.setImageRetentionDays);
  const setImageResponseFormat = useSettingsStore((state) => state.setImageResponseFormat);
  const setImagePollTimeoutSecs = useSettingsStore((state) => state.setImagePollTimeoutSecs);
  const setImageAccountConcurrency = useSettingsStore((state) => state.setImageAccountConcurrency);
  const setImageParallelGeneration = useSettingsStore((state) => state.setImageParallelGeneration);
  const setImageTaskConcurrency = useSettingsStore((state) => state.setImageTaskConcurrency);
  const imageTaskConcurrencyInvalid = config !== null && parseImageTaskConcurrency(config.image_task_concurrency) === null;
  const setImageSettleEnabled = useSettingsStore((state) => state.setImageSettleEnabled);
  const setImageRemoveConversationAfterResult = useSettingsStore((state) => state.setImageRemoveConversationAfterResult);
  const setImageRemoveConversationAlways = useSettingsStore((state) => state.setImageRemoveConversationAlways);
  const setImageSettleSecs = useSettingsStore((state) => state.setImageSettleSecs);
  const setImageTimeoutRetrySecs = useSettingsStore((state) => state.setImageTimeoutRetrySecs);
  const setAutoRemoveInvalidAccounts = useSettingsStore((state) => state.setAutoRemoveInvalidAccounts);
  const setAutoRemoveRateLimitedAccounts = useSettingsStore((state) => state.setAutoRemoveRateLimitedAccounts);
  const setAutoReloginAfterRefresh = useSettingsStore((state) => state.setAutoReloginAfterRefresh);
  const setLogLevel = useSettingsStore((state) => state.setLogLevel);
  const setBaseUrl = useSettingsStore((state) => state.setBaseUrl);
  const setGlobalSystemPrompt = useSettingsStore((state) => state.setGlobalSystemPrompt);
  const setDefaultUpstreamModelName = useSettingsStore((state) => state.setDefaultUpstreamModelName);
  const setDefaultThinkingEffort = useSettingsStore((state) => state.setDefaultThinkingEffort);
  const setSensitiveWordsText = useSettingsStore((state) => state.setSensitiveWordsText);
  const setAIReviewField = useSettingsStore((state) => state.setAIReviewField);
  const setImageStorageField = useSettingsStore((state) => state.setImageStorageField);
  const testImageStorage = useSettingsStore((state) => state.testImageStorage);
  const syncImagesToWebDAV = useSettingsStore((state) => state.syncImagesToWebDAV);
  const isTestingImageStorage = useSettingsStore((state) => state.isTestingImageStorage);
  const isSyncingImageStorage = useSettingsStore((state) => state.isSyncingImageStorage);
  const saveConfig = useSettingsStore((state) => state.saveConfig);

  if (isLoadingConfig) {
    return (
      <Card className="w-full rounded-xl border-border bg-card shadow-none">
        <CardContent className="flex items-center justify-center p-10">
          <LoaderCircle className="size-5 animate-spin text-muted-foreground" />
        </CardContent>
      </Card>
    );
  }

  return (
    <Card className="w-full rounded-xl border-border bg-card shadow-none">
      <CardContent className="space-y-7 px-4 pt-5 sm:px-6">
        <div className="grid gap-7 sm:grid-cols-2">
          <section className="min-w-0 space-y-4" aria-labelledby="pool-settings-title">
            <h2 id="pool-settings-title" className="text-sm font-medium text-foreground">账号池</h2>
            <div className="space-y-1.5">
              <label htmlFor="account-refresh-interval" className="text-xs text-muted-foreground">自动刷新最短间隔（分钟）</label>
              <Input
                id="account-refresh-interval"
                inputMode="numeric"
                value={String(config?.refresh_account_interval_minute || "")}
                onChange={(event) => setRefreshAccountIntervalMinute(event.target.value)}
                placeholder="分钟"
              />
            </div>
            <div className="space-y-2 pt-1">
              <label className="flex min-h-7 items-center gap-2.5 text-sm">
                <Checkbox checked={Boolean(config?.auto_remove_invalid_accounts)} onCheckedChange={(checked) => setAutoRemoveInvalidAccounts(Boolean(checked))} />
                自动移除异常账号
              </label>
              <label className="flex min-h-7 items-center gap-2.5 text-sm">
                <Checkbox checked={Boolean(config?.auto_remove_rate_limited_accounts)} onCheckedChange={(checked) => setAutoRemoveRateLimitedAccounts(Boolean(checked))} />
                自动移除限流账号
              </label>
              <label className="flex min-h-7 items-center gap-2.5 text-sm">
                <Checkbox checked={Boolean(config?.auto_relogin_after_refresh)} onCheckedChange={(checked) => setAutoReloginAfterRefresh(Boolean(checked))} />
                刷新后重试登录异常账号
              </label>
            </div>
          </section>

          <section className="min-w-0 space-y-4" aria-labelledby="image-settings-title">
            <h2 id="image-settings-title" className="text-sm font-medium text-foreground">图片生成</h2>
            <div className="space-y-1.5">
              <label htmlFor="default-image-upstream" className="text-xs text-muted-foreground">默认上游生图模型</label>
              <Input
                id="default-image-upstream"
                value={String(config?.default_upstream_model_name || "")}
                onChange={(event) => setDefaultUpstreamModelName(event.target.value)}
                placeholder="gpt-5-5"
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="image-retention-days" className="text-xs text-muted-foreground">本地图片保留天数（超期自动清理）</label>
              <Input
                id="image-retention-days"
                inputMode="numeric"
                value={String(config?.image_retention_days || "")}
                onChange={(event) => setImageRetentionDays(event.target.value)}
                placeholder="30"
              />
            </div>
          </section>
        </div>

        <section aria-labelledby="advanced-settings-title">
          <h2 id="advanced-settings-title" className="mb-2 text-sm font-medium text-foreground">高级设置</h2>
          <ConfigDetails ref={imageDetails} title="生成参数与并发">
            <div className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label className="text-xs text-muted-foreground">图片访问前缀 URL</label>
                <Input
                  value={String(config?.base_url || "")}
                  onChange={(event) => setBaseUrl(event.target.value)}
                  placeholder="https://example.com"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs text-muted-foreground">默认思考强度（模型后缀优先）</label>
                <Select
                  value={String(config?.default_thinking_effort || "auto")}
                  onValueChange={(value) => setDefaultThinkingEffort(value as "auto" | "standard" | "extended" | "max")}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="auto">Auto（不传递）</SelectItem>
                    <SelectItem value="standard">Standard</SelectItem>
                    <SelectItem value="extended">Extended</SelectItem>
                    <SelectItem value="max">Max</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <label className="text-xs text-muted-foreground">生图返回格式</label>
                <Select
                  value={String(config?.image_response_format || "b64_json")}
                  onValueChange={(value) => setImageResponseFormat(value)}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="b64_json">b64_json（内联图片）</SelectItem>
                    <SelectItem value="url">url（图片链接，依赖保留期）</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <label className="text-xs text-muted-foreground">出图轮询超时（秒）</label>
                <Input
                  value={String(config?.image_poll_timeout_secs || "")}
                  onChange={(event) => setImagePollTimeoutSecs(event.target.value)}
                  placeholder="120"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs text-muted-foreground">单账号图片并发（默认 3）</label>
                <Input
                  value={String(config?.image_account_concurrency || "")}
                  onChange={(event) => setImageAccountConcurrency(event.target.value)}
                  placeholder="3"
                />
              </div>
              <div className="space-y-1.5">
                <label className="flex h-9 items-center gap-2.5 rounded-lg border border-border px-3 text-sm">
                  <Checkbox
                    checked={config?.image_parallel_generation ?? true}
                    onCheckedChange={(checked) => setImageParallelGeneration(checked === true)}
                    aria-describedby="image-parallel-generation-help"
                  />
                  多图并行（关闭则逐张串行生成）
                </label>
                <span id="image-parallel-generation-help" className="sr-only">开启后多张图片并行生成，关闭后逐张串行生成。</span>
              </div>
              <div className="space-y-1.5">
                <label htmlFor="image-task-concurrency" className="text-xs text-muted-foreground">单任务并发上限（1–8 张）</label>
                <Input
                  id="image-task-concurrency"
                  type="number"
                  min={1}
                  max={8}
                  step={1}
                  value={String(config?.image_task_concurrency ?? 2)}
                  onChange={(event) => setImageTaskConcurrency(event.target.value)}
                  disabled={config?.image_parallel_generation === false}
                  aria-invalid={imageTaskConcurrencyInvalid}
                  aria-describedby={imageTaskConcurrencyInvalid ? "image-task-concurrency-help image-task-concurrency-error" : "image-task-concurrency-help"}
                />
                <span id="image-task-concurrency-help" className="sr-only">单个任务同时生成的图片数，允许 1–8 张。不是单账号限制，也不是全站总并发。</span>
                {imageTaskConcurrencyInvalid && <p id="image-task-concurrency-error" role="alert" className="text-xs text-destructive">{IMAGE_TASK_CONCURRENCY_ERROR}</p>}
              </div>
              <div className="space-y-1.5">
                <label className="text-xs text-muted-foreground">超时继续等待（秒）</label>
                <Input
                  value={String(config?.image_timeout_retry_secs || "30")}
                  onChange={(event) => setImageTimeoutRetrySecs(event.target.value)}
                  placeholder="30"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs text-muted-foreground">二次确认等待（秒）</label>
                <Input
                  value={String(config?.image_settle_secs || "2.0")}
                  onChange={(event) => setImageSettleSecs(event.target.value)}
                  placeholder="2.0"
                  disabled={!config?.image_settle_enabled}
                />
              </div>
              <div className="flex flex-wrap items-center gap-x-6 gap-y-2 pt-1 sm:col-span-2">
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={Boolean(config?.image_settle_enabled !== false)}
                    onCheckedChange={(checked) => setImageSettleEnabled(Boolean(checked))}
                  />
                  启用出图二次确认
                </label>
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={Boolean(config?.image_remove_conversation_after_result)}
                    onCheckedChange={(checked) => setImageRemoveConversationAfterResult(Boolean(checked))}
                  />
                  出图后清理上游会话
                </label>
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={Boolean(config?.image_remove_conversation_always)}
                    onCheckedChange={(checked) => setImageRemoveConversationAlways(Boolean(checked))}
                  />
                  未出图也清理上游会话
                </label>
              </div>
            </div>
          </ConfigDetails>
          <ConfigDetails title="远程图片存储">
            <div className="space-y-4">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <label className="flex items-center gap-3 text-sm text-stone-700">
                  <Checkbox
                    checked={Boolean(config?.image_storage?.enabled)}
                    onCheckedChange={(checked) => setImageStorageField("enabled", Boolean(checked))}
                  />
                  启用 WebDAV 图片存储
                </label>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    className="h-9 rounded-xl border-stone-200 bg-white px-4 text-stone-700"
                    onClick={() => void testImageStorage()}
                    disabled={isTestingImageStorage || !config?.image_storage?.enabled}
                  >
                    {isTestingImageStorage ? <LoaderCircle className="size-4 animate-spin" /> : <Cloud className="size-4" />}
                    测试 WebDAV
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    className="h-9 rounded-xl border-stone-200 bg-white px-4 text-stone-700"
                    onClick={() => void syncImagesToWebDAV()}
                    disabled={isSyncingImageStorage || !config?.image_storage?.enabled || config?.image_storage?.mode === "local"}
                  >
                    {isSyncingImageStorage ? <LoaderCircle className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
                    全量同步
                  </Button>
                </div>
              </div>
              <p className="text-xs leading-6 text-stone-500">
                生成时只处理本次新图片；全量同步用于把已有本地图片补传到 WebDAV。
              </p>
              <div className="rounded-lg border border-stone-100 bg-stone-50 px-3 py-2 text-xs text-stone-600">
                当前待保存模式：
                <span className="ml-1 font-medium text-stone-900">
                  {config?.image_storage?.enabled
                    ? config.image_storage.mode === "both"
                      ? "本机 + WebDAV"
                      : config.image_storage.mode === "webdav"
                        ? "仅 WebDAV"
                        : "仅本机"
                    : "仅本机"}
                </span>
                <span className="ml-2 text-stone-400">修改后需要点保存，或通过测试/同步按钮自动保存。</span>
              </div>
              <div className="grid gap-4 md:grid-cols-3">
                <div className="space-y-2">
                  <label className="text-sm text-stone-700">保存模式</label>
                  <Select
                    value={String(config?.image_storage?.mode || "local")}
                    onValueChange={(value) => setImageStorageField("mode", value as ImageStorageMode)}
                    disabled={!config?.image_storage?.enabled}
                  >
                    <SelectTrigger className="h-10 rounded-[10px] border-border bg-card shadow-none">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="local">仅本机</SelectItem>
                      <SelectItem value="webdav">仅 WebDAV</SelectItem>
                      <SelectItem value="both">本机 + WebDAV</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2 md:col-span-2">
                  <label className="text-sm text-stone-700">WebDAV URL</label>
                  <Input
                    value={String(config?.image_storage?.webdav_url || "")}
                    onChange={(event) => setImageStorageField("webdav_url", event.target.value)}
                    placeholder="https://example.com/dav"
                    className="h-10 rounded-[10px] border-border bg-card shadow-none"
                    disabled={!config?.image_storage?.enabled}
                  />
                </div>
                <div className="space-y-2">
                  <label className="text-sm text-stone-700">用户名</label>
                  <Input
                    value={String(config?.image_storage?.webdav_username || "")}
                    onChange={(event) => setImageStorageField("webdav_username", event.target.value)}
                    className="h-10 rounded-[10px] border-border bg-card shadow-none"
                    disabled={!config?.image_storage?.enabled}
                  />
                </div>
                <div className="space-y-2">
                  <label className="text-sm text-stone-700">密码</label>
                  <Input
                    type="password"
                    value={String(config?.image_storage?.webdav_password || "")}
                    onChange={(event) => setImageStorageField("webdav_password", event.target.value)}
                    className="h-10 rounded-[10px] border-border bg-card shadow-none"
                    disabled={!config?.image_storage?.enabled}
                  />
                </div>
                <div className="space-y-2">
                  <label className="text-sm text-stone-700">远端目录</label>
                  <Input
                    value={String(config?.image_storage?.webdav_root_path || "")}
                    onChange={(event) => setImageStorageField("webdav_root_path", event.target.value)}
                    placeholder="ai-images"
                    className="h-10 rounded-[10px] border-border bg-card shadow-none"
                    disabled={!config?.image_storage?.enabled}
                  />
                </div>
                <div className="space-y-2 md:col-span-3">
                  <label className="text-sm text-stone-700">公开访问前缀</label>
                  <Input
                    value={String(config?.image_storage?.public_base_url || "")}
                    onChange={(event) => setImageStorageField("public_base_url", event.target.value)}
                    placeholder="https://cdn.example.com/ai-images"
                    className="h-10 rounded-[10px] border-border bg-card shadow-none"
                    disabled={!config?.image_storage?.enabled}
                  />
                  <p className="text-xs text-stone-500">留空时返回本应用 /images/... 代理地址；填入后直接返回公开图片地址。</p>
                </div>
              </div>
            </div>
          </ConfigDetails>
          <ConfigDetails title="提示词与内容审核">
            <div className="space-y-4">
              <div className="space-y-1.5">
                <label className="text-xs text-muted-foreground">全局系统提示词（每次请求注入）</label>
                <Textarea
                  value={String(config?.global_system_prompt || "")}
                  onChange={(event) => setGlobalSystemPrompt(event.target.value)}
                  placeholder="可选，注入到每次请求的 system 消息"
                  className="min-h-24 font-mono text-xs"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs text-muted-foreground">敏感词拦截（每行一个）</label>
                <Textarea
                  value={(config?.sensitive_words || []).join("\n")}
                  onChange={(event) => setSensitiveWordsText(event.target.value)}
                  placeholder="一行一个，命中即拒绝"
                  className="min-h-24 font-mono text-xs"
                />
              </div>
              <div className="space-y-4 rounded-xl border border-border bg-muted/20 p-4">
                <label className="flex items-center gap-2.5 text-sm font-medium">
                  <Checkbox
                    checked={Boolean(config?.ai_review?.enabled)}
                    onCheckedChange={(checked) => setAIReviewField("enabled", Boolean(checked))}
                  />
                  生图前启用 AI 内容审核
                </label>
                <div className="grid gap-4 md:grid-cols-3">
                  <div className="space-y-1.5">
                    <label className="text-xs text-muted-foreground">Base URL</label>
                    <Input value={String(config?.ai_review?.base_url || "")} onChange={(event) => setAIReviewField("base_url", event.target.value)} placeholder="https://api.openai.com" />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-xs text-muted-foreground">API Key</label>
                    <Input value={String(config?.ai_review?.api_key || "")} onChange={(event) => setAIReviewField("api_key", event.target.value)} placeholder="sk-..." />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-xs text-muted-foreground">Model</label>
                    <Input value={String(config?.ai_review?.model || "")} onChange={(event) => setAIReviewField("model", event.target.value)} placeholder="gpt-5.4-mini" />
                  </div>
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs text-muted-foreground">审核提示词</label>
                  <Textarea value={String(config?.ai_review?.prompt || "")} onChange={(event) => setAIReviewField("prompt", event.target.value)} placeholder="判断用户请求是否允许。只回答 ALLOW 或 REJECT。" className="min-h-20 text-xs" />
                </div>
              </div>
            </div>
          </ConfigDetails>
          <ConfigDetails title="控制台日志级别">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {logLevelOptions.map((level) => (
                <label key={level} className="flex items-center gap-2 text-sm capitalize">
                  <Checkbox
                    checked={Boolean(config?.log_levels?.includes(level))}
                    onCheckedChange={(checked) => setLogLevel(level, Boolean(checked))}
                  />
                  {level}
                </label>
              ))}
            </div>
          </ConfigDetails>
        </section>

        <div className="sticky bottom-0 z-10 flex justify-end border-t border-border bg-card py-3">
          <Button
            className="h-10 rounded-[10px] px-5 shadow-none"
            onClick={() => {
              if (imageTaskConcurrencyInvalid && imageDetails.current) {
                imageDetails.current.open = true;
                document.getElementById("image-task-concurrency")?.focus();
              }
              void saveConfig();
            }}
            disabled={!config || isSavingConfig}
          >
            {isSavingConfig ? <LoaderCircle className="size-4 animate-spin" /> : <Save className="size-4" />}
            保存
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
