import { defineFacet } from "@earendil-works/pi-roam/v1";
import { AlertSources } from "../../plugin/contract.server.ts";

/** A plugin that sends notifications from its own source, as a real one would through the published contract. */
export default defineFacet((_host, self) => {
	self.contribute(AlertSources, { id: "test.alpha", name: { en: "Alpha", "zh-Hant": "阿爾法" } });
});
