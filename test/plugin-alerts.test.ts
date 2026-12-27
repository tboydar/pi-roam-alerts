// Other plugins' notifications on a real server and a push service on this machine: what is registered, who gets
// what, the switches, the limits, and what is refused.
import assert from "node:assert/strict";
import { afterEach, beforeEach, it, mock } from "node:test";
import { fileURLToPath } from "node:url";
import { webSocketLink } from "@earendil-works/chord";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	createHost,
	epochNow,
	type Host,
	isChordError,
	type PiRoamPrincipal,
	type SignInId,
	until,
} from "@earendil-works/pi-roam/v1";
import { WebSocket } from "@earendil-works/pi-roam/v1/server";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import {
	owner as machineOwner,
	type PagePerson,
	person,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { Alerts, type PluginAlert } from "pi-roam-alerts/contract";
import { PluginAlerts } from "pi-roam-alerts/contract.server";
import { type PushService, pushService, testBrowser } from "./push-service.ts";

const ROOT = fileURLToPath(new URL("../plugin/", import.meta.url));
const FAKE = fileURLToPath(new URL("./fake-push/", import.meta.url));
const ALPHA = fileURLToPath(new URL("./fake-source-alpha/", import.meta.url));
const BETA = fileURLToPath(new URL("./fake-source-beta/", import.meta.url));
const DUP = fileURLToPath(new URL("./fake-source-dup/", import.meta.url));
const BAD = fileURLToPath(new URL("./fake-source-bad/", import.meta.url));

let service: PushService;
let t: TestServer;
let h: TestHarness | undefined;
let owner: PagePerson;
let phone: ReturnType<typeof testBrowser>;

/** A fresh server with the alerts plugin, the fake push service and the plugins under `sources`. */
async function start(...sources: string[]): Promise<void> {
	t = await testServer({ plugins: [ROOT, FAKE, TEST_MODEL_PROVIDER, ...sources] }, context);
	owner = await machineOwner(t, context);
	h = await testHarness(t, { plugins: [ROOT], settings: "agent thing" }, context);
	phone = testBrowser(service, "/phone", "Chrome · Android");
	// As a browser does: the key first, which its subscription is made with.
	await mine(owner, (alerts, ctx) => alerts.key({}, ctx));
	await mine(owner, (alerts, ctx) => alerts.add(phone.device, ctx));
}

beforeEach(async () => {
	service = await pushService();
	await start(ALPHA, BETA);
});
afterEach(async () => {
	try {
		await h?.close(context);
		h = undefined;
	} finally {
		try {
			await closePages();
		} finally {
			await t?.close(context);
			await service.close();
			mock.timers.reset();
		}
	}
});

it("registers other plugins' sources through the published contract and sends only to the person named", async () => {
	await h?.close(context);
	h = undefined;
	await t.close(context);
	await start(ALPHA, BETA, DUP, BAD);
	const eve = await person(t, { name: "Eve" }, context);
	const hers = testBrowser(service, "/eve", "Firefox");
	await mine(eve, (alerts, ctx) => alerts.add(hers.device, ctx));
	const tablet = testBrowser(service, "/tablet", "Safari · iPad");
	await mine(owner, (alerts, ctx) => alerts.add({ ...tablet.device, language: "zh-Hant" }, ctx));

	const sources = await sourcesOf(owner);
	assert.deepEqual(
		sources,
		[
			{ id: "test.alpha", name: { en: "Alpha", "zh-Hant": "阿爾法" }, on: true },
			{ id: "test.beta", name: { en: "Beta", "zh-Hant": "貝塔" }, on: true },
		],
		"in id order: the duplicate id keeps the first one, and an invalid source is left out",
	);

	const delivery = await notify({
		source: "test.alpha",
		person: owner.person,
		title: "Build",
		text: "It is green.",
		path: "/?modal=pi.chrome.me/alerts",
	});
	assert.equal(delivery.kind, "attempted");
	if (delivery.kind !== "attempted") return;
	assert.deepEqual(delivery.devices, [
		{ name: "Chrome · Android", problem: "" },
		{ name: "Safari · iPad", problem: "" },
	]);
	assert.match(delivery.note, /push services/);
	assert.equal(service.got.length, 2);
	assert.equal(hers.alerts().length, 0, "not Eve's");
	for (const got of [phone.alerts().at(-1)!, tablet.alerts().at(-1)!]) {
		assert.equal(got.title, "Build");
		assert.equal(got.body, "It is green.");
		assert.equal(got.path, "/?modal=pi.chrome.me/alerts");
		assert.match(got.tag, /^test\.alpha\/[0-9a-f-]+$/);
	}

	const toEve = await notify({
		source: "test.alpha",
		person: eve.person,
		text: "Only for Eve.",
		path: "/at/w/one",
	});
	assert.equal(toEve.kind, "attempted");
	if (toEve.kind === "attempted") assert.deepEqual(toEve.devices, [{ name: "Firefox", problem: "" }]);
	assert.equal(phone.alerts().length, 1, "owner got nothing more");
	assert.equal(hers.alerts().length, 1);
	assert.equal(hers.alerts()[0]!.title, "Alpha", "the source's own name when no title is given");
	assert.equal(hers.alerts()[0]!.body, "Only for Eve.");
	assert.equal(hers.alerts()[0]!.path, "/at/w/one");

	// A device gets the source's name in its own language: the English phone and the zh-Hant tablet.
	const untitled = await notify({
		source: "test.alpha",
		person: owner.person,
		text: "No title.",
		path: "/",
	});
	assert.equal(untitled.kind, "attempted");
	assert.equal(phone.alerts().at(-1)!.title, "Alpha");
	assert.equal(phone.alerts().at(-1)!.body, "No title.");
	assert.equal(tablet.alerts().at(-1)!.title, "阿爾法");
	assert.equal(tablet.alerts().at(-1)!.body, "No title.");

	const beta = await notify({
		source: "test.beta",
		person: owner.person,
		text: "From Beta.",
		path: "/",
	});
	assert.equal(beta.kind, "attempted");
	assert.equal(phone.alerts().at(-1)!.title, "Beta");
	assert.equal(tablet.alerts().at(-1)!.title, "貝塔");
});

it("keeps each person's switch for a source to themselves, across a restart", async () => {
	const eve = await person(t, { name: "Eve" }, context);
	const hers = testBrowser(service, "/eve", "Firefox");
	await mine(eve, (alerts, ctx) => alerts.add(hers.device, ctx));

	await chooseSource(owner, "test.alpha", false);
	await sourceOn(owner, "test.alpha", false);
	const mineNow = await sourcesOf(owner);
	assert.equal(mineNow.find(({ id }) => id === "test.beta")?.on, true, "the other source stays on");
	assert.deepEqual(await notify(alphaFor(owner, "Off.")), { kind: "disabled" });
	assert.equal(service.got.length, 0, "switched off sends nothing");

	assert.equal((await notify(alphaFor(owner, "Beta is separate.", "test.beta"))).kind, "attempted");
	assert.equal(phone.alerts().length, 1);
	assert.equal((await notify(alphaFor(eve, "Eve's alpha is on."))).kind, "attempted");
	assert.equal(hers.alerts().length, 1, "Eve's own switch is still on");
	assert.equal((await sourcesOf(eve)).find(({ id }) => id === "test.alpha")?.on, true);

	await chooseSource(eve, "test.alpha", false);
	await sourceOn(eve, "test.alpha", false);
	await chooseSource(owner, "test.alpha", true);
	await sourceOn(owner, "test.alpha", true);
	assert.equal((await notify(alphaFor(owner, "Back on."))).kind, "attempted");
	assert.equal(phone.alerts().at(-1)!.body, "Back on.");
	assert.deepEqual(await notify(alphaFor(eve, "Eve stays off.")), { kind: "disabled" });
	assert.equal(hers.alerts().length, 1);
	await refused(
		mine(owner, (alerts, ctx) => alerts.chooseSource({ source: "test.nobody", on: false }, ctx)),
		/no such notification source/,
	);

	await chooseSource(owner, "test.alpha", false);
	await sourceOn(owner, "test.alpha", false);
	await closePages();
	t = await t.restart(context);
	assert.deepEqual(
		(await sourcesOf(owner)).map(({ id, on }) => [id, on]),
		[
			["test.alpha", false],
			["test.beta", true],
		],
		"the owner's choices survive the restart",
	);
	assert.deepEqual(await notify(alphaFor(owner, "Off after restart.")), { kind: "disabled" });
	assert.equal((await sourcesOf(eve)).find(({ id }) => id === "test.alpha")?.on, false);
	assert.deepEqual(await notify(alphaFor(eve, "Still off.")), { kind: "disabled" });
	assert.equal(service.got.length, 3, "only the three sends while switched on");

	await chooseSource(owner, "test.alpha", true);
	await sourceOn(owner, "test.alpha", true);
	assert.equal((await notify(alphaFor(owner, "After restart."))).kind, "attempted");
	assert.equal(phone.alerts().at(-1)!.body, "After restart.");
});

it("refuses what is not a notification or would leave the site, without counting it", async () => {
	const base: PluginAlert = { source: "test.alpha", person: owner.person, text: "Hello.", path: "/" };
	const invalid: [PluginAlert, RegExp][] = [
		[{ ...base, source: "test.nobody" }, /no source "test\.nobody" is registered/],
		[{ ...base, source: "test.bad" }, /no source "test\.bad" is registered/],
		[{ ...base, text: "" }, /^args\/text:/],
		[{ ...base, text: "x".repeat(301) }, /^args\/text:/],
		[{ ...base, title: "" }, /^args\/title:/],
		[{ ...base, title: "x".repeat(81) }, /^args\/title:/],
		[{ source: "test.alpha", text: "Hello.", path: "/" } as never, /^args\/person:/],
		[{ ...base, path: "" }, /^args\/path:/],
		[{ ...base, path: "relative/path" }, /path must be a path on this site/],
		[{ ...base, path: "https://evil.example/x" }, /path must be a path on this site/],
		[{ ...base, path: "//evil.example/x" }, /path must be a path on this site/],
		[{ ...base, path: "/\\evil.example" }, /path must be a path on this site/],
		[{ ...base, path: "/ok\\bad" }, /path must be a path on this site/],
		[{ ...base, path: "/\n/evil.example" }, /path must be a path on this site/],
		[{ ...base, path: "/\t/evil" }, /path must be a path on this site/],
		[{ ...base, path: "/a\u0000b" }, /path must be a path on this site/],
		[{ ...base, path: "/a\u007fb" }, /path must be a path on this site/],
		// Valid in shape, but its UTF-8 does not fit one push record.
		[{ ...base, path: `/${"字".repeat(2047)}` }, /too large to push/],
	];
	for (const [alert, expected] of invalid) await refused(notify(alert), expected);
	assert.equal(service.got.length, 0, "nothing was sent");

	// The refusals used none of the source's ten.
	for (let i = 0; i < 10; i++) {
		assert.equal((await notify({ ...base, text: `Valid ${i}.` })).kind, "attempted", `valid ${i}`);
	}
	assert.equal(service.got.length, 10);
	await refused(notify({ ...base, text: "One too many." }), /too many notifications from this source/);
});

it("allows ten notifications per source in ten minutes, apart from other sources, and not while switched off", async () => {
	const START = epochNow();
	mock.timers.enable({ apis: ["Date"], now: START });
	const alert = (over: Partial<PluginAlert> = {}): PluginAlert => ({ ...baseAlert(), ...over });

	for (let i = 0; i < 10; i++) {
		assert.equal(
			(await notify(alert({ text: `Alpha ${i}.`, path: "/?modal=pi.chrome.me/alerts" }))).kind,
			"attempted",
		);
	}
	assert.equal(service.got.length, 10);
	await refused(notify(alert({ text: "Alpha 10." })), /too many notifications from this source/);
	assert.equal(service.got.length, 10, "a refused send reaches no device");

	await chooseSource(owner, "test.beta", false);
	await sourceOn(owner, "test.beta", false);
	for (let i = 0; i < 12; i++) {
		assert.deepEqual(await notify(alert({ source: "test.beta", text: `Off ${i}.` })), { kind: "disabled" });
	}
	assert.equal(service.got.length, 10, "disabled notifications send nothing");
	await chooseSource(owner, "test.beta", true);
	await sourceOn(owner, "test.beta", true);
	for (let i = 0; i < 10; i++) {
		assert.equal((await notify(alert({ source: "test.beta", text: `Beta ${i}.` }))).kind, "attempted", `beta ${i}`);
	}
	assert.equal(service.got.length, 20, "Beta's own ten, and none used while it was switched off");
	await refused(notify(alert({ source: "test.beta", text: "Beta 10." })), /too many notifications from this source/);

	mock.timers.tick(10 * 60 * 1000 - 1);
	await refused(notify(alert({ text: "A millisecond too early." })), /too many notifications from this source/);
	assert.equal(service.got.length, 20);
	mock.timers.tick(1);
	for (let i = 0; i < 10; i++) {
		assert.equal((await notify(alert({ text: `Again ${i}.` }))).kind, "attempted", `again ${i}`);
	}
	assert.equal(service.got.length, 30, "ten minutes later the source may send again");
	assert.equal(phone.alerts().at(-1)!.body, "Again 9.");
	await refused(notify(alert({ text: "Again 10." })), /too many notifications from this source/);
});

it("says when there is nobody to tell, drops a device that is gone or signed out, and counts what it took", async () => {
	const eve = await person(t, { name: "Eve" }, context);
	const none = await notify(alphaFor(eve, "Nobody home."));
	assert.deepEqual(none, {
		kind: "attempted",
		devices: [],
		note: "This person has no device that gets alerts.",
	});
	assert.equal(service.got.length, 0);

	service.answer("/phone", 403);
	const failed = await notify(alphaFor(owner, "Refused."));
	assert.equal(failed.kind, "attempted");
	if (failed.kind === "attempted") {
		assert.deepEqual(failed.devices, [{ name: "Chrome · Android", problem: "403" }]);
		assert.match(failed.note, /push services/);
	}
	const stored = (await devicesOf(owner)).find(({ name }) => name === phone.device.name);
	assert.ok(stored !== undefined, "a refused device is still kept");
	assert.equal(stored.problem, "403");

	const other = await signedIn(owner);
	const laptop = testBrowser(service, "/laptop", "Edge · Windows");
	await other.host.root(async (ctx) => (await alertsIn(ctx)).add(laptop.device, ctx), context);
	await t.host.root(
		async (ctx) => (await ctx.get(SignIns, {})).revoke({ person: owner.person, signIn: other.signIn }, ctx),
		context,
	);
	await other.host.close(context);
	service.answer("/phone", 410);
	const gone = await notify(alphaFor(owner, "Gone."));
	assert.equal(gone.kind, "attempted");
	if (gone.kind === "attempted") {
		assert.deepEqual(gone.devices, [{ name: "Chrome · Android", problem: "no longer signed up, removed" }]);
	}
	assert.equal(laptop.alerts().length, 0, "a signed-out browser is not pushed to");
	assert.deepEqual(await devicesOf(owner), [], "the gone device is removed, the signed-out one dropped");

	const again = await notify(alphaFor(owner, "Nobody left."));
	assert.deepEqual(again, {
		kind: "attempted",
		devices: [],
		note: "This person has no device that gets alerts.",
	});

	// Four of Alpha's ten are used (two with nobody to tell). Six more, to Eve, use the rest; the eleventh is refused,
	// even for the owner: the allowance belongs to the source.
	for (let i = 0; i < 6; i++) {
		assert.equal((await notify(alphaFor(eve, `Still nobody ${i}.`))).kind, "attempted");
	}
	await refused(notify(alphaFor(eve, "Over Eve's share.")), /too many notifications from this source/);
	await refused(notify(alphaFor(owner, "Over the owner's share.")), /too many notifications from this source/);
	assert.equal(service.got.length, 2, "only the two attempts for the phone reached a push service");
});

it("starts a fresh allowance after a restart, and keeps sending to the devices still there", async () => {
	const alert = alphaFor(owner, "Hello.");
	for (let i = 0; i < 10; i++) assert.equal((await notify(alert)).kind, "attempted", `before ${i}`);
	await refused(notify(alert), /too many notifications from this source/);
	assert.equal(service.got.length, 10);

	await closePages();
	t = await t.restart(context);
	assert.equal((await notify(alphaFor(owner, "After restart."))).kind, "attempted");
	assert.equal(phone.alerts().at(-1)!.body, "After restart.");
	assert.equal(service.got.length, 11);
});

/** A notification from Alpha (or `source`) for `who`, with no title. */
function alphaFor(who: PagePerson, text: string, source = "test.alpha"): PluginAlert {
	return { source, person: who.person, text, path: "/" };
}

function baseAlert(): PluginAlert {
	return { source: "test.alpha", person: owner.person, text: "Hello.", path: "/" };
}

/** Calls the alerts plugin's server-only `PluginAlerts` contract, as another plugin's server code would. */
function notify(alert: PluginAlert) {
	return t.host.root(async (ctx) => (await ctx.get(PluginAlerts, {})).send(alert, ctx), context);
}

/** Refuses `promise` with an `invalid` error whose message matches `expected`. */
async function refused(promise: Promise<unknown>, expected: RegExp): Promise<void> {
	await assert.rejects(promise, (error: unknown) => {
		assert.ok(isChordError(error, "invalid"), `expected an invalid error, got ${String(error)}`);
		assert.equal(error.reason, "args");
		assert.match(error.message, expected);
		return true;
	});
}

function sourcesOf(who: PagePerson) {
	return mine(who, (alerts, ctx) =>
		until(alerts.sources, (rows) => rows.length > 0, within("the notification sources", ctx)),
	);
}

function sourceOn(who: PagePerson, source: string, on: boolean) {
	return mine(who, (alerts, ctx) =>
		until(
			alerts.sources,
			(rows) => rows.find((one) => one.id === source)?.on === on,
			within(`the switch for ${source}`, ctx),
		),
	);
}

function chooseSource(who: PagePerson, source: string, on: boolean) {
	return mine(who, (alerts, ctx) => alerts.chooseSource({ source, on }, ctx));
}

function mine<T>(who: PagePerson, run: (alerts: AlertsRef, ctx: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T> {
	return as(who, async (ctx) => run(await alertsIn(ctx), ctx));
}

const alertsIn = (ctx: Ctx<PiRoamPrincipal>) => ctx.get(Alerts, {});
type AlertsRef = Awaited<ReturnType<typeof alertsIn>>;

function devicesOf(who: PagePerson) {
	return mine(who, (alerts, ctx) => until(alerts.devices, () => true, within("the devices", ctx)));
}

/** One browser signed in for real, as its page is: a link with a token of the sign-in plugin's. */
type SignedIn = { readonly host: Host<PiRoamPrincipal>; readonly signIn: SignInId };
const pages = new Map<string, Promise<SignedIn>>();

async function signedIn({ person: who, name }: PagePerson): Promise<SignedIn> {
	const { token, signIn } = await t.host.root(
		async (ctx) =>
			(await ctx.get(SignIns, {})).issue(
				{ person: who, name, provider: "test", subject: who, label: "", kind: "browser" },
				ctx,
			),
		context,
	);
	const socket = new WebSocket(`ws://127.0.0.1:${t.port}/chord`, { headers: { authorization: `Bearer ${token}` } });
	const page = createHost<PiRoamPrincipal>({ onError: () => {} });
	page.connect(webSocketLink(socket), { principal: { kind: "server" } }, context);
	await page.load([], context);
	return { host: page, signIn };
}

/** Runs `run` in `who`'s browser, the same one each time in a test. */
async function as<T>(who: PagePerson, run: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T> {
	let page = pages.get(who.person);
	if (page === undefined) {
		page = signedIn(who);
		pages.set(who.person, page);
	}
	return (await page).host.root(run, context);
}

async function closePages(): Promise<void> {
	const open = await Promise.all(pages.values());
	pages.clear();
	await Promise.all(open.map(({ host }) => host.close(context)));
}
