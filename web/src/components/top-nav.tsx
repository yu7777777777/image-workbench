"use client";

import Link from "next/link";
import { Suspense, useEffect, useId, useState, type ReactNode } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  ArrowRight01Icon,
  BookOpen01Icon,
  BubbleChatIcon,
  Clock01Icon,
  Copy01Icon,
  DashboardSquare01Icon,
  Key01Icon,
  Layers01Icon,
  Logout01Icon,
  Megaphone01Icon,
  Menu01Icon,
  PieChartIcon,
  RefreshIcon,
  Settings01Icon,
  SidebarLeftIcon,
  SparklesIcon,
  Tick01Icon,
  UnfoldMoreIcon,
  UserIcon,
} from "@hugeicons/core-free-icons";
import type { IconSvgElement } from "@hugeicons/react";
import { LoaderCircle } from "lucide-react";

import { adminSettingsSections, memberSettingsSections } from "@/app/settings/sections";
import { FishLogo } from "@/components/fish-logo";
import { AnnouncementEditorDialog, SiteAnnouncementControl } from "@/components/site-announcement";
import { ThemeToggle } from "@/components/theme-toggle";
import { VersionReleaseDialog } from "@/components/version-release-dialog";
import { AppIcon } from "@/components/ui/app-icon";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import webConfig from "@/constants/common-env";
import { fetchThirdPartyApps, logoutSession, rotateSelfApiKey, updateSelfProfile, type ThirdPartyAppsSettings } from "@/lib/api";
import { getValidatedAuthSession } from "@/lib/auth-session";
import { clearStoredAuthSession, getRoleLabel, getSessionOwner, setStoredAuthSession, type StoredAuthSession } from "@/store/auth";
import { toast } from "sonner";

type NavGroupId = "workspace" | "conversation" | "analytics" | "resources" | "operations" | "settings";

type NavItem = {
  href: string;
  label: string;
  role?: StoredAuthSession["role"];
};

type NavGroup = {
  id: NavGroupId;
  label: string;
  icon: IconSvgElement;
  items: NavItem[];
};

const navigationGroups: NavGroup[] = [
  {
    id: "workspace",
    label: "创作工作台",
    icon: DashboardSquare01Icon,
    items: [
      { href: "/image?mode=gallery", label: "画廊" },
      { href: "/image?mode=agent", label: "Agent" },
      { href: "/image?mode=canvas", label: "画布" },
    ],
  },
  {
    id: "conversation",
    label: "对话",
    icon: BubbleChatIcon,
    items: [{ href: "/chat", label: "独立对话" }],
  },
  {
    id: "analytics",
    label: "数据分析",
    icon: PieChartIcon,
    items: [
      { href: "/analytics", label: "总览", role: "admin" },
      { href: "/analytics/models", label: "模型", role: "admin" },
      { href: "/analytics/members", label: "成员", role: "admin" },
      { href: "/analytics/accounts", label: "账号分析", role: "admin" },
      { href: "/analytics/me", label: "我的统计", role: "user" },
    ],
  },
  {
    id: "resources",
    label: "资源管理",
    icon: Layers01Icon,
    items: [
      { href: "/creative?kind=prompt", label: "生图提示词" },
      { href: "/creative?kind=asset", label: "视觉资产" },
      { href: "/creative?kind=skill", label: "Agent 预设" },
      { href: "/knowledge", label: "知识库", role: "admin" },
      { href: "/accounts", label: "号池管理", role: "admin" },
      { href: "/image-manager", label: "图片管理", role: "admin" },
    ],
  },
  {
    id: "operations",
    label: "使用记录",
    icon: Clock01Icon,
    items: [{ href: "/logs", label: "调用日志", role: "admin" }],
  },
  {
    id: "settings",
    label: "系统设置",
    icon: Settings01Icon,
    items: [
      ...adminSettingsSections.map(({ value, title }): NavItem => ({
        href: `/settings?section=${value}`,
        label: title,
        role: "admin",
      })),
      { href: "/debug", label: "调试", role: "admin" },
      ...memberSettingsSections.map(({ value, title }): NavItem => ({
        href: `/settings?section=${value}`,
        label: title,
        role: "user",
      })),
    ],
  },
];

