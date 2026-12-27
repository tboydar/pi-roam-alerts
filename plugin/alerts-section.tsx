// The Alerts section of a person's settings: this browser on or off, their devices, and what they get.

import { announce, Button, IconButton, Notice, Stack } from "@earendil-works/elanor-react";
import { type Context, invalid } from "@earendil-works/pi-roam/v1";
import {
	ConfirmPopover,
	DeleteIcon,
	ErrorLine,
	type Held,
	NotAvailable,
	RowHeading,
	RowList,
	RowNote,
	SwitchRow,
	useAction,
	useHeld,
	useMessages,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { useCallback, useEffect, useRef, useState } from "react";
import styles from "./alerts-section.module.css";
import { markOf, type Support, subscribe, subscription, support } from "./browser.ts";
import {
	ALERT_KINDS,
	type AlertLanguage,
	Alerts,
	alertLanguage,
	type Choices,
	type DeviceRow,
	FINISHED_AFTER_MS,
	type SourceView,
} from "./contract.ts";
import { messages } from "./messages.ts";

const READ = ["devices", "choices", "sources"] as const;
type HeldAlerts = Held<typeof Alerts, typeof READ>;

/** This browser: its subscription's mark (`undefined`: it has none), or not looked at yet. */
type Here = { readonly kind: "checking" } | { readonly kind: "known"; readonly can: Support; readonly mark?: string };

export function AlertsSection() {
	const { t } = useMessages(messages);
	const hold = useHeld(Alerts, {}, READ);
	return (
		<div className={styles.body} data-alerts="">
			<RowNote>{t("intro")}</RowNote>
			{hold.kind === "ready" ? <Loaded mine={hold.held} /> : null}
			{hold.kind === "failed" ? <ErrorLine text={hold.error} /> : null}
			{hold.kind === "unavailable" ? <NotAvailable /> : null}
		</div>
	);
}

function Loaded({ mine }: { readonly mine: HeldAlerts }) {
	const [here, setHere] = useState<Here>({ kind: "checking" });
	const look = useCallback(async () => {
		const own = await subscription().catch(() => undefined);
		const mark = own === undefined ? undefined : await markOf(own);
		setHere({ kind: "known", can: support(), ...(mark === undefined ? {} : { mark }) });
	}, []);
	useEffect(() => {
		void look();
		// Back from the browser's own settings, where permission may have changed.
		const again = () => void look();
		window.addEventListener("focus", again);
		return () => window.removeEventListener("focus", again);
	}, [look]);
	const { devices, choices, sources } = mine.data;
	const mark = here.kind === "known" ? here.mark : undefined;
	const own = devices.find((row) => row.mark === mark);
	return (
		<>
			<ThisBrowser here={here} look={look} mine={mine} own={own} />
			<Devices devices={devices} look={look} mine={mine} own={own} />
			<Which choices={choices} mine={mine} />
			{sources.length === 0 ? null : <Sources sources={sources} mine={mine} />}
		</>
	);
}

/** What to do where a browser can't get alerts. */
const WHY_NOT = {
	insecure: "insecure",
	blocked: "blocked",
	iphone: "iphone",
	unsupported: "unsupported",
} as const;

function ThisBrowser({
	here,
	own,
	mine,
	look,
}: {
	readonly here: Here;
	readonly own: DeviceRow | undefined;
	readonly mine: HeldAlerts;
	readonly look: () => Promise<void>;
}) {
	const { t } = useMessages(messages);
	const action = useAction(mine);
	const { key, add, remove } = mine.plain;
	const turnOn = () =>
		action.run(async (ctx) => {
			// First in the press: a browser asks only while it lasts.
			const permission = await Notification.requestPermission();
			if (permission !== "granted") {
				await look();
				if (permission === "denied") return;
				throw invalid("args", "alerts: no permission", { message: messages.message("dismissed") });
			}
			const device = await signUp(await key({}, ctx), alertLanguage(t("language")));
			await add(device, ctx);
			await look();
		});
	const turnOff = () =>
		action.run(async (ctx) => {
			if (own !== undefined) await remove({ device: own.device }, ctx);
			await (await subscription())?.unsubscribe();
			await look();
		});
	return (
		<section className={styles.group}>
			<RowHeading>{t("thisBrowser")}</RowHeading>
			{here.kind === "checking" ? (
				<RowNote>{t("checking")}</RowNote>
			) : here.can !== "yes" ? (
				<Notice.Root data-alerts-why={here.can} semantic="warning">
					<Notice.Icon />
					<Notice.Title>{t(WHY_NOT[here.can])}</Notice.Title>
				</Notice.Root>
			) : (
				<RowList>
					<ValueRow
						control={
							own === undefined ? (
								<Button
									aria-label={t("turnOnHere")}
									data-alerts-on=""
									onClick={() => void turnOn()}
									pending={action.pending}
								>
									{t("turnOn")}
								</Button>
							) : (
								<Button
									aria-label={t("turnOffHere")}
									data-alerts-off=""
									hierarchy="secondary"
									onClick={() => void turnOff()}
									pending={action.pending}
								>
									{t("turnOff")}
								</Button>
							)
						}
						description={own === undefined ? t("offWhat") : undefined}
						label={own === undefined ? t("off") : t("on")}
					/>
				</RowList>
			)}
			<ErrorLine text={action.error} />
		</section>
	);
}

/** `subscribe`, its failure in words: a browser's own ("AbortError: push service error") says little. */
async function signUp(key: string, language: AlertLanguage) {
	try {
		return await subscribe(key, language);
	} catch (error) {
		throw invalid("args", `alerts: the browser did not subscribe: ${String(error)}`, {
			message: messages.message("subscribeFailed"),
		});
	}
}

function Devices({
	devices,
	own,
	mine,
	look,
}: {
	readonly devices: readonly DeviceRow[];
	readonly own: DeviceRow | undefined;
	readonly mine: HeldAlerts;
	readonly look: () => Promise<void>;
}) {
	const { t } = useMessages(messages);
	const heading = useRef<HTMLDivElement>(null);
	const [gone, setGone] = useState(false);
	const { remove } = mine.plain;
	const removeOne = async (row: DeviceRow, name: string, ctx: Context) => {
		await remove({ device: row.device }, ctx);
		if (row === own) {
			await (await subscription())?.unsubscribe();
			await look();
		}
		// The row goes, and the focus with it.
		heading.current?.focus();
		if (heading.current !== null) announce(t("removed", name), heading.current);
	};
	return (
		<section className={styles.group}>
			<div ref={heading} tabIndex={-1}>
				<RowHeading>{t("devices")}</RowHeading>
			</div>
			{devices.length === 0 ? (
				<RowNote>{t("noDevices")}</RowNote>
			) : (
				<RowList data={{ "data-alerts-devices": "" }}>
					{devices.map((row) => (
						<Device
							isHere={row === own}
							key={row.device}
							mine={mine}
							onGone={() => setGone(true)}
							remove={(name, ctx) => removeOne(row, name, ctx)}
							row={row}
						/>
					))}
				</RowList>
			)}
			{gone ? <RowNote>{t("testGone")}</RowNote> : null}
		</section>
	);
}

function Device({
	row,
	isHere,
	mine,
	remove,
	onGone,
}: {
	readonly row: DeviceRow;
	readonly isHere: boolean;
	readonly mine: HeldAlerts;
	readonly remove: (name: string, ctx: Context) => Promise<void>;
	readonly onGone: () => void;
}) {
	const { t } = useMessages(messages);
	const action = useAction(mine);
	const [told, setTold] = useState<string>();
	const name = row.name === "" ? t("aBrowser") : row.name;
	const test = async () => {
		setTold(undefined);
		const result = await action.run((ctx) => mine.plain.test({ device: row.device }, ctx));
		if (result.kind !== "done") return;
		const { value } = result;
		// Its row goes with it, so the list says why.
		if (value.kind === "gone") return onGone();
		setTold(value.kind === "sent" ? t("sent", name) : t("testFailed", value.why));
	};
	const facts = [isHere ? t("here") : undefined, t("added", row.addedAt)].filter((one) => one !== undefined);
	const problem = row.problem === "" ? undefined : t("lastFailed", row.problem);
	return (
		<ValueRow
			control={
				<Stack align="center" direction="row" gap="xxSmall">
					<Button
						aria-label={t("sendTestTo", name)}
						data-alerts-test=""
						hierarchy="tertiary"
						onClick={() => void test()}
						pending={action.pending}
					>
						{t("sendTest")}
					</Button>
					<ConfirmPopover
						act={t("remove")}
						data={{ "data-alerts-ask": "" }}
						onConfirm={(ctx) => remove(name, ctx)}
						text={t("removeWhat")}
						title={t("removeAsk", name)}
						trigger={
							<IconButton aria-label={t("removeName", name)} data-alerts-remove="">
								<DeleteIcon />
							</IconButton>
						}
					/>
				</Stack>
			}
			data={{ "data-alerts-device": row.device }}
			description={<output>{action.error ?? told ?? problem ?? facts.join(" · ")}</output>}
			label={name}
		/>
	);
}

const WHAT = {
	needsYou: { label: "needsYou", what: "needsYouWhat" },
	failed: { label: "failed", what: "failedWhat" },
} as const;

function Which({ choices, mine }: { readonly choices: Choices; readonly mine: HeldAlerts }) {
	const { t } = useMessages(messages);
	const action = useAction(mine);
	const choose = (change: Partial<Choices>) => void action.overlap((ctx) => mine.plain.choose(change, ctx));
	return (
		<>
			<section className={styles.group}>
				<RowHeading>{t("which")}</RowHeading>
				<RowList>
					{ALERT_KINDS.map((kind) => (
						<SwitchRow
							checked={choices[kind]}
							data={{ "data-alerts-kind": kind }}
							description={
								kind === "finished" ? t("finishedWhat", FINISHED_AFTER_MS / 1000) : t(WHAT[kind].what)
							}
							key={kind}
							label={kind === "finished" ? t("finished") : t(WHAT[kind].label)}
							onChange={(on) => choose({ [kind]: on })}
						/>
					))}
				</RowList>
				<RowNote>{t("quiet")}</RowNote>
			</section>
			<section className={styles.group}>
				<RowHeading>{t("content")}</RowHeading>
				<RowList>
					<SwitchRow
						checked={choices.hideDetails}
						data={{ "data-alerts-hide": "" }}
						description={t("hideDetailsWhat")}
						label={t("hideDetails")}
						onChange={(on) => choose({ hideDetails: on })}
					/>
				</RowList>
				<ErrorLine text={action.error} />
			</section>
		</>
	);
}

/** Other plugins that send notifications: a switch for each, on until this person turns it off. */
function Sources({ sources, mine }: { readonly sources: readonly SourceView[]; readonly mine: HeldAlerts }) {
	const { t } = useMessages(messages);
	const action = useAction(mine);
	const language = alertLanguage(t("language"));
	const choose = (source: string, on: boolean) =>
		void action.overlap((ctx) => mine.plain.chooseSource({ source, on }, ctx));
	return (
		<section className={styles.group}>
			<RowHeading>{t("sources")}</RowHeading>
			<RowList>
				{sources.map((source) => (
					<SwitchRow
						checked={source.on}
						data={{ "data-alerts-source": source.id }}
						description={t("sourceWhat")}
						key={source.id}
						label={source.name[language]}
						onChange={(on) => choose(source.id, on)}
					/>
				))}
			</RowList>
			<RowNote>{t("sourcesNote")}</RowNote>
			<ErrorLine text={action.error} />
		</section>
	);
}
