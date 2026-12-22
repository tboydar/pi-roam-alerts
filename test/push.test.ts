// The push protocol against the RFCs' own examples, the address rules, and the words.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { describe, it } from "node:test";
import { runInNewContext } from "node:vm";
import { firstLine, LINE_MAX } from "../plugin/first-line.ts";
import { isPublicAddress, publicEndpoint, publicLookup } from "../plugin/push/address.ts";
import { encrypt, PAYLOAD_MAX, validKeys } from "../plugin/push/encrypt.ts";
import { newVapidJwk, vapidHeader, vapidKey } from "../plugin/push/vapid.ts";
import { OPEN_MESSAGE, WORKER_SOURCE } from "../plugin/service-worker.ts";
import { checkVapid, decrypt } from "./push-service.ts";

const bytes = (text: string) => Buffer.from(text, "base64url");

describe("RFC 8291, section 5 and appendix A", () => {
	const p256dh = "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4";
	const auth = "BTBZMqHH6r4Tts7J_aSIgg";
	const text = "When I grow up, I want to be a watermelon";
	const message =
		"DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN";
	it("makes the published message", () => {
		const made = encrypt(
			Buffer.from(text),
			{ p256dh, auth },
			{ salt: bytes("DGv6ra1nlYgDCS1FRnbzlw"), privateKey: bytes("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw") },
		);
		assert.equal(made.toString("base64url"), message);
	});
	it("is read by the test's own browser, as is a fresh message", () => {
		const secret = bytes("q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94");
		assert.equal(decrypt(bytes(message), secret, bytes(auth)), text);
		const one = encrypt(Buffer.from("hello"), { p256dh, auth });
		assert.equal(decrypt(one, secret, bytes(auth)), "hello");
		assert.notDeepEqual(one, encrypt(Buffer.from("hello"), { p256dh, auth }), "a new salt and key each time");
		assert.ok(encrypt(randomBytes(PAYLOAD_MAX), { p256dh, auth }).length <= 4096);
		assert.throws(() => encrypt(randomBytes(PAYLOAD_MAX + 1), { p256dh, auth }));
	});
	it("tells a subscription's keys from others", () => {
		assert.ok(validKeys({ p256dh, auth }));
		assert.ok(!validKeys({ p256dh, auth: "AAAA" }));
		assert.ok(!validKeys({ p256dh: Buffer.concat([Buffer.from([4]), randomBytes(64)]).toString("base64url"), auth }));
	});
});

describe("RFC 8292", () => {
	it("the test's check takes the published example, and no changed one", () => {
		const header =
			"vapid t=eyJ0eXAiOiJKV1QiLCJhbGciOiJFUzI1NiJ9.eyJhdWQiOiJodHRwczovL3B1c2guZXhhbXBsZS5uZXQiLCJleHAiOjE0NTM1MjM3NjgsInN1YiI6Im1haWx0bzpwdXNoQGV4YW1wbGUuY29tIn0.i3CYb7t4xfxCDquptFOepC9GAu_HLGkMlMuCGSK2rpiUfnK9ojFwDXb1JrErtmysazNjjvW2L9OkSSHzvoD1oA, k=BA1Hxzyi1RUM1b5wjxsn7nGxAszw2u61m164i3MrAIxHF6YK5h4SDYic-dRuU_RCPCfA5aq9ojSwk5Y2EmClBPs";
		assert.equal(checkVapid(header).claims.aud, "https://push.example.net");
		assert.throws(() => checkVapid(header.replace(".i3CY", ".i3CZ")));
	});
	it("signs for one push service, for less than a day", () => {
		const key = vapidKey(newVapidJwk());
		const now = Date.now();
		const made = checkVapid(vapidHeader(key, new URL("https://push.example.net/a/b"), "https://pi.example.org", now));
		assert.equal(made.key, key.publicKey);
		assert.equal(made.claims.aud, "https://push.example.net");
		assert.equal(made.claims.sub, "https://pi.example.org");
		assert.ok(made.claims.exp * 1000 > now && made.claims.exp * 1000 - now < 24 * 60 * 60 * 1000);
	});
});

