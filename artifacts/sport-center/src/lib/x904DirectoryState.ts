export interface DirectoryUser {
  user_pin: string;
  display_name: string;
  device_uid: number;
  device_role: number;
}
export interface DirectoryMapping {
  membership_id: number | null;
  status: string;
  membership_exists?: boolean;
  membership_status?: string | null;
}
export interface DirectoryReconciliation {
  match_count: number;
  membership_status: string | null;
  mapped_membership_id: number | null;
  verified_mapping_status: string | null;
  mapped_membership_exists?: boolean;
  mapped_membership_status?: string | null;
}
export type DirectoryIdentity = "member" | "nonmember" | "unknown";

/** Display classification only. A verified mapping needs its membership in this database. */
export function directoryMembership(
  user: DirectoryUser,
  mapping?: DirectoryMapping,
  reconciliation?: DirectoryReconciliation,
): { kind: DirectoryIdentity; label: string } {
  if (user.device_role !== 0) return { kind: "unknown", label: "Akun perangkat / pengecualian" };
  const link = mapping?.membership_id != null ? {
    verified: mapping.status === "verified",
    exists: mapping.membership_exists === true,
    status: mapping.membership_status,
  } : reconciliation?.mapped_membership_id != null ? {
    verified: reconciliation.verified_mapping_status === "verified",
    exists: reconciliation.mapped_membership_exists === true,
    status: reconciliation.mapped_membership_status,
  } : null;
  if (link) {
    if (!link.verified) return { kind: "unknown", label: "Mapping perlu verifikasi" };
    if (!link.exists) return { kind: "unknown", label: "Membership pada mapping belum tersedia di lingkungan ini" };
    const status = link.status === "active" ? "aktif" : link.status === "expired" ? "expired" : link.status ?? "tidak diketahui";
    return { kind: "member", label: "Member " + status };
  }
  if (reconciliation) {
    if (Number(reconciliation.match_count) > 1) return { kind: "unknown", label: "Nama cocok lebih dari satu member" };
    if (Number(reconciliation.match_count) === 1) return { kind: "unknown", label: "Kandidat member: " + (reconciliation.membership_status ?? "perlu verifikasi") };
    if (Number(reconciliation.match_count) === 0) return { kind: "nonmember", label: "Tidak ditemukan membership cocok" };
  }
  if (/^VIS\s*00[1-6]$/i.test(user.display_name.trim())) return { kind: "nonmember", label: "Kartu pengunjung" };
  return { kind: "unknown", label: "Belum terverifikasi" };
}

export interface DirectoryAccessUser {
  user_pin: string;
  device_uid: number | null;
  identityMatched: boolean;
  device_group: number;
  enabled: boolean;
}
export interface DirectoryAccessSnapshot {
  available: boolean;
  observedAt: string | null;
  reason?: string;
  users: DirectoryAccessUser[];
}

/** A historical or failed read must never become a current allowed-access badge. */
export function directoryAccess(
  user: DirectoryUser,
  snapshot: DirectoryAccessSnapshot | undefined,
  options: { failed?: boolean; loading?: boolean; pending?: boolean; now?: number } = {},
): { state: "allowed" | "suspended" | "pending" | "unknown"; detail: string | null } {
  const unknown = (detail: string) => ({ state: "unknown" as const, detail });
  if (options.pending) return { state: "pending", detail: "Menunggu perintah dan pembacaan ulang mesin" };
  if (options.failed) return unknown("Status akses gagal dibaca");
  if (options.loading || !snapshot) return unknown("Memuat status akses...");
  if (!snapshot.available) return unknown(snapshot.reason === "INCOMPLETE_ACCESS_SNAPSHOT"
    ? "Pembacaan grup akses belum lengkap" : "Grup akses belum dibaca di lingkungan ini");
  const machine = snapshot.users.find(row => row.user_pin === user.user_pin);
  const age = (options.now ?? Date.now()) - Date.parse(snapshot.observedAt ?? "");
  if (!Number.isFinite(age) || age < 0) return unknown("Waktu snapshot mesin tidak valid");
  if (age >= 300000) return unknown(machine?.identityMatched && machine.device_uid === user.device_uid
    ? "Snapshot mesin kedaluwarsa; grup terakhir: " + machine.device_group : "Snapshot mesin kedaluwarsa");
  if (!machine) return unknown("Tidak ditemukan pada snapshot mesin");
  if (!machine.identityMatched || machine.device_uid !== user.device_uid) return unknown("Identitas mesin tidak cocok");
  if (machine.device_group === 2) return { state: "suspended", detail: null };
  if (machine.device_group === 1 && machine.enabled) return { state: "allowed", detail: null };
  if (!machine.enabled) return unknown("Akun mesin nonaktif; izin akses belum terverifikasi");
  return unknown("Grup " + machine.device_group + "; akses tidak diketahui");
}
