/**
 * Read-only presentation adapter for the Sport Center #930 proposal.
 * This does not authenticate the source, grant access, or authorize any action.
 * Mount only behind an independently reviewed authenticated DEV transport.
 */
const PURPOSE = "sc-bayu-80-historical-projection-finance-review-candidate-v1";
const VERSION = "v10-candidate";
const READY = "PROJECTION_DRAFT_READY_FOR_INDEPENDENT_REVIEW_ONLY";

const DECISIONS = {
  DUPLICATE_NO_BANK_OUTFLOW: "Duplikasi tanpa pengeluaran bank",
  TAX_TREATMENT_AND_HISTORICAL_POSTING_PERIOD: "Perlakuan pajak dan periode jurnal",
  AUTHORIZED_MIRROR_REVIEW_FINALIZATION: "Finalisasi review kedua ledger",
  REPORT_PAIR_RECONCILIATION: "Rekonsiliasi laporan pasangan jurnal",
  DISTINCT_HISTORICAL_FLEET_PROJECTION_REVERSAL: "Pemeriksaan pembalik proyeksi historis terpisah",
} as const;
type DecisionKey = keyof typeof DECISIONS;
const REQUIRED = Object.keys(DECISIONS) as DecisionKey[];

export type CorrectionReviewDisplay =
  | { state: "unavailable" | "held"; title: string; detail: string }
  | { state: "review-only"; title: string; detail: string; requirements: readonly string[] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function toCorrectionReviewDisplay(packet: unknown): CorrectionReviewDisplay {
  const held = (): CorrectionReviewDisplay => ({
    state: "held",
    title: "Koreksi ditahan",
    detail: "Bukti kandidat tidak lengkap atau belum sesuai. Tidak ada persetujuan atau posting.",
  });
  if (packet == null) {
    return { state: "unavailable", title: "Belum terhubung", detail: "Pratinjau DEV belum tersedia. Jangan gunakan reversal umum untuk koreksi lintas ledger." };
  }
  if (!isRecord(packet) || packet.purpose !== PURPOSE || packet.version !== VERSION ||
    packet.readOnly !== true || packet.decision !== "NO_GO" ||
    packet.executionAllowed !== false || packet.decisionRecordingEnabled !== false ||
    packet.ownerOtpIssuanceEnabled !== false || packet.financeDecisionVerified !== false ||
    packet.postingDateApprovedForExecution !== false) return held();

  const requested = packet.requiredDecisions;
  if (packet.status !== READY || packet.freshVersionedReviewRequired !== true ||
      typeof packet.candidateDigest !== "string" || !/^[a-f0-9]{64}$/i.test(packet.candidateDigest) ||
      !isRecord(packet.draft) || !Array.isArray(requested) || requested.length !== REQUIRED.length ||
      new Set(requested).size !== REQUIRED.length ||
      !REQUIRED.every((key) => requested.includes(key))) return held();

  return {
    state: "review-only",
    title: "Kandidat siap diperiksa",
    detail: "Baca-saja. Keputusan Finance dan OTP Owner belum tersedia; posting tetap ditahan.",
    requirements: REQUIRED.map((key) => DECISIONS[key]),
  };
}
