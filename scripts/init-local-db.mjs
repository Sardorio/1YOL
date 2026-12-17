import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
const cli=fileURLToPath(new URL('../node_modules/wrangler/bin/wrangler.js',import.meta.url));
for(const schema of ['schema.sql','schema_growth.sql']) {
 const r=spawnSync(process.execPath,[cli,'d1','execute','DB','--local','--config','wrangler.dev.jsonc','--file',schema],{cwd:root,stdio:'inherit'});
 if(r.error||r.status!==0) process.exit(r.status||1);
}
