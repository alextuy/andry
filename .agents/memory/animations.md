---
name: Animation Work
description: All animations added to casino.html; crashTimer null bug pattern
---

All animation code lives inside `casino.html`. No separate CSS/JS files.

**crashTimer null bug:** The original code called `document.getElementById('crashTimer').textContent` BEFORE `statusEl.innerHTML` re-created the span with that id. Fix: remove the separate `.textContent` call and embed the value only inside the `statusEl.innerHTML` template, keeping `id="crashTimer"` in the template string.

**Why:** `innerHTML` destroys and recreates child nodes — any reference grabbed before the assignment becomes stale on the next call.

**How to apply:** Any time a DOM id lives inside a frequently-replaced innerHTML block, never grab it by id before that innerHTML assignment runs.
