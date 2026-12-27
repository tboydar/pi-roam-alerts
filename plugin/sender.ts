// Who gets an alert, and sending it. Everything is checked as it is sent: what a person chose, whether they may still
// read the session, whether they are looking at it now, whether the device is still signed in.

import {
	type ComposeContext,
	type Context,
	type Ctx,
	callerKeyOf,
	checkValue,
	epochNow,
	type FacetHost,
	invalid,
	isChordError,
	keyedEntries,
	method,
	obj,
	PersonId,
	type PiRoamPrincipal,
	type RegistryEntry,
	type RegistryTable,
	reportError,
	SessionId,
	str,
	until,
	uuidv7,
	Workspace,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { OneThing, RequestOutcomeOf, SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { Secrets, valueUnavailable, withSecret } from "@earendil-works/pi-roam/v1/server/secrets";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { AlertSources, PluginAlerts, TestEndpoints } from "./contract.server.ts";
import {
	ALERT_LANGUAGES,
	AlertSource,
	AlertsKind,
	alertLanguage,
	type Choices,
	Delivery,
	Message,
	PluginAlert,
	PluginDelivery,
	PushResult,
	SECTION,
	SessionEvent,
	Watching,
} from "./contract.ts";
import { messages } from "./messages.ts";
import { alertsPlugin } from "./plugin.ts";
import { PAYLOAD_MAX } from "./push/encrypt.ts";
import { push } from "./push/post.ts";
import { newVapidJwk, type VapidKey, vapidKey } from "./push/vapid.ts";
import type { Payload } from "./service-worker.ts";
import { AlertStore, choicesOf, type StoredDevice } from "./store.ts";
import { alertFor, messageFor, pluginFor, testAlert } from "./words.ts";

/** An event older than this is no news: a worker that was cut off for long reports late. */
const NEWS_MS = 10 * 60 * 1000;

/** How long a read of what is there already may take. */
const READ_MS = 10_000;

const PAGE = 200;

/** How many messages of its own a session's agents may send in `MESSAGES_MS`. */
const MESSAGES_MAX = 10;
const MESSAGES_MS = 10 * 60 * 1000;

/** Sends alerts; the server's own code only. */
export const Sender = alertsPlugin.local("sender", {
	version: 1,
	params: {},
	members: {
		publicKey: method(obj({}), str()),
		event: method(obj({ session: SessionId, event: SessionEvent })),
		message: method(obj({ session: SessionId, message: Message }), Delivery),
		test: method(obj({ person: PersonId, device: str() }), PushResult),
		notice: method(PluginAlert, PluginDelivery),
	},
});

export function serveSender(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(AlertSources, { compose: composeSources });
	host.serve(Sender, (_params, self) => {
		const store = self.get(AlertStore, {});
		const secrets = self.get(Secrets, {});
		const signIns = self.get(SignIns, {});
		const extra = self.registry(TestEndpoints);
		const sources = self.registry(AlertSources);
		const watching = host.references(Watching);
		// Followed, so the list is there when an event comes.
		self.on(watching, () => {});

		let key: Promise<VapidKey> | undefined;
		/** The server's key, read from the vault once, made at the first need. A failed try is tried again. */
		const keyOnce = (ctx: Ctx<PiRoamPrincipal>): Promise<VapidKey> => {
			key ??= loadKey(ctx).catch((error: unknown) => {
				key = undefined;
				throw error;
			});
			return key;
		};
		const loadKey = async (ctx: Ctx<PiRoamPrincipal>): Promise<VapidKey> => {
			const kept = await store.key({}, ctx);
			if (kept !== null) {
				try {
					return await withSecret(
						secrets,
						{ thing: kept.thing, token: kept.token },
						(bytes) => vapidKey(new TextDecoder().decode(bytes)),
						ctx,
					);
				} catch (error) {
					// A vault that fails now may work later; a value it lost (a restore without its key) never comes back.
					if (!valueUnavailable(error)) throw error;
				}
			}
			const { thing: seeded } = await ctx.get(OneThing, { kind: AlertsKind.name });
			const thing = await until(seeded, (id) => id !== "", soon(ctx));
			const jwk = newVapidJwk();
			const token = await secrets.put({ thing, value: new TextEncoder().encode(jwk) }, ctx);
			const made = vapidKey(jwk);
			await store.setKey({ thing, token, publicKey: made.publicKey }, ctx);
			await secrets.keepOnly({ thing, tokens: [token] }, ctx);
			return made;
		};

		const send = async (device: StoredDevice, payload: Payload, ctx: Ctx<PiRoamPrincipal>) => {
			const result = await push(
				device,
				JSON.stringify(payload),
				payload.tag,
				await keyOnce(ctx),
				extra.value,
				ctx.abortSignal,
			);
			if (result.kind === "gone") await store.remove({ person: device.person, device: device.device }, ctx);
			else await store.tried({ device: device.device, problem: result.kind === "failed" ? result.why : "" }, ctx);
			return result;
		};

		/** `devices` still signed in; the others are forgotten: a browser signed out gets nothing more. */
		const signedIn = async (person: PersonId, devices: readonly StoredDevice[], ctx: Ctx<PiRoamPrincipal>) => {
			const live = new Set<string>();
			let after: string | undefined;
			do {
				const page = await signIns.rows.ofPersonByLastUse.page({ person }, PAGE, ctx, { after });
				for (const { signIn } of page.items) live.add(signIn);
				after = page.next;
			} while (after !== undefined);
			const kept: StoredDevice[] = [];
			for (const device of devices) {
				if (device.signIn === "" || live.has(device.signIn)) kept.push(device);
				else await store.remove({ person, device: device.device }, ctx);
			}
			return kept;
		};

		/** Every device by its person. */
		const everyone = async (ctx: Ctx<PiRoamPrincipal>) => {
			const byPerson = new Map<PersonId, StoredDevice[]>();
			let after: string | undefined;
			do {
				const page = await store.devices.all.page({}, PAGE, ctx, { after });
				for (const device of page.items)
					byPerson.set(device.person, [...(byPerson.get(device.person) ?? []), device]);
				after = page.next;
			} while (after !== undefined);
			return byPerson;
		};

		/** When each session's agents last sent messages. */
		const sent = new Map<SessionId, number[]>();

		/** When each source of another plugin last sent a notification; like `sent`, kept in memory only. */
		const notified = new Map<string, number[]>();

		const isWatching = (person: PersonId, session: SessionId): boolean =>
			watching.value.some(
				({ params, principal }) =>
					params.workspace === session && principal?.kind === "person" && principal.person === person,
			);

		return {
			publicKey: async (_args, ctx) => (await keyOnce(ctx)).publicKey,
			event: async ({ session, event }, ctx) => {
				if (epochNow() - event.at > NEWS_MS) return null;
				// Told before it is sent: a crash in between loses one alert, never repeats one.
				if (!(await store.first({ key: `${session}/${event.event}` }, ctx))) return null;
				const byPerson = await everyone(ctx);
				if (byPerson.size === 0) return null;
				if (event.request !== undefined && !(await isOpen(event.request.id, ctx))) return null;
				const name = await nameOf(session, ctx);
				if (name === undefined) return null;
				await Promise.all(
					[...byPerson].map(async ([person, devices]) => {
						try {
							const choices: Choices = choicesOf((await store.choices.of.page({ person }, 1, ctx)).items);
							if (!choices[event.kind] || event.request?.to?.includes(person) === false) return;
							const ticks = await ticksOf(person, session, ctx);
							// Who can't write in a session can't answer for it either.
							if (!ticks.includes(event.kind === "needsYou" ? "send" : "read")) return;
							const live = await signedIn(person, devices, ctx);
							if (isWatching(person, session)) return;
							await Promise.all(
								live.map((device) =>
									send(device, alertFor(event, session, name, choices, alertLanguage(device.language)), ctx),
								),
							);
						} catch (error) {
							// One person's failure keeps nobody else's alert.
							reportError("alerts: could not send an alert", error, ctx);
						}
					}),
				);
				return null;
			},
			message: async ({ session, message }, ctx) => {
				const now = epochNow();
				const lately = (sent.get(session) ?? []).filter((at) => now - at < MESSAGES_MS);
				if (lately.length >= MESSAGES_MAX)
					throw invalid("args", "alerts: too many messages from this session; try again in a few minutes", {
						message: messages.message("tooManyMessages"),
					});
				sent.set(session, [...lately, now]);
				const name = (await nameOf(session, ctx)) ?? "";
				const devices: { name: string; problem: string }[] = [];
				// Asked for, so it comes also to who looks at the session. Whoever may write here, as they may ask for one.
				for (const [person, theirs] of await everyone(ctx)) {
					if (!(await ticksOf(person, session, ctx)).includes("send")) continue;
					const choices = choicesOf((await store.choices.of.page({ person }, 1, ctx)).items);
					const id = uuidv7();
					const live = await signedIn(person, theirs, ctx);
					devices.push(
						...(await Promise.all(
							live.map(async (device) => {
								const language = alertLanguage(device.language);
								const payload = messageFor(message, id, session, name, choices, language);
								const result = await send(device, payload, ctx);
								const problem =
									result.kind === "sent"
										? ""
										: result.kind === "gone"
											? "no longer signed up, removed"
											: result.why;
								return { name: device.name, problem };
							}),
						)),
					);
				}
				return {
					devices,
					note:
						devices.length === 0
							? "Nobody here has alerts on. A person turns them on in their own settings, under Alerts, in each browser."
							: "Taken by the devices' push services where `problem` is empty; whether it was shown can't be seen from here.",
				};
			},
			test: async ({ person, device }, ctx) => {
				const own = (await store.devices.ofPerson.page({ person }, PAGE, ctx)).items;
				const found = own.find((row) => row.device === device);
				if (found === undefined) throw invalid("args", "alerts: no such device");
				const payload = { ...testAlert(alertLanguage(found.language)), path: `/?modal=pi.chrome.me/${SECTION}` };
				return send(found, payload, ctx);
			},
			notice: async (alert, ctx): Promise<PluginDelivery> => {
				const problem = checkValue(PluginAlert, alert);
				if (problem !== undefined) throw invalid("args", `alerts: not a notification: ${problem}`);
				const source = sources.value.get(alert.source);
				if (source === undefined) throw invalid("args", `alerts: no source "${alert.source}" is registered`);
				if (!localPath(alert.path)) throw invalid("args", "alerts: the path must be a path on this site");
				const tag = `${source.id}/${uuidv7()}`;
				// Every form a device might get has to fit the push service's record, whatever its language or choices now.
				for (const language of ALERT_LANGUAGES)
					for (const hideDetails of [false, true])
						if (
							Buffer.byteLength(JSON.stringify(pluginFor(alert, source, language, hideDetails, tag)), "utf8") >
							PAYLOAD_MAX
						)
							throw invalid("args", "alerts: the notification is too large to push");
				const choices = choicesOf((await store.choices.of.page({ person: alert.person }, 1, ctx)).items);
				const setting = (await store.sources.ofPerson.page({ person: alert.person }, PAGE, ctx)).items.find(
					(row) => row.source === source.id,
				);
				if (setting?.on === false) return { kind: "disabled" };
				const now = epochNow();
				const lately = (notified.get(source.id) ?? []).filter((at) => now - at < MESSAGES_MS);
				if (lately.length >= MESSAGES_MAX)
					throw invalid("args", "alerts: too many notifications from this source; try again in a few minutes");
				notified.set(source.id, [...lately, now]);
				const own = (await store.devices.ofPerson.page({ person: alert.person }, PAGE, ctx)).items;
				const live = await signedIn(alert.person, own, ctx);
				const devices = await Promise.all(
					live.map(async (device) => {
						const payload = pluginFor(alert, source, alertLanguage(device.language), choices.hideDetails, tag);
						const result = await send(device, payload, ctx);
						const trouble =
							result.kind === "sent" ? "" : result.kind === "gone" ? "no longer signed up, removed" : result.why;
						return { name: device.name, problem: trouble };
					}),
				);
				return {
					kind: "attempted",
					devices,
					note:
						devices.length === 0
							? "This person has no device that gets alerts."
							: "Taken by the devices' push services where `problem` is empty; whether it was shown can't be seen from here.",
				};
			},
		};
	});
	host.serve(PluginAlerts, (_params, self) => {
		const sender = self.get(Sender, {});
		return { send: (alert, ctx) => sender.notice(alert, ctx) };
	});
}

/** The sources other plugins registered, by id: invalid ones and later duplicates are left out and reported. */
function composeSources(table: RegistryTable<AlertSource>, context: ComposeContext): ReadonlyMap<string, AlertSource> {
	const valid: RegistryEntry<AlertSource>[] = [];
	for (const entry of table) {
		const problem = checkValue(AlertSource, entry.value);
		if (problem === undefined) valid.push(entry);
		else
			context.report({ message: `alerts: a notification source is not valid: ${problem}`, plugins: [entry.plugin] });
	}
	const items = keyedEntries(valid, (source) => ({ [source.id]: source }), context.report);
	return new Map([...items].map(([id, item]) => [id, item.value]));
}

/** Whether `path` stays on this site: absolute from the root, never protocol-relative, no backslash or control character. */
export function localPath(path: string): boolean {
	if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\")) return false;
	// biome-ignore lint/suspicious/noControlCharactersInRegex: a control character in a link is refused, not matched on purpose.
	if (/[\u0000-\u001f\u007f]/.test(path)) return false;
	try {
		return new URL(path, "https://pi.invalid").origin === "https://pi.invalid";
	} catch {
		return false;
	}
}

/** `ctx` ending after `READ_MS`. */
function soon(ctx: Context): Context {
	return withAbortSignal(AbortSignal.timeout(READ_MS), ctx);
}

async function isOpen(request: NonNullable<SessionEvent["request"]>["id"], ctx: Ctx<PiRoamPrincipal>) {
	const { outcome } = await ctx.get(RequestOutcomeOf, { request });
	return (await until(outcome, () => true, soon(ctx))).kind === "open";
}

/** What `person` may do with session `session`'s agents now. */
async function ticksOf(person: PersonId, session: SessionId, ctx: Ctx<PiRoamPrincipal>): Promise<readonly string[]> {
	const { answer } = await ctx.get(SessionAccess, { session, callerKey: callerKeyOf({ kind: "person", person }) });
	return (await until(answer, () => true, soon(ctx)))?.ticks ?? [];
}

/** Session `session`'s name; `undefined` once it is archived or removed. */
async function nameOf(session: SessionId, ctx: Ctx<PiRoamPrincipal>): Promise<string | undefined> {
	try {
		const { info } = await ctx.get(Workspace, { workspace: session });
		return (await until(info, () => true, soon(ctx))).name;
	} catch (error) {
		if (isChordError(error, "forbidden")) return undefined;
		throw error;
	}
}
