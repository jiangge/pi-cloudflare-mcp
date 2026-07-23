# pi Cloudflare MCP Extension

A pi package that bridges pi to the official Cloudflare remote MCP server (`https://mcp.cloudflare.com/mcp`). Provides broad API access: DNS, zones, email routing, account management, workers, and more.

It exposes a small, generic bridge instead of registering dozens of Cloudflare tools by default. This keeps pi's tool list compact while still allowing the model to discover and call any Cloudflare MCP tool.

## Installation

```bash
pi install npm:@khmuhtadin/pi-cloudflare-mcp
```

## Registered tools

- `cloudflare_mcp_list_tools` — list tools exposed by the Cloudflare MCP server.
- `cloudflare_mcp_call_tool` — call any Cloudflare MCP tool by `name` with JSON `arguments`.

## Startup behavior

Cloudflare MCP is off when pi starts. The extension registers its local bridge tools and commands, but it does not contact Cloudflare or start OAuth during `session_start`.

Connect only when needed:

```text
/cloudflare-mcp-connect
```

You can disconnect without clearing credentials:

```text
/cloudflare-mcp-disconnect
```

A direct invocation of `cloudflare_mcp_list_tools`, `cloudflare_mcp_call_tool`, or a dynamically registered `cloudflare_*` tool also connects on demand. These tool calls should only be made after the user explicitly requests a Cloudflare operation.

## Slash commands

- `/cloudflare-mcp-connect` — explicitly connect to Cloudflare MCP and report the available tool count.
- `/cloudflare-mcp-disconnect` — close the current Cloudflare MCP connection without clearing OAuth or API-token credentials.
- `/cloudflare-mcp-auth-url` — start OAuth and print the Cloudflare authorization URL to the terminal. Not required while an API token is active from the environment or config file.
- `/cloudflare-mcp-auth <full-redirect-url-or-code>` — finish OAuth with the full redirect URL or the `code` value from that URL. Not required while an API token is active from the environment or config file.
- `/cloudflare-mcp-token-set <token>` — save an API token to the user configuration file with user-only file permissions and leave Cloudflare MCP disconnected until explicitly needed.
- `/cloudflare-mcp-token-clear` — remove the API token from the configuration file and disconnect the current client. This does not unset `CLOUDFLARE_API_TOKEN`.
- `/cloudflare-mcp-token-reload` — reload credentials after editing the configuration file manually by disconnecting the current client; the next connection uses the current process environment and the latest config-file token.
- `/cloudflare-mcp-config-path` — show the active configuration file path.
- `/cloudflare-mcp-token-status` — show OAuth/API token source and status without exposing token values.
- `/cloudflare-mcp-reset` — clear stored OAuth credentials; it does not remove an API token.
- `/cloudflare-mcp-register [tool1,tool2|*]` — optional: register selected MCP tools as native pi tools with a `cloudflare_` prefix.

## OAuth flow

OAuth is the default fallback when no API token is configured through either the environment or the configuration file. By default, this extension omits an OAuth `scope` value from client metadata so Cloudflare can use its standard authorization behavior; set `CLOUDFLARE_MCP_SCOPE` only if you intentionally need a custom OAuth scope override.

1. Start or reload pi.
2. Run:

   ```text
   /cloudflare-mcp-auth-url
   ```

3. Open the printed Cloudflare authorization URL in your browser.
4. After approval, the browser redirects to `http://localhost:9877/callback?...`. A local server is not required; copy the full redirect URL from the address bar.
5. Run:

   ```text
   /cloudflare-mcp-auth <full-redirect-url>
   ```

   You can also paste only the `code` query parameter value, but do not include `code=`, `&state=...`, or whitespace.

6. Test by asking pi to use `cloudflare_mcp_list_tools`.

By default, OAuth credentials are stored at:

```text
~/.pi/agent/extensions/cloudflare-mcp/auth-store.json
```

## Configuration

Optional environment variables:

- `CLOUDFLARE_API_TOKEN` — use an official Cloudflare API token as the Bearer credential. It takes precedence over the configuration-file token and stored OAuth credentials.
- `CLOUDFLARE_MCP_CONFIG_PATH` — defaults to `config.json` next to `CLOUDFLARE_MCP_STORE_PATH` (`~/.pi/agent/extensions/cloudflare-mcp/config.json` when the store path is not overridden).
- `CLOUDFLARE_MCP_URL` — defaults to `https://mcp.cloudflare.com/mcp`.
- `CLOUDFLARE_MCP_REDIRECT_URL` — defaults to `http://localhost:9877/callback`.
- `CLOUDFLARE_MCP_STORE_PATH` — defaults to `~/.pi/agent/extensions/cloudflare-mcp/auth-store.json`.
- `CLOUDFLARE_MCP_TIMEOUT_MS` — defaults to `10000`.
- `CLOUDFLARE_MCP_SCOPE` — optional OAuth scope override. It is omitted by default so Cloudflare can present its standard permission selection.

## API token mode

The official Cloudflare MCP server supports API tokens in addition to OAuth. API token mode is useful when OAuth authorization does not expose the permissions you need, or when you prefer a revocable least-privilege credential.

### Create a Cloudflare API token

