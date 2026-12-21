# Clara v1.2 — installation, integration and deployment guide

**Candidate only.** Local testing uses fictional boards and fake GitHub. No changes to the existing Vercel project, GitHub account, Oracle VMs or production applications. Do not merge to production until the real preview smoke test and CI gates pass.

## 1. Review/build on Mac

Requirements: Git, Node 22 or higher (tested Node 24.24.0 on Linux x86-64), npm, Chromium for optional browser evidence.
Choose **one** delivery method, not both.
- Complete source ZIP: extract into a new folder, not on top of your current checkout. Open Terminal there. `npm ci --ignore-scripts`, `npm run typecheck`, `npm run lint`, `npm run build`, `npm run docs -- --check`. The source ZIP omits upstream's project-management .clara directory, Git metadata, dependencies, built output and secrets; it is application source, not a board backup. Build produces dist/hosted.js and dist/web.
- Incremental patch: only apply to your v1.1 feature or integrated development checkout. The supplied v1.1 patch is already applied in this candidate. If your private commit differs, use dry-run and review, never force/reset your work.

```sh
cd /path/to/Clara_Board
git status --short                     # MUST be empty; save your own work first
git fetch origin
git log -8 --oneline --decorate
git switch -c features/multi-project-hosted YOUR_VERIFIED_V11_COMMIT
git apply --check /path/to/Clara_v1.2_From_v1.1.patch
# If check reports conflicts, stop. Do not use force or overwrite.
git apply /path/to/Clara_v1.2_From_v1.1.patch
git diff --check
npm ci --ignore-scripts
npm run typecheck
npm run lint
npm run build
npm run docs -- --check
npm test -- test/integration/hosted-workspace.test.ts test/integration/hosted-time.test.ts test/integration/hosted-build.test.ts test/unit/time-tracking.test.ts test/unit/server/hosted.test.ts test/unit/web/styles.test.ts
npm test
```

Replace YOUR_VERIFIED_V11_COMMIT with your actual v1.1 integrated commit after verifying ancestry; earlier 3806c96 was reported but not independently checked. Candidate exact base tree 9eee983de7d6ff50bf4d1cc05769a16358e5ad17. If your source contains later changes, first integrate via a separate review branch. Review changed workflows: upstream publishing, Pages deployment and board sync disabled. CI includes full suite (not ignored failure). GitHub Free private repo may not support required branch checks, so manually inspect green PR checks before every merge and never push directly to main. See GitHub [branch protection availability](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches).

After review, commit on feature, push feature only when authorized, PR into development, preview/test, then PR from development to main. Vercel may auto-deploy merges to main; choose a controlled promotion/disable auto-production if available. **Do not proceed to production if full CI fails.** Git commands that change a remote are intentionally not executed or pre-authorized.

## 2. Data repository and preview

On GitHub create one private repo `Sivasai2207/Clara_Data`, initialize main with README (not an entirely empty uninitialized Git repo), and do not link it to Vercel. No repo for each project. For preview use one separate private `Sivasai2207/Clara_Data_Test` with README and independent GitHub OAuth client/callback + secrets. If unavailable, leave Preview unconfigured. No preview must use production repo; the code explicitly requires `CLARA_PREVIEW_REPO` + repo ending _Test for VERCEL_ENV other than production. Avoid automatic feature previews if unnecessary through Vercel Git settings; no paid services.

If you already have real board data: export and preserve full Git backup first, including .clara tickets, activity, attachments, settings/spaces. No automatic import. Offline dry-run:
```sh
node scripts/workspace-migration.mjs /path/to/backup/.clara ai-engineer
# Review manifest. Copy only into a new staging folder, never over live content:
node scripts/workspace-migration.mjs /path/to/backup/.clara ai-engineer --output /path/to/new-staging-folder
```
The output preserves board data bytes, excludes machine-local directories, writes catalog and manifest. The operator must review before a single atomic Git commit to an empty sandbox repo. Never run on live data without a verified backup and separate approval; no automatic GitHub upload. Synthetic copy tested.

## 3. Configure Vercel

