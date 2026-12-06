---
"desktop": patch
---

The mail cache's lock is released as soon as the app closes the cache, even if a helper process the app started still has the lock file open.
