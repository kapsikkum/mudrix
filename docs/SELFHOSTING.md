# Self-hosting

Mudrix web is a static build. A deployment can change a few things without rebuilding by
placing a `config.json` next to `index.html`; the app reads it before the first render and
falls back to the built-in values when it is missing, empty or invalid. Nothing else on the
server needs to change, and the file is served with `Cache-Control: no-cache` by the bundled
nginx configuration so an edit is picked up on the next load.

```json
{
  "homeserverList": ["matrix.org", "example.org"],
  "defaultHomeserver": 1,
  "allowCustomHomeservers": true,
  "featuredCommunities": {
    "spaces": ["#community:example.org"],
    "rooms": ["#general:example.org"],
    "servers": ["example.org"]
  }
}
```

## Keys

- `homeserverList`: the servers offered on the sign-in screen, as host names or URLs. An empty
  list keeps the built-in presets.
- `defaultHomeserver`: which entry of that list is preselected, as a zero-based index. `null`
  starts with the address box empty so people type their own server.
- `allowCustomHomeservers`: whether people may type a server that is not in `homeserverList`
  (default `true`). With `false` the sign-in screens only offer the listed servers, a server
  from the link or the last session that is not listed is replaced by the default one, and
  `defaultHomeserver` cannot be `null`. It is always on when `homeserverList` is empty. For
  example, `{ "homeserverList": ["example.org"], "allowCustomHomeservers": false }` offers
  only your own server.
- `featuredCommunities`
  - `spaces` and `rooms`: space or room IDs/aliases pinned at the top of Explore.
  - `servers`: which servers the Explore tabs offer. `null` keeps the built-in list, and an
    empty array hides the server tabs unless curated rooms are provided.

Any unknown keys are ignored, and a value of the wrong type falls back to its default rather
than breaking the page.
