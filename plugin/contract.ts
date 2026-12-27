// The plugin's declarations, imported by every facet.

import {
	admin,
	arr,
	bool,
	EpochMs,
	lit,
	method,
	obj,
	oneOf,
	opt,
	PersonId,
	type RequestId,
	Server,
	type Static,
	str,
	union,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import { messages } from "./messages.ts";
import { alertsPlugin } from "./plugin.ts";

/** The shortest work whose end is worth an alert: for less, a person stays and watches. */
export const FINISHED_AFTER_MS = 30_000;

/** The languages an alert is written in: a device gets its page's, or the first where that has no words here. */
export const ALERT_LANGUAGES = ["en", "zh-Hant"] as const;
export const AlertLanguage = oneOf(...ALERT_LANGUAGES);
export type AlertLanguage = Static<typeof AlertLanguage>;

/** `text` as one of them: a page may show a language another plugin added. */
export function alertLanguage(text: string): AlertLanguage {
	return ALERT_LANGUAGES.find((one) => one === text) ?? "en";
}

/** The kinds of alerts, each with its own switch. */
export const ALERT_KINDS = ["needsYou", "failed", "finished"] as const;
export const AlertKind = oneOf(...ALERT_KINDS);
export type AlertKind = Static<typeof AlertKind>;

/** What a person chose: the kinds they get, and whether alerts leave content out. */
export const Choices = obj({ needsYou: bool(), failed: bool(), finished: bool(), hideDetails: bool() });
export type Choices = Static<typeof Choices>;

/** A change of some of them. */
export const ChoiceChange = obj({
	needsYou: opt(bool()),
	failed: opt(bool()),
	finished: opt(bool()),
	hideDetails: opt(bool()),
});

export const FIRST_CHOICES: Choices = { needsYou: true, failed: true, finished: true, hideDetails: false };

export const DeviceId = str({ min: 1, max: 64 });

/**
 * One of a person's devices. `mark` is its endpoint's hash, by which a browser finds itself: the endpoint is what a
 * sender needs, so it goes to no page. `problem`: why its last alert failed (`""`: it didn't).
 */
export const DeviceRow = obj({ device: DeviceId, name: str(), mark: str(), addedAt: EpochMs, problem: str() });
export type DeviceRow = Static<typeof DeviceRow>;

/** A browser's push subscription as the page hands it over. */
export const NewDevice = obj({
	endpoint: str({ min: 1, max: 2000 }),
	p256dh: str({ min: 1, max: 200 }),
	auth: str({ min: 1, max: 100 }),
	name: str({ max: 80 }),
	language: AlertLanguage,
});
export type NewDevice = Static<typeof NewDevice>;

/** What came of a push (`why`: a status or a code). */
export const PushResult = union([
	obj({ kind: lit("sent") }),
	obj({ kind: lit("gone") }),
	obj({ kind: lit("failed"), why: str() }),
]);
export type PushResult = Static<typeof PushResult>;

/** A source's name in every language alerts are written in. */
export const AlertSourceName = obj({ en: str({ min: 1, max: 80 }), "zh-Hant": str({ min: 1, max: 80 }) });
export type AlertSourceName = Static<typeof AlertSourceName>;

/** A plugin that sends notifications, as it registers itself in `AlertSources`. */
export const AlertSource = obj({ id: str({ min: 1, max: 64 }), name: AlertSourceName });
export type AlertSource = Static<typeof AlertSource>;

/** A person's switch for one source of another plugin's notifications. */
export const SourceSetting = obj({ source: str(), on: bool() });
export type SourceSetting = Static<typeof SourceSetting>;

/** A registered source as a person sees it: its localized name and whether they get its notifications. */
export const SourceView = obj({ id: str(), name: AlertSourceName, on: bool() });
export type SourceView = Static<typeof SourceView>;

/** What another plugin's server sends: to one person, from one of its registered sources, opening `path` on this site. */
export const PluginAlert = obj({
	source: str({ min: 1, max: 64 }),
	person: PersonId,
	/** Left out: the source's own name in the device's language. */
	title: opt(str({ min: 1, max: 80 })),
	text: str({ min: 1, max: 300 }),
	/** A path on this site, such as `/at/w/…` or `/?modal=…`. */
	path: str({ min: 1, max: 2048 }),
});
export type PluginAlert = Static<typeof PluginAlert>;

/** What came of it: `disabled` (nothing sent, not counted), or what each of the person's devices' push services took. */
export const PluginDelivery = union([
	obj({ kind: lit("disabled") }),
	obj({ kind: lit("attempted"), devices: arr(obj({ name: str(), problem: str() })), note: str() }),
]);
export type PluginDelivery = Static<typeof PluginDelivery>;

/** The signed-in person's own alerts: whose they are comes from the sign-in alone. */
export const Alerts = alertsPlugin.remote("mine", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({ person: PersonId }),
	state: { devices: arr(DeviceRow), choices: Choices, sources: arr(SourceView) },
	methods: {
		/** The server's public key, which a browser subscribes with. */
		key: method(obj({}), str()),
		add: method(NewDevice, obj({})),
		/** Told by a page at its start: the browser with this endpoint is signed in as this (again). */
		seen: method(obj({ endpoint: str({ min: 1, max: 2000 }), language: AlertLanguage })),
		remove: method(obj({ device: DeviceId })),
		test: method(obj({ device: DeviceId }), PushResult),
		choose: method(ChoiceChange),
		/** Turns one registered source of another plugin's notifications on or off for this person. */
		chooseSource: method(obj({ source: str(), on: bool() })),
	},
});

