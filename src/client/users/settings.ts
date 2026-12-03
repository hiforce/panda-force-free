import { SettingsPageLifetime } from "../ui/settings-page-lifetime.js";
import type { Translate, MessageId } from "../../shared/i18n/messages.js";
import { getBrowserI18n } from "../i18n/index.js";
import { usersRequest } from "./api.js";
import { beginPasswordRecovery } from "./recovery.js";
import { createUsersSettingsView, type Mail, type Member, type Self } from "./settings-view.js";

interface ReceiptIds {
  invite: string;
  bind: string;
}

/** Each opening owns its reads, notices and drafts; confirmed receipt IDs outlive the view. */
export function createUsersSettings(t: Translate) {
  const receipts: ReceiptIds = { invite: crypto.randomUUID(), bind: crypto.randomUUID() };
  let mounted: ReturnType<typeof mountUsersSettings> | undefined;
  getBrowserI18n().subscribe(() => mounted?.translate());
  return {
    show(element: HTMLElement) {
      mounted?.dispose();
      mounted = mountUsersSettings(t, element, receipts);
    },
    hide() {
      mounted?.dispose();
      mounted = undefined;
    },
  };
}

function mountUsersSettings(t: Translate, host: HTMLElement, receipts: ReceiptIds) {
  const lifetime = new SettingsPageLifetime();
  const signal = lifetime.signal;
  let self: Self | null = null;
  let mail: Mail | null = null;
  let members: Member[] = [];
  let busy = false;
  let refreshing: Promise<void> | null = null;
  let reading: AbortController | null = null;
  const view = createUsersSettingsView(t, host, signal, {
    retry: () => {
      void refresh();
    },
    resetPassword: () => {
      if (self) beginPasswordRecovery(self.username, true);
    },
    invite: (fields, accepted) =>
      void execute(async () => {
        await withReceipt("invite", "", { email: fields.get("email"), role: fields.get("role") });
        accepted();
      }, "users.inviteQueued"),
    bindEmail: (fields) =>
      void execute(() => withReceipt("bind", "/email", { email: fields.get("email") }), "users.bindQueued"),
    saveMail: (fields, accepted) =>
      void execute(async () => {
        mail = await api<Mail>("/mail", "PUT", {
          ...Object.fromEntries(fields),
          revision: mail?.revision ?? 0,
          port: Number(fields.get("port")),
        });
        accepted();
      }, "users.smtpSaved"),
    updateMember,
  });

  async function api<T>(path: string, method = "GET", body?: unknown, requestSignal?: AbortSignal): Promise<T> {
    signal.throwIfAborted();
    const value = await usersRequest<T>(
      t,
      "/api/local-users" + path,
      method,
      body,
      AbortSignal.any([signal, requestSignal ?? AbortSignal.timeout(method === "GET" ? 10000 : 35000)]),
    );
    signal.throwIfAborted();
    return value;
  }

  async function withReceipt(name: keyof ReceiptIds, path: string, fields: Record<string, FormDataEntryValue | null>) {
    const operationId = receipts[name];
    await api(path, "POST", { ...fields, operationId });
    if (receipts[name] === operationId) receipts[name] = crypto.randomUUID();
  }

  function controls() {
    view.controls(busy, Boolean(refreshing), Boolean(self?.smtpConfigured), self !== null);
  }

  function refresh() {
    if (refreshing) return refreshing;
    if (signal.aborted) return Promise.resolve();
    const controller = new AbortController();
    reading = controller;
    refreshing = load(controller).finally(() => {
      controller.abort();
      refreshing = null;
      reading = null;
      if (!signal.aborted) controls();
    });
    controls();
    return refreshing;
  }

  async function load(controller: AbortController) {
    const requestSignal = AbortSignal.any([controller.signal, signal, AbortSignal.timeout(10000)]);
    if (!self) view.notice(t("common.loading"), true);
    try {
      const next = await api<Self>("/self", "GET", undefined, requestSignal);
      if (requestSignal.aborted) return;
      if (next.role === "admin") {
        const [settings, list] = await Promise.all([
          self ? Promise.resolve(mail) : api<Mail>("/mail", "GET", undefined, requestSignal),
          api<{ users: Member[] }>("", "GET", undefined, requestSignal),
        ]);
        if (requestSignal.aborted) return;
        mail = settings;
        members = list.users;
      }
      if (!self) view.render(next, mail, members);
      else {
        view.paintProfile(next);
        view.paintMembers(next, members);
      }
      self = next;
      view.notice("");
    } catch (error) {
      if (!controller.signal.aborted && !signal.aborted)
        view.notice(requestSignal.aborted || !(error instanceof Error) ? t("users.unavailable") : error.message, true);
    }
  }

  async function execute(work: () => Promise<void>, success?: MessageId) {
    if (busy || signal.aborted) return;
    busy = true;
    controls();
    view.notice("");
    try {
      reading?.abort();
      await refreshing;
      if (signal.aborted) return;
      await work();
      if (signal.aborted) return;
      await refresh();
      if (!signal.aborted && success) view.notice(t(success));
    } catch (error) {
      if (!signal.aborted) view.notice(error instanceof Error ? error.message : t("users.unavailable"));
    } finally {
      if (!signal.aborted) {
        busy = false;
        controls();
      }
    }
  }

  function updateMember(id: string, change: { role: string } | { toggle: true } | { resend: true }) {
    const member = members.find((item) => item.id === id);
    if (!member) return;
    const { revision } = member;
    void execute(async () => {
      if ("resend" in change) await api("/resend", "POST", { id, revision, operationId: crypto.randomUUID() });
      else
        await api("/update", "POST", { id, revision, ...("toggle" in change ? { enabled: !member.enabled } : change) });
    });
  }

  view.displayLoading();
  void refresh();
  lifetime.interval(() => {
    if (!busy) void refresh();
  }, 5000);
  return {
    translate() {
      if (self) {
        view.translate(self, mail, members);
        controls();
      }
    },
    dispose() {
      lifetime.invalidate();
      view.clearPasswords();
    },
  };
}
