// The server side: a person's own alerts, what the workers report, and the service worker's file.

import { createHash } from "node:crypto";
import {
	allow,
	type Ctx,
	constant,
	contribute,
	defineFacet,
	deny,
	invalid,
	type PiRoamPrincipal,
} from "@earendil-works/pi-roam/v1";
import { switchesValue } from "@earendil-works/pi-roam/v1/harness";
import { Http, PersonsRemoved, thingServer } from "@earendil-works/pi-roam/v1/server";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import { AlertSources, TestEndpoints } from "./contract.server.ts";
import { ALERT_SWITCHES, Alerts, AlertsKind, AlertToolsKind, SessionEvents, Watching } from "./contract.ts";
import { messages } from "./messages.ts";
import { alertsPlugin } from "./plugin.ts";
import { validKeys } from "./push/encrypt.ts";
import { allowedEndpoint } from "./push/post.ts";
import { Sender, serveSender } from "./sender.ts";
import { WORKER_PATH, WORKER_SOURCE } from "./service-worker.ts";
import { AlertStore, choicesOf, serveStore } from "./store.ts";

const Switches = alertsPlugin.thingValue(AlertToolsKind, "switches", switchesValue(ALERT_SWITCHES));

export default defineFacet((host) => {
	serveToolSwitches(host, AlertToolsKind, ALERT_SWITCHES, Switches);
	serveStore(host);
	serveSender(host);
	thingServer(host, AlertsKind, { implement: () => ({}) });
	host.serve(TestEndpoints, { compose: (table) => table[0]?.value });

	host.serve(
		Alerts,
		(_params, _principal, { person }, self) => {
			const store = self.get(AlertStore, {});
			const sender = self.get(Sender, {});
			const extra = self.registry(TestEndpoints);
			const registered = self.registry(AlertSources);
			const devices = self.liveQuery(store.devices.ofPerson, { person }, { first: 100 });
			const choices = self.liveQuery(store.choices.of, { person }, { first: 1 });
			const sourceChoices = self.liveQuery(store.sources.ofPerson, { person }, { first: 100 });
			return {
				devices: self.derive([devices], ([{ rows }]) =>
					rows.map(({ device, name, endpoint, addedAt, problem }) => ({
						device,
						name,
						mark: createHash("sha256").update(endpoint).digest("base64url"),
						addedAt,
						problem,
					})),
				),
				choices: self.derive([choices], ([{ rows }]) => choicesOf(rows)),
				sources: self.derive([sourceChoices, registered], ([{ rows }, byId]) =>
					[...byId.values()]
						.sort((a, b) => a.id.localeCompare(b.id))
						.map((source) => ({
							id: source.id,
							name: source.name,
							on: rows.find((row) => row.source === source.id)?.on ?? true,
						})),
				),
				key: (_args, ctx) => sender.publicKey({}, ctx),
				add: async ({ endpoint, p256dh, auth, name, language }, ctx) => {
					if (allowedEndpoint(endpoint, extra.value) === undefined)
						throw invalid("args", "alerts: not a public https endpoint", {
							message: messages.message("badDevice"),
						});
					if (!validKeys({ p256dh, auth })) throw invalid("args", "alerts: not a subscription's keys");
					await store.add({ person, endpoint, p256dh, auth, name, language, ...from(ctx) }, ctx);
					return {};
				},
				seen: ({ endpoint, language }, ctx) => store.seen({ person, endpoint, language, ...from(ctx) }, ctx),
				remove: ({ device }, ctx) => store.remove({ person, device }, ctx),
				test: ({ device }, ctx) => sender.test({ person, device }, ctx),
				choose: (change, ctx) => store.choose({ person, change }, ctx),
				chooseSource: ({ source, on }, ctx) => {
					if (!registered.value.has(source))
						throw invalid("args", "alerts: no such notification source", {
							message: messages.message("badSource"),
						});
					return store.chooseSource({ person, source, on }, ctx);
				},
			};
		},
		{
			admit: (_params, principal) =>
				constant(
					principal.kind === "person"
						? allow({ person: principal.person })
						: deny("alerts: only a person has alerts"),
				),
		},
	);

	host.serve(Watching, () => ({}), {
		admit: (_params, principal) =>
			constant(principal.kind === "person" ? allow({}) : deny("alerts: only a person watches a session")),
	});

	host.serve(
		SessionEvents,
		(_params, principal, _admitted, self) => {
			const sender = self.get(Sender, {});
			return {
				report: async (event, ctx) => {
					// Admitted for workers only: the session is the worker's own, never an argument.
					if (principal.kind === "worker") await sender.event({ session: principal.session, event }, ctx);
					return null;
				},
				send: (message, ctx) => {
					if (principal.kind !== "worker") throw invalid("args", "alerts: a session's worker only");
					return sender.message({ session: principal.session, message }, ctx);
				},
			};
		},
		{
			admit: (_params, principal) =>
				constant(principal.kind === "worker" ? allow({}) : deny("alerts: a session's worker only")),
		},
	);

	contribute(host, alertsPlugin.id("http"), (self) => {
		const store = self.get(AlertStore, {});
		self.contribute(
			PersonsRemoved,
			async (persons, ctx) => void (await store.forget({ persons: [...persons] }, ctx)),
		);
		const source = new TextEncoder().encode(WORKER_SOURCE);
		self.contribute(Http, {
			routes: {
				// Public: a browser fetches a worker without the page's sign-in, and it holds nothing private. A download,
				// not shown: a worker served inline gets a sandbox that takes its caches and clients away.
				[`GET ${WORKER_PATH}`]: {
					public: true,
					handler: async () => ({
						kind: "bytes",
						mime: "text/javascript; charset=utf-8",
						size: source.length,
						read: async (offset, length) => source.slice(offset, offset + length),
						download: "worker.js",
						headers: { "Cache-Control": "no-cache" },
					}),
				},
			},
		});
	});
});

/** The sign-in a call comes from, and the address its page was opened at. */
function from(ctx: Ctx<PiRoamPrincipal>): { signIn: string; contact: string } {
	const { principal } = ctx;
	return {
		signIn: principal?.kind === "person" ? (principal.signIn ?? "") : "",
		contact: ctx.admittedOrigin ?? "",
	};
}
