// A push service on this machine that keeps what it got, and the browser that can read it: decryption is written here
// from the RFC, not shared with the plugin.
import assert from "node:assert/strict";
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from "node:crypto";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";

export type Got = { readonly path: string; readonly headers: IncomingHttpHeaders; readonly body: Buffer };

export async function pushService() {
	const got: Got[] = [];
	const statuses = new Map<string, number>();
	const server = createServer((request, response) => {
		const chunks: Buffer[] = [];
		request.on("data", (chunk: Buffer) => chunks.push(chunk));
		request.on("end", () => {
			const path = request.url ?? "";
			got.push({ path, headers: request.headers, body: Buffer.concat(chunks) });
			response.writeHead(statuses.get(path) ?? 201).end();
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	Reflect.set(globalThis, "alertsFakePushOrigin", origin);
	return {
		origin,
		got,
		answer: (path: string, status: number) => void statuses.set(path, status),
		close: () => new Promise((resolve) => server.close(resolve)),
	};
}
export type PushService = Awaited<ReturnType<typeof pushService>>;

export function testBrowser(service: PushService, path: string, name: string) {
	const ecdh = createECDH("prime256v1");
	ecdh.generateKeys();
	const auth = randomBytes(16);
	const device = {
		endpoint: `${service.origin}${path}`,
		p256dh: ecdh.getPublicKey("base64url"),
		auth: auth.toString("base64url"),
		name,
		language: "en" as "en" | "zh-Hant",
	};
	return {
		device,
		/** The alerts this browser got, as its service worker would read them. */
		alerts: () =>
			service.got
				.filter((one) => one.path === path)
				.map(({ body }) => JSON.parse(decrypt(body, ecdh.getPrivateKey(), auth)) as Record<string, string>),
	};
}

export function decrypt(body: Buffer, privateKey: Buffer, auth: Buffer): string {
	const ecdh = createECDH("prime256v1");
	ecdh.setPrivateKey(privateKey);
	const salt = body.subarray(0, 16);
	const length = body[20]!;
	const sender = body.subarray(21, 21 + length);
	const sealed = body.subarray(21 + length);
	const info = Buffer.concat([Buffer.from("WebPush: info\0"), ecdh.getPublicKey(), sender]);
	const input = Buffer.from(hkdfSync("sha256", ecdh.computeSecret(sender), auth, info, 32));
	const key = Buffer.from(hkdfSync("sha256", input, salt, "Content-Encoding: aes128gcm\0", 16));
	const nonce = Buffer.from(hkdfSync("sha256", input, salt, "Content-Encoding: nonce\0", 12));
	const open = createDecipheriv("aes-128-gcm", key, nonce);
	open.setAuthTag(sealed.subarray(-16));
	const padded = Buffer.concat([open.update(sealed.subarray(0, -16)), open.final()]);
	assert.equal(padded.at(-1), 2, "the last record's mark");
	return padded.subarray(0, -1).toString();
}

/** Checks a VAPID header's signature with the key it names; that key and its claims. */
export function checkVapid(header: string): { key: string; claims: { aud: string; exp: number; sub?: string } } {
	const [, token, key] = /^vapid t=([^,]+), ?k=(.+)$/.exec(header) ?? [];
	assert.ok(token !== undefined && key !== undefined, header);
	const [head, body, signature] = token.split(".") as [string, string, string];
	assert.deepEqual(JSON.parse(Buffer.from(head, "base64url").toString()), { typ: "JWT", alg: "ES256" });
	const point = Buffer.from(key, "base64url");
	const jwk = {
		kty: "EC",
		crv: "P-256",
		x: point.subarray(1, 33).toString("base64url"),
		y: point.subarray(33).toString("base64url"),
	};
	const publicKey = createPublicKey({ key: jwk, format: "jwk" });
	assert.ok(
		verify(
			"sha256",
			Buffer.from(`${head}.${body}`),
			{ key: publicKey, dsaEncoding: "ieee-p1363" },
			Buffer.from(signature, "base64url"),
		),
		"the signature",
	);
	return { key, claims: JSON.parse(Buffer.from(body, "base64url").toString()) };
}
