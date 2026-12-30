import type { IncomingMessage } from "node:http";
import { BlockList, isIPv4 } from "node:net";
import { networkInterfaces } from "node:os";

type Adapter = { name: string; address: string; cidr: string | null };
export type Lan = { address: string; subnet: BlockList };
const virtual = /^(vEthernet|virtualbox|vmware|docker|br-|tun|tap|utun|wg\d)|\b(vpn|tailscale|wireguard)\b/i;

function adapters(): Adapter[] {
  return Object.entries(networkInterfaces()).flatMap(([name, entries]) =>
    (entries ?? []).filter(a => a.family === "IPv4" && !a.internal)
      .map(({ address, cidr }) => ({ name, address, cidr })));
}

// Limit automatic selection to a single private interface. A VPN, bridge or
// virtual adapter can still be selected deliberately with --address.
export function selectLan(address?: string, interfaces = adapters()): Lan {
  const choices: Lan[] = [];
  for (const entry of interfaces) {
    if (!isIPv4(entry.address) || !entry.cidr) continue;
    if (address !== undefined ? entry.address !== address : virtual.test(entry.name)) continue;
    const [first, second = 0] = entry.address.split(".").map(Number);
    const prefix = Number(entry.cidr.split("/")[1]);
    // The entire subnet must lie inside a private IPv4 range.
    const minimum = first === 10 ? 8 : first === 172 && second >= 16 && second <= 31 ? 12
      : first === 192 && second === 168 ? 16 : undefined;
    if (!minimum || !Number.isInteger(prefix) || prefix < minimum || prefix > 32) continue;
    const subnet = new BlockList();
    subnet.addSubnet(entry.address, prefix);
    choices.push({ address: entry.address, subnet });
  }
  if (choices.length !== 1) {
    const reason = choices.length ? "Several LAN addresses found (" + choices.map(c => c.address).join(", ") + ")."
      : "No matching private LAN address found.";
    throw new Error(reason + " Select an address on this computer with npm run lan -- --address <IPv4>.");
  }
  return choices[0]!;
}

// Apply the same boundary to ordinary HTTP requests and WebSocket upgrades.
export function allowsLan(lan: Lan, req: IncomingMessage) {
  const { remoteAddress, localPort } = req.socket;
  const host = lan.address + (localPort === 80 ? "" : ":" + localPort);
  return req.headers.host === host && !!remoteAddress && isIPv4(remoteAddress) && lan.subnet.check(remoteAddress);
}
