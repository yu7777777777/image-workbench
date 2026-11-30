"use client";

import { fetchCurrentSession, login, type LoginResponse } from "@/lib/api";
import { isHttpAuthKey } from "@/lib/auth-key";
import { clearStoredAuthSession, getStoredAuthSession, setStoredAuthSession, type StoredAuthSession } from "@/store/auth";

let pendingValidation: Promise<StoredAuthSession | null> | undefined;

export function buildStoredSessionFromResponse(data: LoginResponse, fallbackToken = ""): StoredAuthSession {
  const token = String(data.token || fallbackToken || "").trim();
  const isSuperAdmin = Boolean(data.is_super_admin ?? data.subject_id === "admin");
  const ownerKey = String(data.owner_key || "").trim()
    || (isSuperAdmin || data.subject_id === "admin" ? "admin:admin" : `user:${data.subject_id}`);
  return {
    key: token,
    role: data.role,
    isSuperAdmin,
    subjectId: data.subject_id,
    ownerKey,
    username: String(data.username || "").trim(),
    name: data.name,
    hasPassword: Boolean(data.has_password),
    hasApiKey: Boolean(data.has_api_key),
    apiKeyPrefix: String(data.api_key_prefix || "").trim(),
  };
}

export function getValidatedAuthSession(): Promise<StoredAuthSession | null> {
  pendingValidation ??= validateAuthSession().finally(() => {
    pendingValidation = undefined;
  });
  return pendingValidation;
}

async function validateAuthSession(): Promise<StoredAuthSession | null> {
  const storedSession = await getStoredAuthSession();
  if (!storedSession) {
    return null;
  }

  try {
    const data = isHttpAuthKey(storedSession.key)
      ? await fetchCurrentSession(storedSession.key)
      : await login(storedSession.key);
    const nextSession = buildStoredSessionFromResponse(data, storedSession.key);
    if (
      nextSession.role !== storedSession.role ||
      nextSession.isSuperAdmin !== storedSession.isSuperAdmin ||
      nextSession.subjectId !== storedSession.subjectId ||
      nextSession.ownerKey !== storedSession.ownerKey ||
      nextSession.username !== storedSession.username ||
      nextSession.name !== storedSession.name ||
      nextSession.hasPassword !== storedSession.hasPassword ||
      nextSession.hasApiKey !== storedSession.hasApiKey ||
      nextSession.apiKeyPrefix !== storedSession.apiKeyPrefix
    ) {
      if ((await getStoredAuthSession())?.key === storedSession.key) {
        await setStoredAuthSession(nextSession);
      }
    }
    return nextSession;
  } catch {
    if ((await getStoredAuthSession())?.key === storedSession.key) {
      await clearStoredAuthSession();
    }
    return null;
  }
}
