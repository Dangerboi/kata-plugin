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
