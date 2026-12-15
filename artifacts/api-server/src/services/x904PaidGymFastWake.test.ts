import { jest } from "@jest/globals";

const scan = jest.fn<() => Promise<void>>();
const recover = jest.fn<() => Promise<number>>();
jest.unstable_mockModule("./x904NonmemberDailyAccessWorker", () => ({
  processX904NonmemberDailyAccess: scan,
}));
jest.unstable_mockModule("./x904GymVisitorCardReservations", () => ({
  recoverUnallocatedPaidGymVis: recover,
}));
const { wakeX904PaidGymAfterConfirmation, trackX904FastWakeTask, waitForX904FastWakeIdle } = await import("./x904PaidGymFastWake.js");
const flush = async () => {
  await new Promise<void>(resolve => setImmediate(resolve));
  await new Promise<void>(resolve => setImmediate(resolve));
};

describe("paid Gym post-commit wake with opt-out and intact periodic fallback", () => {
  const saved = process.env.GYM_X904_PAID_GYM_FAST_WAKE_ENABLED;
  afterEach(async () => {
    if (saved === undefined) delete process.env.GYM_X904_PAID_GYM_FAST_WAKE_ENABLED;
    else process.env.GYM_X904_PAID_GYM_FAST_WAKE_ENABLED = saved;
    await waitForX904FastWakeIdle();
  });
  test("eligible committed payment wakes worker by default", async () => {
    delete process.env.GYM_X904_PAID_GYM_FAST_WAKE_ENABLED;
    const run = jest.fn<() => Promise<void>>().mockResolvedValue(undefined);
    expect(wakeX904PaidGymAfterConfirmation(true, run)).toBe(true);
    await flush();
    expect(run).toHaveBeenCalledTimes(1);
  });
  test("explicit false disables wake without affecting periodic worker", async () => {
    process.env.GYM_X904_PAID_GYM_FAST_WAKE_ENABLED = "false";
    const run = jest.fn<() => Promise<void>>().mockResolvedValue(undefined);
    expect(wakeX904PaidGymAfterConfirmation(true, run)).toBe(false);
    await flush();
    expect(run).not.toHaveBeenCalled();
  });
  test("unconfirmed or unrelated payment never triggers", async () => {
    process.env.GYM_X904_PAID_GYM_FAST_WAKE_ENABLED = "true";
    const run = jest.fn<() => Promise<void>>().mockResolvedValue(undefined);
    expect(wakeX904PaidGymAfterConfirmation(false, run)).toBe(false);
    await flush();
    expect(run).not.toHaveBeenCalled();
  });
  test("confirmed guest invokes existing worker on next microtask", async () => {
    process.env.GYM_X904_PAID_GYM_FAST_WAKE_ENABLED = "true";
    const run = jest.fn<() => Promise<void>>().mockResolvedValue(undefined);
    expect(wakeX904PaidGymAfterConfirmation(true, run)).toBe(true);
    await flush();
    expect(run).toHaveBeenCalledTimes(1);
  });
  test("a failed first wake still executes the coalesced second payment wake", async () => {
    delete process.env.GYM_X904_PAID_GYM_FAST_WAKE_ENABLED;
    let rejectFirst: ((error: Error) => void) | undefined;
    const first = new Promise<void>((_resolve, reject) => { rejectFirst = reject; });
    const run = jest.fn<() => Promise<void>>()
      .mockImplementationOnce(() => first)
      .mockResolvedValue(undefined);
    expect(wakeX904PaidGymAfterConfirmation(true, run)).toBe(true);
    await flush();
    expect(wakeX904PaidGymAfterConfirmation(true, run)).toBe(true);
    rejectFirst?.(new Error("ISOLATED_TRANSIENT_WORKER_FAILURE"));
    await flush();
    expect(run).toHaveBeenCalledTimes(2);
  });
  test("one failed wake remains bounded and does not create a retry storm", async () => {
    delete process.env.GYM_X904_PAID_GYM_FAST_WAKE_ENABLED;
    const run = jest.fn<() => Promise<void>>().mockRejectedValue(new Error("ISOLATED_DB_UNAVAILABLE"));
    expect(wakeX904PaidGymAfterConfirmation(true, run)).toBe(true);
    await flush();
    expect(run).toHaveBeenCalledTimes(1);
  });
  test("quiescence waits for the whole worker including the coalesced second cycle", async () => {
    delete process.env.GYM_X904_PAID_GYM_FAST_WAKE_ENABLED;
    let releaseFirst!: () => void;
    let releaseSecond!: () => void;
    const first = new Promise<void>(resolve => { releaseFirst = resolve; });
    const second = new Promise<void>(resolve => { releaseSecond = resolve; });
    const run = jest.fn<() => Promise<void>>()
      .mockImplementationOnce(() => first)
      .mockImplementationOnce(() => second);
    expect(wakeX904PaidGymAfterConfirmation(true, run)).toBe(true);
    expect(wakeX904PaidGymAfterConfirmation(true, run)).toBe(true);
    let idle = false;
    const drain = waitForX904FastWakeIdle().then(() => { idle = true; });
    try {
      await flush();
      expect(run).toHaveBeenCalledTimes(1);
      expect(idle).toBe(false);
      releaseFirst();
      await flush();
      expect(run).toHaveBeenCalledTimes(2);
      expect(idle).toBe(false);
    } finally {
      releaseFirst();
      releaseSecond();
      await drain;
    }
    expect(idle).toBe(true);
  });
  test("quiescence follows a detached eligibility read that schedules a later worker", async () => {
    delete process.env.GYM_X904_PAID_GYM_FAST_WAKE_ENABLED;
    let releaseAdmission!: () => void;
    let releaseWorker!: () => void;
    const admission = new Promise<void>(resolve => { releaseAdmission = resolve; });
    const worker = new Promise<void>(resolve => { releaseWorker = resolve; });
    const run = jest.fn<() => Promise<void>>(() => worker);
    const task = admission.then(() => wakeX904PaidGymAfterConfirmation(true, run));
    expect(trackX904FastWakeTask(task)).toBe(task);
    let idle = false;
    const drain = waitForX904FastWakeIdle().then(() => { idle = true; });
    try {
      await flush();
      expect(run).not.toHaveBeenCalled();
      expect(idle).toBe(false);
      releaseAdmission();
      await flush();
      expect(run).toHaveBeenCalledTimes(1);
      expect(idle).toBe(false);
    } finally {
      releaseAdmission();
      releaseWorker();
      await drain;
    }
    expect(idle).toBe(true);
  });
  test("a rejected tracked task retains its rejection and is removed from the drain", async () => {
    const error = new Error("ISOLATED_ADMISSION_FAILURE");
    const task = Promise.reject(error);
    expect(trackX904FastWakeTask(task)).toBe(task);
    await expect(task).rejects.toBe(error);
    await waitForX904FastWakeIdle();
  });
  test("new handovers arriving during the follow-up trigger one more guarded pass", async () => {
    delete process.env.GYM_X904_PAID_GYM_FAST_WAKE_ENABLED;
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const run = jest.fn<() => Promise<void>>()
      .mockResolvedValueOnce(undefined)
      .mockImplementationOnce(() => pending)
      .mockResolvedValue(undefined);
    try {
      wakeX904PaidGymAfterConfirmation(true, run);
      wakeX904PaidGymAfterConfirmation(true, run);
      await flush();
      expect(run).toHaveBeenCalledTimes(2);
      for (let i = 0; i < 6; i++) expect(wakeX904PaidGymAfterConfirmation(true, run)).toBe(true);
      expect(run).toHaveBeenCalledTimes(2);
    } finally {
      release();
      await waitForX904FastWakeIdle();
    }
    expect(run).toHaveBeenCalledTimes(3);
  });
  test("an opt-out while running cancels the queued pass without interrupting work in flight", async () => {
    delete process.env.GYM_X904_PAID_GYM_FAST_WAKE_ENABLED;
    const run = jest.fn(async () => { process.env.GYM_X904_PAID_GYM_FAST_WAKE_ENABLED = "false"; });
    wakeX904PaidGymAfterConfirmation(true, run);
    wakeX904PaidGymAfterConfirmation(true, run);
    await waitForX904FastWakeIdle();
    expect(run).toHaveBeenCalledTimes(1);
  });
  test("verified grants start before VIS recovery and newly allocated cards get a second pass", async () => {
    delete process.env.GYM_X904_PAID_GYM_FAST_WAKE_ENABLED;
    const events: string[] = [];
    let finish!: (count: number) => void;
    const blocked = new Promise<number>(resolve => { finish = resolve; });
    scan.mockImplementation(async () => { events.push("paid"); });
    recover.mockImplementation(async () => { events.push("recovery"); return blocked; });
    try {
      expect(wakeX904PaidGymAfterConfirmation(true)).toBe(true);
      await flush();
      expect(events).toEqual(["paid", "recovery"]);
    } finally {
      finish(1);
      await waitForX904FastWakeIdle();
      scan.mockReset();
      recover.mockReset();
    }
    expect(events).toEqual(["paid", "recovery", "paid"]);
  });
  test("simultaneous callbacks coalesce into at most one follow-up cycle", async () => {
    process.env.GYM_X904_PAID_GYM_FAST_WAKE_ENABLED = "true";
    let release: (() => void) | undefined;
    const run = jest.fn<() => Promise<void>>()
      .mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; }))
      .mockResolvedValue(undefined);
    expect(wakeX904PaidGymAfterConfirmation(true, run)).toBe(true);
    await flush();
    expect(wakeX904PaidGymAfterConfirmation(true, run)).toBe(true);
    expect(wakeX904PaidGymAfterConfirmation(true, run)).toBe(true);
    expect(run).toHaveBeenCalledTimes(1);
    release?.();
    await flush();
    expect(run).toHaveBeenCalledTimes(2);
  });
});
