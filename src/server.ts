import { createServerEntry } from "@tanstack/react-start/server-entry";
import { createStartHandler, defaultStreamHandler, defineHandlerCallback } from "@tanstack/react-start/server";
import { timeStage, traceRequest } from "./lib/request-timing.server";
import { denyCameraPermission } from "./lib/camera-permission-policy.mjs";

const fetch = createStartHandler(defineHandlerCallback((ctx) =>
  timeStage("ssr", async () => defaultStreamHandler(ctx)),
));

export default createServerEntry({
  fetch: (request, options) => traceRequest(request, async () => {
    const response = await fetch(request, options);
    return denyCameraPermission(response);
  }),
});