1. Open the Cloudflare dashboard API token page: <https://dash.cloudflare.com/profile/api-tokens>.
   - Dashboard navigation: **My Profile** → **API Tokens**.
2. Select **Create Token**.
3. Choose **Custom token** → **Get started**. Use a descriptive name such as `pi Cloudflare MCP`.
4. Add only the permissions required for the Cloudflare MCP tools you plan to use. For common zone operations:

   | Permission group | Permission | Access level guidance |
   | --- | --- | --- |
   | `Zone` | `Zone Settings` | Use `Read` for viewing settings; use `Edit` only when pi should change zone settings. |
   | `Zone` | `Page Rules` | Use `Read` for listing/viewing page rules; use `Edit` for create/update/delete operations. |
   | `Zone` | `Rulesets` | Use `Read` for listing/viewing zone rulesets; use `Edit` for create/update/delete operations. |
   | `Zone` | `DNS` | Use `Read` for listing/viewing DNS records; use `Edit` for create/update/delete operations. |
   | `Account` | `Account Resources` | **Required with an Account API Token.** Add `Read` so Cloudflare MCP can identify the account associated with the token. |
   | `Account` | `Rulesets` | Add this only if you will use account-scoped ruleset tools; choose `Read` or `Edit` by the same view-versus-mutate rule. |

   Add any other Cloudflare permissions required by the specific MCP tools you call. Prefer `Read` for discovery and audit workflows, and grant `Edit` only for tools that must modify Cloudflare resources. If `/cloudflare-mcp-connect` returns `insufficient_scope`, verify that an Account API Token includes **Account → Account Resources → Read**.
5. Under **Zone Resources**, choose the narrowest zone access that works, such as **Include** → **Specific zone** → `<your-zone>`. Use **All zones** only when the token must operate across multiple zones.
6. Under **Account Resources**, include the specific account only when you added account-scoped permissions or plan to call account-scoped tools.
7. Continue to the summary and create the token. Cloudflare shows the token value only once; copy it immediately into a password manager or your local config, then close the page. If you lose or expose the token, rotate it or create a replacement in Cloudflare.

### Configure the token with slash commands

Save a file-backed token:

```text
/cloudflare-mcp-token-set <paste-token-here>
```

The command writes the token to the active config file and never prints the token value. It leaves Cloudflare MCP disconnected; run `/cloudflare-mcp-connect` or explicitly invoke a Cloudflare MCP tool when needed. If `CLOUDFLARE_API_TOKEN` is set, the saved token is kept for later but the environment token remains authoritative until you unset it and restart pi. Check the source and config path with:

```text
/cloudflare-mcp-token-status
/cloudflare-mcp-config-path
```

Example maintenance commands:

```text
/cloudflare-mcp-token-reload
/cloudflare-mcp-token-clear
```

- `/cloudflare-mcp-token-reload` disconnects the current client so the next connection uses the current process environment and the latest config-file token. Run it after manual config edits.
- `/cloudflare-mcp-token-clear` removes only the config-file token. If `CLOUDFLARE_API_TOKEN` is set, the environment token still takes precedence until you unset it and restart pi.

### Edit the JSON config file directly

With the default OAuth store path, the default config path is:

```text
~/.pi/agent/extensions/cloudflare-mcp/config.json
```

If `CLOUDFLARE_MCP_STORE_PATH` is overridden and `CLOUDFLARE_MCP_CONFIG_PATH` is not, the config file defaults to `config.json` in the same directory as that OAuth store. Run `/cloudflare-mcp-config-path` if you override either path or want to confirm the active path. The JSON shape is:

```json
{
  "apiToken": "<your-cloudflare-api-token>"
}
```

The `/cloudflare-mcp-token-set` command creates the file with user-only permissions. If you create or move the file yourself, keep it outside the repository and restrict access to your user account, for example with `chmod 600 <config-path>` on Unix-like systems. After direct edits, run:

```text
/cloudflare-mcp-token-reload
```

### Use an environment variable instead

```bash
export CLOUDFLARE_API_TOKEN="<your-cloudflare-api-token>"
pi
```

Credential precedence is:

1. `CLOUDFLARE_API_TOKEN` environment variable
2. Configuration-file `apiToken`
3. OAuth fallback

Environment variables are read when the pi process starts. If you change or unset `CLOUDFLARE_API_TOKEN`, restart pi so the extension sees the new process environment. Merely configuring a token does not connect during startup. When a connection is explicitly requested, an active API token is sent to Cloudflare only as a Bearer authorization header, the local OAuth provider is not used, and stored OAuth credentials are ignored.

### Security notes

- Treat the Cloudflare API token like a password. Do not paste real tokens into chat prompts, issues, screenshots, logs, or documentation.
- The token value is intentionally omitted from status and error messages; `/cloudflare-mcp-token-status` reports only whether a token source is configured.
- Keep `config.json` outside source control. The default path is outside this repository. If you set `CLOUDFLARE_MCP_CONFIG_PATH`, do not point it inside this repository unless the path is ignored and access is restricted.
- Prefer least-privilege token permissions and specific zone/account resources. Rotate the token in Cloudflare if it is exposed or no longer needed.

## Development

```bash
npm install
npm run typecheck
npm pack --dry-run
```

## License

MIT
