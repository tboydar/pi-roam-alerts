// Which addresses the server may push to. A browser supplies the endpoint and the server calls it, so it must never
// reach this machine or its network: checked by name when a device is added, and by address at every connection (a
// name can point anywhere, and change).

import { type LookupAddress, lookup } from "node:dns";
import { BlockList, isIP, type LookupFunction } from "node:net";

const PRIVATE = new BlockList();
for (const [net, prefix] of [
	["0.0.0.0", 8],
	["10.0.0.0", 8],
	["100.64.0.0", 10],
	["127.0.0.0", 8],
	["169.254.0.0", 16],
	["172.16.0.0", 12],
	["192.0.0.0", 24],
	["192.0.2.0", 24],
	["192.168.0.0", 16],
	["198.18.0.0", 15],
	["198.51.100.0", 24],
	["203.0.113.0", 24],
	["224.0.0.0", 3],
] as const)
	PRIVATE.addSubnet(net, prefix, "ipv4");

/** The public internet's IPv6 range; within it, ranges that wrap an IPv4 address or are for documentation. */
const PUBLIC6 = new BlockList();
PUBLIC6.addSubnet("2000::", 3, "ipv6");
const WRAPPED6 = new BlockList();
for (const [net, prefix] of [
	["2001::", 23],
	["2001:db8::", 32],
	["2002::", 16],
	["3fff::", 20],
] as const)
	WRAPPED6.addSubnet(net, prefix, "ipv6");

/** Whether `address` is on the public internet. */
export function isPublicAddress(address: string): boolean {
	switch (isIP(address)) {
		case 4:
			return !PRIVATE.check(address, "ipv4");
		case 6:
			return PUBLIC6.check(address, "ipv6") && !WRAPPED6.check(address, "ipv6");
		default:
			return false;
	}
}

const LOCAL_NAMES = /(^|\.)(localhost|local|internal|intranet|lan|home|corp|private|test|invalid|home\.arpa)\.?$/;

/** `text` as an endpoint the server may call: https on its own port, at a public name; `undefined` for any other. */
export function publicEndpoint(text: string): URL | undefined {
	const url = URL.parse(text);
	if (url === null || url.protocol !== "https:" || url.port !== "" || url.username !== "" || url.password !== "")
		return undefined;
	const host = url.hostname;
	// Push services have names; an address, in whichever spelling (the URL parser normalises them), is none.
	if (host.startsWith("[") || isIP(host) !== 0 || !host.includes(".") || LOCAL_NAMES.test(host)) return undefined;
	return url;
}

/** A connection's name lookup that fails when any address is not public. The socket connects to what was checked. */
export const publicLookup: LookupFunction = (hostname, options, callback) => {
	lookup(hostname, { ...options, all: true }, (error, addresses) => {
		const found = addresses as LookupAddress[] | undefined;
		if (error !== null) return callback(error, "", 0);
		const first = found?.[0];
		if (first === undefined || !found!.every(({ address }) => isPublicAddress(address)))
			return callback(Object.assign(new Error("alerts: not a public address"), { code: "EPRIVATE" }), "", 0);
		if (options.all === true) callback(null, found!);
		else callback(null, first.address, first.family);
	});
};
