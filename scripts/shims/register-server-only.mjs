import { registerHooks } from "node:module"

import { resolve } from "./server-only-loader.mjs"

// tsx registers its own sync resolver. Import this file after tsx so this
// hook runs first and can short-circuit the package that is not installed.
registerHooks({ resolve })
