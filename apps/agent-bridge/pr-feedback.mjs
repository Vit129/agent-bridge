import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { runCommand } from "../../plugins/agy/scripts/lib/process.mjs";

export const MAX_LOG_LINES = 60;
const MAX_GRAPHQL_PAGES = 10;
const MAX_LOG_FETCHES = 10;
const GH_MAX_BUFFER = 10 * 1024 * 1024;

const FAILED_CHECK_STATES = new Set([
  "FAILURE",
  "FAILED",
  "CANCELLED",
  "CANCELED",
  "TIMED_OUT",
  "ACTION_REQUIRED",
  "STARTUP_FAILURE",
  "ERROR",
  "STALE"
]);

const REVIEW_THREADS_QUERY = `query($owner:String!, $name:String!, $number:Int!, $cursor:String) {
  repository(owner:$owner, name:$name) {
    pullRequest(number:$number) {
      reviewThreads(first:50, after:$cursor) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id
          isResolved
          isOutdated
          path
          line
          originalLine
          comments(first:20) {
            nodes {
              author { login }
              body
              diffHunk
            }
          }
        }
      }
    }
  }
}`;

export class PrFeedbackError extends Error {
  constructor(exitCode, message) {
    super(message);
    this.name = "PrFeedbackError";
    this.exitCode = exitCode;
  }
}

export function defaultRunner(command, args, options = {}) {
  return runCommand(command, args, { maxBuffer: GH_MAX_BUFFER, ...options });
}

export function tailLines(text, maxLines = MAX_LOG_LINES) {
  const normalized = String(text ?? "").replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  while (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  if (lines.length === 0) return "";
  return lines.slice(-maxLines).join("\n");
}

export function parsePrUrl(url) {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    const parts = parsed.pathname.split("/").filter(Boolean);
    if (parts.length < 4 || parts[2] !== "pull") return null;
    return {
      host: parsed.hostname,
      owner: parts[0],
      name: parts[1]
    };
  } catch {
    return null;
  }
}

export function extractActionsRunInfo(detailsUrl) {
  if (!detailsUrl) return null;
  const match = String(detailsUrl).match(/\/actions\/runs\/(\d+)(?:\/job\/(\d+))?/);
  if (!match) return null;
  return {
    runId: match[1],
    jobId: match[2] ?? null
  };
}

function isAuthErrorText(text) {
  return /not logged into|authentication|auth login|gh_token|http 401|bad credentials|to get started with github cli/i.test(
    String(text ?? "")
  );
}

function isNoPrText(text) {
  return /no pull requests found|no open pull requests|could not find any pull requests|no pr found/i.test(
    String(text ?? "")
  );
}

function isMissingBinary(result) {
  return result?.error?.code === "ENOENT";
}

function parseJsonOrNull(text) {
  try {
    return JSON.parse(String(text ?? ""));
  } catch {
    return null;
  }
}

function isFailedCheck(check) {
  const bucket = String(check?.bucket ?? "").toLowerCase();
  if (bucket === "fail" || bucket === "cancel") return true;
  const state = String(check?.conclusion ?? check?.state ?? "").toUpperCase();
  return FAILED_CHECK_STATES.has(state);
}

function resolveLocalHead(cwd, run) {
  const gitRes = run("git", ["rev-parse", "HEAD"], { cwd });
  if (isMissingBinary(gitRes)) {
    throw new PrFeedbackError(1, "git is not installed. Install Git and retry.");
  }
  if (gitRes.error) {
    throw new PrFeedbackError(1, gitRes.error.message);
  }
  if (gitRes.status !== 0) {
    const detail = gitRes.stderr?.trim() || "Not inside a Git repository.";
    throw new PrFeedbackError(1, detail);
  }
  return String(gitRes.stdout ?? "").trim();
}

function fetchOpenPr(cwd, run) {
  const viewRes = run(
    "gh",
    ["pr", "view", "--json", "number,url,headRefOid,headRefName,state"],
    { cwd }
  );
  if (isMissingBinary(viewRes)) {
    throw new PrFeedbackError(3, "gh CLI not found. Install GitHub CLI and run 'gh auth login'.");
  }
  if (viewRes.error) {
    throw new PrFeedbackError(3, `Failed to execute gh: ${viewRes.error.message}`);
  }
  if (viewRes.status !== 0) {
    const detail = `${viewRes.stderr ?? ""}\n${viewRes.stdout ?? ""}`.trim();
    if (isAuthErrorText(detail)) {
      throw new PrFeedbackError(3, "GitHub CLI is not authenticated. Run 'gh auth login' and retry.");
    }
    if (isNoPrText(detail)) {
      throw new PrFeedbackError(2, "No open PR found for the current branch.");
    }
    const authRes = run("gh", ["auth", "status"], { cwd });
    if (isMissingBinary(authRes) || authRes.error || authRes.status !== 0) {
      throw new PrFeedbackError(3, "GitHub CLI is missing or unauthenticated. Run 'gh auth login' and retry.");
    }
    throw new PrFeedbackError(2, detail || "No open PR found for the current branch.");
  }

  const parsed = parseJsonOrNull(viewRes.stdout);
  if (!parsed || typeof parsed.number !== "number" || !parsed.url || !parsed.headRefOid) {
    throw new PrFeedbackError(1, "Unexpected response from 'gh pr view'.");
  }
  if (parsed.state && String(parsed.state).toUpperCase() !== "OPEN") {
    throw new PrFeedbackError(2, `PR #${parsed.number} is ${String(parsed.state).toLowerCase()}, not open.`);
  }
  return parsed;
}

