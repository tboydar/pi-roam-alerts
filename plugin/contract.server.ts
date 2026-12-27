import { method } from "@earendil-works/pi-roam/v1";
import type { AlertSource } from "./contract.ts";
import { PluginAlert, PluginDelivery } from "./contract.ts";
import { alertsPlugin } from "./plugin.ts";
import type { ExtraEndpoints } from "./push/post.ts";

/**
 * Endpoints the server may push to besides public https ones. For tests, whose push service is on this machine: only
 * another plugin's code can contribute one, never a setting or a page.
 */
export const TestEndpoints = alertsPlugin.registry<ExtraEndpoints, ExtraEndpoints | undefined>("test-endpoints", {
	version: 1,
});

/**
 * Where other plugins register the sources they send notifications from, by `id`: a plugin's server code contributes
 * an `AlertSource` from a server facet, and the first registration of an id is the one that counts.
 */
export const AlertSources = alertsPlugin.registry<AlertSource, ReadonlyMap<string, AlertSource>>("sources", {
	version: 1,
});

/**
 * Sends a notification from a registered source to one person. For other plugins' server code only: the caller
 * chooses a person who may receive what it says.
 */
export const PluginAlerts = alertsPlugin.local("plugin-alerts", {
	version: 1,
	params: {},
	members: { send: method(PluginAlert, PluginDelivery) },
});
