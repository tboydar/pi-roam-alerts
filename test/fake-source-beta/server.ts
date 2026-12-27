import { defineFacet } from "@earendil-works/pi-roam/v1";
import { AlertSources } from "../../plugin/contract.server.ts";

/** A second plugin with a source of its own: its switches and its limit are its own. */
export default defineFacet((_host, self) => {
	self.contribute(AlertSources, { id: "test.beta", name: { en: "Beta", "zh-Hant": "貝塔" } });
});
