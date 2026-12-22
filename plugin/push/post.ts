// One push message sent to one browser's push service (RFC 8030).

import { createHash } from "node:crypto";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { publicEndpoint, publicLookup } from "./address.ts";
import { encrypt, type PushKeys } from "./encrypt.ts";
import { type VapidKey, vapidHeader } from "./vapid.ts";

/** How long the push service keeps a message for a browser that is offline. */
const KEEP_S = 12 * 60 * 60;

const ANSWER_MS = 10_000;

/** The waits before trying again a push the service was too busy to take. */
const AGAIN_MS = [2_000, 10_000];

/** Where a message goes. `contact` is this Pi's address as that browser opened it. */
export type Subscription = PushKeys & { readonly endpoint: string; readonly contact: string };

/**
 * What came of a push: taken by the service, `gone` (the browser no longer has the subscription), or failed, `why` a
 * status or a system's code, never the endpoint.
 */
export type Pushed =
	| { readonly kind: "sent" }
	| { readonly kind: "gone" }
	| { readonly kind: "failed"; readonly why: string };

/** Lets a test reach a push service of its own; nothing contributes one on a Pi. */
export type ExtraEndpoints = (url: URL) => boolean;

/** The endpoint `text` names if the server may call it. */
export function allowedEndpoint(text: string, extra: ExtraEndpoints | undefined): URL | undefined {
	const url = publicEndpoint(text);
	if (url !== undefined) return url;
	const other = URL.parse(text);
	return other !== null && extra?.(other) === true ? other : undefined;
}

/**
 * Sends `payload` to `to`. A message with the same `topic` still waiting at the service is replaced. Tried again only
 * when the service answered that it did not take it: after a lost answer it may have, and nobody wants an alert twice.
 */
export async function push(
	to: Subscription,
	payload: string,
	topic: string,
	key: VapidKey,
	extra: ExtraEndpoints | undefined,
	signal?: AbortSignal,
): Promise<Pushed> {
	const url = allowedEndpoint(to.endpoint, extra);
	if (url === undefined) return { kind: "failed", why: "address" };
	const isPublic = publicEndpoint(to.endpoint) !== undefined;
	for (let tried = 0; ; tried++) {
		let status: number;
		try {
			status = await post(
				url,
				isPublic,
				encrypt(Buffer.from(payload), to),
				{
					Authorization: vapidHeader(key, url, to.contact, Date.now()),
					Topic: createHash("sha256").update(topic).digest("base64url").slice(0, 32),
				},
				signal,
			);
		} catch (error) {
			return { kind: "failed", why: codeOf(error) };
		}
		if (status >= 200 && status < 300) return { kind: "sent" };
		if (status === 404 || status === 410) return { kind: "gone" };
		const wait = AGAIN_MS[tried];
		if (wait === undefined || signal?.aborted === true || (status !== 429 && status !== 503))
			return { kind: "failed", why: String(status) };
		await new Promise((resolve) => setTimeout(resolve, wait));
	}
}

function post(
	url: URL,
	isPublic: boolean,
	body: Buffer,
	headers: Readonly<Record<string, string>>,
	signal: AbortSignal | undefined,
): Promise<number> {
	return new Promise((resolve, reject) => {
		const timeout = AbortSignal.timeout(ANSWER_MS);
		const request = (url.protocol === "http:" ? httpRequest : httpsRequest)(
			url,
			{
				method: "POST",
				// Its own connection each time: a kept one would skip the lookup's check.
				agent: false,
				signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout]),
				...(isPublic ? { lookup: publicLookup } : {}),
				headers: {
					...headers,
					"Content-Encoding": "aes128gcm",
					"Content-Type": "application/octet-stream",
					"Content-Length": body.length,
					TTL: String(KEEP_S),
					// A phone asleep shows it now, not at its next wake.
					Urgency: "high",
				},
			},
			(response) => {
				// The status says it all; a redirect is not followed.
				response.resume();
				response.on("error", () => {});
				resolve(response.statusCode ?? 0);
			},
		);
		request.on("error", reject);
		request.end(body);
	});
}

function codeOf(error: unknown): string {
	if (!(error instanceof Error)) return "error";
	if (error.name === "TimeoutError") return "timeout";
	return "code" in error && typeof error.code === "string" ? error.code : error.name;
}
