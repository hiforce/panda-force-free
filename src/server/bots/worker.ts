import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { isRecord } from "../../shared/records.js";
import type { ApplicationToolEngine } from "../../shared/engine/application-tools.js";
import type { BotConfig, BotTask } from "../../shared/bots/contracts.js";
import { botTaskAction, botHasCallbackDecision } from "../../shared/bots/actions.js";
import type { BotRepository } from "./repository.js";
import { botRequest } from "./network.js";
import { evaluateBotTask } from "./decision-run.js";
import { applicationRunFailure } from "../../shared/engine/application-failure.js";

export class BotWorker {
  private timer: ReturnType<typeof setInterval> | null = null;
  private active = new Map<string, { controller: AbortController; promise: Promise<void>; botId: string }>();
  private stopped = false;
  private nextCleanup = 0;
  private ticking: Promise<void> | null = null;
  constructor(
    private store: BotRepository,
    private engine: (bot: BotConfig) => ApplicationToolEngine,
    private scratchRoot: string,
    private send: typeof botRequest = botRequest,
  ) {}
  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), 1000);
    this.timer.unref();
    this.tick();
  }
  interrupt(id: string) {
    this.active.get(id)?.controller.abort();
  }
  tick() {
    if (this.stopped) return Promise.resolve();
    if (this.ticking) return this.ticking;
    const work = this.drain()
      .catch(() => {})
      .finally(() => {
        if (this.ticking === work) this.ticking = null;
      });
    this.ticking = work;
    return work;
  }
  private async drain() {
    if (Date.now() >= this.nextCleanup) {
      this.nextCleanup = Date.now() + 60000;
      try {
        if ((await this.store.cleanup()) === 100) this.nextCleanup = Date.now() + 1000;
      } catch {}
    }
    while (!this.stopped && this.active.size < 4) {
      let claim;
      try {
        claim = await this.store.claim([...this.active.values()].map((item) => item.botId));
      } catch {
        return;
      }
      if (!claim) return;
      if (this.stopped) {
        claim.task.status = "queued";
        await this.store.update(claim.task, claim.lease, true);
        return;
      }
      const controller = new AbortController();
      const promise = this.run(claim, controller)
        .catch(() => {})
        .finally(() => {
          this.active.delete(claim.task.id);
          this.tick();
        });
      this.active.set(claim.task.id, { controller, promise, botId: claim.bot.id });
    }
  }
  private async run(
    { task, bot, lease }: { task: BotTask; bot: BotConfig; lease: string },
    controller: AbortController,
  ) {
    const assertLease = async () => {
      controller.signal.throwIfAborted();
      const alive = await this.store.heartbeat(task.id, lease);
      controller.signal.throwIfAborted();
      if (!alive) throw new Error("Lease lost");
    };
    const heartbeat = setInterval(() => {
      void assertLease().catch(() => controller.abort());
    }, 10000);
    let callbackDispatched = false;
    let callbackFinalSaved = false;
    try {
      if (!task.decision || task.decision === "review") {
        await mkdir(join(this.scratchRoot, bot.id), { recursive: true, mode: 0o700 });
        // Bound retained context while keeping all internal sessions protected across restarts.
        bot = await this.store.prepareSession(bot.owner, bot.id);
        const outcome = await evaluateBotTask(
          { task, bot, lease, signal: controller.signal, assertLease },
          (resolved) => this.engine(resolved),
          this.store,
          (url, signal) => this.send(url, { method: "GET", maxBytes: 8000000, signal }),
        );
        if (outcome === "deferred") return;
      }
      if (!task.decision || task.decision === "review") {
        task.status = "review";
        await this.store.update(task, lease, true);
        return;
      }
      const callback = botTaskAction(task, task.decision)?.callback;
      if (!callback) {
        task.status = botHasCallbackDecision(task)
          ? "review"
          : task.input.actions === undefined && task.decision === "keep"
            ? "kept"
            : "completed";
        if (task.status === "review") task.reason = "The selected action requires a configured callback";
        await this.store.update(task, lease, true);
        return;
      }
      if (!(await this.store.bot(bot.owner, bot.id)).callbackHosts.includes(new URL(callback.url).hostname))
        throw new Error("Callback host no longer allowed");
      await assertLease();
      await this.store.event(task.id, "callback_dispatch", "POST " + callback.url);
      callbackDispatched = true;
      const response = await this.send(callback.url, {
        method: "POST",
        body: JSON.stringify({
          ...callback.body,
          reason: task.reason,
          ...(task.imageEvidence ? { imageEvidence: task.imageEvidence } : {}),
        }),
        headers: {
          "content-type": "application/json",
          "idempotency-key": "panda-bot-" + task.id + (task.input.actions !== undefined ? ":" + task.decision : ""),
        },
        maxBytes: 65536,
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
      });
      await assertLease();
      let accepted = response.status >= 200 && response.status < 300;
      let body: unknown;
      try {
        body = JSON.parse(response.body.toString("utf8"));
      } catch {}
      if (isRecord(body) && (body.success === false || body.ok === false)) accepted = false;
      if (callback.success) {
        let selected: unknown = body;
        for (const segment of callback.success.path.split("."))
          selected = isRecord(selected) ? selected[segment] : undefined;
        accepted = accepted && selected === callback.success.equals;
      }
      task.status = accepted ? (task.input.actions !== undefined ? "completed" : "discarded") : "callback_failed";
      task.callbackStatus = accepted ? "succeeded" : "failed";
      await this.store.update(task, lease, true);
      callbackFinalSaved = true;
      const failureDetails = accepted
        ? ""
        : isRecord(body)
          ? [body.code, body.displayText, body.error]
              .filter((value): value is string => typeof value === "string" && value.length > 0)
              .join("; ")
              .slice(0, 1000)
          : `content-type=${response.type}`;
      await this.store.event(
        task.id,
        "callback_response",
        `HTTP ${response.status}; ${task.status}${failureDetails ? "; " + failureDetails : ""}`,
      );
    } catch (error) {
      if (callbackFinalSaved) return;
      if (!callbackDispatched && !controller.signal.aborted && applicationRunFailure(error) === "rateLimited") {
        try {
          await this.store.deferExecution(task, lease);
        } catch {}
        return;
      }
      task.status = callbackDispatched ? "callback_unknown" : "review";
      if (!callbackDispatched) {
        task.reason = "Processing interrupted or unavailable; manual review required";
        task.failure = "execution";
      }
      try {
        await this.store.update(task, lease, true);
        await this.store.event(task.id, "interrupted", task.status);
      } catch {}
    } finally {
      clearInterval(heartbeat);
    }
  }
  async close() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    for (const a of this.active.values()) a.controller.abort();
    await this.ticking;
    await Promise.allSettled([...this.active.values()].map((a) => a.promise));
  }
}
