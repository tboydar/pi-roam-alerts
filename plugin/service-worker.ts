// The browser's side with the page closed: a service worker of its own, beside Pi's (which keeps the app for offline
// starts and stays as it is). Its scope is only the folder it is served from, so it controls no page.

import { alertsPlugin } from "./plugin.ts";

/** The worker's folder, its scope. */
export const WORKER_SCOPE = `${alertsPlugin.route("push")}/`;

export const WORKER_PATH = `${WORKER_SCOPE}worker.js`;

/** What the worker asks an open page: to go to `path`. The page answers on the port once it does. */
export const OPEN_MESSAGE = alertsPlugin.id("open");

/** What a push carries, encrypted. */
export type Payload = {
	readonly title: string;
	readonly body: string;
	/** Where a tap goes, on this Pi. */
	readonly path: string;
	/** Alerts of one tag replace each other. */
	readonly tag: string;
};

export const WORKER_SOURCE = `
self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("push", (event) => {
	let alert = {};
	try { alert = event.data.json(); } catch {}
	event.waitUntil(self.registration.showNotification(alert.title || "Pi", {
		body: alert.body || "",
		tag: alert.tag || "pi",
		renotify: true,
		icon: "/icons/icon-192.png",
		data: { path: alert.path },
	}));
});

const go = (client, path) => new Promise((resolve) => {
	const { port1, port2 } = new MessageChannel();
	const timer = setTimeout(() => resolve(false), 700);
	port1.onmessage = () => { clearTimeout(timer); resolve(true); };
	client.postMessage({ type: ${JSON.stringify(OPEN_MESSAGE)}, path }, [port2]);
});

const open = async (path) => {
	const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
	windows.sort((a, b) => Number(b.focused) - Number(a.focused));
	// A tap allows one focus or one new window, so a page says it is there before it is focused.
	for (const client of windows) if (await go(client, path)) return client.focus();
	return self.clients.openWindow(path);
};

self.addEventListener("notificationclick", (event) => {
	event.notification.close();
	const path = (event.notification.data || {}).path;
	event.waitUntil(open(typeof path === "string" && /^\\/(?![\\/\\\\])/.test(path) ? path : "/"));
});
`;
