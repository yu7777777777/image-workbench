"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Eye, EyeOff, LoaderCircle, ShieldCheck } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { HeaderActions } from "@/components/header-actions";
import { FishLogo } from "@/components/fish-logo";
import { fetchAuthConfig, loginWithPassword, registerAccount, setupSuperAdmin } from "@/lib/api";
import { buildStoredSessionFromResponse } from "@/lib/auth-session";
import { useRedirectIfAuthenticated } from "@/lib/use-auth-guard";
import { getDefaultRouteForRole, setStoredAuthSession } from "@/store/auth";

type AuthMode = "login" | "register" | "setup-admin";

export default function LoginPage() {
  const router = useRouter();
  const { isCheckingAuth } = useRedirectIfAuthenticated();

  const [isLoadingConfig, setIsLoadingConfig] = useState(true);
  const [registrationEnabled, setRegistrationEnabled] = useState(false);
  const [needsAdminSetup, setNeedsAdminSetup] = useState(false);
  const [mode, setMode] = useState<AuthMode>("login");

  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [adminKey, setAdminKey] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showAdminKey, setShowAdminKey] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    let active = true;
    void fetchAuthConfig()
      .then((cfg) => {
        if (!active) return;
        setRegistrationEnabled(Boolean(cfg.registration_enabled));
        setNeedsAdminSetup(Boolean(cfg.needs_admin_setup));
        setMode(cfg.needs_admin_setup ? "setup-admin" : "login");
      })
      .catch(() => {
        if (!active) return;
        setRegistrationEnabled(false);
        setNeedsAdminSetup(false);
        setMode("login");
      })
      .finally(() => {
        if (active) setIsLoadingConfig(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const switchMode = (nextMode: AuthMode) => {
    setMode(nextMode);
    setPassword("");
    setConfirmPassword("");
    setShowPassword(false);
  };

  const handleSubmit = async () => {
    if (isSubmitting) return;
    const normalizedUsername = username.trim();

    if (!normalizedUsername) {
      toast.error("请输入用户名");
      return;
    }
    if (mode !== "login" && /\s/.test(normalizedUsername)) {
      toast.error("用户名不能包含空格");
      return;
    }
    if (!password) {
      toast.error("请输入密码");
      return;
    }
    if (mode !== "login" && password !== confirmPassword) {
      toast.error("两次输入的密码不一致");
      return;
    }
    if (mode === "setup-admin" && !adminKey.trim()) {
      toast.error("请输入原管理员密钥以验证身份");
      return;
    }

    setIsSubmitting(true);
    try {
      const data = mode === "setup-admin"
        ? await setupSuperAdmin({
            admin_key: adminKey.trim(),
            username: normalizedUsername,
            password,
          })
        : mode === "register"
          ? await registerAccount(normalizedUsername, password)
          : await loginWithPassword(normalizedUsername, password);

      const session = buildStoredSessionFromResponse(data);
      await setStoredAuthSession(session);
      if (mode === "setup-admin") {
        toast.success("超级管理员账号已初始化");
      } else if (mode === "register") {
        toast.success("注册成功，欢迎使用");
      }
      router.replace(getDefaultRouteForRole(session.role));
    } catch (error) {
      const message = error instanceof Error ? error.message : "操作失败，请重试";
      toast.error(message);
    } finally {
      setIsSubmitting(false);
    }
  };

  if (isCheckingAuth || isLoadingConfig) {
    return (
      <div className="grid min-h-[calc(100vh-1rem)] w-full place-items-center px-4 py-6">
        <LoaderCircle className="size-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  const title = mode === "setup-admin"
    ? "初始化超级管理员"
    : mode === "register"
      ? "注册新账号"
      : "欢迎回来";
  const subtitle = mode === "setup-admin"
    ? "首次使用账号密码登录，请验证原管理员密钥并设置超级管理员账号。"
    : mode === "register"
      ? "创建您的个人账号，立即进入图片工作台与独立对话。"
      : "使用用户名和密码登录，继续使用图片创作与管理功能。";

  return (
    <div className="grid min-h-[calc(100vh-1rem)] w-full place-items-center px-4 py-6">
      <HeaderActions className="fixed top-4 right-4 z-10" versionMode="badge-only" />
      <Card className="w-full max-w-[460px] rounded-[28px] border-border bg-card shadow-[0_28px_90px_rgba(38,49,58,0.10)]">
        <CardContent className="space-y-6 p-6 sm:p-8">
          <div className="space-y-3.5 text-center">
            <FishLogo className="mx-auto h-15 w-22" animated />
            <div className="space-y-1.5">
              <h1 className="text-2xl font-semibold tracking-tight text-foreground sm:text-[28px]">{title}</h1>
              <p className="text-sm leading-6 text-muted-foreground">{subtitle}</p>
            </div>
          </div>

          {!needsAdminSetup && registrationEnabled ? (
            <div role="tablist" aria-label="登录或注册" className="grid grid-cols-2 gap-1 rounded-2xl bg-muted/70 p-1">
              <button
                type="button"
                role="tab"
                aria-selected={mode === "login"}
                onClick={() => switchMode("login")}
                className={`h-9 rounded-xl text-sm font-medium transition-colors ${
                  mode === "login"
                    ? "bg-card text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                登录
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === "register"}
                onClick={() => switchMode("register")}
                className={`h-9 rounded-xl text-sm font-medium transition-colors ${
                  mode === "register"
                    ? "bg-card text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                注册账号
              </button>
            </div>
          ) : null}

          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              void handleSubmit();
            }}
          >
            {mode === "setup-admin" ? (
              <div className="space-y-2">
                <label htmlFor="admin-key" className="flex items-center gap-1.5 text-sm font-medium text-foreground">
                  <ShieldCheck className="size-4 text-primary" aria-hidden="true" />
                  原管理员密钥
                </label>
                <div className="relative">
                  <Input
                    id="admin-key"
                    name="admin-key"
                    type={showAdminKey ? "text" : "password"}
                    autoComplete="off"
                    spellCheck={false}
                    value={adminKey}
                    onChange={(event) => setAdminKey(event.target.value)}
                    placeholder="请输入原 config.json / 环境变量中的管理员密钥"
                    className="h-12 rounded-2xl border-border bg-background pl-4 pr-12 [&::-ms-reveal]:hidden"
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="absolute inset-y-0 right-1 my-auto rounded-xl text-muted-foreground"
                    aria-label={showAdminKey ? "隐藏原管理员密钥" : "显示原管理员密钥"}
                    onClick={() => setShowAdminKey((visible) => !visible)}
                  >
                    {showAdminKey ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
                  </Button>
                </div>
              </div>
            ) : null}

            <div className="space-y-2">
              <label htmlFor="auth-username" className="block text-sm font-medium text-foreground">
                用户名
              </label>
              <Input
                id="auth-username"
                name="username"
                type="text"
                autoComplete="username"
                spellCheck={false}
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                placeholder="请输入用户名"
                className="h-12 rounded-2xl border-border bg-background px-4"
              />
            </div>

            <div className="space-y-2">
              <label htmlFor="auth-password" className="block text-sm font-medium text-foreground">
                密码
              </label>
              <div className="relative">
                <Input
                  id="auth-password"
                  name="password"
                  type={showPassword ? "text" : "password"}
                  autoComplete={mode === "login" ? "current-password" : "new-password"}
                  spellCheck={false}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="请输入密码"
                  className="h-12 rounded-2xl border-border bg-background pl-4 pr-12 [&::-ms-reveal]:hidden"
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="absolute inset-y-0 right-1 my-auto rounded-xl text-muted-foreground"
                  aria-label={showPassword ? "隐藏密码" : "显示密码"}
                  aria-controls="auth-password"
                  onClick={() => setShowPassword((visible) => !visible)}
                >
                  {showPassword ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
                </Button>
              </div>
            </div>

            {mode !== "login" ? (
              <div className="space-y-2">
                <label htmlFor="auth-confirm-password" className="block text-sm font-medium text-foreground">
                  确认密码
                </label>
                <Input
                  id="auth-confirm-password"
                  name="confirm-password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="new-password"
                  spellCheck={false}
                  value={confirmPassword}
                  onChange={(event) => setConfirmPassword(event.target.value)}
                  placeholder="请再次输入密码"
                  className="h-12 rounded-2xl border-border bg-background px-4 [&::-ms-reveal]:hidden"
                />
              </div>
            ) : null}

            <Button
              type="submit"
              className="mt-2 h-12 w-full rounded-2xl bg-primary text-primary-foreground hover:bg-primary/90"
              disabled={isSubmitting}
            >
              {isSubmitting ? <LoaderCircle className="size-4 animate-spin" /> : null}
              {mode === "setup-admin" ? "完成初始化并登录" : mode === "register" ? "注册并登录" : "登录"}
            </Button>

            {needsAdminSetup ? (
              <div className="pt-1 text-center">
                <button
                  type="button"
                  onClick={() => switchMode(mode === "setup-admin" ? "login" : "setup-admin")}
                  className="text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                >
                  {mode === "setup-admin" ? "已有其他账号？返回登录" : "尚未初始化超级管理员？点击设置"}
                </button>
              </div>
            ) : null}
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
