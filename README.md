# @restorehub/mcp

[![CI](https://github.com/restorehub-dev/restorehub-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/restorehub-dev/restorehub-mcp/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@restorehub/mcp.svg)](https://www.npmjs.com/package/@restorehub/mcp)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

A [Model Context Protocol](https://modelcontextprotocol.io) server for the [Restore Hub](https://restorehub.net) API.
It gives Claude, Cursor and any other MCP client 182 tools for Discord verification, members, pulls, backups,
templates, the widget, webhooks, OAuth clients, billing and more.

Tools are generated from the [OpenAPI spec](https://github.com/restorehub-dev/restorehub-openapi) at startup (live
spec first, bundled copy as fallback), so new endpoints show up without a release.

## Hosted (no install)

```
https://mcp.restorehub.net/mcp
```

Streamable HTTP, header `Authorization: Bearer rh_<your key>`. Use this for Claude.ai, ChatGPT and any agent
that is not running on your machine.

## Get an API key

Create one at <https://restorehub.net/dashboard/api-keys>. Pick narrow scopes for agents
(`servers:read,members:read`, ...). Use `*` only when you mean it. Every tool description names the scope it needs.

## Local (stdio)

```bash
RESTOREHUB_API_KEY=rh_... npx -y @restorehub/mcp
```

### Claude Desktop

`~/Library/Application Support/Claude/claude_desktop_config.json` (macOS) or
`%APPDATA%\Claude\claude_desktop_config.json` (Windows):

```json
{
  "mcpServers": {
    "restorehub": {
      "command": "npx",
      "args": ["-y", "@restorehub/mcp"],
      "env": { "RESTOREHUB_API_KEY": "rh_xxxxxxxxxxxxxxxx" }
    }
  }
}
```

### Claude Code

```bash
# local stdio
claude mcp add restorehub --env RESTOREHUB_API_KEY=rh_xxxxxxxxxxxxxxxx -- npx -y @restorehub/mcp

# or the hosted server
claude mcp add --transport http restorehub https://mcp.restorehub.net/mcp --header "Authorization: Bearer rh_xxxxxxxxxxxxxxxx"
```

### Cursor

`~/.cursor/mcp.json` (or `.cursor/mcp.json` in a project):

```json
{
  "mcpServers": {
    "restorehub": {
      "command": "npx",
      "args": ["-y", "@restorehub/mcp"],
      "env": { "RESTOREHUB_API_KEY": "rh_xxxxxxxxxxxxxxxx" }
    }
  }
}
```

Hosted variant for clients that speak HTTP:

```json
{
  "mcpServers": {
    "restorehub": {
      "url": "https://mcp.restorehub.net/mcp",
      "headers": { "Authorization": "Bearer rh_xxxxxxxxxxxxxxxx" }
    }
  }
}
```

## Self-host the HTTP server

```bash
npx -p @restorehub/mcp restorehub-mcp-http        # listens on :3030
# or
docker build -t restorehub-mcp . && docker run -p 3030:3030 restorehub-mcp
```

| Route | |
| --- | --- |
| `POST /mcp` | JSON-RPC (initialize, then calls with `mcp-session-id`) |
| `GET /mcp` | server-to-client SSE stream |
| `DELETE /mcp` | end the session |
| `GET /health` | liveness: `{ status, version, tools, spec, activeSessions }` |

Each session is bound to the bearer key that initialized it. Reusing a session id with another key gets `403`.
Idle sessions are dropped after an hour.

## Configuration

| Variable | Used by | Default | |
| --- | --- | --- | --- |
| `RESTOREHUB_API_KEY` | stdio | (required) | your `rh_...` key |
| `RESTOREHUB_API_BASE` | both | `https://api.restorehub.net` | API origin |
| `RESTOREHUB_SPEC_URL` | both | `https://api.restorehub.net/api/v1/openapi.json` | spec to build tools from |
| `RESTOREHUB_USE_SNAPSHOT` | both | | `1` = use the bundled spec, no network fetch |
| `PORT`, `HOST` | http | `3030`, `0.0.0.0` | listen address |
| `MCP_CORS_ORIGINS` | http | claude.ai, chatgpt.com, cursor.sh, restorehub.net | comma-separated allowlist |

## Safety

- Every call hits the live API. There is no sandbox.
- Tools that delete, restore, apply templates, transfer, mass-DM or mass-verify are marked **DESTRUCTIVE** in their
  description, and the server tells the model to confirm with you first. Use a key without destructive scopes
  (`backups:restore`, `members:pull`, `servers:delete`, ...) if you want a hard guarantee.
- Each tool call is logged to stderr as one JSON line (tool, status, latency). Request bodies are never logged.

## Tools

Names are stable: `<verb>_<path words>`, with `_by_<param>` added where two paths would collide.

| Tag | Tools |
| --- | --- |
| Account | `create_account_discord_relink`, `create_account_discord_unlink`, `create_account_transfer`, `create_account_verified_emails`, `create_account_verified_emails_verify`, `delete_account`, `delete_account_verified_emails`, `list_account`, `list_account_verified_emails`, `update_account` |
| Ads | `create_ads_campaigns`, `create_ads_campaigns_pause`, `create_ads_campaigns_resume`, `create_ads_creatives`, `create_ads_deposit`, `delete_ads_campaigns`, `delete_ads_creatives`, `get_ads_campaigns`, `list_ads_analytics`, `list_ads_campaigns`, `list_ads_campaigns_audience`, `list_ads_campaigns_cpm_insights`, `list_ads_campaigns_publisher_insights`, `list_ads_campaigns_report`, `list_ads_campaigns_suggested_bid`, `update_ads_campaigns`, `update_ads_creatives` |
| Alerts | `create_servers_alerts`, `delete_servers_alerts`, `get_servers_alerts`, `list_servers_alerts`, `update_servers_alerts` |
| Analytics | `list_overview`, `list_servers_analytics` |
| ApiKeys | `create_api_keys`, `delete_api_keys`, `list_api_keys`, `list_api_keys_me`, `update_api_keys` |
| AuditLog | `list_audit_log`, `list_jobs`, `list_servers_audit_log` |
| Backups | `create_servers_backup_schedule`, `create_servers_backups`, `create_servers_backups_restore`, `delete_servers_backup_schedule`, `delete_servers_backups`, `get_servers_backups`, `list_servers_backup_schedule`, `list_servers_backups`, `list_servers_backups_diff`, `update_servers_backup_schedule` |
| Billing | `create_billing_cancel`, `create_billing_deposit`, `create_billing_portal`, `create_billing_resume`, `create_billing_subscribe`, `list_billing_invoices`, `list_billing_subscription`, `list_billing_transactions` |
| Blacklist | `create_blacklist`, `create_servers_blacklist`, `delete_blacklist`, `delete_servers_blacklist`, `list_blacklist`, `list_servers_blacklist` |
| Bots | `create_bots`, `create_bots_transfer`, `delete_bots`, `get_bots`, `list_bots`, `list_bots_guilds`, `list_bots_guilds_roles`, `update_bots`, `update_bots_presence` |
| DiscordGlue | `list_discord_guilds`, `list_pull_roles`, `list_pull_target_servers`, `list_servers_discord_channels`, `list_servers_discord_roles` |
| Domains | `create_servers_domain`, `create_servers_domain_verify`, `delete_servers_domain`, `list_servers_domain`, `update_servers_domain` |
| Firewall | `create_servers_firewall`, `delete_servers_firewall`, `list_servers_firewall` |
| Marketplace | `create_marketplace_listings`, `create_marketplace_listings_reviews`, `create_marketplace_orders`, `create_marketplace_payouts`, `delete_marketplace_listings`, `get_marketplace_orders`, `list_marketplace_listings`, `list_marketplace_listings_mine`, `list_marketplace_orders`, `list_marketplace_payouts`, `list_marketplace_payouts_summary`, `list_marketplace_reviews`, `list_marketplace_sales`, `update_marketplace_listings` |
| Members | `create_servers_mass_verify`, `create_servers_massdm`, `create_servers_members_blacklist`, `create_servers_members_dm`, `create_servers_members_kick`, `create_servers_members_pull`, `create_servers_pull`, `get_jobs`, `get_pulls`, `get_servers_members`, `list_servers_members`, `list_servers_members_reconsent_url`, `list_servers_pulls` |
| OAuth Clients | `create_servers_oauth_clients`, `delete_servers_oauth_clients`, `get_servers_oauth_clients`, `list_servers_oauth_clients`, `update_servers_oauth_clients` |
| OAuth Provider | `create_api_oauth2_revoke`, `create_api_oauth2_token`, `list_api_oauth2_authorize`, `list_api_oauth2_userinfo`, `list_api_oauth2_well_known_jwks_json`, `list_api_oauth2_well_known_openid_configuration` |
| Panels | `create_servers_panels`, `create_servers_panels_send`, `delete_servers_panels`, `get_servers_panels`, `list_servers_panels`, `update_servers_panels` |
| Public | `get_public_templates`, `list_openapi_json`, `list_public_templates` |
| ServerConfig | `create_servers_passwords`, `create_servers_verify_variants`, `create_servers_widget_webhook_secret`, `delete_servers_passwords`, `delete_servers_passwords_by_passwordid`, `delete_servers_verify_variants`, `list_servers_discovery`, `list_servers_passwords`, `list_servers_security`, `list_servers_verify_page`, `list_servers_verify_variants`, `list_servers_widget`, `update_servers_discovery`, `update_servers_security`, `update_servers_verify_page`, `update_servers_verify_variants`, `update_servers_verify_variants_reorder`, `update_servers_widget` |
| Servers | `create_servers`, `create_servers_refresh_discord`, `delete_servers`, `get_servers`, `list_servers`, `update_servers` |
| Teams | `create_servers_team_accept`, `create_servers_team_invite`, `create_servers_team_transfer`, `delete_servers_team`, `list_servers_team`, `update_servers_team` |
| Templates | `create_servers_apply_template`, `create_templates`, `create_templates_from_backup`, `delete_templates`, `get_templates`, `list_templates`, `update_templates` |
| Upload | `create_upload` |
| Whitelist | `create_servers_whitelist`, `delete_servers_whitelist`, `list_servers_whitelist` |
| Widget | `create_widget_access_token`, `create_widget_membership`, `create_widget_refresh_token`, `create_widget_verify_token`, `list_servers_widget_domain_connect_url`, `list_well_known_jwks_json` |

## Development

```bash
npm ci
npm run lint && npm run typecheck && npm test && npm run build
npm run dev          # stdio from source
npm run dev:http     # HTTP from source
npm run sync-spec    # refresh the bundled openapi.json from restorehub-openapi
```

## License

MIT © Restore Hub. See [LICENSE](LICENSE).
