export type AnalyticsCoverage = {
  since: string | null;
  sources: string[];
  excluded: string[];
};

export type DailyActivity = {
  date: string;
  calls: number;
  images: number;
};

export type ImageCounts = { today: number; week: number; month: number };

export type UsageOverview = {
  coverage: AnalyticsCoverage;
  call_count_24h: number;
  images: ImageCounts;
  daily: DailyActivity[];
};

export type MemberTotals = {
  member_count: number;
  active_members_24h: number;
  active_members_7d: number;
};

export type OverviewAnalytics = UsageOverview & MemberTotals & {
  model_outcomes_24h: { success_rate: number | null; failed: number };
  account_pool: {
    total: number;
    normal: number;
    limited: number;
    abnormal: number;
    remaining_quota: number;
  };
};

export type ModelKind = "image" | "text";

export type ModelMetrics = {
  model: string;
  kind: ModelKind;
  calls: number;
  succeeded: number;
  partial: number;
  failed: number;
  cancelled: number;
  success_rate: number | null;
  image_count: number | null;
  avg_response_ms: number | null;
  avg_first_response_ms: number | null;
  avg_image_ms: number | null;
  response_sample_count: number;
  first_response_sample_count: number;
  image_time_sample_count: number;
};

export type ModelAnalytics = {
  coverage: AnalyticsCoverage;
  days: number;
  models: ModelMetrics[];
};

export type RankedMember = {
  id: string;
  name: string;
  calls: number;
  successful_calls: number;
  image_count: number;
  active_days: number;
};

export type MemberAnalytics = MemberTotals & {
  coverage: AnalyticsCoverage;
  top_members: RankedMember[];
};

export type BrowserImageUsage = {
  provider: string;
  calls: number;
  images: number;
  succeeded: number;
  partial: number;
  failed: number;
  cancelled: number;
};

export type MyAnalytics = UsageOverview & ModelAnalytics & { browser_image_usage?: BrowserImageUsage[] };
