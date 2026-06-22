import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type {
	OAuthClientInformationMixed,
	OAuthClientMetadata,
	OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { Type } from "typebox";

// Cloudflare Code Mode MCP server: broad API access (DNS, zones, email routing, account, etc.)
const CLOUDFLARE_MCP_URL =
	process.env.CLOUDFLARE_MCP_URL ?? "https://mcp.cloudflare.com/mcp";
const REDIRECT_URL =
	process.env.CLOUDFLARE_MCP_REDIRECT_URL ?? "http://localhost:9877/callback";
const STORE_PATH =
	process.env.CLOUDFLARE_MCP_STORE_PATH ??
	join(
		homedir(),
		".pi",
		"agent",
		"extensions",
		"cloudflare-mcp",
		"auth-store.json",
	);
const REQUEST_TIMEOUT_MS = Number(
	process.env.CLOUDFLARE_MCP_TIMEOUT_MS ?? 10_000,
);
const REQUESTED_SCOPE = process.env.CLOUDFLARE_MCP_SCOPE ?? "read write";

type JsonObject = Record<string, unknown>;

type AuthStore = {
	state?: string;
	codeVerifier?: string;
	clientInformation?: OAuthClientInformationMixed;
	tokens?: OAuthTokens;
};

type ParsedAuthorizationCode =
	| { ok: true; code: string; state?: string }
	| { ok: false; error: string };

type McpTool = {
	name: string;
	description?: string;
	inputSchema?: JsonObject;
};

function readStore(): AuthStore {
	try {
		if (!existsSync(STORE_PATH)) return {};
		return JSON.parse(readFileSync(STORE_PATH, "utf8")) as AuthStore;
	} catch {
		return {};
	}
}

function writeStore(store: AuthStore): void {
	mkdirSync(dirname(STORE_PATH), { recursive: true });
	writeFileSync(STORE_PATH, `${JSON.stringify(store, null, 2)}\n`, "utf8");
}

function updateStore(mutator: (store: AuthStore) => void): void {
	const store = readStore();
	mutator(store);
	writeStore(store);
}

class FileOAuthProvider implements OAuthClientProvider {
	get redirectUrl() {
		return REDIRECT_URL;
	}

	get clientMetadata(): OAuthClientMetadata {
		return {
			client_name: "pi Cloudflare MCP Extension",
			redirect_uris: [REDIRECT_URL],
			grant_types: ["authorization_code"],
			response_types: ["code"],
			token_endpoint_auth_method: "none",
			scope: REQUESTED_SCOPE,
		};
	}

	async state(): Promise<string> {
		const state = randomUUID();
		updateStore((store) => {
			store.state = state;
		});
		return state;
	}

	async clientInformation(): Promise<OAuthClientInformationMixed | undefined> {
		return readStore().clientInformation;
	}

	async saveClientInformation(
		clientInformation: OAuthClientInformationMixed,
	): Promise<void> {
		updateStore((store) => {
			store.clientInformation = clientInformation;
		});
	}

	async tokens(): Promise<OAuthTokens | undefined> {
		return readStore().tokens;
	}

	async saveTokens(tokens: OAuthTokens): Promise<void> {
		updateStore((store) => {
			store.tokens = tokens;
		});
	}

	async redirectToAuthorization(authorizationUrl: URL): Promise<void> {
		console.error(
			"\nCloudflare MCP authorization required. Open this URL in your browser:\n",
		);
		console.error(authorizationUrl.toString());
		console.error(
			"\nAfter approval, copy the FULL redirect URL (recommended) or only the `code` query parameter and run:",
		);
		console.error("/cloudflare-mcp-auth <full-redirect-url-or-code>\n");
	}

	async saveCodeVerifier(codeVerifier: string): Promise<void> {
		updateStore((store) => {
			store.codeVerifier = codeVerifier;
		});
	}

	async codeVerifier(): Promise<string> {
		const codeVerifier = readStore().codeVerifier;
		if (!codeVerifier)
			throw new Error(
				"Missing OAuth code verifier. Run /cloudflare-mcp-auth-url first.",
			);
		return codeVerifier;
	}

	async invalidateCredentials(
		scope: "all" | "client" | "tokens" | "verifier" | "discovery",
	): Promise<void> {
		updateStore((store) => {
			if (scope === "all") {
				delete store.clientInformation;
				delete store.tokens;
				delete store.codeVerifier;
				delete store.state;
				return;
			}
			if (scope === "client") delete store.clientInformation;
			if (scope === "tokens") delete store.tokens;
			if (scope === "verifier") delete store.codeVerifier;
		});
	}
}

const provider = new FileOAuthProvider();
let clientPromise: Promise<Client> | undefined;
let lastTransport: StreamableHTTPClientTransport | undefined;

function asErrorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function parseAuthorizationCode(input: string): ParsedAuthorizationCode {
	const trimmed = input.trim();
	if (!trimmed) return { ok: false, error: "Missing authorization code." };

	try {
		const url = new URL(trimmed);
		const error = url.searchParams.get("error");
		if (error) {
			const description = url.searchParams.get("error_description");
			return {
				ok: false,
				error: description ? `${error}: ${description}` : error,
			};
		}
		const code = url.searchParams.get("code");
		if (!code)
			return {
				ok: false,
				error: "Redirect URL does not contain a `code` query parameter.",
			};
		return {
			ok: true,
			code,
			state: url.searchParams.get("state") ?? undefined,
		};
	} catch {
		// Not a URL. Allow users to paste just the raw code.
	}

	if (trimmed.includes("code=") || trimmed.includes("&state=")) {
		try {
			const params = new URLSearchParams(
				trimmed.startsWith("?") ? trimmed.slice(1) : trimmed,
			);
			const error = params.get("error");
			if (error) {
				const description = params.get("error_description");
				return {
					ok: false,
					error: description ? `${error}: ${description}` : error,
				};
			}
			const code = params.get("code");
			if (!code)
				return {
					ok: false,
					error: "Pasted query string does not contain a `code` parameter.",
				};
			return { ok: true, code, state: params.get("state") ?? undefined };
		} catch {
			return {
				ok: false,
				error: "Could not parse pasted redirect URL/query string.",
			};
		}
	}

	if (/\s/.test(trimmed)) {
		return {
			ok: false,
			error:
				"Authorization code must not contain spaces. Paste only the `code` value or the full redirect URL.",
		};
	}

	return { ok: true, code: trimmed };
}

function isAuthError(error: unknown): boolean {
	const message = asErrorMessage(error).toLowerCase();
	return (
		message.includes("unauthorized") ||
		message.includes("authorization") ||
		message.includes("401") ||
		message.includes("oauth")
	);
}

function toolText(text: string, details: JsonObject = {}) {
	return {
		content: [{ type: "text" as const, text }],
		details,
	};
}

function stringifyMcpContent(result: unknown): string {
	const value = result as {
		content?: unknown[];
		structuredContent?: unknown;
		isError?: boolean;
	};
	const parts: string[] = [];

	if (Array.isArray(value.content)) {
		for (const item of value.content) {
			const content = item as Record<string, unknown>;
			if (content.type === "text" && typeof content.text === "string") {
				parts.push(content.text);
			} else {
				parts.push(JSON.stringify(content, null, 2));
			}
		}
	}

	if (value.structuredContent !== undefined) {
		parts.push(JSON.stringify(value.structuredContent, null, 2));
	}

	if (parts.length === 0) {
		parts.push(JSON.stringify(result, null, 2));
	}

	return parts.join("\n\n");
}

async function connectClient(signal?: AbortSignal): Promise<Client> {
	if (clientPromise) return clientPromise;

	clientPromise = (async () => {
		const client = new Client(
			{ name: "pi-cloudflare-mcp", version: "0.1.0" },
			{ capabilities: {} },
		);
		const transport = new StreamableHTTPClientTransport(
			new URL(CLOUDFLARE_MCP_URL),
			{
				authProvider: provider,
				requestInit: {
					headers: {
						Accept: "application/json, text/event-stream",
					},
				},
			},
		);
		lastTransport = transport;
		try {
			await client.connect(transport, { signal, timeout: REQUEST_TIMEOUT_MS });
			return client;
		} catch (error) {
			clientPromise = undefined;
			throw error;
		}
	})();

	return clientPromise;
}

async function reconnect(signal?: AbortSignal): Promise<Client> {
	try {
		await lastTransport?.close();
	} catch {
		// Ignore close errors.
	}
	clientPromise = undefined;
	return connectClient(signal);
}

async function listAllTools(signal?: AbortSignal): Promise<McpTool[]> {
	const client = await connectClient(signal);
	const tools: McpTool[] = [];
	let cursor: string | undefined;

	do {
		const response = await client.listTools(cursor ? { cursor } : undefined, {
			signal,
			timeout: REQUEST_TIMEOUT_MS,
		});
		tools.push(...(response.tools as McpTool[]));
		cursor = response.nextCursor;
	} while (cursor);

	return tools;
}

function normalizeToolNames(
	names: string | undefined,
	available: McpTool[],
): string[] {
	if (!names?.trim() || names.trim() === "*")
		return available.map((tool) => tool.name);
	const requested = new Set(
		names
			.split(",")
			.map((name) => name.trim())
			.filter(Boolean),
	);
	return available
		.map((tool) => tool.name)
		.filter((name) => requested.has(name));
}

export default function cloudflareMcpExtension(pi: ExtensionAPI) {
	pi.registerCommand("cloudflare-mcp-auth-url", {
		description: "Start Cloudflare MCP OAuth and print authorization URL",
		handler: async (_args, ctx) => {
			try {
				await reconnect();
				ctx.ui.notify("Cloudflare MCP already connected.", "info");
			} catch (error) {
				if (isAuthError(error)) {
					ctx.ui.notify(
						"Authorization URL printed to the terminal. Run /cloudflare-mcp-auth <code> after approving.",
						"warning",
					);
					return;
				}
				ctx.ui.notify(
					`Cloudflare MCP auth failed: ${asErrorMessage(error)}`,
					"error",
				);
			}
		},
	});

	pi.registerCommand("cloudflare-mcp-auth", {
		description:
			"Finish Cloudflare MCP OAuth: /cloudflare-mcp-auth <authorization_code_or_full_redirect_url>",
		handler: async (args, ctx) => {
			const parsed = parseAuthorizationCode(args);
			if (!parsed.ok) {
				ctx.ui.notify(
					`Cloudflare MCP authorization failed: ${parsed.error}`,
					"error",
				);
				return;
			}

			const store = readStore();
			if (parsed.state && store.state && parsed.state !== store.state) {
				ctx.ui.notify(
					"Cloudflare MCP authorization failed: state mismatch. Run /cloudflare-mcp-reset, then /cloudflare-mcp-auth-url, and use the newest redirect URL.",
					"error",
				);
				return;
			}

			try {
				if (!lastTransport) {
					lastTransport = new StreamableHTTPClientTransport(
						new URL(CLOUDFLARE_MCP_URL),
						{
							authProvider: provider,
							requestInit: {
								headers: {
									Accept: "application/json, text/event-stream",
								},
							},
						},
					);
				}
				await lastTransport.finishAuth(parsed.code);
				await reconnect();
				ctx.ui.notify("Cloudflare MCP authorized and connected.", "info");
			} catch (error) {
				ctx.ui.notify(
					`Cloudflare MCP authorization failed: ${asErrorMessage(error)}. Make sure you paste the newest full redirect URL or only its code= value. Codes are single-use and tied to the latest /cloudflare-mcp-auth-url run.`,
					"error",
				);
			}
		},
	});

	pi.registerCommand("cloudflare-mcp-token-status", {
		description:
			"Show Cloudflare MCP OAuth token status without exposing token values",
		handler: async (_args, ctx) => {
			const store = readStore();
			const tokens = store.tokens;
			const message = [
				`client_id: ${store.clientInformation?.client_id ? "present" : "missing"}`,
				`access_token: ${tokens?.access_token ? "present" : "missing"}`,
				`refresh_token: ${tokens?.refresh_token ? "present" : "missing"}`,
				`scope: ${typeof tokens?.scope === "string" ? tokens.scope : "unknown"}`,
				`expires_in: ${typeof tokens?.expires_in === "number" ? `${tokens.expires_in}s` : "unknown"}`,
			].join(" | ");
			ctx.ui.notify(
				`Cloudflare MCP token status: ${message}`,
				tokens?.refresh_token ? "info" : "warning",
			);
		},
	});

	pi.registerCommand("cloudflare-mcp-reset", {
		description: "Clear stored Cloudflare MCP OAuth credentials",
		handler: async (_args, ctx) => {
			writeStore({});
			await reconnect().catch(() => undefined);
			clientPromise = undefined;
			ctx.ui.notify(
				"Cloudflare MCP credentials cleared. Run /cloudflare-mcp-auth-url to authorize again.",
				"info",
			);
		},
	});

	pi.registerCommand("cloudflare-mcp-register", {
		description:
			"Register selected Cloudflare MCP tools as native pi tools. Usage: /cloudflare-mcp-register or /cloudflare-mcp-register tool1,tool2",
		handler: async (args, ctx) => {
			try {
				const tools = await listAllTools();
				const selectedNames = normalizeToolNames(args, tools);
				let count = 0;
				for (const tool of tools.filter((item) =>
					selectedNames.includes(item.name),
				)) {
					registerMcpTool(pi, tool);
					count++;
				}
				ctx.ui.notify(`Registered ${count} Cloudflare MCP tool(s).`, "info");
			} catch (error) {
				const hint = isAuthError(error)
					? " Run /cloudflare-mcp-auth-url first."
					: "";
				ctx.ui.notify(
					`Could not register Cloudflare MCP tools: ${asErrorMessage(error)}.${hint}`,
					"error",
				);
			}
		},
	});

	pi.registerTool({
		name: "cloudflare_mcp_list_tools",
		label: "Cloudflare MCP: List Tools",
		description: "List tools exposed by the Cloudflare remote MCP server.",
		promptSnippet: "List Cloudflare MCP tools available on the remote server",
		promptGuidelines: [
			"Use cloudflare_mcp_list_tools to discover available Cloudflare actions before calling cloudflare_mcp_call_tool.",
		],
		parameters: Type.Object({}),
		async execute(_toolCallId, _params, signal) {
			try {
				const tools = await listAllTools(signal);
				return toolText(
					JSON.stringify(
						tools.map((tool) => ({
							name: tool.name,
							description: tool.description,
							inputSchema: tool.inputSchema,
						})),
						null,
						2,
					),
					{ count: tools.length },
				);
			} catch (error) {
				const hint = isAuthError(error)
					? "\n\nAuthorize first with /cloudflare-mcp-auth-url."
					: "";
				return toolText(
					`Failed to list Cloudflare MCP tools: ${asErrorMessage(error)}${hint}`,
					{ error: asErrorMessage(error) },
				);
			}
		},
	});

	pi.registerTool({
		name: "cloudflare_mcp_call_tool",
		label: "Cloudflare MCP: Call Tool",
		description:
			"Call any tool exposed by the Cloudflare remote MCP server by name with JSON arguments.",
		promptSnippet: "Call a Cloudflare MCP tool by name with JSON arguments",
		promptGuidelines: [
			"Use cloudflare_mcp_call_tool only after knowing the Cloudflare MCP tool name and argument schema.",
			"For Cloudflare operations, call cloudflare_mcp_list_tools first if the required tool name or arguments are unknown.",
		],
		parameters: Type.Object({
			name: Type.String({ description: "Cloudflare MCP tool name" }),
			arguments: Type.Optional(
				Type.Any({ description: "JSON arguments for the MCP tool" }),
			),
		}),
		async execute(_toolCallId, params, signal) {
			try {
				const client = await connectClient(signal);
				const result = await client.callTool(
					{
						name: params.name,
						arguments: (params.arguments ?? {}) as JsonObject,
					},
					undefined,
					{ signal, timeout: REQUEST_TIMEOUT_MS },
				);
				return toolText(stringifyMcpContent(result), {
					result: result as JsonObject,
				});
			} catch (error) {
				const hint = isAuthError(error)
					? "\n\nAuthorize first with /cloudflare-mcp-auth-url."
					: "";
				return toolText(
					`Failed to call Cloudflare MCP tool: ${asErrorMessage(error)}${hint}`,
					{ error: asErrorMessage(error) },
				);
			}
		},
	});

	pi.on("session_start", async (_event, ctx) => {
		ctx.ui.setStatus("cloudflare-mcp", "Cloudflare MCP");
		try {
			const tools = await listAllTools();
			ctx.ui.notify(
				`Cloudflare MCP connected (${tools.length} tools).`,
				"info",
			);
		} catch (error) {
			const level = isAuthError(error) ? "warning" : "error";
			const hint = isAuthError(error)
				? " Run /cloudflare-mcp-auth-url to authorize."
				: "";
			ctx.ui.notify(
				`Cloudflare MCP not connected: ${asErrorMessage(error)}.${hint}`,
				level,
			);
		}
	});

	pi.on("session_shutdown", async () => {
		try {
			await lastTransport?.close();
		} catch {
			// Ignore close errors.
		}
		clientPromise = undefined;
		lastTransport = undefined;
	});
}

function registerMcpTool(pi: ExtensionAPI, tool: McpTool): void {
	const name = `cloudflare_${tool.name.replace(/[^a-zA-Z0-9_]/g, "_")}`;
	pi.registerTool({
		name,
		label: `Cloudflare: ${tool.name}`,
		description: tool.description ?? `Call Cloudflare MCP tool ${tool.name}`,
		promptSnippet: `Call Cloudflare MCP tool ${tool.name}`,
		promptGuidelines: [`Use ${name} for Cloudflare MCP tool ${tool.name}.`],
		parameters: Type.Object({
			arguments: Type.Optional(
				Type.Any({
					description: `Arguments matching this MCP input schema: ${JSON.stringify(tool.inputSchema ?? {})}`,
				}),
			),
		}),
		async execute(_toolCallId, params, signal) {
			try {
				const client = await connectClient(signal);
				const result = await client.callTool(
					{
						name: tool.name,
						arguments: (params.arguments ?? {}) as JsonObject,
					},
					undefined,
					{ signal, timeout: REQUEST_TIMEOUT_MS },
				);
				return toolText(stringifyMcpContent(result), {
					result: result as JsonObject,
				});
			} catch (error) {
				const hint = isAuthError(error)
					? "\n\nAuthorize first with /cloudflare-mcp-auth-url."
					: "";
				return toolText(
					`Failed to call Cloudflare MCP tool ${tool.name}: ${asErrorMessage(error)}${hint}`,
					{ error: asErrorMessage(error) },
				);
			}
		},
	});
}
