"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { useAuthGuard } from "@/lib/use-auth-guard";
import OfficialImageDemo from "./official-image-demo";

export default function ImagePage() {
  const { isCheckingAuth, session } = useAuthGuard();

  if (isCheckingAuth || !session) {
    return <p className="p-8 text-sm text-stone-500">正在验证登录…</p>;
  }

  if (process.env.NEXT_PUBLIC_WORKBENCH_STANDALONE !== "true") return null;

  return (
    <Suspense fallback={<p className="p-8 text-sm text-stone-500">正在加载工作台入口…</p>}>
      <StandaloneWorkbenchLink />
      {session.isSuperAdmin && session.key.startsWith("sess-") && <OfficialImageDemo sessionKey={session.key} />}
    </Suspense>
  );
}

function StandaloneWorkbenchLink() {
  const rawMode = useSearchParams().get("mode");
  const mode = rawMode === "agent" || rawMode === "canvas" ? rawMode : "gallery";

  return (
    <section className="space-y-3 p-8">
      <h1 className="text-lg font-semibold">独立图片工作台</h1>
      <p className="text-sm text-stone-500">打开原画廊、Agent 或画布查看与编辑本地工作。本入口不连接原账号池。下方官方生图演示独立运行，不写入原画廊历史。</p>
      <a className="inline-block underline" href={`/playground/#${mode}`}>打开工作台</a>
    </section>
  );
}
