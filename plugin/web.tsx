// The page side: the Alerts section in a person's settings, and what every open page does for alerts.
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { pageHold, RowList, RowNote, thingPage, useMessages, ValueRow } from "@earendil-works/pi-roam/v1/web";
import { MeModalRoute, meRoute } from "@earendil-works/pi-roam/v1/web/chrome";
import { useModalRouteHref } from "@earendil-works/pi-roam/v1/web/kit";
import { preferenceSection } from "@earendil-works/pi-roam/v1/web/preferences";
import { AlertsHold } from "./alerts-hold.tsx";
import { AlertsSection } from "./alerts-section.tsx";
import { BellIcon } from "./bell-icon.tsx";
import { AlertsKind, SECTION } from "./contract.ts";
import { messages } from "./messages.ts";

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	pageHold(self, AlertsHold);
	preferenceSection(self, {
		name: SECTION,
		title: messages.message("title"),
		icon: BellIcon,
		component: AlertsSection,
	});
	thingPage(self, AlertsKind, {
		title: messages.message("title"),
		icon: BellIcon,
		views: [],
		configuration: true,
		settings: { component: AlertsThing },
	});
});

/** The Pi's own Alerts thing holds a key and no settings: it leads to the reader's. */
function AlertsThing() {
	const { t } = useMessages(messages);
	const href = useModalRouteHref();
	return (
		<>
			<RowNote>{t("thingNote")}</RowNote>
			<RowList>
				<ValueRow
					href={href(MeModalRoute, meRoute.format({ kind: "section", name: SECTION }))}
					Icon={BellIcon}
					label={t("openMine")}
				/>
			</RowList>
		</>
	);
}
