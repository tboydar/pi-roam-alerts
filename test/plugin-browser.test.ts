// Other plugins' notifications in a real page: the switches listed under this person's own, kept over a reload, and
// the hidden-details choice reaching what is pushed.
import assert from "node:assert/strict";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { BROWSER_SKIP, openPage, owner, PHONE } from "@earendil-works/pi-roam/v1/testing";
import { PluginAlerts } from "pi-roam-alerts/contract.server";
import { pushService, testBrowser } from "./push-service.ts";

const ROOT = fileURLToPath(new URL("../plugin/", import.meta.url));
const FAKE = fileURLToPath(new URL("./fake-push/", import.meta.url));
const ALPHA = fileURLToPath(new URL("./fake-source-alpha/", import.meta.url));
const BETA = fileURLToPath(new URL("./fake-source-beta/", import.meta.url));
const SETTINGS = "/?modal=pi.chrome.me/alerts";

it(
	"lists other plugins' sources, keeps each switch over a reload, and hides details when asked",
	{ skip: BROWSER_SKIP },
	async () => {
		const service = await pushService();
		const device = testBrowser(service, "/sources", "");
		const page = await openPage(
			{ plugins: [ROOT, FAKE, ALPHA, BETA], as: owner, viewport: PHONE, colorScheme: "light" },
			context,
		);
		try {
			const { server: t, browser: b } = page;
			await b.call("Page.addScriptToEvaluateOnNewDocument", { source: standIn(device.device) });
			await b.open(`${page.origin}${SETTINGS}`);
			await b.wait(`document.querySelector('[data-alerts-source="test.alpha"]') !== null`);
			await b.wait(`document.querySelector('[data-alerts-source="test.beta"]') !== null`);
			const checked = (id: string) =>
				b.evaluate<string | null>(
					`(() => { const el = document.querySelector('[data-alerts-source="${id}"]'); return el?.getAttribute("aria-checked") ?? el?.getAttribute("data-state") ?? null; })()`,
				);
			const isOn = (state: string | null) => state === "true" || state === "checked";
			assert.ok(isOn(await checked("test.alpha")), "a source starts on");
			assert.ok(isOn(await checked("test.beta")));
			const labels = await b.evaluate<string[]>(
				`[...document.querySelectorAll("[data-alerts-source]")].map((el) => el.closest("label")?.innerText ?? "")`,
			);
			assert.match(labels[0] ?? "", /Alpha/);
			assert.match(labels[1] ?? "", /Beta/);

			// Turn browser alerts on, as a person does, so there is a device to push to.
			await b.evaluate(`document.querySelector("[data-alerts-on]").click()`);
			await b.wait(`document.querySelector("[data-alerts-device]") !== null`);
			const send = (over: Record<string, string> = {}) =>
				t.host.root(
					async (ctx) =>
						(await ctx.get(PluginAlerts, {})).send(
							{
								source: "test.alpha",
								person: page.as.person,
								text: "It is green.",
								path: "/",
								...over,
							},
							ctx,
						),
					context,
				);

			assert.equal((await send()).kind, "attempted");
			await wait(() => device.alerts().length === 1);
			assert.equal(device.alerts()[0]!.title, "Alpha", "the source's name when no title is given");
			assert.equal(device.alerts()[0]!.body, "It is green.");
			assert.equal(device.alerts()[0]!.path, "/");
			assert.match(device.alerts()[0]!.tag ?? "", /^test\.alpha\//);

			await b.evaluate(`document.querySelector('[data-alerts-source="test.alpha"]').click()`);
			await wait(async () => !isOn(await checked("test.alpha")));
			assert.ok(isOn(await checked("test.beta")), "the other source stays on");
			assert.deepEqual(await send({ text: "Off." }), { kind: "disabled" });
			await pause();
			assert.equal(device.alerts().length, 1, "a switched-off source sends nothing");

			await b.reload();
			await b.wait(`document.querySelector('[data-alerts-source="test.alpha"]') !== null`);
			assert.ok(!isOn(await checked("test.alpha")), "the choice survives a reload");
			assert.ok(isOn(await checked("test.beta")));
			const beta = await t.host.root(
				async (ctx) =>
					(await ctx.get(PluginAlerts, {})).send(
						{ source: "test.beta", person: page.as.person, text: "Beta still comes.", path: "/" },
						ctx,
					),
				context,
			);
			assert.equal(beta.kind, "attempted");
			await wait(() => device.alerts().length === 2);
			assert.equal(device.alerts()[1]!.title, "Beta");

			await b.evaluate(`document.querySelector('[data-alerts-source="test.alpha"]').click()`);
			await wait(async () => isOn(await checked("test.alpha")));
			assert.equal((await send({ text: "Back on." })).kind, "attempted");
			await wait(() => device.alerts().length === 3);
			assert.equal(device.alerts()[2]!.body, "Back on.");

			const hideState = () =>
				b.evaluate<string | null>(
					`(() => { const el = document.querySelector("[data-alerts-hide]"); return el?.getAttribute("aria-checked") ?? el?.getAttribute("data-state") ?? null; })()`,
				);
			await b.evaluate(`document.querySelector("[data-alerts-hide]").click()`);
			await wait(async () => isOn(await hideState()));
			assert.equal((await send({ title: "Build", text: "Private details." })).kind, "attempted");
			await wait(() => device.alerts().length === 4);
			assert.equal(device.alerts()[3]!.title, "Pi");
			assert.equal(device.alerts()[3]!.body, "A plugin sent you a notification.");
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
			async unsubscribe() { return true; },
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
			localStorage.setItem("test-push-allowed", "granted");
			return "granted";
		};
	})();`;
}

async function pause(): Promise<void> {
	await new Promise((resolve) => setTimeout(resolve, 250));
}

async function wait(done: () => boolean | Promise<boolean>): Promise<void> {
	for (let tries = 0; tries < 300; tries++) {
		if (await done()) return;
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	assert.fail("nothing came");
}