describe("where the server may push", () => {
	it("only public https names", () => {
		for (const good of [
			"https://fcm.googleapis.com/fcm/send/abc",
			"https://updates.push.services.mozilla.com/wpush/v2/abc",
			"https://web.push.apple.com/abc",
			"https://wns2-par02p.notify.windows.com/w/?token=abc",
		])
			assert.ok(publicEndpoint(good), good);
		for (const bad of [
			"http://fcm.googleapis.com/x",
			"https://localhost/x",
			"https://a.localhost/x",
			"https://127.0.0.1/x",
			"https://0x7f.1/x",
			"https://2130706433/x",
			"https://[::1]/x",
			"https://8.8.8.8/x",
			"https://192.168.1.5/x",
			"https://nas/x",
			"https://nas.local/x",
			"https://metadata.google.internal/x",
			"https://fcm.googleapis.com:8443/x",
			"https://user:pw@fcm.googleapis.com/x",
			"file:///etc/passwd",
			"nonsense",
		])
			assert.equal(publicEndpoint(bad), undefined, bad);
	});
	it("and only public addresses behind them", async () => {
		for (const good of ["142.250.1.1", "2a00:1450:4001::1"]) assert.ok(isPublicAddress(good), good);
		for (const bad of [
			"10.1.2.3",
			"100.100.1.1",
			"127.0.0.1",
			"169.254.169.254",
			"172.20.0.1",
			"192.168.0.1",
			"0.0.0.0",
			"::1",
			"::ffff:10.0.0.1",
			"fd00::1",
			"fe80::1",
			"2002:7f00:1::",
			"nonsense",
		])
			assert.ok(!isPublicAddress(bad), bad);
		const code = await new Promise((resolve) =>
			publicLookup("localhost", {}, (error) => resolve((error as { code?: string } | null)?.code)),
		);
		assert.equal(code, "EPRIVATE", "a name for this machine");
	});
});

it("takes the first line of words", () => {
	assert.equal(
		firstLine("\n---\n```sh\nrm x\n```\n## **Done**: see [the PR](https://x.y/1)\nmore"),
		"Done: see the PR",
	);
	assert.equal(firstLine("1. `a` first"), "a first");
	assert.equal(firstLine("snake_case_name stays"), "snake_case_name stays");
	assert.equal(firstLine("```\nonly code\n```"), undefined);
	const long = firstLine("ž".repeat(500))!;
	assert.equal([...long].length, LINE_MAX);
	assert.ok(long.endsWith("…"));
});

describe("the service worker", () => {
	/** The worker's script run in a scope of its own, with `pages` open. */
	function started(pages: { answers: boolean; focused?: boolean }[]) {
		const did: string[] = [];
		const heard = new Map<string, (event: object) => void>();
		const scope = {
			addEventListener: (name: string, run: (event: object) => void) => heard.set(name, run),
			registration: {
				showNotification: async (title: string, options: object) => did.push(JSON.stringify({ title, ...options })),
			},
			clients: {
				matchAll: async () =>
					pages.map((page, at) => ({
						focused: page.focused === true,
						postMessage: (message: { type: string; path: string }, [port]: MessagePort[]) => {
							assert.equal(message.type, OPEN_MESSAGE);
							did.push(`ask ${at} ${message.path}`);
							if (page.answers) port!.postMessage(true);
							port!.close();
						},
						focus: async () => did.push(`focus ${at}`),
					})),
				openWindow: async (path: string) => did.push(`open ${path}`),
			},
		};
		runInNewContext(WORKER_SOURCE, { self: scope, MessageChannel, setTimeout, clearTimeout });
		const send = async (name: string, event: object) => {
			const waits: Promise<unknown>[] = [];
			heard.get(name)!({ ...event, waitUntil: (one: Promise<unknown>) => void waits.push(one) });
			await Promise.all(waits);
			return did;
		};
		return send;
	}
	const tap = (path: unknown) => ({ notification: { close() {}, data: { path } } });
	it("shows what came, also when it can't be read", async () => {
		const payload = { title: "Fix login", body: "Finished", path: "/at/w/s", tag: "s" };
		const [shown] = await started([])("push", { data: { json: () => payload } });
		const { title, body, tag, data } = JSON.parse(shown!);
		assert.deepEqual({ title, body, tag, path: data.path }, payload);
		assert.equal((await started([])("push", { data: null })).length, 1);
	});
	it("opens the session in a page that answers, the focused one first, else in a new one", async () => {
		assert.deepEqual(
			await started([{ answers: true }, { answers: true, focused: true }])("notificationclick", tap("/at/w/s")),
			["ask 1 /at/w/s", "focus 1"],
		);
		assert.deepEqual(await started([{ answers: false }])("notificationclick", tap("/at/w/s")), [
			"ask 0 /at/w/s",
			"open /at/w/s",
		]);
		assert.deepEqual(await started([])("notificationclick", tap("//evil.example/x")), ["open /"]);
		assert.deepEqual(await started([])("notificationclick", tap("https://evil.example/x")), ["open /"]);
	});
});
