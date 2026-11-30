"use client";

import localforage from "localforage";

export type AuthRole = "admin" | "user";

export type StoredAuthSession = {
  key: string;
  role: AuthRole;
  isSuperAdmin: boolean;
  subjectId: string;
  ownerKey: string;
  username: string;
  name: string;
  hasPassword: boolean;
  hasApiKey: boolean;
  apiKeyPrefix: string;
};

export const AUTH_KEY_STORAGE_KEY = "chatgpt2api_auth_key";
export const AUTH_SESSION_STORAGE_KEY = "chatgpt2api_auth_session";

const authStorage = localforage.createInstance({
  name: "chatgpt2api",
  storeName: "auth",
});

export function getSessionOwner(session: Pick<StoredAuthSession, "role" | "subjectId" | "ownerKey" | "isSuperAdmin"> | null | undefined): string {
  if (!session) return "";
  const explicit = String(session.ownerKey || "").trim();
  if (explicit) return explicit;
  const subjectId = String(session.subjectId || "").trim();
  if (!subjectId) return "";
  if (session.isSuperAdmin || subjectId === "admin") {
    return "admin:admin";
  }
  return `user:${subjectId}`;
}

export function getRoleLabel(session: Pick<StoredAuthSession, "role" | "isSuperAdmin">): string {
  if (session.isSuperAdmin) return "超级管理员";
  return session.role === "admin" ? "管理员" : "普通用户";
}

function normalizeSession(value: unknown, fallbackKey = ""): StoredAuthSession | null {
  if (!value || typeof value !== "object") {
    return null;
  }

  const candidate = value as Partial<StoredAuthSession>;
  const key = String(candidate.key || fallbackKey || "").trim();
  const role = candidate.role === "admin" || candidate.role === "user" ? candidate.role : null;
  if (!key || !role) {
    return null;
  }

  const subjectId = String(candidate.subjectId || "").trim();
  const isSuperAdmin = typeof candidate.isSuperAdmin === "boolean"
    ? candidate.isSuperAdmin
    : subjectId === "admin";
  const ownerKey = String(candidate.ownerKey || "").trim()
    || (isSuperAdmin || subjectId === "admin" ? "admin:admin" : (subjectId ? `user:${subjectId}` : ""));

  return {
    key,
    role,
    isSuperAdmin,
    subjectId,
    ownerKey,
    username: String(candidate.username || "").trim(),
    name: String(candidate.name || "").trim(),
    hasPassword: Boolean(candidate.hasPassword),
    hasApiKey: Boolean(candidate.hasApiKey),
    apiKeyPrefix: String(candidate.apiKeyPrefix || "").trim(),
  };
}

export function getDefaultRouteForRole(role: AuthRole) {
  return role === "admin" ? "/accounts" : "/image";
}

export async function getStoredAuthKey() {
  if (typeof window === "undefined") {
    return "";
  }
  const value = await authStorage.getItem<string>(AUTH_KEY_STORAGE_KEY);
  return String(value || "").trim();
}

export async function getStoredAuthSession() {
  if (typeof window === "undefined") {
    return null;
  }

  const [storedKey, storedSession] = await Promise.all([
    authStorage.getItem<string>(AUTH_KEY_STORAGE_KEY),
    authStorage.getItem<StoredAuthSession>(AUTH_SESSION_STORAGE_KEY),
  ]);

  const normalizedSession = normalizeSession(storedSession, String(storedKey || ""));
  if (normalizedSession) {
    if (normalizedSession.key !== String(storedKey || "").trim()) {
      await authStorage.setItem(AUTH_KEY_STORAGE_KEY, normalizedSession.key);
    }
    return normalizedSession;
  }

  if (String(storedKey || "").trim()) {
    await clearStoredAuthSession();
  }
  return null;
}

export async function setStoredAuthSession(session: StoredAuthSession) {
  const normalizedSession = normalizeSession(session);
  if (!normalizedSession) {
    await clearStoredAuthSession();
    return;
  }

  await Promise.all([
    authStorage.setItem(AUTH_KEY_STORAGE_KEY, normalizedSession.key),
    authStorage.setItem(AUTH_SESSION_STORAGE_KEY, normalizedSession),
  ]);
}

export async function setStoredAuthKey(authKey: string) {
  const normalizedAuthKey = String(authKey || "").trim();
  if (!normalizedAuthKey) {
    await clearStoredAuthSession();
    return;
  }
  await authStorage.setItem(AUTH_KEY_STORAGE_KEY, normalizedAuthKey);
}

export async function clearStoredAuthSession() {
  if (typeof window === "undefined") {
    return;
  }
  await Promise.all([
    authStorage.removeItem(AUTH_KEY_STORAGE_KEY),
    authStorage.removeItem(AUTH_SESSION_STORAGE_KEY),
  ]);
}

export async function clearStoredAuthKey() {
  await clearStoredAuthSession();
}
