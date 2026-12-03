export const adminSettingsSections = [
  { value: "basic", title: "基础与模型" },
  { value: "announcement", title: "站点公告" },
  { value: "workspace", title: "工作台" },
  { value: "keys", title: "成员管理" },
  { value: "api-docs", title: "接口接入" },
  { value: "system", title: "系统维护" },
  { value: "network", title: "网络与代理" },
  { value: "canvas", title: "扩展入口" },
] as const;

export const memberSettingsSections = [
  { value: "account", title: "账号与安全" },
  { value: "workspace", title: "工作台" },
  { value: "api-docs", title: "接口接入" },
] as const;
