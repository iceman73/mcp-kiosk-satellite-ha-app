# Kiosk Satellite MCP for Home Assistant

A local Streamable HTTP MCP server for Kiosk Satellite native dashboards and screen controls. Preview release for amd64 and aarch64. Requires Home Assistant with Apps and a current Kiosk Satellite version with dashboard code commands.

[Add this repository to Home Assistant](https://my.home-assistant.io/redirect/supervisor_add_addon_repository/?repository_url=https%3A%2F%2Fgithub.com%2Ficeman73%2Fmcp-kiosk-satellite-ha-app)

## Install

1. In Settings → Apps → App store, open the three-dot menu → Repositories. Add https://github.com/iceman73/mcp-kiosk-satellite-ha-app and refresh the store.
2. Install Kiosk Satellite MCP. Supervisor builds it locally using the Node 24 Alpine image.
3. Enable Remote Administration on each tablet. Use its actual base URL and device password in the app Configuration tab. Replace every example below. Generate a separate random MCP token with a password manager or openssl rand -hex 32.

~~~yaml
mcp_token: "replace-me"
allow_writes: false
tablets:
  - name: Kitchen
    url: "http://192.0.2.10:2324"
    password: "replace-me"
  - name: Loft
    url: "http://192.0.2.11:2324"
    password: "replace-me"
~~~

4. Save and start. Connect a trusted non-browser MCP client to http://HOME-ASSISTANT-IP:8794/mcp with the Authorization header set to Bearer followed by a space and your MCP token. Use Streamable HTTP. GET returns 405 by design. Browser Origin headers are rejected.
5. Call list_tablets and list_dashboards with tablet set to Kitchen. Check get_dashboard with an ID from that list. Enable allow_writes and restart only when ready, then reconnect the client.

HTTP carries secrets in clear text. Keep both connections on a trusted private network. Use trusted HTTPS tablet URLs where available and a TLS proxy for encrypted MCP access. Never forward port 8794 to the internet. Clients need network access to this server. Installation alone does not connect cloud assistants. A token grants access to all configured devices. Protect exports and app backups.

## Design a native dashboard

Ask the client to create_dashboard with a unique title, list_dashboards to find its ID, then get_dashboard. Edit the complete native YAML, run check_dashboard, and pass the YAML and original rev to save_dashboard. Read it back to verify. Use a separate Home Assistant connection to discover real entity IDs. Native validation does not guarantee entities exist.

Before editing an existing dashboard, keep an export_dashboard file. The server retains no backups. To undo a successful save, use the returned before.yaml with the latest revision after reviewing intervening edits. import_dashboard creates a copy from an exported file and keeps entity IDs. Shared fleet changes may reach multiple tablets. Check the list before retrying a timed-out creation.

Read-only mode also offers screen_status. Write mode adds screenOn, screenOff, startScreensaver, stopScreensaver and reload.

[Native dashboard guide](https://github.com/jxlarrea/kiosk-satellite/blob/main/docs/native-dashboards.md) · [Remote API](https://github.com/jxlarrea/kiosk-satellite/blob/main/docs/remote-api.md)

Run node --test test.mjs with Node 24 to exercise the HTTP server against a simulated kiosk.

## Plugin management (0.2.0)

Use list_plugins and plugin_status to inspect the master switch and individual plugins. Plugin settings are omitted. With allow_writes enabled, enable_plugin and disable_plugin change a single installed plugin by ID.

Installation runs third-party code on the tablet. Review the package and permissions first. Set trusted_plugin_sha256 in the Home Assistant app options to the independently verified SHA-256 of one approved ZIP and restart. The empty default blocks all installations. Send install_plugin the tablet alias and zip_base64 (standard base64 without whitespace, maximum original size 4 MiB). This invokes Kiosk's trusted local ZIP installer and can replace an existing plugin. Verify the ID and version with list_plugins before enabling it. Clear the hash and restart when finished. Keep both connections private.
