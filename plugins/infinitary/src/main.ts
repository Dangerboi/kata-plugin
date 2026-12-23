import { setTimeout as delay } from "node:timers/promises";
import { reasonOf } from "../../../core/kata-cli";
import { LIMITS } from "../../../core/limits";
import { axi, mirror } from "./mirror";

if (process.argv.length > 2) {
	console.error("The mirror takes no options. See docs/reference/infinitary.md.");
	process.exit(1);
}

let lastError: string | undefined;
for (;;) {
	try {
		// The cursor is taken before the board is read, so no change is lost between them. A reload or timeout also
		// gets a full pass, so deferred closes need no further task event.
		const { cursor } = await axi("watch", "--only", "tasks", "--for", "0");
		await mirror();
		// Pushes that arrive during a pass or this pause share the next pass, however many there are.
		await delay(LIMITS.resubscribeMs);
		await axi("watch", "--only", "tasks", "--after", String(cursor), "--for", "50");
		lastError = undefined;
	} catch (error) {
		const reason = reasonOf(error);
		if (lastError !== reason) console.error(reason);
		lastError = reason;
		await delay(LIMITS.retryMs);
	}
}
