// A push message's encryption (RFC 8291 over RFC 8188's `aes128gcm`): only the browser that subscribed can read it, the
// push service in between can't.

import { createCipheriv, createECDH, hkdfSync, randomBytes } from "node:crypto";

/** What a subscription gives a sender: the browser's public key and its shared secret, base64url. */
export type PushKeys = { readonly p256dh: string; readonly auth: string };

/** The one record's size as its header says it (RFC 8188); a payload has to fit in it. */
const RECORD_SIZE = 4096;

/** The most bytes a payload may have: a push service need not take more than 4096 encrypted. */
export const PAYLOAD_MAX = RECORD_SIZE - 86 - 17;

/** Whether `keys` are a P-256 point and a 16-byte secret. */
export function validKeys({ p256dh, auth }: PushKeys): boolean {
	const point = Buffer.from(p256dh, "base64url");
	if (point.length !== 65 || point[0] !== 4 || Buffer.from(auth, "base64url").length !== 16) return false;
	try {
		const probe = createECDH("prime256v1");
		probe.generateKeys();
		// Throws for a point off the curve.
		probe.computeSecret(point);
		return true;
	} catch {
		return false;
	}
}

/** The body for `payload`, encrypted to `keys`; `fixed` gives the salt and the sender's key in tests (RFC 8291 §5). */
export function encrypt(
	payload: Uint8Array,
	keys: PushKeys,
	fixed?: { readonly salt: Uint8Array; readonly privateKey: Uint8Array },
): Buffer {
	if (payload.length > PAYLOAD_MAX) throw new RangeError("alerts: the payload is too long to push");
	const receiver = Buffer.from(keys.p256dh, "base64url");
	const sender = createECDH("prime256v1");
	if (fixed === undefined) sender.generateKeys();
	else sender.setPrivateKey(fixed.privateKey);
	const senderPublic = sender.getPublicKey();
	const salt = fixed?.salt ?? randomBytes(16);
	const info = Buffer.concat([Buffer.from("WebPush: info\0"), receiver, senderPublic]);
	const input = derive(sender.computeSecret(receiver), Buffer.from(keys.auth, "base64url"), info, 32);
	const key = derive(input, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
	const nonce = derive(input, salt, Buffer.from("Content-Encoding: nonce\0"), 12);
	const cipher = createCipheriv("aes-128-gcm", key, nonce);
	const size = Buffer.alloc(4);
	size.writeUInt32BE(RECORD_SIZE);
	return Buffer.concat([
		salt,
		size,
		Buffer.from([senderPublic.length]),
		senderPublic,
		// 2 marks the last (here the only) record.
		cipher.update(Buffer.concat([payload, Buffer.from([2])])),
		cipher.final(),
		cipher.getAuthTag(),
	]);
}

function derive(secret: Uint8Array, salt: Uint8Array, info: Uint8Array, length: number): Buffer {
	return Buffer.from(hkdfSync("sha256", secret, salt, info, length));
}
