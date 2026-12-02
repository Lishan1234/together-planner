# CloudBase SDK browser vendor source

This browser IIFE bundles the official npm package `@cloudbase/js-sdk@3.0.1` and exposes `window.cloudbase`. Build tool: `esbuild@0.28.2`. All resolved versions and tarball integrity values are pinned in `package-lock.json`.

The official documented CDN URL `https://static.cloudbase.net/cloudbase-js-sdk/3.0.1/cloudbase.full.js` returned HTTP 404 when checked on 2026-11-04. This same-origin bundle avoids that missing file. The CDN 3.0.0 build was not substituted because its auth API differs.

Primary sources:
- https://registry.npmjs.org/@cloudbase%2fjs-sdk/3.0.1
- https://registry.npmjs.org/@cloudbase/js-sdk/-/js-sdk-3.0.1.tgz
- https://docs.cloudbase.net/api-reference/webv3/initialization
- https://docs.cloudbase.net/api-reference/webv3/authentication

Rebuild from this directory with `npm ci --ignore-scripts --no-audit --no-fund`, then `node build.mjs`. No package install hooks are executed. Run `node verify-sdk.cjs` to verify the resulting parent bundle. The verification uses a Node VM with empty in-memory storage and disabled network; it checks the export and method shapes without logging in or accessing user data.

Only `../cloudbase-3.0.1.js` and `../THIRD_PARTY_LICENSES.txt` need to be deployed. Do not deploy `source/` or `node_modules/`.

The third-party notices preserve all license and notice files in the included runtime packages. `@cloudbase/database@0.11.0` declares ISC in its published package metadata but includes no copyright/license notice; the ISC reference permission/disclaimer is included with that limitation stated. No copyright holder has been invented.
