# Changesets

Every change a client repository would notice needs a changeset:

```bash
npm run changeset
```

Patch for fixes, minor for additions, major for anything that changes release
bytes or needs a newer portal (AGENTS.md, "What is a major version"). Name
the portal change in the summary when one is needed. README.md, "Releasing a
version", has the rest.
