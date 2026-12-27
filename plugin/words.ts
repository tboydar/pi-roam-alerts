// What an alert says, in the language of the device it goes to. It is encrypted on its way, but a lock screen shows it
// to anyone near.

import { Question } from "@earendil-works/pi-roam/v1";
import type { AlertLanguage, AlertSource, Choices, Message, PluginAlert, SessionEvent } from "./contract.ts";
import type { Payload } from "./service-worker.ts";

/** The alert for `event` of session `session` named `name`, as a person with `choices` gets it. */
export function alertFor(
	event: SessionEvent,
	session: string,
	name: string,
	choices: Choices,
	language: AlertLanguage,
): Payload {
	const words = WORDS[language];
	const what = whatHappened(event, words);
	const hidden = choices.hideDetails;
	return {
		title: hidden || name === "" ? "Pi" : name,
		body: hidden || event.text === undefined ? what : words.about(what, event.text),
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
	language: AlertLanguage,
): Payload {
	const hidden = choices.hideDetails;
	return {
		title: hidden ? "Pi" : (title ?? (name === "" ? "Pi" : name)),
		body: hidden ? WORDS[language].message : text,
		path: `/at/w/${encodeURIComponent(session)}`,
		tag: `${session}/${id}`,
	};
}

/** The alert a person sends themselves to try a device. */
export function testAlert(language: AlertLanguage) {
	return { title: "Pi", body: WORDS[language].test, tag: "test" } as const;
}

/** Another plugin's notification from `source`, as a device in `language` gets it; `tag` keeps it apart from others. */
export function pluginFor(
	alert: PluginAlert,
	source: AlertSource,
	language: AlertLanguage,
	hideDetails: boolean,
	tag: string,
): Payload {
	return {
		title: hideDetails ? "Pi" : (alert.title ?? source.name[language]),
		body: hideDetails ? WORDS[language].plugin : alert.text,
		path: alert.path,
		tag,
	};
}

function whatHappened({ kind, reason, request }: SessionEvent, words: Words): string {
	switch (kind) {
		case "finished":
			return words.finished;
		case "failed":
			return words.failures[reason ?? ""] ?? words.failed;
		case "needsYou":
			if (request?.type === Question.name) return words.question;
			return request?.type.endsWith(".sign-in") === true ? words.signIn : words.needsYou;
	}
}

type Words = {
	readonly finished: string;
	readonly failed: string;
	readonly question: string;
	readonly signIn: string;
	readonly needsYou: string;
	/** An agent's own message whose text is hidden. */
	readonly message: string;
	/** Another plugin's notification whose text is hidden. */
	readonly plugin: string;
	readonly test: string;
	/** What happened, with the first line of the answer or question. */
	readonly about: (what: string, line: string) => string;
	/** By Durable's code. Only the code is told, never the failure's own text: that may quote anything. */
	readonly failures: Readonly<Record<string, string>>;
};

const WORDS: Readonly<Record<AlertLanguage, Words>> = {
	en: {
		finished: "Finished",
		failed: "Failed",
		question: "Has a question",
		signIn: "Needs you to sign in",
		needsYou: "Needs you",
		message: "A message from an agent",
		plugin: "A plugin sent you a notification.",
		test: "Alerts work on this device.",
		about: (what, line) => `${what}: ${line}`,
		failures: {
			model_error: "Failed: the model didn't answer",
			no_model: "Failed: no model available",
			turn_limit: "Stopped at its turn limit",
			interrupted: "Failed: interrupted too often",
			restart_limit: "Failed: interrupted too often",
		},
	},
	"zh-Hant": {
		finished: "已完成",
		failed: "執行失敗",
		question: "有問題要問您",
		signIn: "需要您登入",
		needsYou: "需要您處理",
		message: "來自 Agent 的訊息",
		plugin: "外掛程式傳送了通知給您。",
		test: "這部裝置可以收到通知。",
		about: (what, line) => `${what}：${line}`,
		failures: {
			model_error: "執行失敗：模型沒有回應",
			no_model: "執行失敗：沒有可用的模型",
			turn_limit: "已達回合上限，停止執行",
			interrupted: "執行失敗：中斷次數過多",
			restart_limit: "執行失敗：中斷次數過多",
		},
	},
};
