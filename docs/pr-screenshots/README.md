# PR screenshots

Screenshots and demo videos for pull requests are not merged into `main`.
Every file merged into `main` stays in every clone of the repository forever.

1. Commit the file on your PR branch at `docs/pr-screenshots/<feature-slug>/<file>` and push.
2. Embed it in the PR description with that commit's SHA:
   `https://raw.githubusercontent.com/Cap-go/capgo.app/<commit-sha>/docs/pr-screenshots/<feature-slug>/<file>`
3. Remove it in a later commit on the same branch (`git rm -r docs/pr-screenshots/<feature-slug>`) and push.

The SHA link keeps loading after the merge and after the branch is deleted,
because GitHub keeps every pull request commit. The `Repository weight` check
fails while the PR still adds files here.

Screenshots merged before this rule are in the history, for example at
[123a61eee5](https://github.com/Cap-go/capgo.app/tree/123a61eee50f0b66acd40eda7dcfad7e3a97c109/docs/pr-screenshots).
