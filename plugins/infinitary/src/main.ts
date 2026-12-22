import { setTimeout as delay } from "node:timers/promises";
import { reasonOf } from "../../../core/kata-cli";
import { LIMITS } from "../../../core/limits";
import { axi, mirror } from "./mirror";

let lastError: string | undefined;
for (;;) {
	try {
		// Capture changes even while reading the board. A reload or timeout also
		// gets a full pass, so deferred closes need no further task event.
		let watch = await axi("watch", "--only", "tasks", "--for", "0");
		for (;;) {
			await mirror();
			// Pushes that arrive during a pass or this pause share the next pass.
			await delay(LIMITS.resubscribeMs);
			watch = await axi("watch", "--only", "tasks", "--after", String(watch.cursor), "--for", "50");
			lastError = undefined;
		}
	} catch (error) {
		const reason = reasonOf(error);
		if (lastError !== reason) console.error(reason);
		lastError = reason;
		await delay(LIMITS.retryMs);
	}
}
