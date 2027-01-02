import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Only a DNS name goes into these templates. Leave scheme, port, paths,
// credentials and Nginx syntax out of the input.
export function render(host, gate = "private") {
  const labels = host?.split(".") ?? [];
  if (labels.length < 2 || host.length > 253 || !/^[a-z]{2,63}$/.test(labels.at(-1)) ||
      labels.some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
    throw new Error("Expected a lowercase DNS name, e.g. node deploy/render.mjs play.example.org");
  }
  function template(path) {
    return readFileSync(new URL(path, import.meta.url), "utf8").replaceAll("@HOST@", host).replaceAll("\r\n", "\n");
  }
  let https = template("nginx/crownfront-https.conf");
  if (gate === "accounts") {
    const directive = '    auth_basic "Crownfront private playtest";';
    if (https.split(directive).length !== 2) throw new Error("Unrecognized HTTPS gate template.");
    https = https.replace(directive, "    auth_basic off;");
  } else if (gate !== "private") throw new Error("Unknown playtest access mode.");
  return {
    "crownfront-http.conf": template("nginx/crownfront-http.conf"),
    "crownfront-https.conf": https,
    "online.env": template("online.env.example"),
    "crownfront.service": template("systemd/crownfront.service"),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const files = render(process.argv.length === 3 ? process.argv[2] : undefined);
    const dir = fileURLToPath(new URL("../dist/deploy/" + process.argv[2] + "/", import.meta.url));
    mkdirSync(dir, { recursive: true });
    for (const [name, contents] of Object.entries(files)) writeFileSync(join(dir, name), contents);
    console.log("Generated Crownfront configuration in " + dir);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
