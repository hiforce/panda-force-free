import { randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readlinkSync,
  renameSync,
  symlinkSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { reportDiagnostic } from "../../shared/diagnostics.js";
import { errorCode } from "../../shared/errors.js";

// Unique segments avoid concurrent renames when old and new Pods briefly overlap.
// Retention applies to the entire app log directory, across restarts and Pods.
const SEGMENT = /^panda-force-\d{17}-[a-f0-9]{32}\.log$/;
const LINK = "panda-force.log";

export interface RotationLimits {
  directory: string;
  maxFileBytes: number;
  maxFiles: number;
}

function missing(error: unknown) {
  return errorCode(error) === "ENOENT";
}

export function createRotatingLog({
  directory,
  maxFileBytes,
  maxFiles,
  now = () => new Date(),
}: RotationLimits & { now?: () => Date }) {
  if (!Number.isSafeInteger(maxFileBytes) || maxFileBytes < 4 || !Number.isSafeInteger(maxFiles) || maxFiles < 1)
    throw new Error("Invalid PandaForce log rotation limits");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const alias = join(directory, LINK);
  try {
    if (!lstatSync(alias).isSymbolicLink() || !SEGMENT.test(readlinkSync(alias)))
      throw new Error(`${alias} must be a PandaForce-managed log link`);
  } catch (error) {
    if (!missing(error)) throw error;
  }
  let current = "";

  function prune() {
    const segments = readdirSync(directory)
      .filter((name) => SEGMENT.test(name))
      .sort()
      .filter((name) => {
        try {
          const info = lstatSync(join(directory, name));
          if (!info.isFile()) throw new Error(`Unexpected log segment type: ${name}`);
          // Applying a smaller size limit also retires oversized old segments.
          if (name !== current && info.size > maxFileBytes) {
            unlinkSync(join(directory, name));
            return false;
          }
          return true;
        } catch (error) {
          if (!missing(error)) throw error;
          return false;
        }
      });
    // Always keep this writer's current segment, even if the system clock changed.
    const others = segments.filter((name) => name !== current);
    for (const name of others.slice(0, Math.max(0, others.length - maxFiles + 1))) {
      const path = join(directory, name);
      try {
        if (!lstatSync(path).isFile()) throw new Error(`Unexpected log segment type: ${name}`);
        unlinkSync(path);
      } catch (error) {
        if (!missing(error)) throw error;
      }
    }
  }

  function publishCurrent() {
    try {
      if (readlinkSync(alias) === current) return;
    } catch (error) {
      if (!missing(error)) throw error;
    }
    const temporary = join(directory, `.panda-force-current-${randomUUID()}`);
    try {
      symlinkSync(current, temporary);
      renameSync(temporary, alias);
    } finally {
      try {
        unlinkSync(temporary);
      } catch (error) {
        if (!missing(error)) reportDiagnostic("logs.cleanup", error);
      }
    }
  }

  function rotate() {
    const stamp = now()
      .toISOString()
      .replace(/[-:TZ.]/g, "");
    const segment = `panda-force-${stamp}-${randomUUID().replaceAll("-", "")}.log`;
    const fd = openSync(
      join(directory, segment),
      constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_EXCL,
      0o600,
    );
    current = segment;
    try {
      publishCurrent();
      prune();
      return fd;
    } catch (error) {
      closeSync(fd);
      throw error;
    }
  }

  function openActiveSegment() {
    let fd: number;
    try {
      fd = openSync(
        join(directory, current),
        constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
    } catch (error) {
      // A replacement process may have pruned the quiet segment. Use the
      // descriptor returned at creation without reopening its name.
      if (!missing(error)) throw error;
      return { fd: rotate(), size: 0 };
    }
    try {
      const info = fstatSync(fd);
      if (!info.isFile()) throw new Error("Invalid active log segment");
      return { fd, size: info.size };
    } catch (error) {
      closeSync(fd);
      throw error;
    }
  }

  function write(value: string | Uint8Array) {
    const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value);
    let offset = 0;
    while (offset < bytes.length) {
      let { fd, size } = openActiveSegment();
      if (size && size + bytes.length - offset > maxFileBytes) {
        closeSync(fd);
        fd = rotate();
        size = 0;
      }
      try {
        const limit = Math.min(offset + maxFileBytes - size, bytes.length);
        let end = limit;
        // Keep UTF-8 characters together at segment boundaries.
        while (end < bytes.length && end > offset && (bytes[end] & 0xc0) === 0x80) end--;
        // A malformed byte sequence can exceed a segment. Preserve bytes and progress.
        if (end === offset) end = limit;
        while (offset < end) {
          const written = writeSync(fd, bytes, offset, end - offset);
          if (!written) throw new Error("Log segment write did not advance");
          offset += written;
        }
      } finally {
        closeSync(fd);
      }
    }
    // A quiet overlapping writer can retain its segment after another writer moved the alias.
    if (bytes.length) publishCurrent();
  }

  closeSync(rotate());
  return {
    write,
    get currentFile() {
      return join(directory, current);
    },
  };
}
