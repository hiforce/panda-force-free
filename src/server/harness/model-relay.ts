import {
  ProviderFailure,
  modelDecoder,
  sendModelRequest,
  type ModelProtocol,
  type ModelTransport,
} from "../../ai-core/index.js";
import type { Admission, ChargeTarget } from "../security/control/admission.js";

type GatewayMeter = {
  channel: "gateway";
  detached: true;
  failed: boolean;
  uncertain?: boolean;
  actual?: { tokens: number };
};
export const gatewayFailure = (status: number) =>
  Response.json({ error: { message: "Model connection unavailable" } }, { status });

// Preserve the native CLI stream byte-for-byte, even for vendor-specific events.
// Parsing is observational here. A missing receipt is never replaced with an estimate.
function observe(protocol: ModelProtocol, streaming: boolean, meter: GatewayMeter) {
  let decoder: ReturnType<typeof modelDecoder> | undefined = modelDecoder(protocol, streaming, () => {});
  function invalid(error: unknown) {
    decoder = undefined;
    if (error instanceof ProviderFailure) meter.failed = true;
    else meter.uncertain = true;
  }
  return new TransformStream<Uint8Array, Uint8Array>({
    transform(bytes, output) {
      try {
        decoder?.push(bytes);
      } catch (error) {
        invalid(error);
      }
      output.enqueue(bytes);
    },
    flush() {
      try {
        const receipt = decoder?.finish().receipt;
        if (receipt) meter.actual = { tokens: receipt.inputTokens + receipt.outputTokens };
      } catch (error) {
        invalid(error);
      }
    },
  });
}

// Make the body available at header time, but keep admission active through EOF.
// A single backpressured pipe carries both the native stream and the usage observation.
export function relayModel(input: {
  admission?: Admission;
  target: ChargeTarget;
  signal: AbortSignal;
  protocol: ModelProtocol;
  body: string;
  send: ModelTransport;
}): Promise<Response> {
  const meter: GatewayMeter = { channel: "gateway", detached: true, failed: false };
  return new Promise<Response>((resolve, reject) => {
    const forward = async (signal: AbortSignal) => {
      const result = await sendModelRequest({ protocol: input.protocol, body: input.body, signal }, input.send);
      if (!result.ok) {
        meter.failed = true;
        return gatewayFailure(result.status);
      }
      const { response, streaming } = result;
      const tap = observe(input.protocol, streaming, meter);
      const output = new Response(tap.readable, {
        status: response.status,
        headers: {
          "Content-Type": response.headers.get("content-type")!,
          "Cache-Control": "no-store",
        },
      });
      resolve(output);
      try {
        await response.body!.pipeTo(tap.writable, { signal });
      } catch (error) {
        meter.uncertain = true;
        throw error;
      }
      return output;
    };
    const completion = input.admission
      ? input.admission.run(input.target, input.signal, forward, meter)
      : forward(input.signal);
    void completion.then(resolve, reject);
  });
}
