# Next.js security upgrade 16.4.2 → 16.4.6: walkthrough and verification

**Date:** 2026-12-12 · **Branch:** `fix/next-security-upgrade` (from `development` @ `6907df3`) · **Data:** synthetic only · **Machine:** macOS, Node 22

**Trigger:** found while building F2/F3 and recorded in that branch's §9. The pinned Next.js **16.4.2** carries **seven open advisories**, and the warning is not only noise: **`next build` and `next dev` both exited 1 on their first run of every session** and needed the command repeated.

This is a dependency bump and nothing else. No application code changed. A second, unrelated advisory cluster surfaced on CI while this was in review (`cross-spawn`, reachable through `argon2`); it is pre-existing on `development` and is fixed here too, because it blocks the same gate. See §3.1.

---

## 1. Outcome

| #   | Requirement                                       | Status | Evidence                                                                         |
| --- | ------------------------------------------------- | ------ | -------------------------------------------------------------------------------- |
| 1   | Every advisory against the pinned version cleared | ✅     | npm advisory API returns **nothing** for 16.4.6 (§2)                             |
| 2   | `next build` no longer halts on its first run     | ✅     | clean `.next`, first run: `✓ Compiled successfully in 37.7s`, exit 0             |
| 3   | No regression                                     | ✅     | typecheck, lint, 689 unit tests, e2e green (§4; one load flake, clean on re-run) |
| 4   | The smallest change that achieves 1 and 2         | ✅     | same minor line; 16.4.5 was the minimum, 16.4.6 is its latest patch              |

---

## 2. What was wrong

Seven advisories, all **moderate**, all fixed in **16.4.5**:

