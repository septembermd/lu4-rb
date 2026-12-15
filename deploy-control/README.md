# LU4 RB Deploy Control MCP

A small, isolated MCP server for starting and checking the existing LU4 RB production workflow.

## Fixed scope

- Repository: `septembermd/lu4-market`
- Workflow: `.github/workflows/deploy-lu4-rb.yml`
- Ref: `main`
- Tools: `deploy_lu4_rb`, `get_deploy_status`

The server does not accept repository, workflow, branch, shell command, or server command arguments. It cannot restart or administer LU4 Market directly. Production deployment remains implemented by the existing self-hosted GitHub Actions workflow.

## GitHub App

Create a GitHub App and install it only on `septembermd/lu4-market`.

Required repository permissions:
- Actions: Read and write
- Metadata: Read-only

No Contents, Administration, Secrets, or Deployments permissions are required.

Configure these environment variables in the MCP host:

- `GITHUB_APP_ID`
- `GITHUB_INSTALLATION_ID`
- `GITHUB_APP_PRIVATE_KEY` (PEM; newlines may be stored as literal `\\n`)
- `MCP_ACCESS_TOKEN` (long random secret used by the MCP client)

Keep all values server-side. Never commit them or expose them in client configuration.

## Deploy on Vercel

1. Import this repository into Vercel.
2. Set the project Root Directory to `deploy-control`.
3. Add the four environment variables above to Production.
4. Deploy. The MCP endpoint is `https://YOUR-PROJECT.vercel.app/api/mcp`.
5. Add that endpoint as a remote MCP server in ChatGPT and configure bearer authentication using `MCP_ACCESS_TOKEN`.

## Operational notes

- Each request is authenticated with a constant-time bearer-token comparison.
- GitHub App installation tokens are minted server-side and are never returned to the caller.
- Only the fixed workflow dispatch and latest-run read operations are exposed.
- The GitHub workflow already serializes deployments and performs production health checks.
- A successful dispatch response means GitHub accepted the request, not that production deployment has completed. Always call `get_deploy_status` and verify `status=completed`, `conclusion=success`, then inspect the production checks.
