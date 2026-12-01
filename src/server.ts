import { createServerEntry } from "@tanstack/react-start/server-entry";
import { createStartHandler, defaultStreamHandler, defineHandlerCallback } from "@tanstack/react-start/server";
import { timeStage, traceRequest } from "./lib/request-timing.server";

const fetch = createStartHandler(defineHandlerCallback((ctx) =>
  timeStage("ssr", async () => defaultStreamHandler(ctx)),
));

export default createServerEntry({
  fetch: (request, options) => traceRequest(request, async () => {
    const response = await fetch(request, options);
    // Deny browser camera access throughout VYNDI OS, including embedded contexts.
    const secured = new Response(response.body, response);
    const existing = secured.headers.get("Permissions-Policy") ?? "";
    const directives = existing.split(",").map((value) => value.trim()).filter((value) => value && !/^camera\s*=/i.test(value));
    secured.headers.set("Permissions-Policy", [...directives, "camera=()"].join(", "));
    return secured;
  }),
});
