# Releasing `@trexure/sdk`

The client library in `sdk/` is published to npm as [`@trexure/sdk`](https://www.npmjs.com/package/@trexure/sdk). It is
outside the pnpm workspace and has no dependencies. Publishing is done by hand by an owner of the `trexure` npm
organisation, with 2FA. No npm token belongs in the repo or in CI.

## Before

1. Set the version in `sdk/package.json`. While it is 0.x, raise the middle number for a breaking change and the last one for
   anything else. A published version can never be reused.
2. `pnpm install` at the repo root (TypeScript and vitest come from there).
3. `pnpm sdk:check`, on the oldest supported Node (18) and a current one. It builds and packs the library, checks the packed
   files for internal names, issue numbers and secrets, installs the package in an empty project, compiles the README's
   examples and runs one against a mock server.
4. Merge the version change, and publish from an up-to-date, clean `develop`.

Everything in `sdk/README.md` and every comment in `sdk/trexure.ts` is public: no issue numbers and no internal names. Links must
be full URLs to the public repo, because relative ones do not work on npm.

## Publish

```sh
cd sdk
npm whoami               # an owner of the trexure organisation
npm publish --dry-run    # tests, runs the pack check, and lists 5 files
npm publish              # asks for 2FA
```

`prepublishOnly` runs the tests and the pack check first, which also builds the library; if either fails, nothing is
published. `npm pack` alone does not build.

## After

1. Open the [package page](https://www.npmjs.com/package/@trexure/sdk) and check the version, README and links.
2. In an empty folder:

   ```sh
   npm init -y && npm pkg set type=module && npm install @trexure/sdk
   ```

   Save the README's receipt example without the `!` marks as `receipt.js`, then run it with a testnet API key and the id of a settled payment:

   ```sh
   TREXURE_API_KEY=... PAYMENT_ID=... node receipt.js
   ```

3. Tag the commit `sdk-v<version>`.

If a version is broken, publish a fixed one and run `npm deprecate @trexure/sdk@<version> "<reason>"`. Do not unpublish.
