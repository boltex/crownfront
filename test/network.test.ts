import assert from "node:assert/strict";
import { once } from "node:events";
import { BlockList } from "node:net";
import { test } from "node:test";
import { WebSocket } from "ws";
import { createApp } from "../server/http.js";
import { selectLan } from "../server/network.js";

const wifi = { name: "Wi-Fi", address: "192.168.50.23", cidr: "192.168.50.23/24" };
const ethernet = { name: "Ethernet", address: "10.1.2.3", cidr: "10.1.2.3/16" };
const virtual = { name: "vEthernet (WSL)", address: "172.28.64.1", cidr: "172.28.64.1/20" };

test("LAN selects one private adapter and confines connections to its subnet", () => {
  const lan = selectLan(undefined, [virtual, wifi]);
  assert.equal(lan.address, wifi.address);
  assert.ok(lan.subnet.check("192.168.50.11"));
  assert.ok(!lan.subnet.check("192.168.51.11"));
  assert.ok(!lan.subnet.check(virtual.address));
  const options = [wifi, ethernet, virtual];
  assert.throws(() => selectLan(undefined, options), /Several LAN/);
  assert.ok(selectLan(ethernet.address, options).subnet.check("10.1.99.5"));
  assert.equal(selectLan(virtual.address, options).address, virtual.address);
  assert.throws(() => selectLan("192.168.50.100", options), /No matching/);
});

test("LAN refuses wildcard, loopback, public, unassigned and excessively broad addresses", () => {
  for (const address of ["0.0.0.0", "127.0.0.1", "169.254.5.3", "172.32.1.1", "203.0.113.4", "::"]) {
    assert.throws(() => selectLan(address, [{ ...wifi, address, cidr: address + "/24" }]));
  }
  assert.throws(() => selectLan(undefined, [virtual]));
  assert.throws(() => selectLan(undefined, [{ ...wifi, cidr: wifi.address + "/8" }]));
});

test("LAN checks the host and source for both the website and lobby, and keeps WebSocket origin checks", async t => {
  // Exercise real sockets without opening the test service to the local network.
  const address = "127.0.0.1";
  const subnet = new BlockList();
  const server = createApp(undefined, { address, subnet });
  server.listen(0, address);
  await once(server, "listening");
  t.after(() => server.close());
  const bound = server.address();
  assert.ok(bound && typeof bound !== "string");
  const host = address + ":" + bound.port;
  const origin = "http://" + host;
  const url = "ws://" + host + "/api/room";
  async function denied(hostHeader: string, originHeader: string) {
    const client = new WebSocket(url, { origin: originHeader, headers: { Host: hostHeader } });
    // ws rejects a failed verifyClient check with HTTP 401.
    await assert.rejects(once(client, "open"), /401/);
  }
  assert.equal((await fetch(origin)).status, 403);
  await denied(host, origin);
  subnet.addAddress(address);
  assert.equal((await fetch(origin)).status, 200);
  await denied("example.invalid", "http://example.invalid");
  await denied(host, "http://example.invalid");
  const client = new WebSocket(url, { origin });
  t.after(() => client.terminate());
  await once(client, "open");
  client.send(JSON.stringify({ type: "lobby" }));
  const [data] = await once(client, "message");
  assert.deepEqual(JSON.parse(data.toString()), { type: "lobby", rooms: [] });
});
