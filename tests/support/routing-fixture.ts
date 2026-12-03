import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createRouter, type Route } from "../../src/server/http/router.js";

export async function serveRoutes(routes: Route[], run: (base: string) => Promise<void>) {
  const dispatch = createRouter(routes);
  const server = createServer((req, res) => void dispatch({ req, res, url: new URL(req.url ?? "/", "http://local") }));
  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    await run("http://127.0.0.1:" + (server.address() as AddressInfo).port);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
