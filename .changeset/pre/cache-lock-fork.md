---
"desktop": patch
---

Closing the mail cache now releases its lock at once, even if a helper process the app started still has the lock file open.
