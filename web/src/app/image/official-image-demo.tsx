"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";

type Availability = "loading" | "enabled" | "disabled";
const PATH = "/api/official-images";

export default function OfficialImageDemo({ sessionKey }: { sessionKey: string }) {
  const [availability, setAvailability] = useState<Availability>("loading");
  const [preview, setPreview] = useState("");
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const active = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setAvailability("loading");
    setPreview("");
    setPending(false);
    setMessage("");
    void fetch(PATH + "/capability", {
      headers: { Authorization: "Bearer " + sessionKey },
      cache: "no-store", credentials: "same-origin", redirect: "error", signal: controller.signal,
    }).then(async (result) => {
      const data = result.ok ? await result.json() : null;
      if (!controller.signal.aborted) setAvailability(data?.enabled === true ? "enabled" : "disabled");
    }).catch(() => {
      if (!controller.signal.aborted) setAvailability("disabled");
    });
    return () => {
      controller.abort();
      active.current?.abort();
      active.current = null;
    };
  }, [sessionKey]);

  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (availability !== "enabled" || active.current) return;
    const prompt = String(new FormData(event.currentTarget).get("prompt") ?? "").trim();
    if (!prompt || prompt.length > 1200) { setMessage("请填写 1 至 1200 字符的提示词。"); return; }
    const controller = new AbortController();
    active.current = controller;
    setPending(true);
    setMessage("");
    setPreview("");
    try {
      const response = await fetch(PATH + "/generations", {
        method: "POST",
        headers: { Authorization: "Bearer " + sessionKey, "Content-Type": "application/json" },
        body: JSON.stringify({ prompt }),
        cache: "no-store", credentials: "same-origin", redirect: "error", signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (!response.ok || response.headers.get("content-type") !== "image/png") {
        if (response.status === 429) setMessage("已有任务或提交太快，请稍后再试。");
        else setMessage("演示未返回图片。请检查服务器配置或登录状态。");
        return;
      }
      const blob = await response.blob();
      if (!controller.signal.aborted) setPreview(URL.createObjectURL(blob));
    } catch {
      if (!controller.signal.aborted) setMessage("连接失败。请求不会自动重试。");
    } finally {
      if (active.current === controller) { active.current = null; setPending(false); }
    }
  }

  return (
    <section className="mx-8 mb-8 max-w-xl space-y-3 rounded-lg border p-4" aria-labelledby="official-image-demo-title">
      <h2 id="official-image-demo-title" className="text-lg font-semibold">官方生图演示（本机超级管理员）</h2>
      <p className="text-sm">独立演示，仅文字生成一张 1024×1024 PNG，可预览和下载。不使用原画廊、Agent 或画布的配置与历史。</p>
      {availability === "loading" && <p role="status">正在检查服务器配置…</p>}
      {availability === "disabled" && <p role="status">未启用。官方 API 密钥只从服务器读取，本页不接收密钥。</p>}
      {availability === "enabled" && (
        <form className="space-y-2" onSubmit={submit}>
          <label htmlFor="official-image-prompt" className="block text-sm">提示词</label>
          <textarea id="official-image-prompt" name="prompt" required maxLength={1200} rows={3} className="block w-full rounded border bg-transparent p-2" />
          <p className="text-sm">提交会调用服务器配置的官方 API 项目，可能产生费用。</p>
          <button className="rounded border px-3 py-1.5 disabled:opacity-50" type="submit" disabled={pending}>
            {pending ? "正在生成…" : "通过官方 API 生成一张"}
          </button>
        </form>
      )}
      {message && <p role="alert">{message}</p>}
      {preview && (
        <figure className="space-y-2">
          <img src={preview} alt="官方生图结果" width={1024} height={1024} />
          <a className="underline" href={preview} download="official-image-demo.png">下载 PNG</a>
        </figure>
      )}
    </section>
  );
}
