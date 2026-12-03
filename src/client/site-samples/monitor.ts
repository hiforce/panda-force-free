import { terminalBuildRun } from "../../shared/builds/run.js";
import type { Translate } from "../../shared/i18n/messages.js";
import { AsyncViewState } from "../core/async-view-state.js";
import { PluginApiError } from "../core/http-errors.js";
import { errorText } from "../i18n/index.js";
import { BuildSampleProgressView, type SampleAction, type SampleBuildView } from "./progress-view.js";

export type { SampleBuildView } from "./progress-view.js";
export interface SampleMonitorApi<Source, Job extends SampleBuildView> {
  lookup(source: Source): Promise<{ build: Job | null }>;
  start(id: string, source: Source): Promise<{ build: Job }>;
  detail(id: string): Promise<{ build: Job; logs: string }>;
  cancel(id: string): Promise<{ build: Job }>;
  pages(id: string): Promise<{ pages: string[] }>;
  preview(id: string, path: string): Promise<string>;
  download(id: string): Promise<Blob>;
}

interface SampleMonitorOptions<Job> {
  completed?: (job: Job) => void | Promise<void>;
  illustration?: (target: HTMLElement) => void;
  canStart?: () => boolean;
}

interface MountedSample<Source, Job> {
  readonly source: Source;
  readonly view: BuildSampleProgressView;
  request: number;
  job: Job | null;
  busy: boolean;
  error: string;
  pendingId: string;
  notified?: string;
  reporting?: { id: string; pending: Promise<void> };
}

export function createBuildSampleMonitor<Source, Job extends SampleBuildView>(
  t: Translate,
  api: SampleMonitorApi<Source, Job>,
  options: SampleMonitorOptions<Job> = {},
) {
  return new BuildSampleMonitor(t, api, options);
}

/** One mounted sample owns its receipt, refresh timer and late responses. */
class BuildSampleMonitor<Source, Job extends SampleBuildView> {
  private readonly refresh = new AsyncViewState();
  private mounted?: MountedSample<Source, Job>;

  constructor(
    private readonly t: Translate,
    private readonly api: SampleMonitorApi<Source, Job>,
    private readonly options: SampleMonitorOptions<Job>,
  ) {}

  async mount(host: HTMLElement, value: Source) {
    this.clear();
    const source = structuredClone(value);
    const session: MountedSample<Source, Job> = {
      source,
      view: new BuildSampleProgressView(
        host,
        this.t,
        this.api,
        this.options.illustration,
        (action) => void this.action(session, action),
      ),
      request: 1,
      job: null,
      busy: true,
      error: "",
      pendingId: "",
    };
    this.mounted = session;
    const request = session.request;
    this.render(session);
    try {
      const result = await this.api.lookup(source);
      if (!this.owns(session, request)) return;
      session.job = result.build;
      this.render(session);
      await this.collected(session, request);
    } catch (error) {
      this.reportFailure(session, request, error);
    } finally {
      this.finishCommand(session, request);
    }
  }

  clear() {
    const current = this.mounted;
    this.mounted = undefined;
    this.refresh.cancel();
    current?.view.clear();
  }

  private owns(session: MountedSample<Source, Job>, request: number) {
    return this.mounted === session && session.request === request;
  }

  private render(session: MountedSample<Source, Job>) {
    session.view.render(session, this.options.canStart);
  }

  private schedule(session: MountedSample<Source, Job>) {
    this.refresh.cancel();
    const job = session.job;
    if (
      job &&
      (!terminalBuildRun(job) || (job.phase === "completed" && job.artifactAvailable && session.notified !== job.id))
    )
      this.refresh.schedule(() => void this.poll(session), 2000);
  }

  private async collected(session: MountedSample<Source, Job>, request: number) {
    const job = session.job;
    if (job?.phase !== "completed" || !job.artifactAvailable) return;
    await session.view.showPreview(job.id);
    if (!this.owns(session, request) || session.job?.id !== job.id || session.notified === job.id) return;
    if (session.reporting?.id === job.id) return session.reporting.pending;
    const notification = { id: job.id, pending: Promise.resolve(this.options.completed?.(job)) };
    session.reporting = notification;
    try {
      await notification.pending;
      if (this.mounted === session && session.job?.id === job.id) session.notified = job.id;
    } finally {
      if (session.reporting === notification) session.reporting = undefined;
    }
  }

  private async poll(session: MountedSample<Source, Job>) {
    if (this.mounted !== session || !session.job || session.busy) return;
    const request = ++session.request;
    try {
      const result = await this.api.detail(session.job.id);
      if (!this.owns(session, request)) return;
      session.job = result.build;
      session.error = "";
      session.view.logs(result.logs);
      this.render(session);
      await this.collected(session, request);
    } catch (error) {
      if (!this.owns(session, request)) return;
      this.reportFailure(session, request, error);
      if (error instanceof PluginApiError && error.status === 404) {
        session.job = null;
        this.resetPreview(session);
      }
      this.render(session);
    } finally {
      if (this.owns(session, request)) this.schedule(session);
    }
  }

  private async action(session: MountedSample<Source, Job>, action: SampleAction) {
    if (this.mounted !== session || session.busy) return;
    const current = session.job;
    if (action === "download" && !current?.artifactAvailable) return;
    if (action === "cancel" && !current) return;
    const request = ++session.request;
    this.refresh.cancel();
    session.busy = true;
    session.error = "";
    this.render(session);
    try {
      if (action === "download") {
        const id = current!.id;
        const blob = await this.api.download(id);
        if (this.owns(session, request)) session.view.download(id, blob);
        return;
      }
      const result =
        action === "cancel"
          ? await this.api.cancel(current!.id)
          : await this.api.start((session.pendingId ||= crypto.randomUUID()), session.source);
      if (!this.owns(session, request)) return;
      if (current?.id !== result.build.id) this.resetPreview(session);
      session.job = result.build;
      session.pendingId = "";
      this.render(session);
      await this.collected(session, request);
    } catch (error) {
      this.reportFailure(session, request, error);
    } finally {
      this.finishCommand(session, request);
    }
  }

  private resetPreview(session: MountedSample<Source, Job>) {
    session.notified = undefined;
    session.reporting = undefined;
    session.view.resetPreview();
  }

  private reportFailure(session: MountedSample<Source, Job>, request: number, error: unknown) {
    if (this.owns(session, request))
      session.error = errorText(error instanceof PluginApiError ? error.payload : null, this.t, "builds.unavailable");
  }

  private finishCommand(session: MountedSample<Source, Job>, request: number) {
    if (!this.owns(session, request)) return;
    session.busy = false;
    this.render(session);
    this.schedule(session);
  }
}
