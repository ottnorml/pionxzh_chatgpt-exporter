# 🤝 Contributing

We're excited that you're interested in contributing to this project! Before submitting your contribution, please read through the following guide.

## 🔧 Setup

This project uses [PNPM](https://pnpm.js.org/) for package management. Please make sure you have it installed before proceeding.

1. Fork the repo and create your branch from `master`.
2. Run `pnpm install` in the repository root.
3. Run `pnpm dev` to start the development server.
4. Click "Install" on the popup to install the development script.
5. Make your changes!

## ✅ Linting and Type Checking

This project uses [Oxlint](https://oxc.rs/docs/guide/usage/linter) for lint rules, [ESLint](https://eslint.org/) for formatting and [TypeScript](https://www.typescriptlang.org/) for type checking. Please make sure your code passes both before submitting a PR.

```bash
pnpm run lint
pnpm run test
```

## 📝 Commit Message Format

This project follows the [Conventional Commits](https://www.conventionalcommits.org/) specification. Please make sure your commit messages are formatted correctly.

**Please mention the issue number in the commit message or the PR description.**

## 🧪 Revision-bound QA builds

The Check workflow uploads a fresh userscript after successful lint, tests
and build on pull requests and manual runs. The artifact is retained for
14 days and contains only `chatgpt.user.js`, `build-info.txt` and
`SHA256SUMS`. It is not a release or a signed attestation. Do not install
the checked-in upstream dist to validate fork changes.

A pull request run builds the actual GitHub merge-preview commit; check
the recorded checkout tree and PR head/base before accepting evidence.
For an already reviewed commit, use the Check workflow from a branch that
contains the artifact support and specify its full SHA:

```sh
gh workflow run check.yml --ref develop -f revision=FULL_COMMIT_SHA
gh run list --workflow check.yml --event workflow_dispatch
gh run download RUN_ID --name ARTIFACT_NAME --dir qa-build
cd qa-build
sha256sum -c SHA256SUMS
cat build-info.txt
```

Replace the placeholders with the actual commit, run and artifact names.
The `--ref` selects the workflow definition, not the revision being
built. Verify the run succeeded and the recorded checkout SHA/tree
matches the reviewed target before installation. Only dispatch trusted
revisions; a build executes the selected revision's code. Keep QA builds
and synthetic test results separate from release artifacts and real
conversation exports. CI success does not replace live browser acceptance.
