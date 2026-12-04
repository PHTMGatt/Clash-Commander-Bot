# API fixtures

Responses in the shape of the official Clash of Clans API (https://developer.clashofclans.com), used by
`npm test` and `npm run smoke`. They are **hand-built to the documented response format, not captured
from the live API**: no token was available when they were written. Names and tags are made up.

File name = request path with `/` as `_` and the `%23` dropped, e.g.
`GET /clans/%232Q82LRL/currentwar` -> `clans_2Q82LRL_currentwar.json`.

`{{+100m}}` / `{{-1340m}}` are replaced with a Clash-format timestamp that many minutes from the test
clock, so a war always "ends in 100 minutes".

To refresh one from the real API later (on a machine whose IP is on the key), save the response body
under the same name and put the `{{...}}` time placeholders back.
