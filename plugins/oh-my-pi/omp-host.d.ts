// The slices of omp's modules this plugin reads. They exist only inside omp, so the typecheck needs these declarations.
declare module "@oh-my-pi/pi-coding-agent/config/registry" {
	export interface Setting {
		get(scope: unknown): string;
		listen(scope: unknown, callback: (next: string) => void): unknown;
	}
	export function lookup(id: string): Setting | undefined;
}

declare module "@oh-my-pi/pi-coding-agent/extensibility/plugins" {
	export function getPluginSettings(name: string, cwd: string): Promise<unknown>;
}

// omp 19.4.0's transcript presenter (extensibility/extensions/render-types.ts): the slice this plugin uses. A presenter answers
// synchronously; `undefined` leaves the block to omp, and the rows are plain text.
interface OmpTranscriptBlock {
	readonly type: string;
	readonly id: string;
	readonly event?: { readonly type: string; readonly todos?: readonly { readonly content: string; readonly status: string }[]; readonly attempt?: number; readonly maxAttempts?: number };
}
type OmpTranscriptPresentation = undefined | "full" | "hidden" | "compact" | { readonly compact: { readonly label?: string; readonly rows?: readonly string[] } };
