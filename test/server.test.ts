// The whole way on a real server, a real session's worker and a push service on this machine: what an agent does, who
// is alerted, and what a browser reads.
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { webSocketLink } from "@earendil-works/chord";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	createHost,
	epochNow,
	type Host,
	type PiRoamPrincipal,
	RequestInbox,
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
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { Alerts, type SessionEvent, SessionEvents, Watching } from "../plugin/contract.ts";
import { WORKER_PATH } from "../plugin/service-worker.ts";
import { checkVapid, type PushService, pushService, testBrowser } from "./push-service.ts";

const ROOT = fileURLToPath(new URL("../plugin/", import.meta.url));
const FAKE = fileURLToPath(new URL("./fake-push/", import.meta.url));
const ASK = "pi__things__workspace__ask";
const SPAWN = "pi__subagents__tools__spawn";

let service: PushService;
let t: TestServer;
let h: TestHarness;
let owner: PagePerson;
let phone: ReturnType<typeof testBrowser>;

beforeEach(async () => {
	service = await pushService();
	t = await testServer({ plugins: [ROOT, FAKE, TEST_MODEL_PROVIDER] }, context);
	owner = await machineOwner(t, context);
	h = await testHarness(t, { plugins: [ROOT], settings: "agent thing" }, context);
	phone = testBrowser(service, "/phone", "Chrome · Android");
	// As a browser does: the key first, which its subscription is made with.
	await mine(owner, (alerts, ctx) => alerts.key({}, ctx));
	await mine(owner, (alerts, ctx) => alerts.add(phone.device, ctx));
});
afterEach(async () => {
	try {
		await h?.close(context);
	} finally {
		await closePages();
		await t?.close(context);
		await service.close();
	}
});

it("alerts once when an agent asks, and not again when it ends its turn or the worker restarts", async () => {
	h.respond([
		call(`return await tools.${ASK}({ question: "Which **branch** should I use?\\nMore below." });`),
		say("I asked."),
	]);
	assert.equal((await h.ask("Go.", context)).status, "done");
	await came(1);
	const [alert] = phone.alerts();
	// The words themselves come from the worker that made the call: here the test's, while the server forks its own to
	// place the card. `browser.test.ts` has them from one real worker.
	assert.match(alert!.body!, /^Has a question/);
	assert.equal(alert!.path, `/at/w/${h.session}`);
	assert.notEqual(alert!.title, "Pi", "the session's name");
	const { headers } = service.got[0]!;
	assert.equal(headers["content-encoding"], "aes128gcm");
	assert.equal(headers.urgency, "high");
	assert.ok(Number(headers.ttl) > 0);
	assert.match(String(headers.topic), /^[\w-]{1,32}$/);
	const { key, claims } = checkVapid(headers.authorization!);
	assert.equal(claims.aud, service.origin);
	assert.equal(key, await mine(owner, (alerts, ctx) => alerts.key({}, ctx)));
	await h.restart(context);
	await h.harness(context);
	await quiet();
	assert.equal(service.got.length, 1);
	const [row] = await as(
		owner,
		async (ctx) => (await (await ctx.get(RequestInbox, {})).actionablePage({ limit: 5 }, ctx)).rows,
	);
	await report({ kind: "needsYou", event: `request:${row!.request}`, at: epochNow() });
	assert.equal(service.got.length, 1, "the same event told again");
});

it("alerts for a finish only after work a person would leave", async () => {
	h.respond([say("Quick.")]);
	await h.ask("Go.", context);
	await quiet();
	assert.equal(service.got.length, 0);
	h.respond([
		async () => {
			await new Promise((resolve) => setTimeout(resolve, 31_000));
			return say("## Done: all tests pass\n\nDetails.");
		},
	]);
	await h.ask("Take your time.", context);
	await came(1);
	assert.equal(phone.alerts()[0]!.body, "Finished: Done: all tests pass");
});

it("alerts for a failure, not for a subagent's", async () => {
	const failure = () => fauxAssistantMessage([], { stopReason: "error", errorMessage: "secret-in-an-error" });
	// The helper starts fresh, without the main conversation's words. A failed request is tried again, so it always fails.
	const step = (request: unknown) => {
		const text = JSON.stringify(request);
		if (!text.includes("MAIN")) return failure();
		return text.includes("helper")
			? say("The helper failed.")
			: call(`return await tools.${SPAWN}({ name: "helper", task: "Fail.", once: true }).catch(String);`);
	};
	h.respond(Array.from({ length: 12 }, () => step));
	await h.ask("MAIN: go.", context);
	const answers = h.results().map(({ text }) => text);
	assert.match(answers.join("\n"), /fail|error/i, "the subagent failed");
	await quiet();
	assert.equal(service.got.length, 0, "a subagent's failure");
	h.respond(Array.from({ length: 12 }, failure));
	await h.ask("Fail.", context);
	await came(1);
	assert.equal(phone.alerts()[0]!.body, "Failed: the model didn't answer");
});