Existing app is the sole production app; no purchase/deployment performed here. Vercel Dashboard → Clara_Board → Settings → Build and Deployment. Confirm Production Branch main, repository Clara_Board, build command npm run build, output directory dist/web, install npm ci --ignore-scripts and framework Other. Do not configure a static-only export: `api/index.mjs` must be present as a Node function; `vercel.json` rewrites /api/* to it. Run Node 22 or another tested supported runtime.

GitHub Settings → Developer settings → OAuth Apps → New OAuth App.
Homepage: https://clara-board.vercel.app
Authorization callback: https://clara-board.vercel.app/api/auth/callback
Use exact canonical URL. Separate preview OAuth app/callback for a stable isolated preview URL. Enter client ID and secret directly into Vercel, never chat, commits or screenshots. OAuth requests broad repo scope; server operations stay in configured repo but the underlying token scope is not limited to that repo.

Vercel Project → Settings → Environment Variables, scope each variable **Production only**, preview separately:

| Name | Production value |
|---|---|
| CLARA_MODE | workspace |
| CLARA_REPO | Sivasai2207/Clara_Data |
| CLARA_BRANCH | main |
| CLARA_ALLOWED_GITHUB_USERS | Sivasai2207 |
| CLARA_URL | https://clara-board.vercel.app |
| CLARA_PUBLIC_READ | false |
| GITHUB_CLIENT_ID | OAuth app client ID |
| GITHUB_CLIENT_SECRET | OAuth secret, private |
| CLARA_SECRET | generate locally with openssl rand -hex 32 |

There is no CLARA_PATH or CLARA_WORKSPACE_PATH required in workspace mode. Legacy single-board defaults remain if CLARA_MODE unset. Preview: CLARA_REPO and CLARA_PREVIEW_REPO both equal Sivasai2207/Clara_Data_Test, independent secret + OAuth client/callback and preview origin, other settings analogous. Verify env scopes before deployment. Vercel [environment variables](https://vercel.com/docs/environment-variables).

Enable Vercel Authentication → All Deployments if available (now documented as free on all plans); don't choose Standard Protection and assume production is protected. App additionally checks GitHub owner, repo privacy and token. Inspect signed-out browser and unauthed direct API. Do not create paid password protection. [Vercel protection](https://vercel.com/docs/deployment-protection).

After authorized test deployment: open URL, GitHub sign in, Set up workspace once, Create project (name/key/timezone), add ticket/estimate, Add time, select date/task, confirm time. Create second project from workspace list, verify zero initial data and switch. Open both deep links in new tabs/reload, compare logs, archive/restore test project. Check Function logs and Git history. Only after this succeeds, use approved production deployment and real data.

## 4. MCP agent access

GitHub → Developer settings → Personal access tokens → Fine-grained tokens. Restrict to Clara_Data or Clara_Data_Test, Contents read/write, Metadata read; no source repository permissions. Expiry and rotate. Vercel Automation Bypass may be needed if All Deployments enabled; store secret in agent's credential/config and send as **header**, not URL. Still send GitHub token in Authorization. See [Vercel automation bypass](https://vercel.com/docs/deployment-protection/methods-to-bypass-deployment-protection/protection-bypass-automation), [GitHub fine-grained permissions](https://docs.github.com/en/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens).

Example current OpenCode V2 configuration (see [official MCP guide](https://opencode.ai/docs/mcp-servers/); older V1 clients put server names directly under mcp):
```json
{
  "mcp": {
    "servers": {
    "clara-ai": {
      "type": "remote",
      "oauth": false,
      "url": "https://clara-board.vercel.app/api/projects/ai-engineer-preparation/mcp",
      "headers": {"Authorization":"Bearer {env:CLARA_PAT}","x-vercel-protection-bypass":"{env:CLARA_VERCEL_BYPASS}"}
    },
    "clara-maya": {
      "type": "remote",
      "oauth": false,
      "url": "https://clara-board.vercel.app/api/projects/maya-ai/mcp",
      "headers": {"Authorization":"Bearer {env:CLARA_PAT}","x-vercel-protection-bypass":"{env:CLARA_VERCEL_BYPASS}"}
    }
    }
  }
}
```
Remove bypass header if deployment protection not enabled; client must support Streamable HTTP and custom headers. Other clients use distinct remote MCP endpoints with same bearer header. Do not save actual token in repo. Agent PAT covers the whole data repo, not just project path. Ask `clara_project` with `{"time":true}` for confirmed time. Agent cannot use human logging/timer tools, nor impersonate human for approval. MCP calls tested with official protocol SDK and fake GitHub, not real OpenCode connection or Vercel protection.

## 5. Troubleshooting / rollback

- Frontend loads but API unavailable: inspect Vercel's Functions list and logs for api/index.mjs, verify output/build presets and env vars. No secret values in screenshots. Workspace error is distinct from no catalog. Missing branch: initialize README/main. Private repo requirement: verify visibility and allowed identity. 403/429: permissions/rate limit; never clear catalog to retry. Corrupt catalog: restore verified backup, do not reinitialize. Disabled Add time on future date is intentional.
- Do not roll data repo back by force push/reset. Backup old ref and full checkout before integration. To roll app back, keep previous verified deployment and compatible legacy data target. v1.1 reads only single board root, cannot read the new workspace index as one board. First rehearse restoration in isolated test repo. Use reviewed compensating operations or restore into a new test branch/repo; no destructive changes to production data.
- Monitor quota in Vercel usage dashboard and GitHub app/token activity. Hobby personal/noncommercial usage only. No paid plan/deployment requested. [Hobby](https://vercel.com/docs/plans/hobby), [Git integration](https://vercel.com/docs/git).

## 6. Reproduce tests

From candidate checkout after build: `npm test -- test/integration/hosted-workspace.test.ts test/integration/hosted-time.test.ts`. The hosted browser proof uses local TLS (openssl) and mock GitHub network. Run `CLARA_CHROMIUM=/absolute/path/to/chromium node --import tsx scripts/workspace-browser-proof.ts`. For the local baseline/UI test, unpack synthetic fixture zip next to checkout, copy `demo-board/.clara` and `demo-december/.clara` to fresh sibling directories `ui-test-fixture` and `ui-test-december`, initialize Git in each, then run `CLARA_CHROMIUM=/path/to/chromium node scripts/time-v12-ui.mjs` and `CLARA_CHROMIUM=/path/to/chromium node scripts/time-v12-resilience.mjs`. For proof of read-only export, issue `clara export --static --out static-v12` from fixture (use absolute built dist/cli.js), then run `scripts/time-v12-static.mjs`. See scripts for options. Tests create only disposable synthetic records; no live account credentials.
