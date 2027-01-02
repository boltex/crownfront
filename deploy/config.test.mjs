import assert from "node:assert/strict";
import { parseEnv } from "node:util";
import { test } from "node:test";
import { Online, onlineLimits } from "../dist/server/online.js";
import { requireProductionAccounts } from "../dist/server/production.js";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { render } from "./render.mjs";

test("bootstrap is explicit and a production service without account flags fails closed", () => {
  const env = parseEnv(render("play.example.org")["online.env"]);
  const online = { online: true };
  requireProductionAccounts(online, env);
  requireProductionAccounts(online, {});
  assert.throws(() => requireProductionAccounts(online, { NODE_ENV: "production" }), /--accounts/);
  assert.throws(() => requireProductionAccounts(online, { CROWNFRONT_ACCESS: "typo" }), /ACCESS/);
  for (const flags of [{}, online, { accounts: true }]) {
    assert.throws(() => requireProductionAccounts(flags, { CROWNFRONT_ACCESS: "accounts" }), /--accounts/);
  }
  requireProductionAccounts({ online: true, accounts: true }, { ...env, CROWNFRONT_ACCESS: "accounts" });
});

test("the real production entry point refuses anonymous play, open signup and invalid databases", t => {
  const dir = mkdtempSync(join(tmpdir(), "crownfront-production-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = join(dir, "accounts.sqlite");
  function refuses(args, error, registration = "invite") {
    const child = spawnSync(process.execPath, ["dist/server/main.js", "--online", ...args], {
      env: { ...process.env, NODE_ENV: "production", CROWNFRONT_ACCESS: "accounts", PORT: "0",
        CROWNFRONT_ORIGIN: "https://play.example.org", CROWNFRONT_REGISTRATION: registration, CROWNFRONT_DB: db },
      encoding: "utf8", timeout: 5000,
    });
    assert.equal(child.status, 1, child.stderr);
    assert.match(child.stderr, error);
    assert.doesNotMatch(child.stdout, /awaiting a local HTTPS proxy/);
  }
  refuses([], /--accounts/);
  refuses(["--accounts"], /invitations or closed/, "open");
  refuses(["--accounts"], /existing absolute database/);
  writeFileSync(db, "damaged file");
  refuses(["--accounts"], /not a database|incompatible/);
});

test("one DNS name configures both Nginx sites and the game's online policy", () => {
  const host = "alpha-2.play.example.org";
  const files = render(host);
  const env = parseEnv(files["online.env"]);
  const online = Online.fromEnv(env);
  assert.equal(online.origin, "https://" + host);
  assert.equal(online.limits.spectators, onlineLimits.spectators);
  for (const file of Object.values(files)) assert.doesNotMatch(file, /@HOST@|\r/);
  const http = files["crownfront-http.conf"];
  const https = files["crownfront-https.conf"];
  for (const config of [http, https]) assert.ok(config.includes("server_name " + host + ";"));
  assert.ok(http.includes("https://" + host + "$request_uri"));
  assert.doesNotMatch(http, /ssl_certificate|proxy_pass|auth_basic/);
  assert.ok(https.includes("proxy_pass http://127.0.0.1:" + env.PORT + ";"));
  const timeout = Number(https.match(/proxy_read_timeout (\d+)s;/)?.[1]);
  assert.ok(timeout * 1000 > 2 * onlineLimits.heartbeatMs);
  assert.match(files["crownfront.service"], /^ExecStart=\/usr\/bin\/node dist\/server\/main.js --online$/m);
});

test("deployment refuses untrusted template syntax, ambiguous hosts and URLs", () => {
  for (const host of [undefined, "localhost", "127.0.0.1", "https://a.org", "a.org:443", "a.org/",
    "*.example.org", "example.org; include foo", "a.org\n", "-test.example.org", "a..example.org"]) {
    assert.throws(() => render(host), /DNS name/);
  }
});

test("the alpha gate covers the proxy and strips login credentials", () => {
  const https = render("alpha.example.org")["crownfront-https.conf"];
  assert.match(https, /auth_basic_user_file \/etc\/nginx\/crownfront.htpasswd;/);
  assert.doesNotMatch(https, /auth_basic off/);
  assert.match(https, /proxy_set_header Authorization "";/);
  assert.match(https, /proxy_set_header Cookie \$crownfront_cookie;/);
  assert.match(https, /map \$http_cookie \$crownfront_cookie/);
  assert.match(https, /__Host-crownfront=\$cf_session/);
  assert.doesNotMatch(https, /proxy_set_header Cookie \$http_cookie/);
  assert.match(https, /proxy_set_header Origin \$http_origin;/);
  assert.match(https, /proxy_set_header X-Real-IP \$remote_addr;/);
  assert.match(https, /proxy_set_header X-Forwarded-Proto https;/);
  assert.match(https, /proxy_set_header Upgrade \$http_upgrade;/);
  assert.doesNotMatch(https, /log_format [^;]*\$(?:request\b|uri|request_uri|http_authorization)/);
});

test("opening changes just Basic Auth and keeps the fallback file and proxy safeguards", () => {
  const host = "play.example.org";
  const gated = render(host);
  const open = render(host, "accounts");
  const site = "crownfront-https.conf";
  assert.match(open[site], /^    auth_basic off;$/m);
  assert.deepEqual(open, { ...gated,
    [site]: gated[site].replace('auth_basic "Crownfront private playtest";', "auth_basic off;") });
  assert.throws(() => render(host, "unknown"), /access mode/);
});
