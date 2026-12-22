import { alertsPlugin } from "./plugin.ts";
import type { ExtraEndpoints } from "./push/post.ts";

/**
 * Endpoints the server may push to besides public https ones. For tests, whose push service is on this machine: only
 * another plugin's code can contribute one, never a setting or a page.
 */
export const TestEndpoints = alertsPlugin.registry<ExtraEndpoints, ExtraEndpoints | undefined>("test-endpoints", {
	version: 1,
});
