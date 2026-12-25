// Alerts in a real page and a real session's own worker: turned on by a press, tested, sent when an agent asks, not
// sent while the session is on screen. Only the browser's push service is a stand-in: `subscribe` answers a
// subscription whose keys the test has, as headless Chromium has no service to sign up with.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	BACKGROUND_CONTEXT as context,
	epochNow,
	idOf,
	sessionOf,
	ThingsList,
	until,
	uuidv7,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	BROWSER_SKIP,
	callAnswer,
	DESKTOP,
	ids,
	openPage,
	owner,
	PHONE,
	SHOTS,
	TEST_MODEL_PROVIDER,
	testModelProvider,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { SessionEvents } from "../plugin/contract.ts";
import { OPEN_MESSAGE, WORKER_PATH, WORKER_SCOPE } from "../plugin/service-worker.ts";
import { pushService, testBrowser } from "./push-service.ts";

const ROOT = fileURLToPath(new URL("../plugin/", import.meta.url));
const FAKE = fileURLToPath(new URL("./fake-push/", import.meta.url));
const SETTINGS = "/?modal=pi.chrome.me/alerts";
const ASK = `return await tools.pi__things__workspace__ask({ question: "Which **branch** should I use?" });`;

for (const [name, viewport, colorScheme] of [
	["desktop", DESKTOP, "light"],
	["phone", PHONE, "dark"],
] as const) {
	it(`turns on, tests, alerts and goes to the session (${name})`, { skip: BROWSER_SKIP }, async () => {
		const service = await pushService();
		const device = testBrowser(service, `/${name}`, "");
		const folder = ids.folder(await mkdtemp(join(tmpdir(), "pi-alerts-page-")));
		const page = await openPage(
			{
				plugins: [ROOT, FAKE, TEST_MODEL_PROVIDER],
				as: owner,
				viewport,
				colorScheme,
				allowWarnings: "the test model",
			},
			context,
		);
		try {
			const { server: t, browser: b } = page;
			await b.call("Page.addScriptToEvaluateOnNewDocument", { source: standIn(device.device) });
			await b.open(`${page.origin}${SETTINGS}`);
			await b.wait(`document.querySelector("[data-alerts-on]") !== null`);
			assert.equal(await b.evaluate("window.asked ?? 0"), 0, "no permission asked before the press");
			await b.screenshot(join(SHOTS, `alerts-${name}-off.png`));
			await b.evaluate(`document.querySelector("[data-alerts-on]").click()`);
			await b.wait(`document.querySelector("[data-alerts-off]") !== null`);
			await b.wait(`document.querySelector("[data-alerts-device]") !== null`);
			assert.equal(await b.evaluate("window.asked"), 1);
			assert.equal(
				await b.evaluate(
					`navigator.serviceWorker.getRegistration(${JSON.stringify(WORKER_SCOPE)}).then((one) => new URL(one.active.scriptURL).pathname + " " + new URL(one.scope).pathname)`,
				),
				`${WORKER_PATH} ${WORKER_SCOPE}`,
			);
			assert.equal(
				await b.evaluate(
					`navigator.serviceWorker.getRegistration("/").then((one) => new URL((one.active ?? one.installing ?? one.waiting).scriptURL).pathname)`,
				),
				"/sw.js",
				"Pi's own worker stays",
			);
			await b.evaluate(`document.querySelector("[data-alerts-test]").click()`);
			await b.wait(`document.querySelector("[data-alerts-device]").innerText.includes("Test sent")`);
			assert.equal(device.alerts()[0]!.body, "Alerts work on this device.");
			await b.screenshot(join(SHOTS, `alerts-${name}-on.png`));

			const by = { kind: "person", person: page.as.person } as const;
			const { pi, home } = await t.host.root(async (ctx) => {
				const things = await ctx.get(Things, {});
				const pi = await things.pi({}, ctx);
				const made = await makeWorkspace(
					things,
					Project,
					{ workspace: pi, name: "Home", input: { folder }, by },
					ctx,
				);
				return { pi, home: made.workspace };
			}, context);
			const provider = await testModelProvider(
				t,
				{ workspace: home, by: page.as, script: [callAnswer("codemode", { code: ASK }), "I asked."] },
				context,
			);
			const model = { provider, model: ids.model("faux-1"), thinking: "off" } as const;
			const workspace = await t.host.root(
				async (ctx) =>
					(
						await makeWorkspace(
							await ctx.get(Things, {}),
							SessionWorkspace,
							{ workspace: home, name: "Fix login", input: { model }, by },
							ctx,
						)
					).workspace,
				context,
			);
			const session = sessionOf(workspace);
			await (await t.client(page.as, context)).root(async (ctx) => {
				const things = await ctx.get(ThingsList, { workspace: session, kind: AgentKind.name, from: "" });
				const [row] = (await until(things.list, (list) => list.rows.length > 0, within("the agent", ctx))).rows;
				const agent = await ctx.get(AgentKind.contract, { workspace: session, thing: idOf(AgentKind, row!)! });
				const main = (await until(agent.main, (key) => key !== null, within("the conversation", ctx)))!;
				const feed = await ctx.get(AgentConversation, { session, conversation: main });
				await withTicks(feed, "send")!.submit(
					{ parts: ["Fix the login."], whenBusy: "steer", requestId: uuidv7() },
					ctx,
				);
			}, context);
			await poll(() => device.alerts().length === 2);
			const alert = device.alerts()[1]!;
			assert.equal(alert.title, "Fix login");
			assert.equal(alert.body, "Has a question: Which branch should I use?");

			// What the service worker posts to an open page after a tap.
			await b.evaluate(`navigator.serviceWorker.dispatchEvent(new MessageEvent("message", {
				data: { type: ${JSON.stringify(OPEN_MESSAGE)}, path: ${JSON.stringify(alert.path)} } }))`);
			await b.wait(`location.pathname === "/w/${pi}/${home}/${workspace}"`);
			await b.wait(`document.body.innerText.includes("should I use?")`);
			const worker = await t.client({ kind: "worker", session }, context);
			const finish = (event: string) =>
				worker.root(
					async (ctx) =>
						(await ctx.get(SessionEvents, {})).report({ kind: "finished", event, at: epochNow() }, ctx),
					context,
				);
			await finish("seen");
			assert.equal(device.alerts().length, 2, "the session is on screen");
			await b.evaluate(`(() => {
				Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
				document.dispatchEvent(new Event("visibilitychange"));
			})()`);
			let tries = 0;
			await poll(async () => {
				await finish(`hidden-${tries++}`);
				return device.alerts().length > 2;
			});

			await b.open(`${page.origin}${SETTINGS}`);
			await b.wait(`document.querySelector("[data-alerts-off]") !== null`);
			await b.evaluate(`document.querySelector("[data-alerts-off]").click()`);
			await b.wait(`document.querySelector("[data-alerts-on]") !== null`);
			assert.equal(await b.evaluate(`document.querySelector("[data-alerts-device]")`), null);
			await b.call("Page.addScriptToEvaluateOnNewDocument", {
				source: `Object.defineProperty(Notification, "permission", { get: () => "denied" });`,
			});
			await b.reload();
			await b.wait(`document.querySelector('[data-alerts-why="blocked"]') !== null`);
			await b.screenshot(join(SHOTS, `alerts-${name}-blocked.png`));
		} finally {
			await page.close(context);
			await service.close();
			await rm(folder, { recursive: true, force: true });
		}
	});
}

