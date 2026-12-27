import { defineFacet } from "@earendil-works/pi-roam/v1";
import { AlertSources } from "../../plugin/contract.server.ts";

/** A source missing its Traditional Chinese name: not a valid source. */
export default defineFacet((_host, self) => {
	self.contribute(AlertSources, { id: "test.bad", name: { en: "Bad" } } as never);
});
