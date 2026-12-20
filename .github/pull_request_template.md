## Summary

<!-- Write a short description about your PR -->

## Test plan

<!-- Include the steps to test your PR -->
<!-- Any PR that requires a complex setup to test MUST include this -->

## Screenshots

<!-- Publish screenshots, videos, diagrams, perf logs and plots as a pull request artifact (`gh pr-artifact publish <pr-url> --name <name> ...`, see AGENTS.md) and add one line per artifact here: `Evidence: see Artifacts tab → <name> (<what it shows>)`. Do not commit them to this repository. -->
<!-- If publishing an artifact fails, upload with `bun scripts/upload-pr-screenshots.ts <pr-number> <file>` and paste the printed https://raw.githubusercontent.com/Cap-go/pr-screenshots/<commit-sha>/capgo.app/<pr-number>/<file> links instead. -->
<!-- Please include this if CLI/frontend behaviour has changed, can be skipped for backend changes -->
<!-- Required when Vue, CSS, email HTML, or native layout files change. The review fails with "missing screenshot for review" if this section has no image, video, or Evidence line. -->

## Checklist

<!--- Go over all the following points, and put an `x` in all the boxes that apply. -->
<!--- If you're unsure about any of these, don't hesitate to ask. We're here to help! -->

- [ ] My code follows the code style of this project and passes
      `bun run lint:backend && bun run lint`.
- [ ] My change requires a change to the documentation.
- [ ] I have [updated the documentation](https://github.com/Cap-go/website)
      accordingly.
- [ ] My change has adequate E2E test coverage.
- [ ] I have tested my code manually, and I have provided steps how to reproduce
      my tests
- [ ] No GHSA ids, unpublished advisory bodies or PoCs, or embargoed exploit detail in this public PR (title, body, commits, branch name).
- [ ] Security-sensitive authz / OTA / SQL / webhook / path changes reviewed against `docs/agent-security-regressions.md`.
