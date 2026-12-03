import type { ApplicationRunCallbacks } from "../../../shared/engine/application-tools.js";
import type { CreationLease } from "../contracts.js";
import type { CreationGoalStore } from "../goals/contracts.js";
import type { CreationMessages } from "../messages/service.js";

type NativeControl = Parameters<NonNullable<ApplicationRunCallbacks["control"]>>[0];

/** Delivers steering under the current lease and separates scheduling from acknowledgement. */
export class CreationRunSteering {
  private timer?: ReturnType<typeof setInterval>;
  private connection?: { poll(): Promise<void> };
  private dispatching?: Promise<void>;
  private scheduling = Promise.resolve();
  private observedGoal = 0;
  private stopped = false;

  constructor(
    private readonly lease: CreationLease,
    private readonly signal: AbortSignal,
    private readonly messages: Pick<CreationMessages, "claim" | "read" | "settle"> | undefined,
    private readonly goals: Pick<CreationGoalStore, "read"> | undefined,
    private readonly diagnostic: (error: unknown) => void,
  ) {}

  start(control: NativeControl, initialGoalAt: number) {
    if (this.stopped || (!this.messages && !this.goals)) return;
    if (this.connection) return this.connection;
    this.observedGoal = initialGoalAt;
    const poll = () => this.poll(control);
    this.connection = { poll };
    this.timer = setInterval(() => void poll(), 400);
    this.timer.unref();
    void poll();
    return this.connection;
  }

  stop() {
    this.stopped = true;
    clearInterval(this.timer);
  }

  async drain() {
    await this.dispatching;
  }

  private poll(control: NativeControl) {
    if (this.dispatching || this.stopped) return this.scheduling;
    const scheduled = Promise.withResolvers<void>();
    this.scheduling = scheduled.promise;
    this.dispatching = this.deliver(control, scheduled.resolve)
      .catch(this.diagnostic)
      .finally(() => {
        this.dispatching = undefined;
        scheduled.resolve();
      });
    return this.scheduling;
  }

  private async deliver(control: NativeControl, scheduled: () => void) {
    if (this.signal.aborted) return;
    const goal = await this.goals?.read(this.lease.owner, this.lease.taskId);
    if (goal && goal.at > this.observedGoal) {
      this.observedGoal = goal.at;
      const sent = control.steer(
        "The creation goal changed. Read panda_creation_context and apply its current goal before continuing or saving. A cleared goal removes that guidance without undoing the document or user requirements.",
      );
      scheduled();
      await sent;
      return;
    }
    const messages = this.messages;
    if (!messages) return;
    const message = await messages.claim(this.lease);
    if (!message) return;
    try {
      const payload = await messages.read(message);
      this.signal.throwIfAborted();
      const sent = control.steer(
        "Accepted user update " +
          message.id +
          ". Read panda_creation_context for current skills and attachments before saving. User text:\n" +
          payload.prompt,
      );
      scheduled();
      await sent;
      await messages.settle(this.lease, message.id, "delivered");
    } catch (error) {
      await messages.settle(this.lease, message.id, "uncertain");
      if (!this.signal.aborted) this.diagnostic(error);
    }
  }
}
