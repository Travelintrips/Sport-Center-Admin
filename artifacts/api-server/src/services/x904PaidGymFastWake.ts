import { processX904NonmemberDailyAccess } from "./x904NonmemberDailyAccessWorker";
import { processPaidVisRecoveryCycle } from "./x904PaidVisRecoveryCycle";
import { recoverUnallocatedPaidGymVis } from "./x904GymVisitorCardReservations";

/**
 * A post-commit wake-up for an already confirmed Gym guest payment.
 * Existing X904 worker still owns eligibility, UID, membership, RLS and command
 * idempotency. This only avoids waiting for the next 60-second timer tick.
 * It never writes to the device, marks a grant active, or bypasses read-back.
 */
let running = false;
let rerunRequested = false;
const pendingFastWakeTasks = new Set<Promise<unknown>>();

// Preserve the original promise and error semantics. Track the complete
// detached operation (including an eligibility read that may schedule a wake),
// not individual SQL calls: a gap between queries is not a quiescent worker.
export function trackX904FastWakeTask<T>(task: Promise<T>): Promise<T> {
  pendingFastWakeTasks.add(task);
  const settled = () => { pendingFastWakeTasks.delete(task); };
  void task.then(settled, settled);
  return task;
}

// A lifecycle observer for callers that require quiescence (e.g. fixture
// reset or controlled shutdown). Never starts, retries or cancels work.
// Recheck after settling because an admission task may have queued a wake.
export async function waitForX904FastWakeIdle(): Promise<void> {
  while (pendingFastWakeTasks.size > 0) {
    await Promise.allSettled([...pendingFastWakeTasks]);
  }
}

export function wakeX904PaidGymAfterConfirmation(
  eligibleCommittedPayment: boolean,
  // Process committed grants before looking for unallocated cards. The
  // shared helper runs a second guarded pass only if it recovers a card.
  run: () => Promise<void> = () => processPaidVisRecoveryCycle(
    () => processX904NonmemberDailyAccess(),
    () => recoverUnallocatedPaidGymVis(),
  ),
): boolean {
  // Enable the already-tested post-commit wake by default for eligible paid Gym
  // confirmations; explicit false remains an immediate operational kill switch.
  // The normal 60-second worker and all physical ACK/read-back checks are intact.
  if (process.env.GYM_X904_PAID_GYM_FAST_WAKE_ENABLED === "false" ||
      !eligibleCommittedPayment) return false;
  if (running) {
    // Coalesce concurrent confirmations. Avoid losing a second paid guest when
    // the first worker cycle has already loaded its pending-grant candidates.
    rerunRequested = true;
    return true;
  }
  running = true;
  void trackX904FastWakeTask(Promise.resolve().then(async () => {
    try {
      // One outstanding pass per burst. A handover can also arrive while
      // the follow-up is waiting for I/O, after it has selected its grants.
      // Only another committed event can request a pass, never an error.
      for (;;) {
        try {
          await run();
        } catch (error) {
          console.error("[x904-paid-gym-fast-wake] worker wake failed; scheduled worker remains fallback",
            error instanceof Error ? error.message : String(error));
        }
        if (!rerunRequested || process.env.GYM_X904_PAID_GYM_FAST_WAKE_ENABLED === "false") break;
        rerunRequested = false;
      }
    } finally {
      running = false;
      rerunRequested = false;
    }
  }));
  return true;
}
