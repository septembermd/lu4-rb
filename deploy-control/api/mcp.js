import crypto from "node:crypto";
import { timingSafeEqual } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";

const OWNER = "septembermd";
const REPO = "lu4-market";
const WORKFLOW = "deploy-lu4-rb.yml";
const BRANCH = "main";
const API = "https://api.github.com";

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing server configuration: ${name}`);
  return value;
}

function constantTimeEqual(a, b) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function appJwt() {
  const appId = required("GITHUB_APP_ID");
  const privateKey = required("GITHUB_APP_PRIVATE_KEY").replace(/\\n/g, "\n");
  const now = Math.floor(Date.now() / 1000);
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const unsigned = `${encode({ alg: "RS256", typ: "JWT" })}.${encode({ iat: now - 30, exp: now + 540, iss: appId })}`;
  const signature = crypto.sign("RSA-SHA256", Buffer.from(unsigned), privateKey).toString("base64url");
  return `${unsigned}.${signature}`;
}

async function github(path, options = {}) {
  const jwt = appJwt();
  const installationId = required("GITHUB_INSTALLATION_ID");
  const tokenResponse = await fetch(`${API}/app/installations/${installationId}/access_tokens`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${jwt}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28"
    }
  });
  if (!tokenResponse.ok) throw new Error(`GitHub App token exchange failed (${tokenResponse.status})`);
  const { token } = await tokenResponse.json();

  const response = await fetch(`${API}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "Content-Type": "application/json",
      ...options.headers
    }
  });
  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`GitHub API request failed (${response.status}): ${detail.slice(0, 500)}`);
  }
  if (response.status === 204) return null;
  return response.json();
}

async function dispatch() {
  const dispatchedAt = new Date().toISOString();
  await github(`/repos/${OWNER}/${REPO}/actions/workflows/${WORKFLOW}/dispatches`, {
    method: "POST",
    body: JSON.stringify({ ref: BRANCH })
  });
  return {
    accepted: true,
    repository: `${OWNER}/${REPO}`,
    workflow: WORKFLOW,
    ref: BRANCH,
    dispatchedAt,
    note: "GitHub accepted the workflow_dispatch request. Use get_deploy_status to follow the run."
  };
}

async function status() {
  const result = await github(`/repos/${OWNER}/${REPO}/actions/workflows/${WORKFLOW}/runs?branch=${BRANCH}&per_page=1`);
  const run = result.workflow_runs?.[0];
  if (!run) return { found: false, message: "No deployment runs found." };
  return {
    found: true,
    id: run.id,
    name: run.name,
    status: run.status,
    conclusion: run.conclusion,
    event: run.event,
    branch: run.head_branch,
    commit: run.head_sha,
    createdAt: run.created_at,
    updatedAt: run.updated_at,
    htmlUrl: run.html_url
  };
}

function createServer() {
  const server = new McpServer({ name: "lu4-rb-deploy-control", version: "1.0.0" });

  server.tool(
    "deploy_lu4_rb",
    "Start the fixed LU4 RB production deployment from main. This can only dispatch the approved deploy-lu4-rb.yml workflow in septembermd/lu4-market; it cannot execute arbitrary commands.",
    {},
    async () => {
      try {
        const result = await dispatch();
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: error.message }] };
      }
    }
  );

  server.tool(
    "get_deploy_status",
    "Read the latest LU4 RB production deployment status and GitHub Actions run link.",
    {},
    async () => {
      try {
        const result = await status();
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: error.message }] };
      }
    }
  );

  return server;
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }

  const expected = required("MCP_ACCESS_TOKEN");
  const authorization = req.headers.authorization || "";
  const supplied = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  if (!supplied || !constantTimeEqual(supplied, expected)) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  const server = createServer();
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true
  });

  res.on("close", () => {
    void transport.close();
    void server.close();
  });

  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (error) {
    if (!res.headersSent) res.status(500).json({ error: "MCP request failed" });
  }
}