function fetchFailedLogTail(runId, jobId, cwd, run, cache) {
  const key = jobId ? `${runId}:${jobId}` : runId;
  if (cache.has(key)) return cache.get(key);
  if (cache.size >= MAX_LOG_FETCHES) return null;

  const args = jobId
    ? ["run", "view", runId, "--job", jobId, "--log-failed"]
    : ["run", "view", runId, "--log-failed"];
  let res = run("gh", args, { cwd });
  if (jobId && (res.status !== 0 || !String(res.stdout ?? "").trim())) {
    res = run("gh", ["run", "view", runId, "--log-failed"], { cwd });
  }
  const tail = res.status === 0 ? tailLines(res.stdout, MAX_LOG_LINES) : "";
  const value = tail || null;
  cache.set(key, value);
  return value;
}

function collectFailedChecks(pr, cwd, run) {
  const checksRes = run(
    "gh",
    ["pr", "checks", String(pr.number), "--json", "name,state,bucket,link,workflow"],
    { cwd }
  );
  if (isMissingBinary(checksRes)) {
    throw new PrFeedbackError(3, "gh CLI not found. Install GitHub CLI and run 'gh auth login'.");
  }
  const checks = parseJsonOrNull(checksRes.stdout);
  if (!Array.isArray(checks)) {
    const detail = `${checksRes.stderr ?? ""}\n${checksRes.stdout ?? ""}`.trim();
    if (isAuthErrorText(detail)) {
      throw new PrFeedbackError(3, "GitHub CLI is not authenticated. Run 'gh auth login' and retry.");
    }
    if (checksRes.status !== 0) {
      throw new PrFeedbackError(1, detail || "Failed to inspect PR checks.");
    }
    return [];
  }

  const logCache = new Map();
  return checks.filter(isFailedCheck).map((check) => {
    const detailsUrl = check.link || check.detailsUrl || null;
    const actions = extractActionsRunInfo(detailsUrl);
    const logTail = actions ? fetchFailedLogTail(actions.runId, actions.jobId, cwd, run, logCache) : null;
    return {
      name: String(check.name ?? "check"),
      conclusion: String(check.conclusion ?? check.state ?? check.bucket ?? "FAILURE"),
      detailsUrl,
      logTail
    };
  });
}

function formatThreadBody(comments) {
  if (!Array.isArray(comments) || comments.length === 0) return "";
  if (comments.length === 1) return String(comments[0]?.body ?? "").trim();
  return comments
    .map((comment, index) => {
      const body = String(comment?.body ?? "").trim();
      if (index === 0) return body;
      const author = comment?.author?.login ?? "unknown";
      return `@${author}: ${body}`;
    })
    .filter(Boolean)
    .join("\n\n");
}

function resolveRepoSlug(pr, cwd, run) {
  const fromUrl = parsePrUrl(pr.url);
  if (fromUrl) return fromUrl;
  const repoRes = run("gh", ["repo", "view", "--json", "nameWithOwner,url"], { cwd });
  if (repoRes.status === 0) {
    const parsed = parseJsonOrNull(repoRes.stdout);
    const [owner, name] = String(parsed?.nameWithOwner ?? "").split("/");
    if (owner && name) {
      let host = "github.com";
      try {
        if (parsed?.url) host = new URL(parsed.url).hostname;
      } catch {
        host = "github.com";
      }
      return { host, owner, name };
    }
  }
  return null;
}

