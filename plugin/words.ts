// What an alert says. It is encrypted on its way, but a lock screen shows it to anyone near.

import { Question } from "@earendil-works/pi-roam/v1";
import type { Choices, Message, SessionEvent } from "./contract.ts";
import type { Payload } from "./service-worker.ts";

/** The alert for `event` of session `session` named `name`, as a person with `choices` gets it. */
export function alertFor(event: SessionEvent, session: string, name: string, choices: Choices): Payload {
	const what = whatHappened(event);
	const hidden = choices.hideDetails;
	return {
		title: hidden || name === "" ? "Pi" : name,
		body: hidden || event.text === undefined ? what : `${what}: ${event.text}`,
		path: `/at/w/${encodeURIComponent(session)}`,
		tag: session,
	};
}

/** An agent's own message; `id` keeps it beside the session's other alerts. */
export function messageFor(
	{ title, text }: Message,
	id: string,
	session: string,
	name: string,
	choices: Choices,
): Payload {
	const hidden = choices.hideDetails;
	return {
		title: hidden ? "Pi" : (title ?? (name === "" ? "Pi" : name)),
		body: hidden ? "A message from an agent" : text,
		path: `/at/w/${encodeURIComponent(session)}`,
		tag: `${session}/${id}`,
	};
}

export const TEST_ALERT = { title: "Pi", body: "Alerts work on this device.", tag: "test" } as const;

function whatHappened({ kind, reason, request }: SessionEvent): string {
	switch (kind) {
		case "finished":
			return "Finished";
		case "failed":
			return FAILURES[reason ?? ""] ?? "Failed";
		case "needsYou":
			if (request?.type === Question.name) return "Has a question";
			return request?.type.endsWith(".sign-in") === true ? "Needs you to sign in" : "Needs you";
	}
}

// Only the code is told, never the failure's own text: that may quote anything.
const FAILURES: Readonly<Record<string, string>> = {
	model_error: "Failed: the model didn't answer",
	no_model: "Failed: no model available",
	turn_limit: "Stopped at its turn limit",
	interrupted: "Failed: interrupted too often",
	restart_limit: "Failed: interrupted too often",
};
