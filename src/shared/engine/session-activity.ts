interface SessionActivity {
  readonly lastActivityAt?: unknown;
  readonly updatedAt?: unknown;
  readonly recencyAt?: unknown;
}

export function threadLastActivityAt(thread: object = {}) {
  const activity = thread as SessionActivity;
  const candidates = [activity.lastActivityAt, activity.updatedAt || activity.recencyAt];
  return Math.max(
    0,
    ...candidates.map((value) => (Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : 0)),
  );
}