/** Held by a page while it shows workspace `workspace` and is itself visible. Holding it is all it says. */
export const Watching = alertsPlugin.remote(
	"watching",
	{
		version: 1,
		params: { workspace: WorkspaceId },
		hostAddress: () => Server(),
		admission: obj({}),
		state: {},
	},
	{ linger: false },
);

/** What a session's worker saw. `event` is the same for the same thing seen twice. */
export const SessionEvent = obj({
	kind: AlertKind,
	event: str({ min: 1, max: 200 }),
	at: EpochMs,
	/** The first line of the answer or the question. */
	text: opt(str({ max: 200 })),
	/** Why it failed: Durable's code. */
	reason: opt(str({ max: 100 })),
	/** The request waiting, its type, and whom it is for (left out: everyone who may answer). */
	request: opt(obj({ id: str<RequestId>({ min: 1, max: 128 }), type: str({ max: 200 }), to: opt(arr(PersonId)) })),
});
export type SessionEvent = Static<typeof SessionEvent>;

/** What an agent sends of its own accord. */
export const Message = obj({ title: opt(str({ min: 1, max: 80 })), text: str({ min: 1, max: 300 }) });
export type Message = Static<typeof Message>;

/** What came of a message: how each device's push service took it (`""`: well). */
export const Delivery = obj({ devices: arr(obj({ name: str(), problem: str() })), note: str() });
export type Delivery = Static<typeof Delivery>;

export const ALERT_SWITCHES = ["send"] as const;

/** The agents' tool, with its switch in Settings. */
export const AlertToolsKind = alertsPlugin.thing("tools", toolSwitches(ALERT_SWITCHES, "Alert messages"));

/** How a session's worker reports; which session comes from the worker's own identity. */
export const SessionEvents = alertsPlugin.remote("events", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: { report: method(SessionEvent), send: method(Message, Delivery) },
});

/** The one thing the server's private key is kept for in Pi's vault. It has no settings: people have their own. */
export const AlertsKind = alertsPlugin.thing("settings", {
	version: 1,
	seed: { name: "Alerts", input: {} },
	input: obj({}),
	ticks: { view: { label: messages.message("tickView"), atLeast: admin, for: "people", gives: [] } },
});

/** The section's name in a person's settings. */
export const SECTION = "alerts";

/** How many devices a person may have. */
export const DEVICES_MAX = 20;
