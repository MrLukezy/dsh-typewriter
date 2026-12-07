/**
 * dsh-typewriter — host half.
 *
 * This package contributes nothing to the host plane: the skin, the ink layer,
 * the self-typing hint line and the settings row all live in the browser half
 * (`client.js`). An empty `apply` exists so the row mounts in the host Loader
 * and the client-modules scan recognises the package as a client bundle.
 */
export function apply() {}