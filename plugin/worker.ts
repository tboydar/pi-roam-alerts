// What an alert is about, seen where it happens: in the session's own worker, from Durable's committed state.
//
// A run's end comes from Durable's `onRunEnd`, which is called once and never again by a later process, so a restart
// repeats nothing. A request is seen as its card is placed in the conversation.

import {
	arr,
	awaitWithContext,
	type Context,
	checkValue,
	contribute,
	defineFacet,
	type EpochMs,
	epochOf,
	PersonId,
	type Reference,
	type RequestId,
	reportError,
	SessionRequests,
	until,
	untilAborted,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { inputAuthor } from "@earendil-works/pi-roam/v1/harness";
import {
	type ConversationId,
	defineExtension,
	type EntryRecord,
	GenerationTask,
	hook,
	LiveDoc,
	type RunEnd,
	type RunEndApi,
	ToolTask,
	WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import {
	HarnessPlugins,
	type OpenHarness,
	SessionHarness,
	SessionSettings,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { FINISHED_AFTER_MS, type SessionEvent, SessionEvents } from "./contract.ts";
import { firstLine } from "./first-line.ts";
import { alertsPlugin } from "./plugin.ts";
import { contributeTools } from "./tools.ts";

/** How long after a run's end to look again: a queued message starts the next run at once, and the work goes on. */
const SETTLE_MS = 1_500;

/** How long a report may wait for the server. Later it is no news. */
const REPORT_MS = 60_000;

/** The entry a request's card is (the sessions plugin places it). */
const REQUEST_ENTRY = "pi.things.request";

/** Failures nobody has to look at: a Stop, a handoff, a continue with nothing to say. */
const NO_FAILURE: ReadonlySet<string> = new Set(["aborted", "reset", "nothing_to_answer"]);

/** How many calls' questions are remembered until their request's card comes. */
const ASKS_MAX = 50;

/** What a tool call asks a person, as its arguments say it. */
type Asked = { readonly text: string | undefined; readonly to: PersonId[] | undefined };

export default defineFacet((host, own) => {
	contributeTools(host, own);
	contribute(host, alertsPlugin.id("watcher"), (self) => {
		const { session } = self.registry(WorkerRuntime).value;
		const harnesses = self.registry(SessionHarness);
		const settings = self.registry(SessionSettings);
		const events = self.get(SessionEvents, {});
		const requests = self.get(SessionRequests, { session });
		const asks = new Map<string, Asked>();
		/** Since when a conversation's work goes on over several runs, by conversation. */
		const since = new Map<ConversationId, { readonly at: EpochMs; readonly queued: boolean }>();
		let live: Context | undefined;

		const ended = async (end: RunEnd, api: RunEndApi, context: Context) => {
			const harness = harnesses.value;
			if (harness === undefined) return;
			const conversation = api.conversationId;
			// Only a conversation nothing owns is a person's; a subagent's belongs to the task that runs it.
			const record = await harness.durable.commit((tx) => tx.conversation(conversation), context);
			if (record === undefined || record.owner !== undefined) return;
			const at = epochOf(api.now());
			const first = end.first === undefined ? undefined : await api.entry(end.first, context);
			const before = since.get(conversation);
			since.delete(conversation);
			// A person's new message is new work, unless it waited in the queue behind the work before.
			const goesOn = before !== undefined && (before.queued || !isPersons(first));
			const startedAt = goesOn ? before.at : (timeOf(first) ?? at);

			await pause(SETTLE_MS, context);
			const queued = await isBusy(harness, conversation, context);
			if (queued || (await subagentsBusy(harness, context))) {
				since.set(conversation, { at: startedAt, queued });
				// The run after this one tells how it ends.
				if (queued || end.kind === "answered") return;
			}
			const event = `run:${end.taskId}`;
			if (end.kind === "unanswered") {
				if (!NO_FAILURE.has(end.reason)) await report({ kind: "failed", event, at, reason: end.reason }, context);
				return;
			}
			if (end.cut === "aborted" || at - startedAt < FINISHED_AFTER_MS) return;
			// It ended to wait for a person, who was told so.
			const { rows } = await requests.page({ closed: false, limit: 20 }, context);
			if (rows.some(({ raisedAt }) => raisedAt >= startedAt)) return;
			const text = firstLine(textOf(await api.entry(end.answer, context)));
			await report({ kind: "finished", event, at, ...(text === undefined ? {} : { text }) }, context);
		};

		const subagentsBusy = async (harness: OpenHarness, context: Context): Promise<boolean> => {
			const known = settings.value;
			if (known === undefined || known === null || !known.known) return false;
			for (const [key, { name, archived }] of known.conversations)
				if (
					name !== undefined &&
					archived !== true &&
					(await isBusy(harness, Number(key) as ConversationId, context))
				)
					return true;
			return false;
		};

		const asked = async (request: RequestId, call: string, context: Context) => {
			const { type, status, raisedAt } = await requests.read({ request }, context);
			if (status !== "open") return;
			const { text, to } = asks.get(call) ?? {};
			asks.delete(call);
			await report(
				{
					kind: "needsYou",
					event: `request:${request}`,
					at: raisedAt,
					request: { id: request, type, ...(to === undefined ? {} : { to }) },
					...(text === undefined ? {} : { text }),
				},
				context,
			);
		};

		/** Reports `event`, once more after a lost link: the server tells an event it has already apart. */
		const report = async (event: SessionEvent, context: Context) => {
			const bounded = withAbortSignal(AbortSignal.timeout(REPORT_MS), context);
			try {
				await events.report(event, bounded);
			} catch (error) {
				if (bounded.abortSignal?.aborted === true) throw error;
				await pause(SETTLE_MS, bounded);
				await isLive(events, bounded);
				await events.report(event, bounded);
			}
		};

		/** Runs `work` in the background for as long as this object lives. */
		const start = (work: (context: Context) => Promise<void>) => {
			const context = live;
			if (context === undefined) return;
			void work(context).catch((error: unknown) => {
				if (context.abortSignal?.aborted !== true) reportError("alerts: an event was not reported", error, context);
			});
		};

		self.contribute(HarnessPlugins, [
			defineExtension({
				name: alertsPlugin.id("watcher"),
				hooks: [
					hook(GenerationTask, {
						onRunEnd: (end, api) => start((context) => ended(end, api, context)),
					}),
					hook(ToolTask, {
						beforeTool: (call) => {
							const ask = askedBy(call.arguments);
							if (ask !== undefined) {
								asks.set(call.id, ask);
								if (asks.size > ASKS_MAX) asks.delete(asks.keys().next().value!);
							}
							return undefined;
						},
					}),
				],
			}),
		]);

		self.onLive(async (context) => {
			live = context;
			let stop: (() => void) | undefined;
			const follow = (harness: OpenHarness | undefined) => {
				stop?.();
				stop = harness?.durable.observeCommits({
					advance: ({ changes }) => {
						for (const change of changes) {
							if (change.type !== "entry" || change.value.kind !== REQUEST_ENTRY) continue;
							const { request, toolCall } = change.value.data as { request: RequestId; toolCall: string };
							start((ctx) => asked(request, toolCall, ctx));
						}
					},
					end: () => {},
				}).detach;
			};
			const watch = await harnesses.watch(context);
			try {
				watch.start(async () => follow(harnesses.value));
				follow(harnesses.value);
				await untilAborted(context);
			} finally {
				live = undefined;
				stop?.();
				await watch.stop();
			}
		});
	});
});

/** What a call's arguments ask a person: a question's words, or what a secret is for; whom, when they name people. */
function askedBy(args: Readonly<Record<string, unknown>>): Asked | undefined {
	const words = [args.question, args.label].find((one) => typeof one === "string");
	const to =
		Array.isArray(args.to) && checkValue(arr(PersonId), args.to) === undefined ? (args.to as PersonId[]) : undefined;
	if (words === undefined && to === undefined) return undefined;
	return { text: words === undefined ? undefined : firstLine(words as string), to };
}

async function isBusy(harness: OpenHarness, conversation: ConversationId, context: Context): Promise<boolean> {
	return (await harness.durable.snapshot(LiveDoc, conversation, context))?.run !== undefined;
}

function isLive(events: Reference<typeof SessionEvents>, context: Context) {
	return until(events.state, ({ kind }) => kind === "live", context);
}

function isPersons(entry: EntryRecord | undefined): boolean {
	return entry !== undefined && inputAuthor(entry)?.kind === "person";
}

function timeOf(entry: EntryRecord | undefined): EpochMs | undefined {
	const at = entry?.model?.[0]?.timestamp;
	return at === undefined ? undefined : epochOf(at);
}

function textOf(entry: EntryRecord | undefined): string {
	const message = entry?.model?.[0];
	if (message?.role !== "assistant") return "";
	return message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
}

function pause(ms: number, context: Context): Promise<void> {
	return awaitWithContext(new Promise<void>((resolve) => setTimeout(resolve, ms)), context);
}