it("keeps to what a person chose, and to who may read", async () => {
	const eve = await person(t, { name: "Eve" }, context);
	const hers = testBrowser(service, "/eve", "Firefox");
	await mine(eve, (alerts, ctx) => alerts.add(hers.device, ctx));
	await report(finished("one", "The answer"));
	assert.equal(phone.alerts().length, 1);
	assert.deepEqual(hers.alerts(), [], "no access to the session");

	await mine(owner, (alerts, ctx) => alerts.choose({ hideDetails: true }, ctx));
	await report(finished("two", "The answer"));
	const last = phone.alerts().at(-1)!;
	assert.deepEqual([last.title, last.body], ["Pi", "Finished"]);

	await mine(owner, (alerts, ctx) => alerts.choose({ finished: false }, ctx));
	await report(finished("three"));
	assert.equal(phone.alerts().length, 2, "switched off");
	await report({ kind: "failed", event: "four", at: epochNow(), reason: "model_error" });
	assert.equal(phone.alerts().length, 3);
	await report({ ...finished("five"), kind: "failed", at: (epochNow() - 60 * 60 * 1000) as never });
	assert.equal(phone.alerts().length, 3, "no news");

	// Another person's device is nobody else's to remove or test.
	const [device] = await devicesOf(eve);
	await mine(owner, (alerts, ctx) => alerts.remove({ device: device!.device }, ctx));
	assert.equal((await devicesOf(eve)).length, 1);
	await assert.rejects(mine(owner, (alerts, ctx) => alerts.test({ device: device!.device }, ctx)));
	assert.ok(!JSON.stringify(await devicesOf(eve)).includes(service.origin), "no endpoint in a page");
	await assert.rejects(
		mine(eve, (alerts, ctx) => alerts.add({ ...hers.device, endpoint: phone.device.endpoint }, ctx)),
		"an endpoint without its keys",
	);
});

it("says nothing about a session its person looks at", async () => {
	await as(owner, async (ctx) => {
		const held = await ctx.get(Watching, { workspace: h.session });
		await until(held.state, ({ kind }) => kind === "live", within("the hold", ctx));
		await report(finished("one"));
		assert.equal(service.got.length, 0);
	});
	// The hold ends with its page's link a moment later.
	await poll(async () => {
		await report(finished(`after-${epochNow()}`));
		return service.got.length > 0;
	});
});

it("sends an agent's own message, also to who looks at the session, ten at most", async () => {
	const eve = await person(t, { name: "Eve" }, context);
	const other = testBrowser(service, "/eve", "Safari · Mac");
	await mine(eve, (alerts, ctx) => alerts.add(other.device, ctx));
	const send = "return await tools.tboydar__alerts__tools__send";
	await as(owner, async (ctx) => {
		const held = await ctx.get(Watching, { workspace: h.session });
		await until(held.state, ({ kind }) => kind === "live", within("the hold", ctx));
		h.respond([call(`${send}({ title: "Build", text: "It is green." });`), say("Sent.")]);
		await h.ask("Alert me.", context);
		await came(1);
	});
	const [alert] = phone.alerts();
	assert.equal(alert!.title, "Build");
	assert.equal(alert!.body, "It is green.");
	assert.equal(alert!.path, `/at/w/${h.session}`);
	assert.match(
		h
			.results()
			.map(({ text }) => text)
			.join(),
		/Chrome · Android/,
	);
	h.respond([
		call(`for (let i = 0; i < 10; i++) await tools.tboydar__alerts__tools__send({ text: "Again " + i });`),
		say("Done."),
	]);
	await h.ask("More.", context);
	assert.match(
		h
			.results()
			.map(({ text }) => text)
			.join(),
		/too many/i,
	);
	assert.equal(service.got.length, 10);
	assert.equal(other.alerts().length, 0, "not to who may not write here");
});

it("writes to each device in the language its page showed last", async () => {
	const tablet = testBrowser(service, "/tablet", "Safari · iPad");
	await mine(owner, (alerts, ctx) => alerts.add({ ...tablet.device, language: "zh-Hant" }, ctx));
	await report(finished("one", "The answer"));
	assert.equal(phone.alerts().at(-1)!.body, "Finished: The answer");
	assert.equal(tablet.alerts().at(-1)!.body, "已完成：The answer");
	await report({ kind: "failed", event: "two", at: epochNow(), reason: "no_model" });
	assert.equal(tablet.alerts().at(-1)!.body, "執行失敗：沒有可用的模型");
	const row = (await devicesOf(owner)).find(({ name }) => name === tablet.device.name)!;
	await mine(owner, (alerts, ctx) => alerts.test({ device: row.device }, ctx));
	assert.equal(tablet.alerts().at(-1)!.body, "這部裝置可以收到通知。");

	await mine(owner, (alerts, ctx) => alerts.seen({ endpoint: tablet.device.endpoint, language: "en" }, ctx));
	await report(finished("three"));
	assert.equal(tablet.alerts().at(-1)!.body, "Finished");
});

