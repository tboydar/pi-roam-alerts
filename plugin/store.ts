// What is stored: people's devices and choices, which events were told, and where the vault keeps the server's key.

import {
	and,
	arr,
	bool,
	EpochMs,
	epochNow,
	eq,
	type FacetHost,
	gt,
	inArray,
	int,
	invalid,
	lt,
	method,
	nul,
	obj,
	PersonId,
	type PiRoamPrincipal,
	queries,
	query,
	type Static,
	str,
	ThingId,
	union,
	uuidv7,
} from "@earendil-works/pi-roam/v1";
import { ChoiceChange, Choices, DEVICES_MAX, FIRST_CHOICES, SourceSetting } from "./contract.ts";
import { messages } from "./messages.ts";
import { alertsPlugin } from "./plugin.ts";

/** What a page and its sign-in say of a device; `signIn` is the sign-in it was added in (`""`: none known). */
const GIVEN = {
	person: PersonId,
	endpoint: str(),
	p256dh: str(),
	auth: str(),
	name: str(),
	/** The language its page showed last, which its alerts are written in. */
	language: str(),
	contact: str(),
	signIn: str(),
};

const DEVICE = { device: str(), ...GIVEN, addedAt: EpochMs, problem: str() };

/** A device as the server knows it. */
export const StoredDevice = obj(DEVICE);
export type StoredDevice = Static<typeof StoredDevice>;

/** Where the vault keeps the private key, and its public half. */
const KeyRow = obj({ thing: ThingId, token: str(), publicKey: str() });

/** How long a told event is remembered: far longer than one can still arrive. */
const REMEMBER_MS = 7 * 24 * 60 * 60 * 1000;

/** The store. Trusted code only: who may change what is checked by its callers. */
export const AlertStore = alertsPlugin.local("store", {
	version: 1,
	params: {},
	members: {
		devices: queries(StoredDevice, { ofPerson: obj({ person: PersonId }), all: obj({}) }),
		choices: queries(Choices, { of: obj({ person: PersonId }) }),
		/** A person's switches for other plugins' notification sources; a source without a row is on. */
		sources: queries(SourceSetting, { ofPerson: obj({ person: PersonId }) }),
		add: method(obj(GIVEN)),
		seen: method(obj({ person: PersonId, endpoint: str(), language: str(), signIn: str(), contact: str() })),
		remove: method(obj({ person: PersonId, device: str() })),
		tried: method(obj({ device: str(), problem: str() })),
		/** Changes the choices given; the others stay. */
		choose: method(obj({ person: PersonId, change: ChoiceChange })),
		chooseSource: method(obj({ person: PersonId, source: str(), on: bool() })),
		forget: method(obj({ persons: arr(PersonId) })),
		/** Whether event `key` is told for the first time. */
		first: method(obj({ key: str() }), bool()),
		key: method(obj({}), union([KeyRow, nul()])),
		/** Keeps a new key. Every subscription made with the one before is worthless, so the devices go. */
		setKey: method(KeyRow),
	},
});

const Devices = alertsPlugin.table("devices", {
	version: 1,
	columns: DEVICE,
	key: ["device"],
	indexes: { by_person: ["person", "device"], by_endpoint: ["endpoint", "device"] },
});

const ChoiceRows = alertsPlugin.table("choices", {
	version: 1,
	columns: { person: PersonId, needsYou: int(), failed: int(), finished: int(), hideDetails: int() },
	key: ["person"],
});

const SourceRows = alertsPlugin.table("source-choices", {
	version: 1,
	columns: { person: PersonId, source: str(), on: int() },
	key: ["person", "source"],
});

const Told = alertsPlugin.table("told", {
	version: 1,
	columns: { key: str(), at: EpochMs },
	key: ["key"],
	indexes: { by_at: ["at", "key"] },
});

const Keys = alertsPlugin.table("keys", {
	version: 1,
	columns: { slot: str(), thing: ThingId, token: str(), publicKey: str() },
	key: ["slot"],
});

/** The one key's slot. */
const SLOT = "vapid";

