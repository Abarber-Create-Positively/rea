// Serves the app folder on localhost so the practice mode can be opened in any
// browser without installing the extension:  node test/serve.mjs  ->  http://localhost:4173/inbox.html?demo=1
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
};

export function serve(root, port = 0) {
  const base = resolve(root);
  const server = createServer((req, res) => {
    const path = normalize(
      decodeURIComponent(new URL(req.url, "http://x").pathname),
    );
    const file = join(base, path === "/" ? "inbox.html" : path);
    if (!file.startsWith(base) || !existsSync(file) || !statSync(file).isFile())
      return void res.writeHead(404).end("Not found");
    res.writeHead(200, {
      "Content-Type": TYPES[extname(file)] ?? "application/octet-stream",
      "Cache-Control": "no-store",
    });
    createReadStream(file).pipe(res);
  });
  return new Promise((ok) =>
    server.listen(port, "127.0.0.1", () =>
      ok({ server, url: `http://localhost:${server.address().port}` }),
    ),
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { url } = await serve(
    fileURLToPath(new URL("../extension", import.meta.url)),
    Number(process.env.PORT ?? 4173),
  );
  console.log(`Plover practice mode: ${url}/inbox.html?demo=1`);
}
