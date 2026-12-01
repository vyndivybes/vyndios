import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { chromium } from "playwright";
import { denyCameraPermission } from "../src/lib/camera-permission-policy.mjs";

// Synthetic browser fixture only. No hardware, production URL or credentials.
const server = createServer(async (req, res) => {
  const page = req.url === "/child" ? '<!doctype html><title>Child fixture</title>' : '<!doctype html><title>Camera policy fixture</title><iframe src="/child" allow="camera *"></iframe>';
  const base = new Response(page, { headers: { "content-type": "text/html", "Permissions-Policy": "camera=(self), microphone=(self)" } });
  const response = req.url === "/control" ? base : denyCameraPermission(base);
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(await response.text());
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
let browser;
try {
  const address = server.address();
  const origin = "http://127.0.0.1:" + address.port;
  browser = await chromium.launch({ args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] });
  const context = await browser.newContext({ permissions: ["camera"] });
  const page = await context.newPage();
  await page.goto(origin + "/control");
  // Positive control: fake camera acquisition actually works in this fixture.
  const control = await page.evaluate(async () => {
    const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
    const count = stream.getVideoTracks().length;
    stream.getTracks().forEach(track => track.stop());
    return count;
  });
  assert.ok(control > 0);
  const response = await page.goto(origin + "/");
  assert.equal(response.headers()["permissions-policy"], "microphone=(self), camera=()");
  for (const frame of page.frames()) {
    const result = await frame.evaluate(async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        stream.getTracks().forEach(track => track.stop());
        return "UNEXPECTED_CAPTURE";
      } catch (error) { return error.name; }
    });
    assert.equal(result, "NotAllowedError");
  }
  assert.equal(page.frames().length, 2);
  console.log("VYNDI_CAMERA_POLICY_BROWSER_PASS: synthetic camera denied in document and iframe despite granted browser permission");
} finally {
  await browser?.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
