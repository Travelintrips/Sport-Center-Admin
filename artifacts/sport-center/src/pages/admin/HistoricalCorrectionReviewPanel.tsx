import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { toCorrectionReviewDisplay } from "@/lib/correctionReviewPreview";
import { readHistoricalCorrectionPreview } from "@/lib/historicalCorrectionReviewClient";

type Props = {
  memberId: number;
  apiBase: string;
  getAuthHeaders: () => HeadersInit;
};

export function HistoricalCorrectionReviewPanel({memberId, apiBase, getAuthHeaders}: Props) {
  const [display, setDisplay] = useState(() => toCorrectionReviewDisplay(null));
  const [loading, setLoading] = useState(false);
  const active = useRef<AbortController | null>(null);

  useEffect(() => () => active.current?.abort(), []);

  async function inspect() {
    if (active.current && !active.current.signal.aborted) return;
    const controller = new AbortController();
    active.current = controller;
    setDisplay(toCorrectionReviewDisplay(null));
    setLoading(true);
    const result = await readHistoricalCorrectionPreview(
      memberId, window.location.origin, apiBase, getAuthHeaders, controller.signal,
    );
    if (!controller.signal.aborted) {
      setDisplay(toCorrectionReviewDisplay(result));
      setLoading(false);
      active.current = null;
    }
  }

  return (
    <section aria-label="Pratinjau koreksi historis" className="rounded-xl border border-border p-3 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold">Pratinjau koreksi historis (DEV)</p>
        <Button type="button" size="sm" variant="outline" disabled={loading} onClick={() => void inspect()}>
          {loading ? "Memeriksa..." : "Periksa kandidat"}
        </Button>
      </div>
      <div role="status" className="space-y-2">
        <p className="text-sm font-medium">{loading ? "Memuat pratinjau baca-saja" : display.title}</p>
        {!loading && <p className="text-xs text-muted-foreground">{display.detail}</p>}
        {!loading && display.state === "review-only" && (
          <ul className="list-disc pl-5 text-xs space-y-1">
            {display.requirements.map((requirement) => <li key={requirement}>{requirement}</li>)}
          </ul>
        )}
      </div>
      <p className="text-xs text-muted-foreground">Tidak ada persetujuan atau posting dari panel ini.</p>
    </section>
  );
}
