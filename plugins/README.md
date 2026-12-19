# Plugin panels

Copies of two Orca plugins' `panel/` folders, so the Orbit and Vault tabs work straight after a clone. The shell serves them unchanged, with
`server/aios/orca-shim.js` standing in for the `orca` object Orca gives a panel.

- `orbit-panel/panel`: [Orbit](https://github.com/bdJohnson72/orbit-panel), a night-sky view of your Orca projects, agents and bots.
- `vault-graph/panel`: Vault Graph, a graph of a notes folder.

Both are by the same author as this repo and ship under its MIT licence. To run the latest versions, point `[plugins] dir` in `aios.ini`
at a folder that holds your own `orbit-panel` and `vault-graph` checkouts.
