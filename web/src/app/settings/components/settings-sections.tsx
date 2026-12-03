import type { ReactNode } from "react";

import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { SettingsHeader } from "./settings-header";

export function SettingsSections<Value extends string>({
  sections,
  requestedSection,
  panels,
  compact = false,
}: {
  sections: readonly { value: Value; title: string }[];
  requestedSection: string | null;
  panels: Record<Value, ReactNode>;
  compact?: boolean;
}) {
  const selected = sections.find(({ value }) => value === requestedSection);
  if (selected) {
    return (
      <>
        <SettingsHeader sectionTitle={selected.title} />
        <section key={selected.value} aria-label={selected.title}>
          {panels[selected.value]}
        </section>
      </>
    );
  }

  return (
    <>
      <SettingsHeader />
      <Tabs defaultValue={sections[0]?.value} className="gap-5">
        <div className="hide-scrollbar sticky top-[calc(48px+env(safe-area-inset-top))] z-20 overflow-x-auto rounded-xl border border-border bg-card p-1.5 sm:p-2 md:top-0">
          <TabsList
            variant="line"
            aria-label="设置分类"
            className={compact
              ? "grid w-full grid-cols-3 gap-1 sm:flex sm:w-auto sm:min-w-max sm:justify-start"
              : "min-w-max justify-start"}
          >
            {sections.map(({ value, title }) => (
              <TabsTrigger
                key={value}
                value={value}
                className={`rounded-md text-xs data-[state=active]:font-semibold after:!bottom-0 sm:px-3.5 sm:text-sm ${compact ? "px-1.5" : "px-3"}`}
              >
                {title}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        {sections.map(({ value }) => (
          <TabsContent key={value} value={value}>{panels[value]}</TabsContent>
        ))}
      </Tabs>
    </>
  );
}
