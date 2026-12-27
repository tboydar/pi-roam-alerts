import { defineFacet } from "@earendil-works/pi-roam/v1";
import { AlertSources } from "../../plugin/contract.server.ts";

/** Contributes what the alerts plugin has to leave out: an id alpha already took. */
export default defineFacet((_host, self) => {
	self.contribute(AlertSources, { id: "test.alpha", name: { en: "Alpha again", "zh-Hant": "重複的阿爾法" } });
});
