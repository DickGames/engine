# Browser decoder

The player consumes the decode entry of @msgpack/msgpack 3.1.3 under the adjacent ISC license. This is browser code. Game authors can build WASM games without installing JavaScript packages. To refresh the checked-in artifact after updating the SDK tooling lock, from tools/mauri run

```sh
../node_modules/.bin/esbuild ../node_modules/@msgpack/msgpack/dist.esm/decode.mjs --bundle --platform=browser --format=esm --minify --banner:js='// @msgpack/msgpack 3.1.3, ISC, see LICENSE.' --outfile=../../web/vendor/msgpack/decode.mjs
```