it(
	"speaks Traditional Chinese to a browser set to zh-TW, on the page and in the alert",
	{ skip: BROWSER_SKIP },
	async () => {
		const service = await pushService();
		const device = testBrowser(service, "/zh", "");
		const page = await openPage({ plugins: [ROOT, FAKE], as: owner, viewport: PHONE, colorScheme: "light" }, context);
		try {
			const { browser: b } = page;
			const userAgent = await b.evaluate<string>("navigator.userAgent");
			await b.call("Emulation.setUserAgentOverride", { userAgent, acceptLanguage: "zh-TW,zh" });
			await b.call("Page.addScriptToEvaluateOnNewDocument", { source: standIn(device.device) });
			await b.open(`${page.origin}${SETTINGS}`);
			await b.wait(`document.querySelector("[data-alerts-on]")?.innerText.includes("開啟") === true`);
			await b.evaluate(`document.querySelector("[data-alerts-on]").click()`);
			await b.wait(`document.querySelector("[data-alerts-device]") !== null`);
			await b.evaluate(`document.querySelector("[data-alerts-test]").click()`);
			await b.wait(`document.querySelector("[data-alerts-device]").innerText.includes("已傳送測試通知")`);
			assert.equal(device.alerts()[0]!.body, "這部裝置可以收到通知。");
			await b.screenshot(join(SHOTS, "alerts-zh-hant.png"));
		} finally {
			await page.close(context);
			await service.close();
		}
	},
);

/** The page's push manager and permission, kept over page loads as a browser keeps them. */
function standIn({ endpoint, p256dh, auth }: { endpoint: string; p256dh: string; auth: string }): string {
	return `(() => {
		let own = null;
		const of = (key) => ({
			endpoint: ${JSON.stringify(endpoint)},
			options: { applicationServerKey: Uint8Array.from(JSON.parse(key)).buffer },
			toJSON() { return { endpoint: this.endpoint, keys: ${JSON.stringify({ p256dh, auth })} }; },
			async unsubscribe() { own = null; localStorage.removeItem("test-push"); return true; },
		});
		const kept = localStorage.getItem("test-push");
		if (kept !== null) own = of(kept);
		PushManager.prototype.getSubscription = async () => own;
		PushManager.prototype.subscribe = async ({ userVisibleOnly, applicationServerKey }) => {
			if (!userVisibleOnly || applicationServerKey.length !== 65) throw new Error("bad options");
			const key = JSON.stringify([...applicationServerKey]);
			localStorage.setItem("test-push", key);
			return (own = of(key));
		};
		Object.defineProperty(Notification, "permission", {
			configurable: true,
			get: () => localStorage.getItem("test-push-allowed") ?? "default",
		});
		Notification.requestPermission = async () => {
			window.asked = (window.asked ?? 0) + 1;
			localStorage.setItem("test-push-allowed", "granted");
			return "granted";
		};
	})();`;
}

async function poll(done: () => boolean | Promise<boolean>): Promise<void> {
	for (let tries = 0; tries < 300; tries++) {
		if (await done()) return;
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	assert.fail("nothing came");
}
