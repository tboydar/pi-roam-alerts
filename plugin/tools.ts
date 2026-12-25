// The agents' tool, behind code mode in `tboydar__alerts__tools`.

import {
	agentTool,
	contribute,
	described,
	type FacetHost,
	type FacetSelf,
	obj,
	opt,
	type PiRoamPrincipal,
	str,
} from "@earendil-works/pi-roam/v1";
import { chord } from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool, switchedTools, switchesTools } from "@earendil-works/pi-roam/v1/worker/harness";
import { ALERT_SWITCHES, AlertToolsKind, Delivery, SessionEvents } from "./contract.ts";
import { alertsPlugin } from "./plugin.ts";

export function contributeTools(host: FacetHost<PiRoamPrincipal>, self: FacetSelf): void {
	contribute(host, alertsPlugin.id("agent-tools"), (part) => switchedTools(part, AlertToolsKind, [sendTool()]));
	switchesTools(self, AlertToolsKind, {
		description:
			"Alerts: send the people of this session a notification on their phones and computers, with your own words, when they ask for one.",
		instructions:
			"People are alerted by themselves when you finish long work, fail or ask something, so send one only when they " +
			"asked for it, or a schedule or task says so. A lock screen shows it: no secrets.",
		names: ALERT_SWITCHES,
		seed: "Alert messages",
	});
}

function sendTool() {
	return defineTool({
		name: agentTool(AlertToolsKind.name, "send"),
		description:
			"Sends a notification to every device of this session's people that has alerts on, at once and also while they " +
			"look at the session; a press on it opens the session. Answers `{ devices, note }`: each device with its " +
			"`problem`, empty when its push service took it.",
		parameters: obj({
			text: described(str({ min: 1, max: 300 }), "What it says: plain words, the point first."),
			title: opt(described(str({ min: 1, max: 80 }), "Its title; the session's name when left out.")),
		}),
		structuredOutputSchema: Delivery,
		execute: async (message, _api, context) =>
			answered(await chord(async (ctx) => (await ctx.get(SessionEvents, {})).send(message, ctx), context)),
	});
}
