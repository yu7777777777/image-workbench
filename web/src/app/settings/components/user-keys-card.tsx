"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Ban,
  CheckCircle2,
  Copy,
  Crown,
  LoaderCircle,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Shield,
  ShieldOff,
  Trash2,
  UserPlus,
  Users,
} from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  createUserAccount,
  deleteUserKey,
  fetchAuthSettings,
  fetchUserKeys,
  reviewUserRegistration,
  updateAuthSettings,
  updateUserKey,
  type AuthRole,
  type UserKey,
} from "@/lib/api";
import type { StoredAuthSession } from "@/store/auth";

type UserKeysCardProps = {
  session: StoredAuthSession;
};

type FilterTab = "all" | "pending" | "admin" | "user" | "disabled";

function formatDateTime(value?: string | null) {
  if (!value) {
    return "—";
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

export function UserKeysCard({ session }: UserKeysCardProps) {
  const didLoadRef = useRef(false);
  const [items, setItems] = useState<UserKey[]>([]);
  const [registrationEnabled, setRegistrationEnabled] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isTogglingReg, setIsTogglingReg] = useState(false);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<FilterTab>("all");

  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [createUsername, setCreateUsername] = useState("");
  const [createPassword, setCreatePassword] = useState("");
  const [createName, setCreateName] = useState("");
  const [createRole, setCreateRole] = useState<AuthRole>("user");
  const [createGenerateKey, setCreateGenerateKey] = useState(false);
  const [isCreating, setIsCreating] = useState(false);

  const [pendingIds, setPendingIds] = useState<Set<string>>(() => new Set());
  const [revealedKey, setRevealedKey] = useState("");
  const [deletingItem, setDeletingItem] = useState<UserKey | null>(null);
  const [rejectingItem, setRejectingItem] = useState<UserKey | null>(null);
  const [editingItem, setEditingItem] = useState<UserKey | null>(null);
  const [editUsername, setEditUsername] = useState("");
  const [editName, setEditName] = useState("");
  const [editPassword, setEditPassword] = useState("");

  const load = async () => {
    setIsLoading(true);
    try {
      const [usersData, settingsData] = await Promise.all([fetchUserKeys(), fetchAuthSettings()]);
      setItems(usersData.items);
      setRegistrationEnabled(Boolean(settingsData.registration_enabled));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "加载账号列表失败");
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (didLoadRef.current) {
      return;
    }
    didLoadRef.current = true;
    void load();
  }, []);

  const pendingCount = items.filter((item) => item.review_status === "pending").length;
  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((item) => {
      if (filter === "admin" && item.role !== "admin") return false;
      if (filter === "user" && item.role !== "user") return false;
      if (filter === "pending" && item.review_status !== "pending") return false;
      if (filter === "disabled" && (item.enabled || item.review_status === "pending" || item.review_status === "rejected")) {
        return false;
      }
      if (!q) return true;
      const haystack = `${item.username || ""} ${item.name || ""}`.toLowerCase();
      return haystack.includes(q);
    });
  }, [items, search, filter]);

  const setItemPending = (id: string, isPending: boolean) => {
    setPendingIds((current) => {
      const next = new Set(current);
      if (isPending) {
        next.add(id);
      } else {
        next.delete(id);
      }
      return next;
    });
  };

  const canManageItem = (item: UserKey) => {
    if (item.is_super_admin) return false;
    if (session.isSuperAdmin) return true;
    return item.role !== "admin";
  };

  const handleToggleRegistration = async () => {
    if (!session.isSuperAdmin || isTogglingReg) return;
    setIsTogglingReg(true);
    try {
      const next = !registrationEnabled;
      const res = await updateAuthSettings(next);
      setRegistrationEnabled(Boolean(res.registration_enabled));
      toast.success(res.registration_enabled ? "已开放用户自主注册" : "已关闭用户注册");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "更新注册开关失败");
    } finally {
      setIsTogglingReg(false);
    }
  };

  const handleCreate = async () => {
    const normalizedUsername = createUsername.trim();
    if (!normalizedUsername) {
      toast.error("请输入用户名");
      return;
    }
    if (!createPassword) {
      toast.error("请输入初始密码");
      return;
    }
    setIsCreating(true);
    try {
      const data = await createUserAccount({
        username: normalizedUsername,
        password: createPassword,
        name: createName.trim(),
        role: session.isSuperAdmin ? createRole : "user",
        generate_api_key: createGenerateKey,
      });
      setItems(data.items);
      if (data.key) {
        setRevealedKey(data.key);
      }
      setCreateUsername("");
      setCreatePassword("");
      setCreateName("");
      setCreateRole("user");
      setCreateGenerateKey(false);
      setIsCreateOpen(false);
      toast.success("账号已创建");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "创建账号失败");
    } finally {
      setIsCreating(false);
    }
  };

  const handleToggleEnabled = async (item: UserKey) => {
    setItemPending(item.id, true);
    try {
      const data = await updateUserKey(item.id, { enabled: !item.enabled });
      setItems(data.items);
      toast.success(item.enabled ? "账号已禁用并下线" : "账号已启用");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "更新账号状态失败");
    } finally {
      setItemPending(item.id, false);
    }
  };

  const handleToggleAdminRole = async (item: UserKey) => {
    if (!session.isSuperAdmin || item.is_super_admin) return;
    const nextRole: AuthRole = item.role === "admin" ? "user" : "admin";
    setItemPending(item.id, true);
    try {
      const data = await updateUserKey(item.id, { role: nextRole });
      setItems(data.items);
      toast.success(nextRole === "admin" ? `已将「${item.name}」设为管理员` : `已撤销「${item.name}」的管理员权限`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "修改角色失败");
    } finally {
      setItemPending(item.id, false);
    }
  };

  const handleReview = async (item: UserKey, decision: "approved" | "rejected") => {
    if (pendingIds.has(item.id)) return;
    setItemPending(item.id, true);
    try {
      const { item: reviewed } = await reviewUserRegistration(item.id, decision);
      setItems((current) => current.map((entry) => (entry.id === reviewed.id ? reviewed : entry)));
      if (decision === "rejected") setRejectingItem(null);
      toast.success(decision === "approved" ? "已通过审核，申请人现在可以登录" : "已拒绝注册申请");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "审核失败，请重试");
    } finally {
      setItemPending(item.id, false);
    }
  };

  const handleDelete = async () => {
    if (!deletingItem) return;
    const item = deletingItem;
    setItemPending(item.id, true);
    try {
      const data = await deleteUserKey(item.id);
      setItems(data.items);
      setDeletingItem(null);
      toast.success("账号已删除");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "删除账号失败");
    } finally {
      setItemPending(item.id, false);
    }
  };

  const openEditDialog = (item: UserKey) => {
    setEditingItem(item);
    setEditUsername(item.username || "");
    setEditName(item.name || "");
    setEditPassword("");
  };

  const handleEdit = async () => {
    if (!editingItem) return;
    const item = editingItem;
    const trimmedUsername = editUsername.trim();
    const trimmedName = editName.trim();
    const updates: { username?: string; name?: string; password?: string } = {};

    if (trimmedUsername && trimmedUsername !== (item.username || "")) {
      updates.username = trimmedUsername;
    }
    if (trimmedName && trimmedName !== item.name) {
      updates.name = trimmedName;
    }
    if (editPassword) {
      updates.password = editPassword;
    }

    if (Object.keys(updates).length === 0) {
      setEditingItem(null);
      return;
    }

    setItemPending(item.id, true);
    try {
      const data = await updateUserKey(item.id, updates);
      setItems(data.items);
      setEditingItem(null);
      setEditPassword("");
      toast.success(updates.password ? "账号信息已更新，新密码立即生效" : "账号信息已更新");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "更新账号失败");
    } finally {
      setItemPending(item.id, false);
    }
  };

  const handleCopy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success("已复制到剪贴板");
    } catch {
      toast.error("复制失败，请手动复制");
    }
  };

  return (
    <>
      <div className="space-y-5">
        {/* 注册开关控制卡 */}
        <Card className="rounded-2xl border-border bg-card shadow-sm">
          <CardContent className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-3">
              <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
                <UserPlus className="size-5" />
              </div>
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-base font-semibold tracking-tight text-foreground">开放用户注册</h2>
                  <Badge variant={registrationEnabled ? "success" : "secondary"} className="rounded-md">
                    {registrationEnabled ? "已开放" : "已关闭"}
                  </Badge>
                </div>
                <p className="text-xs leading-5 text-muted-foreground">
                  {registrationEnabled
                    ? "访客可在登录页提交注册申请，管理员审核通过后即可登录。"
                    : "访客暂时无法提交新申请，已有申请仍可审核。"}
                </p>
              </div>
            </div>

            {session.isSuperAdmin ? (
              <Button
                type="button"
                variant={registrationEnabled ? "outline" : "default"}
                className="h-9 shrink-0 rounded-xl px-4"
                onClick={() => void handleToggleRegistration()}
                disabled={isTogglingReg || isLoading}
              >
                {isTogglingReg ? <LoaderCircle className="size-4 animate-spin" /> : null}
                {registrationEnabled ? "关闭注册" : "开放注册"}
              </Button>
            ) : (
              <span className="text-xs text-muted-foreground">仅超级管理员可修改</span>
            )}
          </CardContent>
        </Card>

        {/* 账号管理主列表 */}
        <Card className="rounded-2xl border-border bg-card shadow-sm">
          <CardContent className="space-y-5 p-6">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
              <div className="flex items-center gap-3">
                <div className="flex size-10 items-center justify-center rounded-xl bg-muted">
                  <Users className="size-5 text-muted-foreground" />
                </div>
                <div>
                  <h2 className="text-lg font-semibold tracking-tight text-foreground">系统账号列表</h2>
                  <p className="text-sm text-muted-foreground">
                    {session.isSuperAdmin
                      ? "管理全站账号、重置密码，并可将指定账号设为管理员。"
                      : "创建与管理普通用户账号、启用/禁用账号或重置密码。"}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  className="h-9 rounded-xl"
                  onClick={() => void load()}
                  disabled={isLoading || pendingIds.size > 0}
                >
                  <RefreshCw className="size-4" />
                  刷新列表
                </Button>
                <Button
                  className="h-9 rounded-xl bg-primary px-4 text-primary-foreground hover:bg-primary/90"
                  onClick={() => setIsCreateOpen(true)}
                >
                  <Plus className="size-4" />
                  创建账号
                </Button>
              </div>
            </div>

            {revealedKey ? (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-4 text-sm text-emerald-950 dark:border-emerald-900/70 dark:bg-emerald-950/35 dark:text-emerald-100">
                <div className="font-medium">新生成的 API Key 仅展示一次，请立即保存：</div>
                <div className="mt-3 flex flex-col gap-3 rounded-lg border border-emerald-200 bg-white/85 p-3 md:flex-row md:items-center md:justify-between dark:border-emerald-900/70 dark:bg-black/30">
                  <code className="break-all font-mono text-[13px]">{revealedKey}</code>
                  <Button
                    type="button"
                    variant="outline"
                    className="h-9 rounded-xl border-emerald-200 bg-white px-4 text-emerald-700"
                    onClick={() => void handleCopy(revealedKey)}
                  >
                    <Copy className="size-4" />
                    复制
                  </Button>
                </div>
              </div>
            ) : null}

            {/* 搜索与筛选 */}
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="relative max-w-xs flex-1">
                <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="搜索用户名或显示名称…"
                  className="h-9 rounded-xl pl-9 text-sm"
                />
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {([
                  ["all", "全部"],
                  ["pending", pendingCount ? `待审核 (${pendingCount})` : "待审核"],
                  ["admin", "管理员"],
                  ["user", "普通用户"],
                  ["disabled", "已禁用"],
                ] as const).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={filter === value}
                    onClick={() => setFilter(value)}
                    className={`h-8 rounded-lg px-3 text-xs font-medium transition-colors ${
                      filter === value
                        ? "bg-primary text-primary-foreground"
                        : "bg-muted/70 text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {isLoading ? (
              <div className="flex items-center justify-center py-10">
                <LoaderCircle className="size-5 animate-spin text-muted-foreground" />
              </div>
            ) : filteredItems.length === 0 ? (
              <div className="rounded-xl bg-muted/40 px-6 py-10 text-center text-sm text-muted-foreground">
                {filter === "pending" && !search.trim()
                  ? "暂无待审核的注册申请。"
                  : items.length === 0
                    ? "暂无账号记录，点击「创建账号」即可新增。"
                    : "没有匹配的账号。"}
              </div>
            ) : (
              <div className="space-y-3">
                {filteredItems.map((item) => {
                  const isPending = isLoading || pendingIds.has(item.id);
                  const isAwaitingReview = item.review_status === "pending";
                  const isRejected = item.review_status === "rejected";
                  const manageable = canManageItem(item);
                  const isSelf = item.id === session.subjectId;
                  return (
                    <div
                      key={item.id}
                      className="flex flex-col gap-3 rounded-xl border border-border bg-background/60 px-4 py-4 md:flex-row md:items-center md:justify-between"
                    >
                      <div className="min-w-0 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="truncate text-sm font-semibold text-foreground">{item.name}</span>
                          {item.username ? (
                            <span className="min-w-0 break-all font-mono text-xs text-muted-foreground">@{item.username}</span>
                          ) : (
                            <Badge variant="outline" className="rounded-md text-[11px] text-amber-600 border-amber-300">
                              旧密钥账号（未设密码）
                            </Badge>
                          )}
                          {item.is_super_admin ? (
                            <Badge className="gap-1 rounded-md bg-primary text-primary-foreground">
                              <Crown className="size-3" />
                              超级管理员
                            </Badge>
                          ) : item.role === "admin" ? (
                            <Badge variant="secondary" className="gap-1 rounded-md">
                              <Shield className="size-3" />
                              管理员
                            </Badge>
                          ) : (
                            <Badge variant="outline" className="rounded-md">
                              普通用户
                            </Badge>
                          )}
                          {isAwaitingReview ? (
                            <Badge variant="secondary" className="rounded-md text-amber-700 dark:text-amber-300">
                              待审核
                            </Badge>
                          ) : !item.enabled ? (
                            <Badge variant="secondary" className="rounded-md text-rose-600 dark:text-rose-400">
                              {isRejected ? "审核未通过" : "已禁用"}
                            </Badge>
                          ) : null}
                          {isSelf ? (
                            <Badge variant="outline" className="rounded-md text-[11px]">
                              当前登录
                            </Badge>
                          ) : null}
                        </div>
                        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                          <span>{isAwaitingReview || isRejected ? "申请于" : "创建"} {formatDateTime(item.created_at)}</span>
                          {!isAwaitingReview && !isRejected ? (
                            <>
                              <span>最近登录 {formatDateTime(item.last_login_at)}</span>
                              <span>API Key：{item.has_api_key ? (item.api_key_prefix || "已配置") : "未生成"}</span>
                            </>
                          ) : null}
                        </div>
                      </div>

                      {manageable && isAwaitingReview ? (
                        <div className="flex flex-wrap items-center gap-2">
                          <Button
                            type="button"
                            size="sm"
                            className="h-8 rounded-lg px-3"
                            onClick={() => void handleReview(item, "approved")}
                            disabled={isPending}
                          >
                            {isPending ? <LoaderCircle className="size-3.5 animate-spin" /> : <CheckCircle2 className="size-3.5" />}
                            通过审核
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-8 rounded-lg px-3"
                            onClick={() => setRejectingItem(item)}
                            disabled={isPending}
                          >
                            拒绝
                          </Button>
                        </div>
                      ) : manageable ? (
                        <div className="flex flex-wrap items-center gap-2">
                          {!isRejected ? (
                            <>
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                className="h-8 rounded-lg px-3"
                                onClick={() => openEditDialog(item)}
                                disabled={isPending}
                              >
                                {isPending ? <LoaderCircle className="size-3.5 animate-spin" /> : <Pencil className="size-3.5" />}
                                编辑 / 改密
                              </Button>
                              {session.isSuperAdmin ? (
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  className="h-8 rounded-lg px-3"
                                  onClick={() => void handleToggleAdminRole(item)}
                                  disabled={isPending}
                                >
                                  {item.role === "admin" ? (
                                    <>
                                      <ShieldOff className="size-3.5" />
                                      撤销管理员
                                    </>
                                  ) : (
                                    <>
                                      <Shield className="size-3.5" />
                                      设为管理员
                                    </>
                                  )}
                                </Button>
                              ) : null}
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                className="h-8 rounded-lg px-3"
                                onClick={() => void handleToggleEnabled(item)}
                                disabled={isPending || isSelf}
                              >
                                {item.enabled ? (
                                  <>
                                    <Ban className="size-3.5" />
                                    禁用
                                  </>
                                ) : (
                                  <>
                                    <CheckCircle2 className="size-3.5" />
                                    启用
                                  </>
                                )}
                              </Button>
                            </>
                          ) : null}
                          {!isSelf ? (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-8 rounded-lg border-rose-200 px-3 text-rose-600 hover:bg-rose-50 hover:text-rose-700 dark:border-rose-900/60 dark:text-rose-400 dark:hover:bg-rose-950/40"
                              onClick={() => setDeletingItem(item)}
                              disabled={isPending}
                            >
                              <Trash2 className="size-3.5" />
                              删除
                            </Button>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* 创建账号弹窗 */}
      <Dialog open={isCreateOpen} onOpenChange={setIsCreateOpen}>
        <DialogContent className="rounded-2xl p-6 sm:max-w-md">
          <DialogHeader className="gap-2">
            <DialogTitle>创建新账号</DialogTitle>
            <DialogDescription className="text-sm leading-6">
              填写登录用户名与初始密码即可创建账号，用户登录后可在设置页自行修改密码和生成个人 API Key。
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3.5">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground">用户名</label>
              <Input
                value={createUsername}
                onChange={(event) => setCreateUsername(event.target.value)}
                placeholder="请输入用户名"
                className="h-10 rounded-xl"
                autoComplete="off"
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground">初始密码</label>
              <Input
                type="password"
                value={createPassword}
                onChange={(event) => setCreatePassword(event.target.value)}
                placeholder="请输入初始密码"
                className="h-10 rounded-xl"
                autoComplete="new-password"
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground">显示名称（可选）</label>
              <Input
                value={createName}
                onChange={(event) => setCreateName(event.target.value)}
                placeholder="留空则默认使用用户名"
                className="h-10 rounded-xl"
              />
            </div>
            {session.isSuperAdmin ? (
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-foreground">账号角色</label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setCreateRole("user")}
                    className={`h-9 rounded-xl border text-xs font-medium transition-colors ${
                      createRole === "user"
                        ? "border-primary bg-primary/10 text-primary"
                        : "border-border text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    普通用户
                  </button>
                  <button
                    type="button"
                    onClick={() => setCreateRole("admin")}
                    className={`h-9 rounded-xl border text-xs font-medium transition-colors ${
                      createRole === "admin"
                        ? "border-primary bg-primary/10 text-primary"
                        : "border-border text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    管理员
                  </button>
                </div>
              </div>
            ) : null}
            <label className="flex cursor-pointer items-center gap-2 pt-1 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={createGenerateKey}
                onChange={(event) => setCreateGenerateKey(event.target.checked)}
                className="size-4 rounded border-border accent-primary"
              />
              创建同时生成一条外部调用 API Key
            </label>
          </div>
          <DialogFooter>
            <Button type="button" variant="secondary" className="h-9 rounded-xl px-4" onClick={() => setIsCreateOpen(false)} disabled={isCreating}>
              取消
            </Button>
            <Button type="button" className="h-9 rounded-xl bg-primary px-4 text-primary-foreground hover:bg-primary/90" onClick={() => void handleCreate()} disabled={isCreating}>
              {isCreating ? <LoaderCircle className="size-4 animate-spin" /> : <Plus className="size-4" />}
              创建账号
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(rejectingItem)} onOpenChange={(open) => {
        if (!open && rejectingItem && !pendingIds.has(rejectingItem.id)) setRejectingItem(null);
      }}>
        <DialogContent className="rounded-2xl p-6 sm:max-w-md">
          <DialogHeader className="gap-2">
            <DialogTitle>拒绝注册申请</DialogTitle>
            <DialogDescription className="break-words text-sm leading-6">
              确认拒绝「{rejectingItem?.username}」的注册申请？申请人登录时会看到审核未通过的提示。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              onClick={() => setRejectingItem(null)}
              disabled={rejectingItem ? pendingIds.has(rejectingItem.id) : false}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={() => rejectingItem && void handleReview(rejectingItem, "rejected")}
              disabled={!rejectingItem || pendingIds.has(rejectingItem.id)}
            >
              确认拒绝
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 删除账号确认弹窗 */}
      <Dialog open={Boolean(deletingItem)} onOpenChange={(open) => (!open ? setDeletingItem(null) : null)}>
        <DialogContent className="rounded-2xl p-6 sm:max-w-md">
          <DialogHeader className="gap-2">
            <DialogTitle>删除账号</DialogTitle>
            <DialogDescription className="text-sm leading-6">
              确认删除账号「{deletingItem?.name}」{deletingItem?.username ? `（@${deletingItem.username}）` : ""}吗？删除后该账号的登录会话与个人 API Key 将立即失效。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              className="h-9 rounded-xl px-4"
              onClick={() => setDeletingItem(null)}
              disabled={deletingItem ? pendingIds.has(deletingItem.id) : false}
            >
              取消
            </Button>
            <Button
              type="button"
              className="h-9 rounded-xl bg-rose-600 px-4 text-white hover:bg-rose-700"
              onClick={() => void handleDelete()}
              disabled={deletingItem ? pendingIds.has(deletingItem.id) : false}
            >
              {deletingItem && pendingIds.has(deletingItem.id) ? <LoaderCircle className="size-4 animate-spin" /> : <Trash2 className="size-4" />}
              确认删除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 编辑 / 重置密码弹窗 */}
      <Dialog
        open={Boolean(editingItem)}
        onOpenChange={(open) => {
          if (!open) {
            setEditingItem(null);
            setEditPassword("");
          }
        }}
      >
        <DialogContent className="rounded-2xl p-6 sm:max-w-md">
          <DialogHeader className="gap-2">
            <DialogTitle>编辑账号与重置密码</DialogTitle>
            <DialogDescription className="text-sm leading-6">
              可修改显示名称、补设/修改用户名，或直接重置登录密码（留空则保持原密码不变）。
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3.5">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground">用户名</label>
              <Input
                value={editUsername}
                onChange={(event) => setEditUsername(event.target.value)}
                placeholder="请输入用户名"
                className="h-10 rounded-xl font-mono"
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground">显示名称</label>
              <Input
                value={editName}
                onChange={(event) => setEditName(event.target.value)}
                placeholder="例如：设计同学 A"
                className="h-10 rounded-xl"
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground">重置登录密码（可选）</label>
              <Input
                type="password"
                value={editPassword}
                onChange={(event) => setEditPassword(event.target.value)}
                placeholder="留空不修改；填写新密码"
                className="h-10 rounded-xl"
                autoComplete="new-password"
              />
              <p className="text-xs leading-5 text-muted-foreground">
                重置密码后该账号当前所有已登录设备会立即下线，需使用新密码重新登录。
              </p>
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              className="h-9 rounded-xl px-4"
              onClick={() => {
                setEditingItem(null);
                setEditPassword("");
              }}
              disabled={editingItem ? pendingIds.has(editingItem.id) : false}
            >
              取消
            </Button>
            <Button
              type="button"
              className="h-9 rounded-xl bg-primary px-4 text-primary-foreground hover:bg-primary/90"
              onClick={() => void handleEdit()}
              disabled={editingItem ? pendingIds.has(editingItem.id) : false}
            >
              {editingItem && pendingIds.has(editingItem.id) ? <LoaderCircle className="size-4 animate-spin" /> : <Pencil className="size-4" />}
              保存
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