it("drops a device its service or its sign-in gave up, and says why one failed", async () => {
	const other = await signedIn(owner);
	const laptop = testBrowser(service, "/laptop", "Edge · Windows");
	await other.host.root(async (ctx) => (await alertsIn(ctx)).add(laptop.device, ctx), context);
	service.answer("/phone", 403);
	await report(finished("one"));
	assert.equal(laptop.alerts().length, 1);
	const failed = (await devicesOf(owner)).find(({ name }) => name === phone.device.name)!;
	assert.equal(failed.problem, "403");
	service.answer("/phone", 410);
	assert.deepEqual(await mine(owner, (alerts, ctx) => alerts.test({ device: failed.device }, ctx)), { kind: "gone" });
	assert.deepEqual(
		(await devicesOf(owner)).map(({ name }) => name),
		["Edge · Windows"],
	);
	await t.host.root(
		async (ctx) => (await ctx.get(SignIns, {})).revoke({ person: owner.person, signIn: other.signIn }, ctx),
		context,
	);
	await report(finished("two"));
	assert.equal(laptop.alerts().length, 1, "signed out");
	await other.host.close(context);
	assert.deepEqual(await devicesOf(owner), []);
});

it("refuses endpoints on this machine or network, and callers of the wrong kind", async () => {
	for (const endpoint of [
		"http://127.0.0.1:1/x",
		"https://127.0.0.1/x",
		"https://router.lan/x",
		"http://push.example.net/x",
	])
		await assert.rejects(
			mine(owner, (alerts, ctx) => alerts.add({ ...phone.device, endpoint }, ctx)),
			endpoint,
		);
	await assert.rejects(mine(owner, (alerts, ctx) => alerts.add({ ...phone.device, p256dh: "AAAA" }, ctx)));
	assert.equal((await devicesOf(owner)).length, 1);
	await assert.rejects(
		as(owner, async (ctx) => (await ctx.get(SessionEvents, {})).report(finished("one"), ctx)),
		"a person reports nothing",
	);
	await assert.rejects(
		h.host.root(async (ctx) => (await ctx.get(Alerts, {})).key({}, ctx), context),
		"nor an agent",
	);
});

it("keeps its key, its devices and what it told over a restart, the key only in the vault", async () => {
	const key = await mine(owner, (alerts, ctx) => alerts.key({}, ctx));
	await report(finished("one"));
	const { session } = h;
	await h.close(context);
	await closePages();
	const next = await t.restart(context);
	t = next;
	const worker = await next.client({ kind: "worker", session } as never, context);
	await worker.root(async (ctx) => (await ctx.get(SessionEvents, {})).report(finished("one"), ctx), context);
	assert.equal(service.got.length, 1, "told before the restart");
	await worker.root(async (ctx) => (await ctx.get(SessionEvents, {})).report(finished("two"), ctx), context);
	assert.equal(service.got.length, 2);
	assert.equal(await mine(owner, (alerts, ctx) => alerts.key({}, ctx)), key);
	assert.equal(checkVapid(service.got[1]!.headers.authorization!).key, key);
	// The public key is stored in the open; a private key's JWK is nowhere.
	assert.notDeepEqual(await holding(t.dataDir, key), []);
	assert.deepEqual(await holding(t.dataDir, '"d":"'), []);
});

it("serves the worker's script to anyone, as a script no sandbox confines", async () => {
	const answer = await fetch(`http://127.0.0.1:${t.port}${WORKER_PATH}`);
	assert.equal(answer.status, 200);
	assert.match(answer.headers.get("content-type") ?? "", /^text\/javascript/);
	assert.doesNotMatch(answer.headers.get("content-security-policy") ?? "", /sandbox/);
	assert.match(await answer.text(), /showNotification/);
});

function call(code: string) {
	return fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" });
}

function say(text: string) {
	return fauxAssistantMessage([fauxText(text)]);
}

function finished(event: string, text?: string): SessionEvent {
	return { kind: "finished", event, at: epochNow(), ...(text === undefined ? {} : { text }) };
}

/** Reports `event` as the session's worker. */
function report(event: SessionEvent) {
	return h.host.root(async (ctx) => (await ctx.get(SessionEvents, {})).report(event, ctx), context);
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

async function poll(done: () => Promise<boolean>): Promise<void> {
	for (let tries = 0; tries < 100; tries++) {
		if (await done()) return;
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	assert.fail("nothing came");
}

function came(count: number): Promise<void> {
	return poll(async () => service.got.length >= count);
}

/** Long enough for an alert that must not come. */
function quiet(): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, 3_500));
}

/** The files below `root` whose bytes hold `text`. */
async function holding(root: string, text: string): Promise<string[]> {
	const found: string[] = [];
	for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
		if (!entry.isFile()) continue;
		const path = join(entry.parentPath, entry.name);
		if ((await readFile(path)).includes(text)) found.push(path);
	}
	return found;
}
