import assert from "node:assert/strict";
import { test } from "node:test";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { agentHosts, guardDirect } from "../src/guard.ts";

test("the guard stops a direct connection to a watched host before it is made", async () => {
  let connections = 0;
  const server = http.createServer((_req, res) => res.end("ok"));
  server.on("connection", () => connections++);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  const guard = guardDirect((host) => host === "localhost");
  try {
    await assert.rejects(fetch(`http://localhost:${port}/`), (e: Error & { cause?: Error }) => /Blocked a direct connection to localhost/.test(e.cause?.message ?? e.message));
    const viaHttp = await new Promise<string>((res) => http.get(`http://localhost:${port}/`, () => res("reached")).on("error", (e) => res(e.message)));
    assert.match(viaHttp, /Blocked a direct connection/);
    assert.equal(connections, 0, "the server never saw a connection");
    assert.equal(guard.blocked.length, 2);
    // Other hosts are untouched.
    assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(), "ok");
  } finally {
    guard.stop();
    server.close();
  }
  // Once stopped, nothing is blocked.
  assert.equal(guard.blocked.length, 2);
});

test("watched hosts are the agent's RPCs and Hinkal", () => {
  const watched = agentHosts(["https://bsc-rpc.publicnode.com", "", "https://Example.org/rpc"]);
  assert.ok(watched("bsc-rpc.publicnode.com"));
  assert.ok(watched("example.org"));
  assert.ok(watched("hinkal.io"));
  assert.ok(watched("wallet-prodv12.hinkal.io"));
  assert.ok(!watched("validator.nymtech.net"));
  assert.ok(!watched("nothinkal.io"));
});
