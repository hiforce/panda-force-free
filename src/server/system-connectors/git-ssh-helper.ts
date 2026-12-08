/**
 * Invoked only by a repository's managed core.sshCommand. It forwards Git wire
 * protocol bytes to the loopback connector transport, never retrieves private keys.
 */
import { connect } from "node:net";
import { gitSshFrame, gitSshHeaderLimit, gitSshMaximumFrame } from "../../shared/connectors/git-ssh-wire.js";

const [rawPort, id, capability, ...args] = process.argv.slice(2);
const port = Number(rawPort);
if (
  !Number.isInteger(port) ||
  port < 1 ||
  port > 65535 ||
  !/^[a-f0-9]{64}$/.test(id ?? "") ||
  !/^[a-f0-9]{64}$/.test(capability ?? "")
) {
  console.error("Git connector configuration is invalid");
  process.exit(1);
}
const header = JSON.stringify({ id, capability, args }) + "\n";
if (Buffer.byteLength(header) > gitSshHeaderLimit) process.exit(1);
const socket = connect({ host: "127.0.0.1", port, allowHalfOpen: true });
let received = Buffer.alloc(0),
  ready = false,
  done = false,
  code = 1;
function fail() {
  if (done) return;
  done = true;
  code = 1;
  process.exitCode = 1;
  process.stdin.unpipe(socket);
  process.stdin.pause();
  socket.destroy();
}
socket.setTimeout(15000, fail);
socket.once("connect", () => socket.write(header));
socket.on("error", fail);
socket.on("data", (bytes: Buffer) => {
  if (done) return;
  received = Buffer.concat([received, bytes]);
  while (received.length >= 5) {
    const kind = received[0],
      length = received.readUInt32BE(1);
    if (length > gitSshMaximumFrame) return fail();
    if (received.length < length + 5) return;
    const body = received.subarray(5, 5 + length);
    received = received.subarray(5 + length);
    if (kind === gitSshFrame.ready && !ready && length === 0) {
      ready = true;
      socket.setTimeout(0);
      process.stdin.pipe(socket, { end: true });
    } else if ((kind === gitSshFrame.stdout || kind === gitSshFrame.stderr) && ready) {
      const output = kind === gitSshFrame.stdout ? process.stdout : process.stderr;
      if (!output.write(body)) {
        socket.pause();
        output.once("drain", () => {
          if (!done) socket.resume();
        });
      }
    } else if (kind === gitSshFrame.exit && length === 1) {
      code = body[0]!;
      done = true;
      process.exitCode = code;
      process.stdin.unpipe(socket);
      process.stdin.pause();
      socket.destroy();
      return;
    } else return fail();
  }
});
socket.on("close", () => {
  process.stdin.unpipe(socket);
  process.stdin.pause();
  if (!done) {
    console.error("Git connector transport unavailable");
    code = 1;
  }
  process.exitCode = code;
});
