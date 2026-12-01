// Build-only evidence. Does not modify application modules or emitted chunks.
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

export function workerModuleProvenancePlugin(root=process.cwd()) {
  const output=resolve(root,"dist/server");
  return {
    name:"vyndi-worker-module-provenance",
    apply:"build",
    enforce:"post",
    async writeBundle(options,bundle) {
      if(!options.dir || resolve(options.dir)!==output) return;
      const chunks={};
      for(const [file,item] of Object.entries(bundle)) {
        if(item.type!=="chunk") continue;
        const bytes=await readFile(join(output,file));
        chunks[file]={
          sha256:createHash("sha256").update(bytes).digest("hex"),
          modules:Object.keys(item.modules).sort(),
        };
      }
      await writeFile(resolve(root,"dist/worker-module-provenance.json"),JSON.stringify({
        version:1,sourceSha:process.env.GITHUB_SHA??null,chunks,
      })+"\n");
    },
  };
}
