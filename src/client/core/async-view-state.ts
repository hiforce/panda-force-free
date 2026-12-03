/** A view may apply a response only while its request and owning view are still current. */
export class AsyncViewState {
  private request?: AbortController;
  private scheduled?: ReturnType<typeof setTimeout>;

  constructor(private readonly lifetime?: AbortSignal) {}

  start() {
    this.cancel();
    const request = new AbortController();
    this.request = request;
    const signal = this.lifetime ? AbortSignal.any([this.lifetime, request.signal]) : request.signal;
    return { signal, isCurrent: () => this.request === request && !signal.aborted };
  }

  schedule(work: () => void, delay: number) {
    this.cancel();
    if (this.lifetime?.aborted) return;
    this.scheduled = setTimeout(() => {
      this.scheduled = undefined;
      if (!this.lifetime?.aborted) work();
    }, delay);
  }

  cancel() {
    clearTimeout(this.scheduled);
    this.scheduled = undefined;
    const request = this.request;
    this.request = undefined;
    request?.abort();
  }
}
