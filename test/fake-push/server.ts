import { defineFacet } from "@earendil-works/pi-roam/v1";
import { TestEndpoints } from "../../plugin/contract.server.ts";

/** The origin the running test set: the server runs in the test's process. */
export default defineFacet((_host, self) => {
	self.contribute(TestEndpoints, (url) => url.origin === Reflect.get(globalThis, "alertsFakePushOrigin"));
});