const sidebarPreferenceKey = "image-workbench-collapsed-navigation";
const groupPreferenceKey = "image-workbench-open-navigation-group";
type GroupSelection = { context: NavGroupId; open: NavGroupId | null };

function WorkspaceNavigation({
  groups,
  openGroup,
  activeGroup,
  onToggle,
  isItemActive,
  onCanvasOpen,
  onNavigate,
}: {
  groups: NavGroup[];
  openGroup: NavGroupId | null;
  activeGroup: NavGroupId;
  onToggle: (group: NavGroupId) => void;
  isItemActive: (href: string) => boolean;
  onCanvasOpen?: () => void;
  onNavigate?: () => void;
}) {
  const id = useId();

  return (
    <nav aria-label="工作台导航" className="workspace-nav-groups">
      {groups.map(({ id: group, label, icon: GroupIcon, items }) => {
        const groupId = `${id}-${group}`;
        const expanded = openGroup === group;
        return (
          <div key={group}>
            <button
              type="button"
              aria-expanded={expanded}
              aria-controls={groupId}
              data-active={!expanded && group === activeGroup ? "true" : undefined}
              className="workspace-nav-group-toggle"
              onClick={() => onToggle(group)}
            >
              <AppIcon icon={GroupIcon} className="workspace-nav-icon size-[18px]" />
              <span className="truncate">{label}</span>
              <AppIcon icon={ArrowRight01Icon} className="workspace-nav-chevron size-3.5" />
            </button>
            <ul className="workspace-nav-items" id={groupId} hidden={!expanded}>
              {items.map(({ href, label: itemLabel }) => (
                <li key={href}>
                  <Link
                    href={href}
                    onNavigate={onNavigate}
                    aria-current={isItemActive(href) ? "page" : undefined}
                    className="workspace-nav-link"
                  >
                    <span aria-hidden="true" className="workspace-nav-dot" />
                    <span className="truncate">{itemLabel}</span>
                  </Link>
                </li>
              ))}
              {group === "workspace" && onCanvasOpen ? (
                <li>
                  <button type="button" className="workspace-nav-link" onClick={onCanvasOpen}>
                    <span aria-hidden="true" className="workspace-nav-dot" />
                    <span className="truncate">无限画布</span>
                  </button>
                </li>
              ) : null}
            </ul>
          </div>
        );
      })}
    </nav>
  );
}

function buildThirdPartyHref(appUrl: string, baseUrl: string, apiKey: string) {
  const url = appUrl.trim();
  try {
    const target = new URL(url);
    target.searchParams.set("apiKey", apiKey);
    target.searchParams.set("baseUrl", baseUrl);
    return target.toString();
  } catch {
    return `${url}${url.includes("?") ? "&" : "?"}apiKey=${encodeURIComponent(apiKey)}&baseUrl=${encodeURIComponent(baseUrl)}`;
  }
}