export function serveStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(AlertStore, (_params, self) => {
		const devices = self.table(Devices);
		const choices = self.table(ChoiceRows);
		const told = self.table(Told);
		const keys = self.table(Keys);
		const sourceRows = self.table(SourceRows);
		return {
			devices: self.queries(
				devices,
				{ map: (row) => row },
				{
					ofPerson: ({ person }: { person: PersonId }) =>
						query(Devices)
							.where((row) => eq(row.person, person))
							.orderBy((row) => row.device, "asc"),
					all: (_args: Record<never, never>) => query(Devices),
				},
			),
			choices: self.queries(
				choices,
				{
					reads: ["needsYou", "failed", "finished", "hideDetails"],
					map: choicesIn,
				},
				{ of: ({ person }: { person: PersonId }) => query(ChoiceRows).where((row) => eq(row.person, person)) },
			),
			sources: self.queries(
				sourceRows,
				{
					reads: ["source", "on"],
					map: (row): SourceSetting => ({ source: row.source, on: row.on === 1 }),
				},
				{
					ofPerson: ({ person }: { person: PersonId }) =>
						query(SourceRows)
							.where((row) => eq(row.person, person))
							.orderBy((row) => row.source, "asc"),
				},
			),
			add: (given, ctx) =>
				self.tx(async (tx) => {
					const same = query(Devices).where((row) => eq(row.endpoint, given.endpoint));
					let known: StoredDevice | undefined;
					for await (const row of tx.rows(devices, same)) known = row;
					// The endpoint alone is no proof: whoever holds the browser has its keys too. Then it is theirs now.
					if (known !== undefined && (known.p256dh !== given.p256dh || known.auth !== given.auth))
						throw invalid("args", "alerts: this endpoint is another subscription's");
					let count = 0;
					const theirs = query(Devices).where((row) => eq(row.person, given.person));
					for await (const row of tx.rows(devices, theirs)) if (row.device !== known?.device) count++;
					if (count >= DEVICES_MAX)
						throw invalid("args", "alerts: too many devices", { message: messages.message("tooMany") });
					const device = known?.device ?? uuidv7();
					tx.put(devices, { ...given, device, addedAt: known?.addedAt ?? epochNow(), problem: "" });
					return null;
				}, ctx),
			seen: ({ person, endpoint, language, signIn, contact }, ctx) =>
				self.tx(async (tx) => {
					const own = query(Devices).where((row) => and(eq(row.endpoint, endpoint), eq(row.person, person)));
					const found: StoredDevice[] = [];
					for await (const row of tx.rows(devices, own)) found.push(row);
					for (const row of found)
						if (row.signIn !== signIn || row.contact !== contact || row.language !== language)
							tx.update(devices, { device: row.device }, { language, signIn, contact });
					return null;
				}, ctx),
			remove: ({ person, device }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(devices, { device });
					if (row?.person === person) tx.delete(devices, { device });
					return null;
				}, ctx),
			tried: ({ device, problem }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(devices, { device });
					if (row !== undefined && row.problem !== problem) tx.update(devices, { device }, { problem });
					return null;
				}, ctx),
			choose: ({ person, change }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(choices, { person });
					const next = { ...(row === undefined ? FIRST_CHOICES : choicesIn(row)), ...change };
					tx.put(choices, {
						person,
						needsYou: Number(next.needsYou),
						failed: Number(next.failed),
						finished: Number(next.finished),
						hideDetails: Number(next.hideDetails),
					});
					return null;
				}, ctx),
			chooseSource: ({ person, source, on }, ctx) =>
				self.tx(async (tx) => {
					tx.put(sourceRows, { person, source, on: Number(on) });
					return null;
				}, ctx),
			forget: ({ persons }, ctx) =>
				self.tx(async (tx) => {
					tx.deleteWhere(devices, (row) => inArray(row.person, persons));
					tx.deleteWhere(choices, (row) => inArray(row.person, persons));
					tx.deleteWhere(sourceRows, (row) => inArray(row.person, persons));
					return null;
				}, ctx),
			first: ({ key }, ctx) =>
				self.tx(async (tx) => {
					if ((await tx.get(told, { key })) !== undefined) return false;
					const now = epochNow();
					tx.put(told, { key, at: now });
					tx.deleteWhere(told, (row) => lt<number>(row.at, now - REMEMBER_MS));
					return true;
				}, ctx),
			key: (_args, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(keys, { slot: SLOT });
					return row === undefined ? null : { thing: row.thing, token: row.token, publicKey: row.publicKey };
				}, ctx),
			setKey: (next, ctx) =>
				self.tx(async (tx) => {
					tx.put(keys, { slot: SLOT, ...next });
					tx.deleteWhere(devices, (row) => gt(row.device, ""));
					return null;
				}, ctx),
		};
	});
}

/** A stored row's choices. */
function choicesIn(row: Readonly<Record<keyof Choices, number>>): Choices {
	return {
		needsYou: row.needsYou === 1,
		failed: row.failed === 1,
		finished: row.finished === 1,
		hideDetails: row.hideDetails === 1,
	};
}

/** The choices a person's rows say: the first ones where they made none. */
export function choicesOf(rows: readonly Choices[]): Choices {
	return rows[0] ?? FIRST_CHOICES;
}
