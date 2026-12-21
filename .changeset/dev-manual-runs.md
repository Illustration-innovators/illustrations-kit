---
"@illustrata/illustrations-kit": patch
---

A manual run of the Dev workflow no longer cancels a push's checks and build on the same branch: `publish-dev.yml` keeps separate cancellation groups for pushes and manual runs. Publishes still share one queue per branch, and a run whose commit is no longer its branch's head still publishes nothing.
