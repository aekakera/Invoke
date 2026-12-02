declare module "free-llm/router/src/config.js" {
	export function loadConfig(): Record<string, unknown>;
}
declare module "free-llm/router/src/catalog.js" {
	export function catalog(): unknown;
	export function loadCatalog(
		config: Record<string, unknown>,
	): Promise<unknown>;
}
declare module "free-llm/router/src/router.js" {
	export function runChat(
		config: Record<string, unknown>,
		request: Record<string, unknown>,
		context: { signal: AbortSignal; stream: boolean },
	): AsyncGenerator<{
		t: string;
		i?: number;
		v?: string;
		name?: string;
		reason?: string;
	}>;
}