function TopNavInner({ children }: { children?: ReactNode }) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const route = pathname?.replace(/\/$/, "");
  const router = useRouter();
  const [session, setSession] = useState<StoredAuthSession | null | undefined>(undefined);
  const [thirdPartyApps, setThirdPartyApps] = useState<ThirdPartyAppsSettings | null>(null);
  const [isCanvasDialogOpen, setIsCanvasDialogOpen] = useState(false);
  const [isPopoverOpen, setIsPopoverOpen] = useState(false);
  const [isKeyDialogOpen, setIsKeyDialogOpen] = useState(false);
  const [isApiDocsDialogOpen, setIsApiDocsDialogOpen] = useState(false);
  const [isAnnouncementDialogOpen, setIsAnnouncementDialogOpen] = useState(false);
  const [isNavDrawerOpen, setIsNavDrawerOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [groupSelection, setGroupSelection] = useState<GroupSelection>();
  const sidebarBodyId = useId();

  useEffect(() => {
    try {
      const collapsed = localStorage.getItem(sidebarPreferenceKey)?.split(",") ?? [];
      setSidebarCollapsed(collapsed.includes("sidebar"));
      const [savedContext, savedOpen] = localStorage.getItem(groupPreferenceKey)?.split(":") ?? [];
      const context = navigationGroups.find(({ id }) => id === savedContext)?.id;
      const open = navigationGroups.find(({ id }) => id === savedOpen)?.id;
      if (context && (open || savedOpen === "")) setGroupSelection({ context, open: open ?? null });
    } catch {
      // 当前浏览器阻止存储时，仍可在本页手动折叠。
    }
  }, []);

  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 768px)");
    const closeDrawerOnDesktop = (event: MediaQueryListEvent) => {
      if (event.matches) setIsNavDrawerOpen(false);
    };
    desktop.addEventListener("change", closeDrawerOnDesktop);
    return () => desktop.removeEventListener("change", closeDrawerOnDesktop);
  }, []);

  const toggleSidebar = () => {
    const next = !sidebarCollapsed;
    setSidebarCollapsed(next);
    try {
      localStorage.setItem(sidebarPreferenceKey, next ? "sidebar" : "");
    } catch {
      // 浏览器存储不可用时保持当前页面状态。
    }
  };

  const [oldPassword, setOldPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [isSubmittingPassword, setIsSubmittingPassword] = useState(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [generatedApiKey, setGeneratedApiKey] = useState("");
  const [isRotatingApiKey, setIsRotatingApiKey] = useState(false);

  useEffect(() => {
    let active = true;

    const load = async () => {
      if (route === "/login") {
        if (!active) {
          return;
        }
        setSession(null);
        return;
      }

      const storedSession = await getValidatedAuthSession();
      if (!active) {
        return;
      }
      setSession(storedSession);
    };

    void load();
    return () => {
      active = false;
    };
  }, [route]);

  useEffect(() => {
    if (!session) {
      setThirdPartyApps(null);
      return;
    }
    let active = true;
    const load = async () => {
      try {
        const data = await fetchThirdPartyApps();
        if (active) {
          setThirdPartyApps(data.third_party_apps);
        }
      } catch {
        if (active) {
          setThirdPartyApps(null);
        }
      }
    };
    const reload = () => void load();

    void load();
    window.addEventListener("third-party-apps-updated", reload);
    return () => {
      active = false;
      window.removeEventListener("third-party-apps-updated", reload);
    };
  }, [session]);

  const handleLogout = async () => {
    try {
      await logoutSession();
    } catch {
      // 忽略网络错误，始终清理本地会话。
    }
    await clearStoredAuthSession();
    router.replace("/login");
  };

  const copyToClipboard = async (text: string, field: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(field);
      toast.success("已复制到剪贴板");
      setTimeout(() => setCopiedField(null), 2000);
    } catch {
      toast.error("复制失败，请手动复制");
    }
  };

  const handleRotateDialogApiKey = async () => {
    if (!session || isRotatingApiKey) return;
    setIsRotatingApiKey(true);
    try {
      const res = await rotateSelfApiKey();
      setGeneratedApiKey(res.key);
      const updatedSession: StoredAuthSession = {
        ...session,
        hasApiKey: true,
        apiKeyPrefix: res.item.api_key_prefix || session.apiKeyPrefix,
      };
      await setStoredAuthSession(updatedSession);
      setSession(updatedSession);
      toast.success("个人 API Key 已生成，请立即复制保存");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "生成 API Key 失败");
    } finally {
      setIsRotatingApiKey(false);
    }
  };

  const handlePasswordChangeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!session) return;
    const isPasswordMode = session.hasPassword;
    if (!oldPassword) {
      toast.error(isPasswordMode ? "请输入当前密码" : "请输入当前旧密钥");
      return;
    }
    if (!newPassword) {
      toast.error(isPasswordMode ? "请输入新密码" : "请输入新密钥");
      return;
    }
    if (!isPasswordMode && newPassword.length < 6) {
      toast.error("新密钥长度至少 6 位");
      return;
    }
    if (newPassword !== confirmPassword) {
      toast.error(isPasswordMode ? "两次输入的新密码不一致" : "两次输入的新密钥不一致");
      return;
    }
    if (oldPassword === newPassword) {
      toast.error(isPasswordMode ? "新密码不能与当前密码相同" : "新密钥不能与旧密钥相同");
      return;
    }

    setIsSubmittingPassword(true);
    try {
      if (isPasswordMode) {
        await updateSelfProfile({
          old_password: oldPassword,
          new_password: newPassword,
        });
        toast.success("密码修改成功，其他设备已自动下线");
      } else {
        const res = await updateSelfProfile({
          old_key: oldPassword.trim(),
          new_key: newPassword.trim(),
        });
        if (res.success) {
          const nextKey = res.new_key || newPassword.trim();
          const updatedSession: StoredAuthSession = { ...session, key: nextKey };
          await setStoredAuthSession(updatedSession);
          setSession(updatedSession);
          toast.success("密钥修改成功，已自动生效！");
        }
      }
      setIsKeyDialogOpen(false);
      setOldPassword("");
      setNewPassword("");
      setConfirmPassword("");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : (isPasswordMode ? "修改密码失败" : "修改密钥失败"));
    } finally {
      setIsSubmittingPassword(false);
    }
  };

  if (route === "/login" || !session) {
    return (
      <div className="app-shell-inner flex min-h-screen w-full flex-col pt-[env(safe-area-inset-top)] sm:pt-0">
        {children}
      </div>
    );
  }

  const roleLabel = getRoleLabel(session);
  const displayName = session.name.trim() || session.username || roleLabel;
  const baseUrl = webConfig.apiUrl.replace(/\/$/, "") || window.location.origin;
  const canvas = thirdPartyApps?.infinite_canvas;
  const canvasHref = canvas?.enabled && canvas.url.trim() ? buildThirdPartyHref(canvas.url, baseUrl, session.key) : "";
  const canvasDisplayHref = canvasHref ? decodeURIComponent(canvasHref) : "";

  const handleCanvasOpen = () => {
    if (!canvasHref) {
      return;
    }
    setIsCanvasDialogOpen(true);
  };

  const confirmCanvasOpen = () => {
    if (canvasHref) {
      window.open(canvasHref, "_blank", "noopener,noreferrer");
    }
    setIsCanvasDialogOpen(false);
  };

  const mode = searchParams.get("mode");
  const kind = searchParams.get("kind");
  const section = searchParams.get("section");
  const currentHref = route === "/image"
    ? `/image?mode=${mode === "agent" || mode === "canvas" ? mode : "gallery"}`
    : route === "/creative" && (kind === "prompt" || kind === "skill" || kind === "asset")
      ? `/creative?kind=${kind}`
      : route === "/settings" && section
        ? `/settings?section=${section}`
        : route;
  const isItemActive = (href: string) => href === currentHref;
  const groups = navigationGroups.map((group) => ({
    ...group,
    label: group.id === "settings" && session.role === "user" ? "个人设置" : group.label,
    items: group.items.filter((item) => !item.role || item.role === session.role),
  })).filter((group) => group.items.length > 0);
  const fallbackGroup = route === "/creative" ? "resources" : route === "/settings" ? "settings" : "workspace";
  const currentGroup = groups.find((group) => group.items.some(({ href }) => isItemActive(href)));
  const activeGroup = currentGroup?.id ?? fallbackGroup;
  const currentItem = currentGroup?.items.find(({ href }) => isItemActive(href));
  const sidebarExpanded = !sidebarCollapsed;
  const openGroup = groupSelection?.context === activeGroup &&
    (groupSelection.open === null || groups.some(({ id }) => id === groupSelection.open))
    ? groupSelection.open
    : activeGroup;

  const toggleGroup = (group: NavGroupId) => {
    const open = openGroup === group ? null : group;
    setGroupSelection({ context: activeGroup, open });
    try {
      localStorage.setItem(groupPreferenceKey, `${activeGroup}:${open ?? ""}`);
    } catch {
      // 浏览器存储不可用时保持当前页面状态。
    }
  };

  const navigationProps = {
    groups,
    openGroup,
    activeGroup,
    onToggle: toggleGroup,
    isItemActive,
    onCanvasOpen: canvasHref ? handleCanvasOpen : undefined,
  };

  const activeGroupObj = groups.find((group) => group.id === activeGroup);
  const breadcrumbGroupLabel = activeGroupObj?.label ?? "创作工作台";
  const breadcrumbPageLabel = currentItem?.label ?? (route === "/settings" ? activeGroupObj?.items[0]?.label : undefined);

  return (
    <div className="app-shell-inner" data-sidebar-collapsed={!sidebarExpanded || undefined}>
      <header className="workspace-sidebar" data-collapsed={!sidebarExpanded || undefined}>
        <div className="workspace-sidebar-heading">
          <div className="workspace-sidebar-brand">
            <span className="workspace-sidebar-logo">
              <FishLogo className="w-7 shrink-0" />
            </span>
            <span className="workspace-sidebar-brand-text">
              <span className="workspace-sidebar-title">AI 创作平台</span>
              <span className="workspace-sidebar-subtitle">
                {session.role === "admin" ? "管理后台" : "创作工作台"}
              </span>
            </span>
          </div>
        </div>
        <div className="workspace-sidebar-body" id={sidebarBodyId} hidden={!sidebarExpanded}>
          <WorkspaceNavigation {...navigationProps} />
        </div>

        <div className="workspace-mobile-nav">
          <Sheet open={isNavDrawerOpen} onOpenChange={setIsNavDrawerOpen}>
            <SheetTrigger className="workspace-nav-trigger fish-logo-trigger" aria-label="打开导航">
              <AppIcon icon={Menu01Icon} className="size-4 text-muted-foreground" />
              <FishLogo className="w-8 shrink-0" />
              <span className="truncate">{breadcrumbPageLabel ?? breadcrumbGroupLabel}</span>
            </SheetTrigger>
            <SheetContent side="left" overlayClassName="bg-black/20" className="workspace-nav-sheet w-[min(264px,calc(100vw-1.5rem))] gap-0 px-3 py-4 data-[state=closed]:duration-150 data-[state=open]:duration-200 sm:max-w-none">
              <SheetHeader className="workspace-sidebar-brand flex-row items-center gap-2.5 px-1 pt-0.5 pr-8 pb-5">
                <span className="workspace-sidebar-logo">
                  <FishLogo className="w-7 shrink-0" animated />
                </span>
                <span className="workspace-sidebar-brand-text text-left">
                  <SheetTitle className="workspace-sidebar-title">AI 创作平台</SheetTitle>
                  <span className="workspace-sidebar-subtitle">
                    {session.role === "admin" ? "管理后台" : "创作工作台"}
                  </span>
                </span>
                <SheetDescription className="sr-only">工作台和管理入口</SheetDescription>
              </SheetHeader>
              <WorkspaceNavigation
                {...navigationProps}
                onNavigate={() => setIsNavDrawerOpen(false)}
                onCanvasOpen={canvasHref ? () => {
                  setIsNavDrawerOpen(false);
                  handleCanvasOpen();
                } : undefined}
              />
            </SheetContent>
          </Sheet>
        </div>
        <div className="workspace-sidebar-footer">
          <div className="workspace-sidebar-mobile-tools">
            <SiteAnnouncementControl
              owner={getSessionOwner(session)}
              isAdmin={session.role === "admin"}
              onOpenEditor={() => setIsAnnouncementDialogOpen(true)}
            />
            <ThemeToggle className="workspace-theme-trigger" />
          </div>
          <div className="workspace-sidebar-version-bar">
            <VersionReleaseDialog
              compact
              canUpgrade={session.role === "admin"}
              mode={session.role === "admin" ? "full" : "summary"}
            />
          </div>
          <Popover open={isPopoverOpen} onOpenChange={setIsPopoverOpen}>
            <PopoverTrigger asChild>
              <button type="button" aria-label="用户菜单" className="workspace-user-trigger">
                <span className="workspace-user-avatar">
                  <AppIcon icon={UserIcon} className="size-4" />
                </span>
                <span className="workspace-user-details">
                  <span className="workspace-user-name truncate">{displayName}</span>
                  {displayName !== roleLabel && <span className="workspace-user-role truncate">{roleLabel}</span>}
                </span>
                <AppIcon icon={UnfoldMoreIcon} className="workspace-user-chevron size-3.5 text-muted-foreground" />
              </button>
            </PopoverTrigger>
            <PopoverContent align="end" side="right" sideOffset={10} collisionPadding={8} className="w-56 rounded-xl p-1.5 shadow-lg">
              <div className="border-b border-border px-2.5 py-2">
                <p className="text-xs font-medium text-foreground truncate">{displayName}</p>
                <p className="mt-0.5 text-[11px] text-muted-foreground truncate">
                  {session.username ? `@${session.username} · ` : ""}{roleLabel}
                </p>
              </div>
              <div className="py-1 space-y-0.5">
                <Link
                  href="/settings"
                  onClick={() => setIsPopoverOpen(false)}
                  className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs text-foreground hover:bg-muted transition-colors"
                >
                  <AppIcon icon={Settings01Icon} className="size-3.5 text-muted-foreground" />
                  设置
                </Link>
                <button
                  type="button"
                  onClick={() => {
                    setIsPopoverOpen(false);
                    setIsKeyDialogOpen(true);
                  }}
                  className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs text-foreground hover:bg-muted transition-colors"
                >
                  <AppIcon icon={Key01Icon} className="size-3.5 text-muted-foreground" />
                  {session.hasPassword ? "修改密码" : "修改个人密钥"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setIsPopoverOpen(false);
                    setIsApiDocsDialogOpen(true);
                  }}
                  className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs text-foreground hover:bg-muted transition-colors"
                >
                  <AppIcon icon={BookOpen01Icon} className="size-3.5 text-muted-foreground" />
                  接口接入说明
                </button>
                {session.role === "admin" ? (
                  <button
                    type="button"
                    onClick={() => {
                      setIsPopoverOpen(false);
                      setIsAnnouncementDialogOpen(true);
                    }}
                    className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs text-foreground hover:bg-muted transition-colors"
                  >
                    <AppIcon icon={Megaphone01Icon} className="size-3.5 text-muted-foreground" />
                    发布公告
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => {
                    setIsPopoverOpen(false);
                    window.dispatchEvent(new CustomEvent("open-version-release"));
                  }}
                  className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs text-foreground hover:bg-muted transition-colors"
                >
                  <AppIcon icon={SparklesIcon} className="size-3.5 text-muted-foreground" />
                  {session.role === "admin" ? "版本更新说明" : "版本信息"}
                </button>
              </div>
              <div className="border-t border-border pt-1">
                <button
                  type="button"
                  onClick={() => void handleLogout()}
                  className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs text-destructive hover:bg-destructive/10 transition-colors"
                >
                  <AppIcon icon={Logout01Icon} className="size-3.5" />
                  退出登录
                </button>
              </div>
            </PopoverContent>
          </Popover>
        </div>
      </header>
      <div className="workspace-inset">
        <div className="workspace-topbar">
          <div className="workspace-topbar-left">
            <button
              type="button"
              aria-expanded={sidebarExpanded}
              aria-controls={sidebarBodyId}
              aria-label={sidebarExpanded ? "收起侧栏" : "展开侧栏"}
              title={sidebarExpanded ? "收起侧栏" : "展开侧栏"}
              className="workspace-nav-trigger"
              onClick={toggleSidebar}
            >
              <AppIcon icon={SidebarLeftIcon} className="size-4" />
            </button>
            <span className="workspace-topbar-sep" aria-hidden="true" />
            <nav aria-label="面包屑" className="workspace-breadcrumb">
              <span className="workspace-breadcrumb-item">AI 创作平台</span>
              <AppIcon icon={ArrowRight01Icon} className="size-3.5 text-muted-foreground/60" />
              <span className="workspace-breadcrumb-item">{breadcrumbGroupLabel}</span>
              {breadcrumbPageLabel && breadcrumbPageLabel !== breadcrumbGroupLabel ? (
                <>
                  <AppIcon icon={ArrowRight01Icon} className="size-3.5 text-muted-foreground/60" />
                  <span className="workspace-breadcrumb-current">{breadcrumbPageLabel}</span>
                </>
              ) : null}
            </nav>
          </div>
          <div className="workspace-topbar-right">
            <SiteAnnouncementControl
              owner={getSessionOwner(session)}
              isAdmin={session.role === "admin"}
              onOpenEditor={() => setIsAnnouncementDialogOpen(true)}
            />
            <ThemeToggle className="workspace-theme-trigger" />
          </div>
        </div>
        {children}
      </div>
      {session.role === "admin" ? (
        <AnnouncementEditorDialog
          open={isAnnouncementDialogOpen}
          onOpenChange={setIsAnnouncementDialogOpen}
        />
      ) : null}
      <Dialog open={isCanvasDialogOpen} onOpenChange={setIsCanvasDialogOpen}>
        <DialogContent showCloseButton={false} className="rounded-2xl p-6">
          <DialogHeader className="gap-2">
            <DialogTitle>跳转到三方应用</DialogTitle>
            <DialogDescription className="text-sm leading-6">
              该入口仅供个人测试使用，建议自行本机部署后再长期使用。跳转地址会默认带上本项目地址和当前密钥，用于自动填充连接信息；如果不放心，可以取消后手动前往应用并自行输入。
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <div className="text-xs font-medium text-stone-500">完整跳转地址</div>
            <div className="max-h-28 overflow-auto break-all rounded-xl border border-stone-200 bg-stone-50 px-3 py-2 font-mono text-xs leading-5 text-stone-700">
              {canvasDisplayHref}
            </div>
          </div>
          <DialogFooter className="pt-2">
            <DialogClose asChild>
              <Button type="button" variant="outline" className="rounded-xl border-stone-200 bg-white text-stone-700">
                取消
              </Button>
            </DialogClose>
            <Button type="button" className="rounded-xl bg-primary text-primary-foreground hover:bg-primary/90" onClick={confirmCanvasOpen}>
              继续跳转
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 修改密码 / 旧密钥弹窗 */}
      <Dialog open={isKeyDialogOpen} onOpenChange={setIsKeyDialogOpen}>
        <DialogContent showCloseButton={false} className="rounded-2xl p-6 sm:max-w-md">
          <DialogHeader className="gap-2">
            <DialogTitle className="flex items-center gap-2">
              <AppIcon icon={Key01Icon} className="size-4 text-foreground" />
              {session.hasPassword ? "修改登录密码" : "修改个人密钥"}
            </DialogTitle>
            <DialogDescription className="text-sm leading-6">
              {session.hasPassword
                ? "修改成功后当前浏览器保持登录，其他设备将需要重新登录。"
                : "更新您的旧登录密钥。修改成功后将自动使用新密钥保持登录。"}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handlePasswordChangeSubmit} className="space-y-4 pt-2">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-stone-600 dark:text-stone-400">
                {session.hasPassword ? "当前密码" : "当前旧密钥"}
              </label>
              <Input
                type="password"
                value={oldPassword}
                onChange={(e) => setOldPassword(e.target.value)}
                placeholder={session.hasPassword ? "请输入当前登录密码" : "请输入当前正在使用的旧密钥"}
                className="h-10 rounded-xl"
                autoComplete="current-password"
                required
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-stone-600 dark:text-stone-400">
                {session.hasPassword ? "新密码" : "新密钥"}
              </label>
              <Input
                type="password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder={session.hasPassword ? "请输入新密码" : "至少 6 位的新密钥"}
                className="h-10 rounded-xl"
                autoComplete="new-password"
                required
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-stone-600 dark:text-stone-400">
                {session.hasPassword ? "确认新密码" : "确认新密钥"}
              </label>
              <Input
                type="password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder={session.hasPassword ? "请再次输入新密码" : "请再次输入新密钥"}
                className="h-10 rounded-xl"
                autoComplete="new-password"
                required
              />
            </div>
            <DialogFooter className="pt-3">
              <Button
                type="button"
                variant="outline"
                className="rounded-xl border-stone-200"
                onClick={() => {
                  setIsKeyDialogOpen(false);
                  setOldPassword("");
                  setNewPassword("");
                  setConfirmPassword("");
                }}
                disabled={isSubmittingPassword}
              >
                取消
              </Button>
              <Button
                type="submit"
                className="rounded-xl bg-primary text-primary-foreground hover:bg-primary/90"
                disabled={isSubmittingPassword}
              >
                {isSubmittingPassword ? <LoaderCircle className="mr-1.5 size-4 animate-spin" /> : null}
                确认修改
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* 接口接入说明弹窗 */}
      <Dialog
        open={isApiDocsDialogOpen}
        onOpenChange={(open) => {
          setIsApiDocsDialogOpen(open);
          if (!open) setGeneratedApiKey("");
        }}
      >
        <DialogContent showCloseButton={false} className="rounded-2xl p-6 sm:max-w-lg">
          <DialogHeader className="gap-2">
            <DialogTitle className="flex items-center gap-2">
              <AppIcon icon={BookOpen01Icon} className="size-4 text-foreground" />
              接口接入说明
            </DialogTitle>
            <DialogDescription className="text-sm leading-6">
              您可以使用兼容 OpenAI 标准的客户端（如 NextChat、ChatBox 等）填入以下地址与个人 API Key 调用本站服务。
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 pt-2">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs font-medium text-stone-600 dark:text-stone-400">
                <span>API 接口地址 (Base URL)</span>
                <button
                  type="button"
                  onClick={() => void copyToClipboard(`${baseUrl}/v1`, "base-url")}
                  className="flex items-center gap-1 text-[11px] text-stone-500 hover:text-stone-800 dark:hover:text-stone-200"
                >
                  {copiedField === "base-url" ? <AppIcon icon={Tick01Icon} className="size-3 text-emerald-600" /> : <AppIcon icon={Copy01Icon} className="size-3" />}
                  复制地址
                </button>
              </div>
              <div className="rounded-xl border border-stone-200 bg-stone-50 px-3 py-2 font-mono text-xs text-stone-800 dark:border-white/10 dark:bg-stone-900/50 dark:text-stone-200">
                {baseUrl}/v1
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-xs font-medium text-stone-600 dark:text-stone-400">
                <span>您的个人 API Key</span>
                <div className="flex items-center gap-3">
                  {generatedApiKey ? (
                    <button
                      type="button"
                      onClick={() => void copyToClipboard(generatedApiKey, "api-key")}
                      className="flex items-center gap-1 text-[11px] text-emerald-600 hover:text-emerald-700"
                    >
                      {copiedField === "api-key" ? <AppIcon icon={Tick01Icon} className="size-3 text-emerald-600" /> : <AppIcon icon={Copy01Icon} className="size-3" />}
                      复制新密钥
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => void handleRotateDialogApiKey()}
                    disabled={isRotatingApiKey}
                    className="flex items-center gap-1 text-[11px] text-primary hover:underline disabled:opacity-50"
                  >
                    {isRotatingApiKey ? <LoaderCircle className="size-3 animate-spin" /> : <AppIcon icon={RefreshIcon} className="size-3" />}
                    {session.hasApiKey ? "重置密钥" : "生成密钥"}
                  </button>
                </div>
              </div>
              {generatedApiKey ? (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 font-mono text-xs text-emerald-900 break-all">
                  {generatedApiKey}
                </div>
              ) : (
                <div className="rounded-xl border border-stone-200 bg-stone-50 px-3 py-2 font-mono text-xs text-stone-700 dark:border-white/10 dark:bg-stone-900/50 dark:text-stone-300 truncate">
                  {session.hasApiKey ? (session.apiKeyPrefix || "已配置（仅生成时展示完整明文）") : "尚未生成，点击右上角「生成密钥」即可创建"}
                </div>
              )}
            </div>

            <div className="space-y-1.5">
              <span className="text-xs font-medium text-stone-600 dark:text-stone-400">支持模型</span>
              <div className="grid grid-cols-2 gap-2 text-xs">
                <div className="rounded-xl border border-stone-200/80 p-2.5 dark:border-white/10">
                  <div className="font-semibold text-stone-800 dark:text-stone-200">gpt-image-2</div>
                  <div className="mt-0.5 text-[11px] text-stone-400">文生图 / 图像编辑</div>
                </div>
                <div className="rounded-xl border border-stone-200/80 p-2.5 dark:border-white/10">
                  <div className="font-semibold text-stone-800 dark:text-stone-200">auto / gpt-4o</div>
                  <div className="mt-0.5 text-[11px] text-stone-400">智能对话 / 联网搜索</div>
                </div>
              </div>
            </div>
          </div>
          <DialogFooter className="pt-3">
            <Button
              type="button"
              className="rounded-xl bg-primary text-primary-foreground hover:bg-primary/90"
              onClick={() => setIsApiDocsDialogOpen(false)}
            >
              我知道了
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function TopNav({ children }: { children?: ReactNode }) {
  return (
    <Suspense fallback={<div className="app-shell-inner flex min-h-screen w-full flex-col">{children}</div>}>
      <TopNavInner>{children}</TopNavInner>
    </Suspense>
  );
}
