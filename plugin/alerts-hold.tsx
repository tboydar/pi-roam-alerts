// What every open page does for alerts, drawing nothing: it says which session its person is looking at, tells the
// server this browser is still theirs, and goes where a tapped alert leads.

import { BACKGROUND_CONTEXT, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { navigate, useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useRoute } from "@earendil-works/pi-roam/v1/web/kit";
import { useEffect, useSyncExternalStore } from "react";
import { refreshWorker, subscription } from "./browser.ts";
import { Alerts, alertLanguage, Watching } from "./contract.ts";
import { messages } from "./messages.ts";
import { OPEN_MESSAGE } from "./service-worker.ts";

const NOTHING = [] as const;

export function AlertsHold() {
	useWatching();
	useSeen();
	useOpened();
	return null;
}

/** Holds `Watching` for the workspace on screen, only while the page itself is. */
function useWatching(): void {
	const route = useRoute();
	const visible = useSyncExternalStore(onVisibility, isVisible);
	const workspace: WorkspaceId | undefined =
		route.kind === "target" || route.kind === "at" ? route.target.workspace : undefined;
	useHeld(Watching, visible && workspace !== undefined ? { workspace } : undefined, NOTHING);
}

function onVisibility(changed: () => void): () => void {
	document.addEventListener("visibilitychange", changed);
	return () => document.removeEventListener("visibilitychange", changed);
}

function isVisible(): boolean {
	return document.visibilityState === "visible";
}

function useSeen(): void {
	const { t } = useMessages(messages);
	const language = alertLanguage(t("language"));
	const hold = useHeld(Alerts, {}, NOTHING);
	const seen = hold.kind === "ready" ? hold.held.plain.seen : undefined;
	useEffect(() => {
		if (seen === undefined) return;
		void (async () => {
			const own = await subscription();
			if (own === undefined) return;
			await refreshWorker();
			await seen({ endpoint: own.endpoint, language }, BACKGROUND_CONTEXT);
			// Offline, or signed out meanwhile: the next page start tells it.
		})().catch(() => {});
	}, [seen, language]);
}

function useOpened(): void {
	useEffect(() => {
		if (!("serviceWorker" in navigator)) return;
		const opened = ({ data, ports }: MessageEvent) => {
			if (data?.type !== OPEN_MESSAGE || typeof data.path !== "string") return;
			// Only a path of this Pi's own.
			if (new URL(data.path, window.location.origin).origin !== window.location.origin) return;
			ports[0]?.postMessage(true);
			navigate(data.path);
		};
		navigator.serviceWorker.addEventListener("message", opened);
		navigator.serviceWorker.startMessages();
		return () => navigator.serviceWorker.removeEventListener("message", opened);
	}, []);
}
