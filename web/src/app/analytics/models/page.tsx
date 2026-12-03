import { Suspense } from "react";
import { ModelsView } from "../analytics-views";

export default function ModelsPage() {
  return (
    <Suspense fallback={<p role="status" className="admin-page text-sm text-muted-foreground">正在读取统计…</p>}>
      <ModelsView />
    </Suspense>
  );
}
