"use client";

import { useEffect, useState } from "react";
import { Check, Copy, KeyRound, LoaderCircle, Lock, RefreshCw, Trash2, User } from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import webConfig from "@/constants/common-env";
import { revokeSelfApiKey, rotateSelfApiKey, updateSelfProfile } from "@/lib/api";
import { getRoleLabel, setStoredAuthSession, type StoredAuthSession } from "@/store/auth";

type AccountSettingsCardProps = {
  session: StoredAuthSession;
  onSessionChange: (session: StoredAuthSession) => void;
};

export function AccountSettingsCard({ session, onSessionChange }: AccountSettingsCardProps) {
  const [name, setName] = useState(session.name);
  const [oldSecret, setOldSecret] = useState("");
  const [newSecret, setNewSecret] = useState("");
  const [confirmSecret, setConfirmSecret] = useState("");
  const [isSavingName, setIsSavingName] = useState(false);
  const [isSavingSecret, setIsSavingSecret] = useState(false);
  const [isRotatingApiKey, setIsRotatingApiKey] = useState(false);
  const [isRevokingApiKey, setIsRevokingApiKey] = useState(false);
  const [revealedApiKey, setRevealedApiKey] = useState("");
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [baseUrl, setBaseUrl] = useState("");

  useEffect(() => {
    setName(session.name);
  }, [session.name]);

  useEffect(() => {
    const origin = webConfig.apiUrl.replace(/\/$/, "") || window.location.origin;
    setBaseUrl(`${origin}/v1`);
  }, []);

  const roleLabel = getRoleLabel(session);
  const isPasswordMode = session.hasPassword;

  const copyToClipboard = async (text: string, field: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(field);
      toast.success("已复制到剪贴板");
      setTimeout(() => setCopiedField(null), 2000);
    } catch {
      toast.error("复制失败，请手动选择文本");
    }
  };

  const handleNameSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    const nextName = name.trim();
    if (!nextName) {
      toast.error("显示名称不能为空");
      return;
    }
    if (nextName === session.name) {
      return;
    }
    setIsSavingName(true);
    try {
      await updateSelfProfile({ name: nextName });
      const updated: StoredAuthSession = { ...session, name: nextName };
      await setStoredAuthSession(updated);
      onSessionChange(updated);
      toast.success("显示名称已更新");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "更新显示名称失败");
    } finally {
      setIsSavingName(false);
    }
  };

  const handleSecretSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!oldSecret) {
      toast.error(isPasswordMode ? "请输入当前密码" : "请输入当前密钥");
      return;
    }
    if (!newSecret) {
      toast.error(isPasswordMode ? "请输入新密码" : "请输入新密钥");
      return;
    }
    if (!isPasswordMode && newSecret.length < 6) {
      toast.error("新密钥至少需要 6 位");
      return;
    }
    if (newSecret !== confirmSecret) {
      toast.error(isPasswordMode ? "两次输入的新密码不一致" : "两次输入的新密钥不一致");
      return;
    }
    if (oldSecret === newSecret) {
      toast.error(isPasswordMode ? "新密码不能与当前密码相同" : "新密钥不能与旧密钥相同");
      return;
    }

    setIsSavingSecret(true);
    try {
      if (isPasswordMode) {
        await updateSelfProfile({ old_password: oldSecret, new_password: newSecret });
        setOldSecret("");
        setNewSecret("");
        setConfirmSecret("");
        toast.success("密码修改成功，当前浏览器保持登录，其他设备已下线");
      } else {
        const res = await updateSelfProfile({ old_key: oldSecret.trim(), new_key: newSecret.trim() });
        const nextKey = res.new_key || newSecret.trim();
        const updated: StoredAuthSession = { ...session, key: nextKey };
        await setStoredAuthSession(updated);
        onSessionChange(updated);
        setOldSecret("");
        setNewSecret("");
        setConfirmSecret("");
        toast.success("密钥修改成功，已自动生效");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : (isPasswordMode ? "修改密码失败" : "修改密钥失败"));
    } finally {
      setIsSavingSecret(false);
    }
  };

  const handleRotateApiKey = async () => {
    if (isRotatingApiKey) return;
    setIsRotatingApiKey(true);
    try {
      const res = await rotateSelfApiKey();
      setRevealedApiKey(res.key);
      const updated: StoredAuthSession = {
        ...session,
        hasApiKey: true,
        apiKeyPrefix: res.item.api_key_prefix || session.apiKeyPrefix,
      };
      await setStoredAuthSession(updated);
      onSessionChange(updated);
      toast.success(session.hasApiKey ? "个人 API Key 已重置，旧密钥已失效" : "个人 API Key 已生成");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "生成 API Key 失败");
    } finally {
      setIsRotatingApiKey(false);
    }
  };

  const handleRevokeApiKey = async () => {
    if (isRevokingApiKey) return;
    setIsRevokingApiKey(true);
    try {
      await revokeSelfApiKey();
      setRevealedApiKey("");
      const updated: StoredAuthSession = {
        ...session,
        hasApiKey: false,
        apiKeyPrefix: "",
      };
      await setStoredAuthSession(updated);
      onSessionChange(updated);
      toast.success("个人 API Key 已停用");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "停用 API Key 失败");
    } finally {
      setIsRevokingApiKey(false);
    }
  };

  return (
    <div className="space-y-5">
      <Card className="rounded-2xl border-border bg-card shadow-sm">
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <User className="size-5 text-muted-foreground" />
              <CardTitle className="text-base font-semibold">我的账号</CardTitle>
            </div>
            <Badge variant={session.isSuperAdmin ? "default" : session.role === "admin" ? "secondary" : "outline"} className="rounded-md">
              {roleLabel}
            </Badge>
          </div>
          <CardDescription className="text-xs text-muted-foreground">
            {session.username ? `登录用户名：@${session.username}。` : ""}修改显示名称后立即生效。
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleNameSubmit} className="max-w-md space-y-3">
            {session.username ? (
              <div className="space-y-1.5">
                <Label className="text-xs font-medium text-muted-foreground">用户名</Label>
                <Input value={session.username} disabled className="h-10 rounded-xl bg-muted/50 font-mono" />
              </div>
            ) : null}
            <div className="space-y-1.5">
              <Label htmlFor="self-display-name" className="text-xs font-medium text-foreground">显示名称</Label>
              <Input
                id="self-display-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="请输入显示名称"
                className="h-10 rounded-xl"
              />
            </div>
            <Button
              type="submit"
              disabled={isSavingName}
              className="rounded-xl bg-primary text-primary-foreground hover:bg-primary/90"
            >
              {isSavingName ? <LoaderCircle className="mr-1.5 size-4 animate-spin" /> : null}
              保存名称
            </Button>
          </form>
        </CardContent>
      </Card>

      <Card className="rounded-2xl border-border bg-card shadow-sm">
        <CardHeader>
          <div className="flex items-center gap-2">
            <Lock className="size-5 text-amber-500" />
            <CardTitle className="text-base font-semibold">{isPasswordMode ? "修改登录密码" : "修改个人密钥"}</CardTitle>
          </div>
          <CardDescription className="text-xs text-muted-foreground">
            {isPasswordMode
              ? "修改密码后当前浏览器保持登录，其他设备的会话将自动失效。"
              : "当前为旧版密钥账号；修改密钥后会自动使用新密钥。"}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSecretSubmit} className="max-w-md space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="self-old-secret" className="text-xs font-medium text-foreground">
                {isPasswordMode ? "当前密码" : "当前密钥"}
              </Label>
              <Input
                id="self-old-secret"
                type="password"
                value={oldSecret}
                onChange={(event) => setOldSecret(event.target.value)}
                placeholder={isPasswordMode ? "请输入当前登录密码" : "请输入当前使用的密钥"}
                autoComplete="current-password"
                className="h-10 rounded-xl"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="self-new-secret" className="text-xs font-medium text-foreground">
                {isPasswordMode ? "新密码" : "新密钥"}
              </Label>
              <Input
                id="self-new-secret"
                type="password"
                value={newSecret}
                onChange={(event) => setNewSecret(event.target.value)}
                placeholder={isPasswordMode ? "请输入新密码" : "至少 6 位新密钥"}
                autoComplete="new-password"
                className="h-10 rounded-xl"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="self-confirm-secret" className="text-xs font-medium text-foreground">
                {isPasswordMode ? "确认新密码" : "确认新密钥"}
              </Label>
              <Input
                id="self-confirm-secret"
                type="password"
                value={confirmSecret}
                onChange={(event) => setConfirmSecret(event.target.value)}
                placeholder={isPasswordMode ? "请再次输入新密码" : "请再次输入新密钥"}
                autoComplete="new-password"
                className="h-10 rounded-xl"
              />
            </div>
            <Button
              type="submit"
              disabled={isSavingSecret}
              className="rounded-xl bg-primary text-primary-foreground hover:bg-primary/90"
            >
              {isSavingSecret ? <LoaderCircle className="mr-1.5 size-4 animate-spin" /> : null}
              {isPasswordMode ? "更新密码" : "确认修改"}
            </Button>
          </form>
        </CardContent>
      </Card>

      <Card className="rounded-2xl border-border bg-card shadow-sm">
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <KeyRound className="size-5 text-primary" />
                <CardTitle className="text-base font-semibold">个人 API Key（外部客户端接入）</CardTitle>
              </div>
              <CardDescription className="text-xs text-muted-foreground">
                用于第三方 OpenAI 兼容客户端调用本站 <code className="font-mono">/v1/*</code> 接口；与网页登录密码相互独立，可随时自助生成或重置。
              </CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                className="h-9 rounded-xl"
                onClick={() => void handleRotateApiKey()}
                disabled={isRotatingApiKey || isRevokingApiKey}
              >
                {isRotatingApiKey ? <LoaderCircle className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
                {session.hasApiKey ? "重置 API Key" : "生成 API Key"}
              </Button>
              {session.hasApiKey && session.hasPassword ? (
                <Button
                  type="button"
                  variant="outline"
                  className="h-9 rounded-xl border-rose-200 text-rose-600 hover:bg-rose-50 hover:text-rose-700 dark:border-rose-900/60 dark:text-rose-400 dark:hover:bg-rose-950/40"
                  onClick={() => void handleRevokeApiKey()}
                  disabled={isRotatingApiKey || isRevokingApiKey}
                >
                  {isRevokingApiKey ? <LoaderCircle className="size-4 animate-spin" /> : <Trash2 className="size-4" />}
                  停用
                </Button>
              ) : null}
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          {revealedApiKey ? (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/90 px-4 py-3 text-sm text-emerald-950 dark:border-emerald-900/70 dark:bg-emerald-950/35 dark:text-emerald-100">
              <div className="text-xs font-medium">新 API Key 仅本次完整展示，请立即复制保存：</div>
              <div className="mt-2.5 flex flex-col gap-2.5 rounded-lg border border-emerald-200/80 bg-white/85 p-2.5 sm:flex-row sm:items-center sm:justify-between dark:border-emerald-900/70 dark:bg-black/30">
                <code className="break-all font-mono text-xs">{revealedApiKey}</code>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-8 shrink-0 rounded-lg border-emerald-200 bg-white text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200"
                  onClick={() => void copyToClipboard(revealedApiKey, "revealed-api-key")}
                >
                  {copiedField === "revealed-api-key" ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                  复制密钥
                </Button>
              </div>
            </div>
          ) : null}

          <div className="grid gap-3 md:grid-cols-2">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs font-medium text-muted-foreground">
                <span>Base URL</span>
                <button
                  type="button"
                  onClick={() => void copyToClipboard(baseUrl, "base-url")}
                  className="flex items-center gap-1 text-[11px] hover:text-foreground"
                >
                  {copiedField === "base-url" ? <Check className="size-3 text-emerald-500" /> : <Copy className="size-3" />}
                  复制地址
                </button>
              </div>
              <div className="rounded-xl border border-border bg-muted/40 px-3 py-2 font-mono text-xs text-foreground break-all">
                {baseUrl}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs font-medium text-muted-foreground">
                <span>当前 API Key 状态</span>
                <Badge variant={session.hasApiKey ? "success" : "secondary"} className="h-5 rounded-md px-1.5 text-[11px]">
                  {session.hasApiKey ? "已启用" : "未生成"}
                </Badge>
              </div>
              <div className="truncate rounded-xl border border-border bg-muted/40 px-3 py-2 font-mono text-xs text-foreground">
                {session.hasApiKey ? (session.apiKeyPrefix || "已配置（服务端仅存哈希）") : "点击上方「生成 API Key」创建"}
              </div>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
