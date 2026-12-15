type Session = {
  status: string;
  startTime: string;
  endTime: string;
  checkedInAt?: unknown;
  completedAt?: unknown;
};

function minutes(time: unknown): number | null {
  if (typeof time !== "string" || !/^(?:[01]\d|2[0-3]):[0-5]\d(?::00)?$|^24:00(?::00)?$/.test(time)) return null;
  const [hour, minute] = time.split(":").map(Number);
  return hour * 60 + minute;
}

export function rescheduleEligibility(session: Session, newDate: unknown, newStart: unknown, newEnd: unknown, today: string): string | null {
  if (!["pending_payment", "paid", "confirmed", "waiting_confirmation"].includes(session.status)) return "Booking berstatus ini tidak dapat direschedule.";
  if (session.checkedInAt || session.completedAt) return "Sesi yang sudah digunakan tidak dapat direschedule.";
  if (typeof newDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(newDate) || newDate < today) return "Tanggal reschedule tidak valid atau sudah lewat.";
  const date = new Date(newDate + "T00:00:00Z");
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== newDate) return "Tanggal reschedule tidak valid.";
  const start = minutes(newStart), end = minutes(newEnd);
  const originalStart = minutes(session.startTime), originalEnd = minutes(session.endTime);
  if (start === null || end === null || originalStart === null || originalEnd === null || end <= start || originalEnd <= originalStart) return "Jam reschedule tidak valid.";
  if (end - start !== originalEnd - originalStart) return "Durasi harus sama dengan booking awal. Perubahan durasi menggunakan alur perubahan tagihan.";
  return null;
}