function collectUnresolvedThreads(pr, cwd, run) {
  const repo = resolveRepoSlug(pr, cwd, run);
  if (!repo) return [];

  const threads = [];
  let cursor = null;
  for (let page = 0; page < MAX_GRAPHQL_PAGES; page += 1) {
    const args = ["api", "graphql"];
    if (repo.host && repo.host !== "github.com") {
      args.push("--hostname", repo.host);
    }
    args.push(
      "-f",
      `query=${REVIEW_THREADS_QUERY}`,
      "-f",
      `owner=${repo.owner}`,
      "-f",
      `name=${repo.name}`,
      "-F",
      `number=${pr.number}`
    );
    if (cursor) {
      args.push("-f", `cursor=${cursor}`);
    }

    const res = run("gh", args, { cwd });
    if (isMissingBinary(res)) {
      throw new PrFeedbackError(3, "gh CLI not found. Install GitHub CLI and run 'gh auth login'.");
    }
    if (res.status !== 0) {
      const detail = `${res.stderr ?? ""}\n${res.stdout ?? ""}`.trim();
      if (isAuthErrorText(detail)) {
        throw new PrFeedbackError(3, "GitHub CLI is not authenticated. Run 'gh auth login' and retry.");
      }
      throw new PrFeedbackError(1, detail || "Failed to fetch PR review threads.");
    }

    const payload = parseJsonOrNull(res.stdout);
    const connection = payload?.data?.repository?.pullRequest?.reviewThreads;
    if (!connection || !Array.isArray(connection.nodes)) break;

    for (const node of connection.nodes) {
      if (node?.isResolved !== false) continue;
      const comments = node?.comments?.nodes ?? [];
      threads.push({
        path: String(node.path ?? ""),
        line: node.line ?? node.originalLine ?? null,
        isOutdated: Boolean(node.isOutdated),
        author: String(comments[0]?.author?.login ?? "unknown"),
        body: formatThreadBody(comments),
        diffHunk: comments.find((comment) => comment?.diffHunk)?.diffHunk ?? null
      });
    }

    if (!connection.pageInfo?.hasNextPage) break;
    const nextCursor = connection.pageInfo?.endCursor;
    if (!nextCursor || nextCursor === cursor) break;
    cursor = nextCursor;
  }

  return threads;
}

export function buildPrompt({ pr, localHead, stale, failedChecks, threads }) {
  if (failedChecks.length === 0 && threads.length === 0) {
    return `PR #${pr.number} (${pr.url}): No failing checks and no unresolved review threads. Nothing to do.`;
  }

  const parts = [`PR #${pr.number} (${pr.url})`];
  if (stale) {
    parts.push(
      `> Warning: PR head (${String(pr.headSha).slice(0, 8)}) differs from local HEAD (${String(localHead).slice(0, 8)}).`
    );
  }

  if (failedChecks.length > 0 && threads.length > 0) {
    parts.push("Fix these failing checks and address these review comments:");
  } else if (failedChecks.length > 0) {
    parts.push("Fix these failing checks:");
  } else {
    parts.push("Address these review comments:");
  }

  if (failedChecks.length > 0) {
    parts.push("## Failing Checks");
    for (const check of failedChecks) {
      const lines = [`### ${check.name} (${check.conclusion})`];
      if (check.detailsUrl) {
        lines.push(`Details: ${check.detailsUrl}`);
      }
      if (check.logTail) {
        lines.push("```", check.logTail, "```");
      }
      parts.push(lines.join("\n"));
    }
  }

  if (threads.length > 0) {
    parts.push("## Unresolved Review Comments");
    for (const thread of threads) {
      const location = thread.line != null ? `${thread.path}:${thread.line}` : thread.path;
      const outdatedTag = thread.isOutdated ? " (outdated)" : "";
      const lines = [`### ${location}${outdatedTag} — @${thread.author}`];
      if (thread.diffHunk) {
        lines.push("```diff", thread.diffHunk, "```");
      }
      if (thread.body) {
        lines.push(thread.body);
      }
      parts.push(lines.join("\n"));
    }
  }

  return parts.join("\n\n");
}

export function collectPrFeedback({ cwd = process.cwd(), run = defaultRunner } = {}) {
  const resolvedCwd = path.resolve(cwd);
  let stat;
  try {
    stat = fs.statSync(resolvedCwd);
  } catch {
    throw new PrFeedbackError(1, `Directory does not exist: ${resolvedCwd}`);
  }
  if (!stat.isDirectory()) {
    throw new PrFeedbackError(1, `Not a directory: ${resolvedCwd}`);
  }

  const localHead = resolveLocalHead(resolvedCwd, run);
  const prRaw = fetchOpenPr(resolvedCwd, run);
  const pr = {
    number: prRaw.number,
    url: prRaw.url,
    headSha: prRaw.headRefOid,
    headRefName: prRaw.headRefName ?? ""
  };
  const stale = pr.headSha !== localHead;
  const failedChecks = collectFailedChecks(pr, resolvedCwd, run);
  const threads = collectUnresolvedThreads(pr, resolvedCwd, run);
  const prompt = buildPrompt({ pr, localHead, stale, failedChecks, threads });

  return {
    pr,
    localHead,
    stale,
    failedChecks,
    threads,
    prompt
  };
}
