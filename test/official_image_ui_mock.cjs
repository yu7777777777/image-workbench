// Local-only UI round-trip: React DOM -> in-process ASGI -> fixed fake HTTPS transport.
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const { createRequire, Module } = require("node:module");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const web = createRequire(path.join(root, "web/package.json"));
const playground = createRequire(path.join(root, "playground/package.json"));
const { JSDOM } = playground("jsdom");
const dom = new JSDOM("<div id='root'></div>", { url: "http://127.0.0.1:3000/image/" });
global.window = dom.window;
global.document = dom.window.document;
global.FormData = dom.window.FormData;
global.IS_REACT_ACT_ENVIRONMENT = true;

const calls = [];
global.fetch = async (url, options) => {
  assert.match(url, /^\/api\/official-images\/(capability|generations)$/);
  assert.equal(options.redirect, "error");
  const headers = Object.fromEntries(new Headers(options.headers));
  assert.equal(headers.authorization, "Bearer sess-fixture-browser-not-live");
  const method = options.method ?? "GET";
  if (method === "POST") headers.origin = "http://127.0.0.1:3000";
  const child = spawnSync(process.env.PYTHON || "python", ["-B", "-m", "test.test_official_images_demo", "--ui-fixture"], {
    cwd: root,
    input: JSON.stringify({ method, url, headers, body: options.body }),
    encoding: "utf8",
    env: { ...process.env, CHATGPT2API_AUTH_KEY: "fixture-site-bootstrap-not-live" },
  });
  assert.equal(child.status, 0, child.stderr);
  const result = JSON.parse(child.stdout.trim().split("\n").at(-1));
  calls.push({ method, url, status: result.status });
  return new Response(Buffer.from(result.body, "base64"), { status: result.status, headers: { "Content-Type": result.type } });
};

async function suite() {
  const ts = web("typescript");
  const { act, createElement } = web("react");
  const { createRoot } = web("react-dom/client");
  const file = path.join(root, "web/src/app/image/official-image-demo.tsx");
  const source = ts.transpileModule(fs.readFileSync(file, "utf8"), {
    fileName: file,
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const componentModule = new Module(file);
  componentModule.filename = file;
  componentModule.paths = Module._nodeModulePaths(path.dirname(file));
  componentModule._compile(source.outputText, file);
  const rootNode = document.getElementById("root");
  const mounted = createRoot(rootNode);
  await act(async () => mounted.render(createElement(componentModule.exports.default, { sessionKey: "sess-fixture-browser-not-live" })));
  const form = document.querySelector("form");
  assert.ok(form, "enabled demo should render a form");
  assert.equal(document.querySelectorAll("input[type=password]").length, 0);
  assert.equal(calls.length, 1, "do not generate before explicit submission");
  form.querySelector("textarea").value = "A blue cube on a white table.";
  await act(async () => form.dispatchEvent(new window.Event("submit", { cancelable: true, bubbles: true })));
  assert.equal(document.querySelector("img")?.alt, "官方生图结果");
  assert.equal(document.querySelector("a[download]")?.download, "official-image-demo.png");
  assert.ok(!rootNode.innerHTML.includes("sess-fixture-browser-not-live"));
  assert.deepEqual(calls, [
    { method: "GET", url: "/api/official-images/capability", status: 200 },
    { method: "POST", url: "/api/official-images/generations", status: 200 },
  ]);
  await act(async () => mounted.unmount());
  dom.window.close();
  console.log("PASS: admin demo UI, same-origin credential boundary, in-process image response");
}
suite().catch((error) => {
  dom.window.close();
  console.error(error);
  process.exitCode = 1;
});
