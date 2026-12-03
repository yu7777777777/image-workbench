export function SettingsHeader({ sectionTitle }: { sectionTitle?: string }) {
  return <h1 className="sr-only">{sectionTitle || "设置"}</h1>;
}
