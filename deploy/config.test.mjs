import assert from "node:assert/strict";
import { parseEnv } from "node:util";
import { test } from "node:test";
import { Online, onlineLimits } from "../dist/server/online.js";
import { render } from "./render.mjs";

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