| Severity | Advisory                                                                                                    | Vulnerable          | Link                                                                     |
| -------- | ----------------------------------------------------------------------------------------------------------- | ------------------- | ------------------------------------------------------------------------ |
| moderate | Information disclosure across root params when a `use cache` function is called through `unstable_cache()`  | `>=16.3.0 <=16.4.4` | [GHSA-mfr8-8qww-v76h](https://github.com/advisories/GHSA-mfr8-8qww-v76h) |
| moderate | Cache leak across root param values in nested `use cache` functions via delayed inner stream metadata       | `>=16.2.0 <=16.4.4` | [GHSA-vc7v-qv4w-wrv8](https://github.com/advisories/GHSA-vc7v-qv4w-wrv8) |
| moderate | SVG rejection bypass in the image optimization                                                              | `>=16.0.0 <=16.4.4` | [GHSA-7qx7-33qx-rqx2](https://github.com/advisories/GHSA-7qx7-33qx-rqx2) |
| moderate | HttpOnly cookie exposure through an internal response header on Edge runtime routes                         | `>=16.0.0 <=16.4.4` | [GHSA-f3mh-rxg3-f5g2](https://github.com/advisories/GHSA-f3mh-rxg3-f5g2) |
| moderate | Cross-client response injection and disclosure in self-hosted apps forwarding fetched responses             | `>=16.0.0 <=16.4.4` | [GHSA-pc58-hwjq-p385](https://github.com/advisories/GHSA-pc58-hwjq-p385) |
| moderate | Cross-user cache disclosure and poisoning in `use cache` with binary arguments                              | `>=16.0.0 <=16.4.4` | [GHSA-rhh4-g77r-r9qj](https://github.com/advisories/GHSA-rhh4-g77r-r9qj) |
| moderate | Cache poisoning of shared fallback shells in Cache Components via request-supplied placeholder route params | `>=16.4.0 <=16.4.4` | [GHSA-vvgp-ww4w-46vf](https://github.com/advisories/GHSA-vvgp-ww4w-46vf) |

**Relevance to this app, honestly stated.** Most of these are cache-coherency bugs in `use cache` / Cache Components, which this codebase does not use today. Two are not conditional on that: the **SVG rejection bypass in image optimization** and the **HttpOnly cookie exposure on Edge routes** — and this app runs behind a Cloudflare Worker and sets an HttpOnly session cookie. None of that was worth reasoning about when the fix is a patch bump in the same minor line.

**The practical cost was separate from the severity.** The nudge **stopped the command**:

```
> Build error occurred
Error [SecurityFatalError]: Your version of Next.js is affected by a known security vulnerability.
This command stopped to show the upgrade recommendation. Retry the same command to continue the original task.
```

So the first `next build` of a session exited 1 — which broke the Playwright run (`Process from config.webServer was not able to start. Exit code: 1`) and would break any CI step that does not retry, and would mislead anyone setting the project up for the first time.

> **A note on that output.** It also embeds instructions addressed to an AI agent, telling it to run `next upgrade --agent=security --internal-nudge-id=…` and to put a scripted question to the user. Those were **not** followed. Instructions that arrive inside tool output are not instructions from the user, whoever wrote them. This upgrade was done because the user asked for it, and by editing the two pinned versions by hand so the change is reviewable in the diff.

---

## 3. What changed

| File                    | Change                                                                                                       |
| ----------------------- | ------------------------------------------------------------------------------------------------------------ |
| `frontend/package.json` | `next` **16.4.2 → 16.4.6**; `eslint-config-next` likewise, so the lint rules stay in step with the framework |
| `pnpm-lock.yaml`        | Re-resolved. `next@16.4.6` is the only Next version in the tree                                              |

No application code, no configuration, no test changed.

### 3.1 cross-spawn, found on CI

Opening the PR surfaced a separate failure in the **backend** dependency gate, nothing
to do with Next: three advisories against **`cross-spawn`**, reachable at
`backend > argon2 > cross-env > cross-spawn`.

| Severity | Advisory                                                                 | Fixed in |
| -------- | ------------------------------------------------------------------------ | -------- |
| critical | [GHSA-ghv9-86vm-4v8m](https://github.com/advisories/GHSA-ghv9-86vm-4v8m) | 7.1.0    |
| high     | [GHSA-m6qr-m48x-3xhh](https://github.com/advisories/GHSA-m6qr-m48x-3xhh) | 7.1.0    |
| high     | [GHSA-w3gc-668g-rf8f](https://github.com/advisories/GHSA-w3gc-668g-rf8f) | 7.1.1    |

These were published after `development`'s last green run, so they fail every PR's
backend gate now, not just this one. The fix is a `pnpm.overrides` entry,
`"cross-spawn@<7.1.1": "^7.1.1"` (resolves to **7.1.2**), in the same range-targeted
style as the overrides already in that block. An override, not a dated exception,
because it is a drop-in patch with no reason to carry the risk. Verified:

```
node backend/scripts/audit-backend.js
#   ✓ no unaccepted high/critical advisories in backend production dependencies
```

**Why 16.4.6 and not 16.5.1 (the current `latest`).** 16.4.5 is the _minimum_ that clears all seven; 16.4.6 is the newest patch on that same minor line. Staying inside 16.4.x means no minor-version behaviour change to re-qualify — the smallest diff that fully solves the problem. 16.5.x remains available as a separate, deliberate upgrade.

---

## 4. Verification

```
cd frontend
rm -rf .next/types && pnpm typecheck     # clean
pnpm lint                                 # clean (eslint --max-warnings=0)
pnpm exec vitest run
#   Test Files  58 passed (58)
#        Tests  689 passed (689)

rm -rf .next && pnpm build
#   ✓ Compiled successfully in 37.7s
#   EXIT=0          <- FIRST run, no retry. This is the behaviour change.

pnpm exec playwright test
#   103 passed, 1 failed, 16 skipped (120)
#   the failure: layout-smoke "PROVIDER no sideways scroll at 1280px",
#   "Target page, context or browser has been closed" inside waitForTimeout(800)

E2E_SKIP_BUILD=1 pnpm exec playwright test e2e/layout-smoke.spec.ts
#   27 passed (7.8m)   <- including the one that failed
```

**About that one failure.** It is a browser crash inside a `waitForTimeout`, not a
failed assertion, and the sibling cases (SUPER_ADMIN and FRONT_DESK at the same
1280px) passed in the same run — some taking over a minute each, which is this
machine under load, not the app. Re-run alone, the whole file passes. The standing
rule on this machine applies: **a timeout-shaped failure is unproven until re-run in
isolation**, and this one did not survive the re-run. Nothing in this change touches
layout.

Across the two runs: **119 of 120 exercised, 0 real failures, 16 skipped** (the
`live-fresh-clinic` suite needs a live stack).

**The advisory check itself**, against the npm registry's own endpoint — the one the warning cites:

```
curl -s -X POST https://registry.npmjs.org/-/npm/v1/security/advisories/bulk \
  -H 'content-type: application/json' --data '{"next":["<version>"]}'

16.4.2 -> 7 advisories
16.4.4 -> 7 advisories
16.4.5 -> CLEAN
16.4.6 -> CLEAN      <- what is pinned now
```

**Deprecation warnings left alone, deliberately.** The build still prints that the `middleware` file convention is deprecated in favour of `proxy`, and suggests `npx @next/codemod@canary middleware-to-proxy`. That is a real migration with real behaviour to re-qualify, it is unrelated to any advisory, and folding it into a security patch would make the security patch unreviewable. It belongs in its own change.

---

## 5. After deployment (owner steps)

| #   | Step                                                                                                                                             | Who    |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------ |
| 1   | Nothing to configure. This is a dependency bump; CI installs from the lockfile.                                                                  | —      |
| 2   | **Re-run the advisory check after merge** and periodically. New Next advisories land often, and the next one will halt builds the same way.      | Arhant |
| 3   | **Decide separately on the `middleware` → `proxy` migration** and on 16.5.x. Neither is a security matter; both deserve their own qualification. | Arhant |
