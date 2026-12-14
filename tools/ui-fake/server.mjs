// ui/ 를 가짜 Tauri 층과 함께 띄우는 작은 서버 (ui-jobs 확인용).
//   node tools/ui-fake/server.mjs [port]   → http://127.0.0.1:5193/?ready  (?ready 모델 있음, ?noffmpeg, ?still 받아쓰기 멈춤)
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..", "ui");
const port = Number(process.argv[2] || 5193);
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml" };

createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  try {
    if (url.pathname === "/__fake-tauri.js") {
      res.writeHead(200, { "content-type": TYPES[".js"] });
      return res.end(await readFile(join(here, "fake-tauri.js")));
    }
    const rel = normalize(decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname)).replace(/^[\\/]+/, "");
    if (rel.startsWith("..")) throw new Error("bad path");
    let body = await readFile(join(root, rel));
    if (rel === "index.html") body = body.toString().replace("<head>", '<head>\n<script src="/__fake-tauri.js"></script>');
    res.writeHead(200, { "content-type": TYPES[extname(rel)] || "application/octet-stream", "cache-control": "no-store" });
    res.end(body);
  } catch {
    res.writeHead(404).end("not found");
  }
}).listen(port, "127.0.0.1", () => console.log(`ui-fake: http://127.0.0.1:${port}/`));
