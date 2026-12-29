/**
 * Programs the end-to-end services run. Each is a Bun script written into the
 * service container, so the fixtures need nothing beyond pinned images.
 */

/**
 * Git over smart HTTP: `git http-backend` behind Bun.serve, as CGI.
 * Requires Basic auth with the canary token, so a release that works proves
 * the credential helper delivered it. `POST /_control/fail-after-receive`
 * makes the next push land and then answer 500, like a dropped connection.
 */
export const GIT_SERVER = `
const expected = "Basic " + btoa("x-access-token:" + process.env.TOKEN);
let failAfterReceive = false;

function splitCgi(bytes) {
  for (let i = 0; i + 3 < bytes.length; i++) {
    if (bytes[i] === 13 && bytes[i + 1] === 10 && bytes[i + 2] === 13 && bytes[i + 3] === 10) {
      return [new TextDecoder().decode(bytes.subarray(0, i)), bytes.subarray(i + 4)];
    }
  }
  return [new TextDecoder().decode(bytes), new Uint8Array()];
}

Bun.serve({
  port: 8080,
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === "/_control/fail-after-receive") {
      failAfterReceive = true;
      return new Response("ok\\n");
    }
    if (req.headers.get("authorization") !== expected) {
      return new Response("authentication required\\n", {
        status: 401,
        headers: { "WWW-Authenticate": 'Basic realm="git"' },
      });
    }
    const body = req.method === "POST" ? new Uint8Array(await req.arrayBuffer()) : new Uint8Array();
    const proc = Bun.spawn(["git", "http-backend"], {
      env: {
        PATH: process.env.PATH,
        GIT_PROJECT_ROOT: "/srv/git",
        GIT_HTTP_EXPORT_ALL: "1",
        REMOTE_USER: "x-access-token",
        REQUEST_METHOD: req.method,
        PATH_INFO: url.pathname,
        QUERY_STRING: url.search.slice(1),
        CONTENT_TYPE: req.headers.get("content-type") ?? "",
        CONTENT_LENGTH: String(body.length),
        HTTP_CONTENT_ENCODING: req.headers.get("content-encoding") ?? "",
        GIT_PROTOCOL: req.headers.get("git-protocol") ?? "",
      },
      stdin: new Blob([body]),
      stdout: "pipe",
      stderr: "inherit",
    });
    const out = new Uint8Array(await new Response(proc.stdout).arrayBuffer());
    await proc.exited;
    if (failAfterReceive && url.pathname.endsWith("/git-receive-pack")) {
      failAfterReceive = false;
      return new Response("injected failure after receive-pack\\n", { status: 500 });
    }
    const [head, payload] = splitCgi(out);
    const headers = new Headers();
    let status = 200;
    for (const line of head.split("\\r\\n")) {
      const colon = line.indexOf(":");
      if (colon < 0) continue;
      const name = line.slice(0, colon).trim();
      const value = line.slice(colon + 1).trim();
      if (name.toLowerCase() === "status") status = Number.parseInt(value, 10);
      else headers.append(name, value);
    }
    return new Response(payload, { status, headers });
  },
});
`;

/**
 * The parts of the GitHub REST API Cattle Drive uses, in memory.
 * Records every request, and `POST /_control/fail` queues a failure:
 * `{ "method": "POST", "path": "^/repos/.+/releases$", "status": 500, "times": 1 }`.
 */
export const GITHUB_SERVER = `
const releases = [];
const requests = [];
const faults = [];
let nextId = 1;

const json = (value, status = 200) => Response.json(value, { status });
const view = (release) => ({
  id: release.id,
  tag_name: release.tag_name,
  name: release.name,
  body: release.body,
  html_url: "https://github.example/" + release.slug + "/releases/tag/" + release.tag_name,
  assets: release.assets.map(({ name, size }) => ({ name, size })),
});
const exists = (resource) =>
  json({ message: "Validation Failed", errors: [{ resource, code: "already_exists" }] }, 422);

Bun.serve({
  port: 8080,
  async fetch(req) {
    const url = new URL(req.url);
    const path = url.pathname;
    if (path === "/_control/requests") return json(requests);
    if (path === "/_control/releases") return json(releases.map(view));
    if (path === "/_control/fail") {
      faults.push(await req.json());
      return json({ ok: true });
    }

    const authorized = req.headers.get("authorization") === "Bearer " + process.env.TOKEN;
    requests.push({ method: req.method, path, query: url.search, authorized });
    if (!authorized) return json({ message: "Bad credentials" }, 401);

    const fault = faults.find(
      (f) => f.times > 0 && f.method === req.method && new RegExp(f.path).test(path),
    );
    if (fault) {
      fault.times--;
      return json({ message: "injected failure" }, fault.status);
    }

    let m = path.match(/^\\/repos\\/([^/]+\\/[^/]+)\\/releases\\/tags\\/(.+)$/);
    if (req.method === "GET" && m) {
      const tag = decodeURIComponent(m[2]);
      const release = releases.find((r) => r.slug === m[1] && r.tag_name === tag);
      return release ? json(view(release)) : json({ message: "Not Found" }, 404);
    }
    m = path.match(/^\\/repos\\/([^/]+\\/[^/]+)\\/releases$/);
    if (req.method === "POST" && m) {
      const body = await req.json();
      if (releases.some((r) => r.slug === m[1] && r.tag_name === body.tag_name)) return exists("Release");
      const release = { id: nextId++, slug: m[1], tag_name: body.tag_name, name: body.name, body: body.body, assets: [] };
      releases.push(release);
      return json(view(release), 201);
    }
    m = path.match(/^\\/uploads\\/repos\\/([^/]+\\/[^/]+)\\/releases\\/(\\d+)\\/assets$/);
    if (req.method === "POST" && m) {
      const release = releases.find((r) => r.slug === m[1] && r.id === Number(m[2]));
      if (!release) return json({ message: "Not Found" }, 404);
      const name = url.searchParams.get("name");
      if (release.assets.some((a) => a.name === name)) return exists("ReleaseAsset");
      const bytes = await req.arrayBuffer();
      release.assets.push({ name, size: bytes.byteLength });
      return json({ name, size: bytes.byteLength }, 201);
    }
    return json({ message: "Not Found" }, 404);
  },
});
`;
